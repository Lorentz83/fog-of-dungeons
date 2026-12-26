package api

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lorentz83/fogofdungeons/api/protocol"
)

// newTestServer returns a Signaler served by a test HTTP server and cleaned
// up at the end of the test.
func newTestServer(t *testing.T, basePath string) *httptest.Server {
	t.Helper()
	s, err := NewSignaler(basePath, time.Minute, protocol.RTCConfiguration{})
	if err != nil {
		t.Fatalf("NewSignaler() returned unexpected error: %v", err)
	}
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	return srv
}

// dial opens a websocket to path on the test server and closes it at the
// end of the test.
func dial(t *testing.T, ctx context.Context, srv *httptest.Server, path string) *websocket.Conn {
	t.Helper()
	url := "ws" + strings.TrimPrefix(srv.URL, "http") + path
	c, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatalf("cannot dial %v: %v", url, err)
	}
	t.Cleanup(func() { c.CloseNow() })
	return c
}

// syncedWriter collects the output of the global logger.
//
// The handlers of the test server outlive the subtest which opened the
// connection (a hijacked connection is not waited on by httptest.Server),
// so they keep writing after the test reads what has been collected: a
// plain bytes.Buffer would be a data race.
type syncedWriter struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (w *syncedWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.Write(p)
}

func (w *syncedWriter) String() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.buf.String()
}

func TestSignalerRouting(t *testing.T) {
	srv := newTestServer(t, "/api/")

	tests := []struct {
		name   string
		method string
		path   string
		want   int
	}{
		{"unknown path", http.MethodGet, "/api/whatever", http.StatusNotFound},
		{"api root", http.MethodGet, "/api/", http.StatusNotFound},
		{"site root", http.MethodGet, "/", http.StatusNotFound},
		{"post to master", http.MethodPost, "/api/master", http.StatusMethodNotAllowed},
		{"put to player", http.MethodPut, "/api/player", http.StatusMethodNotAllowed},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, err := http.NewRequestWithContext(context.Background(), tt.method, srv.URL+tt.path, nil)
			if err != nil {
				t.Fatalf("cannot build request: %v", err)
			}
			rsp, err := srv.Client().Do(req)
			if err != nil {
				t.Fatalf("cannot do request: %v", err)
			}
			defer rsp.Body.Close()
			if rsp.StatusCode != tt.want {
				t.Errorf("got status %v, want %v", rsp.StatusCode, tt.want)
			}
		})
	}
}

func TestSignalerBasePath(t *testing.T) {
	// The base path is normalized to always have a leading and a trailing
	// slash, so all these variants must expose the same endpoints.
	for _, base := range []string{"api", "/api", "api/", "/api/"} {
		t.Run(base, func(t *testing.T) {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()

			srv := newTestServer(t, base)
			c := dial(t, ctx, srv, "/api/master")

			if err := wsjson.Write(ctx, c, protocol.ControlRoom{Room: "room1234", Secret: "s3cr3t"}); err != nil {
				t.Fatalf("cannot write ControlRoom: %v", err)
			}

			var w protocol.WelcomeMaster
			if err := wsjson.Read(ctx, c, &w); err != nil {
				t.Fatalf("cannot read WelcomeMaster: %v", err)
			}
			if w.Room != "room1234" || w.Secret != "s3cr3t" {
				t.Errorf("got welcome %+v, want room %q and secret %q", w, "room1234", "s3cr3t")
			}
		})
	}
}

func TestSignalerMasterGeneratedRoomAndSecret(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")
	c := dial(t, ctx, srv, "/api/master")

	// Rooms shorter than 4 characters and empty secrets are regenerated
	// server side, the master must use the values in the welcome message.
	if err := wsjson.Write(ctx, c, protocol.ControlRoom{Room: "ab", Secret: ""}); err != nil {
		t.Fatalf("cannot write ControlRoom: %v", err)
	}

	var w protocol.WelcomeMaster
	if err := wsjson.Read(ctx, c, &w); err != nil {
		t.Fatalf("cannot read WelcomeMaster: %v", err)
	}
	if w.Room == "ab" || len(w.Room) < 4 {
		t.Errorf("short room ID should be regenerated, got %q", w.Room)
	}
	if w.Secret == "" {
		t.Error("empty secret should be regenerated")
	}
}

