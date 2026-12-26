package game

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lorentz83/fogofdungeons/api/protocol"
)

func TestNewRoom_basicConnections(t *testing.T) {
	ctx := context.Background()

	const (
		room   = "room"
		secret = "my secret"
	)

	p, err := NewPlace(time.Second)
	if err != nil {
		t.Fatalf("NewPlace() unexpected error: %v", err)
	}

	masterControl, master := socketPair(t, ctx)
	playerControl, player := socketPair(t, ctx)

	ms, err := p.ControlRoom(room, secret, master)
	if err != nil {
		t.Fatalf("ControlRoom() returned unexpected error: %v", err)
	}

	ps, err := p.PlayInRoom(room, "", player)
	if err != nil {
		t.Fatalf("PlayInRoom() returned unexpected error: %v", err)
	}

	var playerID string
	t.Run("ToMaster", func(t *testing.T) {
		if err := ps.ToMaster(ctx, protocol.Negotiation{Description: "hello"}); err != nil {
			t.Fatalf("ToMaster() unexpected error: %v", err)
		}

		msg := mustReadMessage(t, ctx, masterControl)
		if msg.Description != "hello" || len(msg.PlayerID) == 0 {
			t.Errorf("got message %+v, want 'Description: Hello' and non empty PlayerID", msg)
		}
		playerID = msg.PlayerID
	})

	t.Run("ToPlayer", func(t *testing.T) {
		if err := ms.ToPlayer(ctx, playerID, protocol.Negotiation{Candidate: "hello"}); err != nil {
			t.Fatalf("ToPlayer() unexpected error: %v", err)
		}

		msg := mustReadMessage(t, ctx, playerControl)
		if msg.Candidate != "hello" || len(msg.PlayerID) != 0 {
			t.Errorf("got message %+v, want 'Candidate: Hello'", msg)
		}
	})

	t.Run("new master wrong secret", func(t *testing.T) {
		_, master2 := socketPair(t, ctx)

		_, err := p.ControlRoom(room, "not the secret", master2)
		if err == nil {
			t.Fatalf("ControlRoom(wrong secret) want error")
		}

		ps.ToMaster(ctx, protocol.Negotiation{})
		mustReadMessage(t, ctx, masterControl) // The message is delivered to the old master.
	})

	t.Run("new master correct secret", func(t *testing.T) {
		newMasterControl, newMaster := socketPair(t, ctx)

		if _, err := p.ControlRoom(room, secret, newMaster); err != nil {
			t.Fatalf("ControlRoom(right secret) unexpected error: %v", err)
		}

		ps.ToMaster(ctx, protocol.Negotiation{})
		mustReadMessage(t, ctx, newMasterControl) // The message is delivered to the new master.
	})
}

func TestNewRoom_MultiplePlayers(t *testing.T) {
	ctx := context.Background()

	const room = "room"

	p, err := NewPlace(time.Second)
	if err != nil {
		t.Fatalf("NewPlace() unexpected error: %v", err)
	}

	masterControl, master := socketPair(t, ctx)
	playerControl1, player1 := socketPair(t, ctx)
	playerControl2, player2 := socketPair(t, ctx)

	ms, err := p.ControlRoom(room, "secret", master)
	if err != nil {
		t.Fatalf("ControlRoom() returned unexpected error: %v", err)
	}

	ps1, err := p.PlayInRoom(room, "", player1)
	if err != nil {
		t.Fatalf("PlayInRoom() returned unexpected error: %v", err)
	}
	ps2, err := p.PlayInRoom(room, "", player2)
	if err != nil {
		t.Fatalf("PlayInRoom() returned unexpected error: %v", err)
	}

	if err := ps1.ToMaster(ctx, protocol.Negotiation{}); err != nil {
		t.Fatalf("ToMaster() unexpected error: %v", err)
	}
	player1ID := mustReadMessage(t, ctx, masterControl).PlayerID

	if err := ps2.ToMaster(ctx, protocol.Negotiation{}); err != nil {
		t.Fatalf("ToMaster() unexpected error: %v", err)
	}
	player2ID := mustReadMessage(t, ctx, masterControl).PlayerID

	if player1ID == player2ID {
		t.Errorf("player IDs should be different, got %v", player1ID)
	}

	if err := ms.ToPlayer(ctx, player1ID, protocol.Negotiation{Candidate: "c1"}); err != nil {
		t.Fatalf("ToPlayer() unexpected error: %v", err)
	}
	if msg := mustReadMessage(t, ctx, playerControl1); msg.Candidate != "c1" {
		t.Errorf("want message Candidate=C1, got %v", msg)
	}

	if ms.ToPlayer(ctx, player2ID, protocol.Negotiation{Candidate: "c2"}); err != nil {
		t.Fatalf("ToPlayer() unexpected error: %v", err)
	}
	if msg := mustReadMessage(t, ctx, playerControl2); msg.Candidate != "c2" {
		t.Errorf("want message Candidate=C2, got %v", msg)
	}
}

