// Package API implements the server side API.
//
// It defines the basic messages exchanged between master and players to negotiate a webRCT connection.
// See the package protocol for details of each message.
package api

import (
	"context"
	"encoding/base64"
	"fmt"
	"log"
	"net/http"
	"strings"
	"time"

	crand "crypto/rand"

	"github.com/coder/websocket"
	"github.com/coder/websocket/wsjson"
	"github.com/lorentz83/fogofdungeons/api/game"
	"github.com/lorentz83/fogofdungeons/api/protocol"
	"github.com/lorentz83/fogofdungeons/metric"
)

var (
	generatedIDs = metric.NewInt("/api/generated_rooms_id")
	storedRooms  = metric.NewInt("/api/stored_rooms")
)

// Signaler implements the websocket api for negotiating WebRTC master/players communication.
type Signaler struct {
	basePath string
	place    *game.Place
	config   protocol.RTCConfiguration
}

// NewSignaler returns a new API.
//
// roomExpiration defines for how long the room is reserved once the master leaves.
// timeout is how much time the room is reserved after master leaves, must be greater than 0.
func NewSignaler(basePath string, timeout time.Duration, config protocol.RTCConfiguration) (*Signaler, error) {
	if !strings.HasPrefix(basePath, "/") {
		basePath = "/" + basePath
	}
	if !strings.HasSuffix(basePath, "/") {
		basePath = basePath + "/"
	}

	p, err := game.NewPlace(timeout)
	if err != nil {
		return nil, err
	}

	return &Signaler{
		basePath: basePath,
		place:    p,
		config:   config,
	}, nil
}

// ServeHTTP implements http.Handler.
//
// Exposes
//   - /basePath/master?room=id
//   - /basePath/player?room=id
func (s *Signaler) ServeHTTP(rsp http.ResponseWriter, req *http.Request) {
	var handler func(ctx context.Context, c *websocket.Conn)

	switch p := strings.TrimPrefix(req.URL.Path, s.basePath); p {
	case "master":
		handler = s.master
	case "player":
		handler = s.player
	default:
		rsp.WriteHeader(http.StatusNotFound)
		fmt.Fprint(rsp, "Not Found")
		return
	}

	if req.Method != http.MethodGet {
		rsp.WriteHeader(http.StatusMethodNotAllowed)
		fmt.Fprint(rsp, "Method Not Allowed")
		return
	}

	c, err := websocket.Accept(rsp, req, nil)
	if err != nil {
		log.Printf("error while accepting socket: %v", err)
		return
	}
	defer c.CloseNow()

	ctx := context.Background() // Library says better not use the request ctx.
	handler(ctx, c)
}

func (s *Signaler) master(ctx context.Context, c *websocket.Conn) {
	var m protocol.ControlRoom
	if err := wsjson.Read(ctx, c, &m); err != nil {
		log.Printf("Error reading first message: %v", err)
		c.Close(websocket.StatusUnsupportedData, "unknown data format")
		return
	}

	welcome := protocol.WelcomeMaster{
		Config: s.config,
		Secret: m.Secret,
		Room:   m.Room,
	}

	// Validation
	if l := len(welcome.Room); l < 4 {
		id, err := genID()
		if err != nil {
			log.Printf("cannot generate a room ID: %v", err)
			jError(ctx, c, "cannot generate a room ID")
			c.Close(websocket.StatusInternalError, "internal error")
			return
		}
		welcome.Room = id
	}
	if len(m.Secret) == 0 {
		secret, err := genAuth()
		if err != nil {
			log.Printf("cannot generate a room secret: %v", err)
			jError(ctx, c, "cannot generate a room secret")
			c.Close(websocket.StatusInternalError, "internal error")
			return
		}
		welcome.Secret = secret
	}

	// Enter the room
	room, err := s.place.ControlRoom(welcome.Room, welcome.Secret, c)
	if err != nil {
		jError(ctx, c, err.Error())
		c.Close(websocket.StatusUnsupportedData, "Unauthorized")
		return
	}
	defer room.Leave()

	// TODO here there is a race condition: the master may receive a player connection before
	// receiving the configuration.
	if err := wsjson.Write(ctx, c, welcome); err != nil {
		log.Printf("cannot send config to master: %v", err)
		c.CloseNow()
	}

	for {
		var m protocol.Negotiation
		if err := wsjson.Read(ctx, c, &m); err != nil {
			// This is a connection dropped or an invalid message.
			// There is no reason to keep the connection open.
			log.Printf("cannot read negotiation message: %v", err)
			return
		}
		if err := room.ToPlayer(ctx, m.PlayerID, m); err != nil {
			jError(ctx, c, err.Error())
			continue
		}
	}
}

func (s *Signaler) player(ctx context.Context, c *websocket.Conn) {
	var m protocol.JoinRoom
	if err := wsjson.Read(ctx, c, &m); err != nil {
		log.Printf("Error reading first message: %v", err)
		c.Close(websocket.StatusUnsupportedData, "unknown data format")
		return
	}

	room, err := s.place.PlayInRoom(m.Room, c)
	if err != nil {
		jError(ctx, c, err.Error())
		c.Close(websocket.StatusUnsupportedData, "Not Found")
		return
	}

	defer room.Leave()

	if err := wsjson.Write(ctx, c, protocol.WelcomePlayer{Config: s.config}); err != nil {
		log.Printf("cannot send config to player: %v", err)
		c.CloseNow()
	}

	if err := room.AskJoin(ctx); err != nil {
		jError(ctx, c, err.Error())
		return
	}

	for {
		var m protocol.Negotiation
		if err := wsjson.Read(ctx, c, &m); err != nil {
			// This is a connection dropped or an invalid message.
			// There is no reason to keep the connection open.
			log.Printf("cannot read negotiation message: %v", err)
			return
		}

		if err := room.ToMaster(ctx, m); err != nil {
			jError(ctx, c, err.Error())
			continue
		}
	}
}

func jError(ctx context.Context, c *websocket.Conn, msg string) {
	wsjson.Write(ctx, c, protocol.Error{Error: msg})
}

var idAlphabet = ([]rune)("23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ")

// randRead is crypto/rand.Read as a variable, so the tests can simulate
// its failure.
var randRead = crand.Read

func genID() (string, error) {
	// The time based prefix alone would generate the same ID for all the
	// rooms created within the same second: finish with some randomness
	// to avoid collisions.
	suffix, err := randomRunes(3)
	if err != nil {
		return "", err
	}
	generatedIDs.Add(1)

	var mod = int64(len(idAlphabet))
	var ret []rune
	for i := time.Now().Unix(); i > 0; i = i / mod {
		r := idAlphabet[i%mod]
		ret = append(ret, r)
	}
	ret = append(ret, suffix...)
	return string(ret), nil
}

// randomRunes returns n random runes from idAlphabet.
//
// The room ID is not a secret (the secret is generated by genAuth), so the
// slight modulo bias of mapping a random byte onto the alphabet is fine.
func randomRunes(n int) ([]rune, error) {
	b := make([]byte, n)
	if _, err := randRead(b); err != nil {
		return nil, fmt.Errorf("cannot read random bytes: %w", err)
	}
	ret := make([]rune, 0, n)
	for _, x := range b {
		ret = append(ret, idAlphabet[int(x)%len(idAlphabet)])
	}
	return ret, nil
}

// genAuth returns the random secret which protects the control of a room.
func genAuth() (string, error) {
	b := make([]byte, 25)
	if _, err := randRead(b); err != nil {
		return "", fmt.Errorf("cannot read random bytes: %w", err)
	}
	return base64.RawStdEncoding.EncodeToString(b), nil
}