func TestSignalerMasterWrongSecret(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")

	// The first master creates the room.
	m1 := dial(t, ctx, srv, "/api/master")
	if err := wsjson.Write(ctx, m1, protocol.ControlRoom{Room: "locked", Secret: "right"}); err != nil {
		t.Fatalf("cannot write ControlRoom: %v", err)
	}
	var w protocol.WelcomeMaster
	if err := wsjson.Read(ctx, m1, &w); err != nil {
		t.Fatalf("cannot read WelcomeMaster: %v", err)
	}

	// A second master with the wrong secret gets an error and is disconnected.
	m2 := dial(t, ctx, srv, "/api/master")
	if err := wsjson.Write(ctx, m2, protocol.ControlRoom{Room: "locked", Secret: "wrong"}); err != nil {
		t.Fatalf("cannot write ControlRoom: %v", err)
	}

	var e protocol.Error
	if err := wsjson.Read(ctx, m2, &e); err != nil {
		t.Fatalf("cannot read Error: %v", err)
	}
	if e.Error == "" {
		t.Error("want a non empty error message")
	}

	// The server closes the connection after the unrecoverable error.
	var e2 protocol.Error
	if err := wsjson.Read(ctx, m2, &e2); err == nil {
		t.Error("want the connection closed after the error, got another message instead")
	}
}

func TestSignalerPlayerUnknownRoom(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")
	p := dial(t, ctx, srv, "/api/player")

	if err := wsjson.Write(ctx, p, protocol.JoinRoom{Room: "nosuchroom"}); err != nil {
		t.Fatalf("cannot write JoinRoom: %v", err)
	}

	var e protocol.Error
	if err := wsjson.Read(ctx, p, &e); err != nil {
		t.Fatalf("cannot read Error: %v", err)
	}
	if e.Error == "" {
		t.Error("want a non empty error message")
	}

	// The server closes the connection after the unrecoverable error.
	var e2 protocol.Error
	if err := wsjson.Read(ctx, p, &e2); err == nil {
		t.Error("want the connection closed after the error, got another message instead")
	}
}

func TestGenID(t *testing.T) {
	// The room IDs generated within the same second must still be
	// different: two masters creating a room at the same time would
	// otherwise fight over the same room (the second one, with a different
	// secret, gets rejected).
	seen := make(map[string]bool)
	for i := 0; i < 10; i++ {
		id := genID()
		if len(id) < 4 {
			t.Errorf("genID() = %q, want at least 4 characters", id)
		}
		if seen[id] {
			t.Errorf("genID() returned %q twice", id)
		}
		seen[id] = true
	}
}

func TestSignalerMasterRandFallback(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")

	// Simulate a crypto/rand failure: the room must still be created with
	// a best effort random fallback, not rejected, and the degradation
	// must be logged rather than pass unnoticed.
	oldRandRead := randRead
	randRead = func(b []byte) (int, error) { return 0, errors.New("no entropy left") }
	t.Cleanup(func() { randRead = oldRandRead })

	var logs syncedWriter
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	// What a zero filled buffer, the old buggy fallback, would produce.
	zeroSecret := base64.RawStdEncoding.EncodeToString(make([]byte, 25))

	tests := []struct {
		name string
		msg  protocol.ControlRoom
	}{
		{"generated room ID", protocol.ControlRoom{Room: "ab", Secret: "s3cr3t"}},
		{"generated secret", protocol.ControlRoom{Room: "room1234", Secret: ""}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			c := dial(t, ctx, srv, "/api/master")

			if err := wsjson.Write(ctx, c, tt.msg); err != nil {
				t.Fatalf("cannot write ControlRoom: %v", err)
			}

			var w protocol.WelcomeMaster
			if err := wsjson.Read(ctx, c, &w); err != nil {
				t.Fatalf("cannot read WelcomeMaster: %v", err)
			}
			if tt.msg.Room == "ab" && (w.Room == "ab" || len(w.Room) < 4) {
				t.Errorf("short room ID should be regenerated, got %q", w.Room)
			}
			if w.Secret == "" {
				t.Error("want a non empty secret")
			}
			if w.Secret == zeroSecret {
				t.Error("fallback secret must not be the predictable all-zero value")
			}
		})
	}

	if !strings.Contains(logs.String(), "math/rand") {
		t.Error("want the crypto/rand failure to be logged")
	}
}