func TestRoomTimeout(t *testing.T) {
	ctx := context.Background()

	const (
		room    = "room"
		timeout = time.Second
	)

	p, err := NewPlace(timeout)
	if err != nil {
		t.Fatalf("NewPlace() unexpected error: %v", err)
	}

	_, master := socketPair(t, ctx)
	_, player := socketPair(t, ctx)

	ms, err := p.ControlRoom(room, "secret", master)
	if err != nil {
		t.Fatalf("ControlRoom() returned unexpected error: %v", err)
	}

	ps1, err := p.PlayInRoom(room, "", player)
	if err != nil {
		t.Fatalf("PlayInRoom() returned unexpected error: %v", err)
	}

	ms.Leave()

	if hasMaster(ps1.room) {
		t.Error("master should be nil")
	}
	if n := playerCount(ps1.room); n != 1 {
		t.Errorf("got %v player, want 1", n)
	}
	if n := roomCount(p); n != 1 {
		t.Errorf("got %v rooms, want 1", n)
	}

	time.Sleep(timeout + 100*time.Millisecond)

	if n := playerCount(ps1.room); n != 0 {
		t.Errorf("got %v player, want 0", n)
	}
	if n := roomCount(p); n != 0 {
		t.Errorf("got %v rooms, want 0", n)
	}
}

// TestRoomConcurrentAccess verifies that the room fields are always accessed
// while holding the room lock. It is a regression test for a data race
// between players joining and leaving, the master being replaced (as it
// happens on reconnection), and the player and master lookups: without the
// lock, go test -race detects a concurrent map read and write.
func TestRoomConcurrentAccess(t *testing.T) {
	ctx := context.Background()

	p, err := NewPlace(time.Hour)
	if err != nil {
		t.Fatalf("NewPlace() unexpected error: %v", err)
	}

	_, master := socketPair(t, ctx)
	ms, err := p.ControlRoom("room", "secret", master)
	if err != nil {
		t.Fatalf("ControlRoom() unexpected error: %v", err)
	}
	r := ms.room

	const numConns = 4
	conns := make([]*websocket.Conn, numConns)
	for i := range conns {
		_, conns[i] = socketPair(t, ctx)
	}

	const iterations = 100

	var wg sync.WaitGroup

	// Players continuously join and leave the room.
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			for j := 0; j < iterations; j++ {
				s, err := r.addPlayer("", conns[(i+j)%numConns])
				if err != nil {
					t.Errorf("addPlayer() unexpected error: %v", err)
					return
				}
				r.dropPlayer(s)
			}
		}(i)
	}

	// The master is continuously replaced, as on reconnection.
	wg.Add(1)
	go func() {
		defer wg.Done()
		for j := 0; j < iterations; j++ {
			s, err := r.assignMaster("secret", master)
			if err != nil {
				t.Errorf("assignMaster() unexpected error: %v", err)
				return
			}
			r.dropMaster(s)
		}
		// Leave a master in control, so the room deletion timer stays stopped
		// and cannot fire after the test is completed.
		if _, err := r.assignMaster("secret", master); err != nil {
			t.Errorf("assignMaster() unexpected error: %v", err)
		}
	}()

	// Lookups run concurrently with the mutations above.
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < iterations; j++ {
				r.Player("p001")
				r.Master()
			}
		}()
	}

	wg.Wait()
}