func TestGenAuthFallback(t *testing.T) {
	oldRandRead := randRead
	randRead = func(b []byte) (int, error) { return 0, errors.New("no entropy left") }
	t.Cleanup(func() { randRead = oldRandRead })

	// A shared or deterministic fallback would hand every room the same
	// secret: two calls must not return the same value.
	if genAuth() == genAuth() {
		t.Error("two secrets generated with the fallback must differ")
	}
}

func TestSignalerPlayerResumeID(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")

	// The master creates the room.
	m := dial(t, ctx, srv, "/api/master")
	if err := wsjson.Write(ctx, m, protocol.ControlRoom{Room: "resume", Secret: "s3cr3t"}); err != nil {
		t.Fatalf("cannot write ControlRoom: %v", err)
	}
	var welcome protocol.WelcomeMaster
	if err := wsjson.Read(ctx, m, &welcome); err != nil {
		t.Fatalf("cannot read WelcomeMaster: %v", err)
	}

	// A player joins and learns its ID from the welcome message.
	p1 := dial(t, ctx, srv, "/api/player")
	if err := wsjson.Write(ctx, p1, protocol.JoinRoom{Room: "resume"}); err != nil {
		t.Fatalf("cannot write JoinRoom: %v", err)
	}
	var w1 protocol.WelcomePlayer
	if err := wsjson.Read(ctx, p1, &w1); err != nil {
		t.Fatalf("cannot read WelcomePlayer: %v", err)
	}
	if w1.PlayerID == "" {
		t.Fatal("want a non empty player ID in the welcome message")
	}

	// The master is notified about the new player.
	var np protocol.NewPlayer
	if err := wsjson.Read(ctx, m, &np); err != nil {
		t.Fatalf("cannot read NewPlayer: %v", err)
	}
	if np.PlayerID != w1.PlayerID {
		t.Errorf("master saw player %q, want %q", np.PlayerID, w1.PlayerID)
	}
	if np.Generation == 0 {
		t.Error("want a non zero generation in the first NewPlayer")
	}

	// The player reconnects, passing its ID back.
	p2 := dial(t, ctx, srv, "/api/player")
	if err := wsjson.Write(ctx, p2, protocol.JoinRoom{Room: "resume", PlayerID: w1.PlayerID}); err != nil {
		t.Fatalf("cannot write JoinRoom: %v", err)
	}
	var w2 protocol.WelcomePlayer
	if err := wsjson.Read(ctx, p2, &w2); err != nil {
		t.Fatalf("cannot read WelcomePlayer: %v", err)
	}
	if w2.PlayerID != w1.PlayerID {
		t.Errorf("reconnecting player got ID %q, want %q", w2.PlayerID, w1.PlayerID)
	}

	// The master sees the same player again, not a new one.
	var np2 protocol.NewPlayer
	if err := wsjson.Read(ctx, m, &np2); err != nil {
		t.Fatalf("cannot read NewPlayer: %v", err)
	}
	if np2.PlayerID != w1.PlayerID {
		t.Errorf("master saw player %q after the reconnection, want %q", np2.PlayerID, w1.PlayerID)
	}
	if np2.Generation <= np.Generation {
		t.Errorf("reconnected generation = %d, want > %d", np2.Generation, np.Generation)
	}

	// The player refreshes the page: the old connection is closed and
	// cleaned up server side, the identity is resumed anyway.
	p1.CloseNow()
	p3 := dial(t, ctx, srv, "/api/player")
	if err := wsjson.Write(ctx, p3, protocol.JoinRoom{Room: "resume", PlayerID: w1.PlayerID}); err != nil {
		t.Fatalf("cannot write JoinRoom: %v", err)
	}
	var w3 protocol.WelcomePlayer
	if err := wsjson.Read(ctx, p3, &w3); err != nil {
		t.Fatalf("cannot read WelcomePlayer: %v", err)
	}
	if w3.PlayerID != w1.PlayerID {
		t.Errorf("player refreshing the page got ID %q, want %q", w3.PlayerID, w1.PlayerID)
	}

	// And the master sees the same player once more.
	var np3 protocol.NewPlayer
	if err := wsjson.Read(ctx, m, &np3); err != nil {
		t.Fatalf("cannot read NewPlayer: %v", err)
	}
	if np3.PlayerID != w1.PlayerID {
		t.Errorf("master saw player %q after the refresh, want %q", np3.PlayerID, w1.PlayerID)
	}
	if np3.Generation <= np2.Generation {
		t.Errorf("refreshed generation = %d, want > %d", np3.Generation, np2.Generation)
	}
}

func TestSignalerEndToEnd(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	srv := newTestServer(t, "/api/")

	// The master creates a room.
	m := dial(t, ctx, srv, "/api/master")
	if err := wsjson.Write(ctx, m, protocol.ControlRoom{Room: "e2eroom", Secret: "s3cr3t"}); err != nil {
		t.Fatalf("cannot write ControlRoom: %v", err)
	}
	var welcome protocol.WelcomeMaster
	if err := wsjson.Read(ctx, m, &welcome); err != nil {
		t.Fatalf("cannot read WelcomeMaster: %v", err)
	}
	if welcome.Room != "e2eroom" {
		t.Errorf("got room %q, want %q", welcome.Room, "e2eroom")
	}

	// A player joins the room.
	p := dial(t, ctx, srv, "/api/player")
	if err := wsjson.Write(ctx, p, protocol.JoinRoom{Room: "e2eroom"}); err != nil {
		t.Fatalf("cannot write JoinRoom: %v", err)
	}
	var playerWelcome protocol.WelcomePlayer
	if err := wsjson.Read(ctx, p, &playerWelcome); err != nil {
		t.Fatalf("cannot read WelcomePlayer: %v", err)
	}

	// The master is notified about the new player.
	var np protocol.NewPlayer
	if err := wsjson.Read(ctx, m, &np); err != nil {
		t.Fatalf("cannot read NewPlayer: %v", err)
	}
	if np.PlayerID == "" {
		t.Fatal("want non empty player ID")
	}

	// Negotiation messages from the player are forwarded to the master,
	// enriched with the player ID.
	if err := wsjson.Write(ctx, p, protocol.Negotiation{Candidate: "from-player"}); err != nil {
		t.Fatalf("cannot write Negotiation: %v", err)
	}
	var n protocol.Negotiation
	if err := wsjson.Read(ctx, m, &n); err != nil {
		t.Fatalf("cannot read Negotiation: %v", err)
	}
	if n.PlayerID != np.PlayerID {
		t.Errorf("got negotiation from %q, want %q", n.PlayerID, np.PlayerID)
	}
	if n.Candidate != "from-player" {
		t.Errorf("got candidate %v, want %q", n.Candidate, "from-player")
	}

	// Negotiation messages to unknown players only produce an error to the
	// master, the connection survives.
	if err := wsjson.Write(ctx, m, protocol.Negotiation{PlayerID: "p999", Candidate: "x"}); err != nil {
		t.Fatalf("cannot write Negotiation: %v", err)
	}
	var e protocol.Error
	if err := wsjson.Read(ctx, m, &e); err != nil {
		t.Fatalf("cannot read Error: %v", err)
	}

	// Messages to the right player are forwarded with the player ID
	// stripped, players must not care about it.
	if err := wsjson.Write(ctx, m, protocol.Negotiation{PlayerID: np.PlayerID, Candidate: "from-master"}); err != nil {
		t.Fatalf("cannot write Negotiation: %v", err)
	}
	var n2 protocol.Negotiation
	if err := wsjson.Read(ctx, p, &n2); err != nil {
		t.Fatalf("cannot read Negotiation: %v", err)
	}
	if n2.PlayerID != "" {
		t.Errorf("player received the negotiation for %q, want an empty player ID", n2.PlayerID)
	}
	if n2.Candidate != "from-master" {
		t.Errorf("got candidate %v, want %q", n2.Candidate, "from-master")
	}
}