func TestPlayerResumeID(t *testing.T) {
	ctx := context.Background()

	const room = "room"

	p, err := NewPlace(time.Hour)
	if err != nil {
		t.Fatalf("NewPlace() unexpected error: %v", err)
	}

	_, master := socketPair(t, ctx)
	ms, err := p.ControlRoom(room, "secret", master)
	if err != nil {
		t.Fatalf("ControlRoom() unexpected error: %v", err)
	}

	// A first player joins and gets an ID assigned.
	playerControl1, player1 := socketPair(t, ctx)
	ps1, err := p.PlayInRoom(room, "", player1)
	if err != nil {
		t.Fatalf("PlayInRoom() unexpected error: %v", err)
	}
	id := ps1.PlayerID()
	if id == "" {
		t.Fatal("want a non empty player ID")
	}
	if n := playerCount(ps1.room); n != 1 {
		t.Errorf("got %v players, want 1", n)
	}

	// Reconnecting with the same ID replaces the seat, it does not add one.
	playerControl2, player2 := socketPair(t, ctx)
	ps2, err := p.PlayInRoom(room, id, player2)
	if err != nil {
		t.Fatalf("PlayInRoom(reconnect) unexpected error: %v", err)
	}
	if ps2.PlayerID() != id {
		t.Errorf("reconnecting player got ID %q, want %q", ps2.PlayerID(), id)
	}
	if ps2.generation <= ps1.generation {
		t.Errorf("reconnected seat generation = %d, want > %d", ps2.generation, ps1.generation)
	}
	if n := playerCount(ps2.room); n != 1 {
		t.Errorf("got %v players after the reconnection, want 1", n)
	}

	// The old seat is invalidated, and its cleanup (which runs when its
	// dead connection is finally dropped) must not remove the seat taken
	// over by the reconnected player.
	ps1.Leave()
	if n := playerCount(ps2.room); n != 1 {
		t.Errorf("got %v players after the old seat cleanup, want 1", n)
	}

	// The reconnected player still receives messages from the master.
	if err := ms.ToPlayer(ctx, id, protocol.Negotiation{Candidate: "hello"}); err != nil {
		t.Fatalf("ToPlayer() unexpected error: %v", err)
	}
	if msg := mustReadMessage(t, ctx, playerControl2); msg.Candidate != "hello" {
		t.Errorf("got message %+v, want 'Candidate: hello'", msg)
	}

	// A malformed ID is not trusted: a fresh one is assigned instead, so
	// that a client cannot pick arbitrary map keys.
	_, player3 := socketPair(t, ctx)
	ps3, err := p.PlayInRoom(room, "pAaaaaaaaa", player3)
	if err != nil {
		t.Fatalf("PlayInRoom(malformed ID) unexpected error: %v", err)
	}
	if ps3.PlayerID() == "pAaaaaaaaa" {
		t.Error("a malformed requested ID must not be honored")
	}
	if ps3.PlayerID() == id {
		t.Error("the new player must not take over the ID of another player")
	}
	if ps3.generation <= ps2.generation {
		t.Errorf("new seat generation = %d, want > %d", ps3.generation, ps2.generation)
	}
	if n := playerCount(ps3.room); n != 2 {
		t.Errorf("got %v players, want 2", n)
	}

	// A well formed ID is resumed even if its previous seat is gone (e.g.
	// the player refreshed its page after the old connection was already
	// cleaned up): the master replaces the old entry instead of seeing a
	// duplicated player.
	_, player4 := socketPair(t, ctx)
	ps4, err := p.PlayInRoom(room, "pZZZZZZ", player4)
	if err != nil {
		t.Fatalf("PlayInRoom(well formed ID) unexpected error: %v", err)
	}
	if ps4.PlayerID() != "pZZZZZZ" {
		t.Errorf("a well formed requested ID must be honored, got %q", ps4.PlayerID())
	}
	if n := playerCount(ps4.room); n != 3 {
		t.Errorf("got %v players, want 3", n)
	}

	// The first player's control connection was invalidated by the
	// takeover: reading from it must fail.
	var msg protocol.Negotiation
	if err := wsjson.Read(ctx, playerControl1, &msg); err == nil {
		t.Error("the old player connection should have been closed")
	}
}

func TestNewPlayerIDFallbackRandom(t *testing.T) {
	oldRandRead := randRead
	randRead = func(b []byte) (int, error) { return 0, errors.New("no entropy left") }
	t.Cleanup(func() { randRead = oldRandRead })

	r := &room{players: map[string]*PlayerSeat{}}
	id, err := r.newPlayerID()
	if err != nil {
		t.Fatalf("newPlayerID() unexpected error: %v", err)
	}
	if !validPlayerID(id) {
		t.Errorf("fallback generated ID %q is not well formed", id)
	}
}

// The following helpers read the internal state of Place and room under the
// proper lock. Tests must use them instead of accessing the fields directly:
// the room deletion timer runs in a separate goroutine and would otherwise
// race with the test (caught by go test -race).

func roomCount(p *Place) int {
	p.m.RLock()
	defer p.m.RUnlock()
	return len(p.rooms)
}

func playerCount(r *room) int {
	r.m.RLock()
	defer r.m.RUnlock()
	return len(r.players)
}

func hasMaster(r *room) bool {
	r.m.RLock()
	defer r.m.RUnlock()
	return r.master != nil
}

func mustReadMessage(t *testing.T, ctx context.Context, c *websocket.Conn) protocol.Negotiation {
	t.Helper()
	var msg protocol.Negotiation
	if err := wsjson.Read(ctx, c, &msg); err != nil {
		t.Fatalf("cannot read message: %v", err)
	}
	return msg
}

func socketPair(t *testing.T, ctx context.Context) (*websocket.Conn, *websocket.Conn) {
	t.Helper()
	var wg sync.WaitGroup
	var server, client *websocket.Conn

	wg.Add(1)
	var h http.HandlerFunc = func(w http.ResponseWriter, r *http.Request) {
		defer wg.Done()
		c, err := websocket.Accept(w, r, nil)
		if err != nil {
			t.Fatalf("cannot accept server socket: %v", err)
		}
		server = c
	}
	s := httptest.NewServer(h)
	t.Cleanup(func() {
		server.CloseNow()
		client.CloseNow()
		s.Close()
	})
	client, _, err := websocket.Dial(ctx, s.URL, nil)
	if err != nil {
		t.Fatalf("cannot create client socket: %v", err)
	}

	wg.Wait()
	return server, client
}
