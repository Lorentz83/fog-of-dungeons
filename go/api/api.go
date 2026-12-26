// Package API implements the server side API.
//
// It defines the basic messages exchanged between master and players to negotiate a webRCT connection.
// See the package protocol for details of each message.
package api

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"log"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"time"

	crand "crypto/rand"
	mrand "math/rand/v2"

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
		welcome.Room = genID()
	}
	if len(m.Secret) == 0 {
		welcome.Secret = genAuth()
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

	seat, err := s.place.PlayInRoom(m.Room, m.PlayerID, c)
	if err != nil {
		jError(ctx, c, err.Error())
		c.Close(websocket.StatusUnsupportedData, "Not Found")
		return
	}

	defer seat.Leave()

	if err := wsjson.Write(ctx, c, protocol.WelcomePlayer{Config: s.config, PlayerID: seat.PlayerID()}); err != nil {
		log.Printf("cannot send config to player: %v", err)
		c.CloseNow()
		return
	}

	if err := seat.AskJoin(ctx); err != nil {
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

		if err := seat.ToMaster(ctx, m); err != nil {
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

// fallbackSeq makes consecutive fallbackRead calls use different seeds,
// even when they happen within the same clock tick.
var fallbackSeq atomic.Uint64

func genID() string {
	// The time based prefix alone would generate the same ID for all the
	// rooms created within the same second: finish with some randomness
	// to avoid collisions.
	suffix := randomRunes(3)
	generatedIDs.Add(1)

	var mod = int64(len(idAlphabet))
	var ret []rune
	for i := time.Now().Unix(); i > 0; i = i / mod {
		r := idAlphabet[i%mod]
		ret = append(ret, r)
	}
	ret = append(ret, suffix...)
	return string(ret)
}

// randomRunes returns n random runes from idAlphabet.
//
// The room ID is not a secret (the secret is generated by genAuth), so the
// slight modulo bias of mapping a random byte onto the alphabet is fine.
func randomRunes(n int) []rune {
	b := make([]byte, n)
	readRandom(b)
	ret := make([]rune, 0, n)
	for _, x := range b {
		ret = append(ret, idAlphabet[int(x)%len(idAlphabet)])
	}
	return ret
}

// genAuth returns the random secret which protects the control of a room.
func genAuth() string {
	b := make([]byte, 25)
	readRandom(b)
	return base64.RawStdEncoding.EncodeToString(b)
}

// readRandom fills b with random bytes.
//
// It uses the cryptographic source of the OS and, when that is
// unavailable, it logs the failure and fills b with weaker pseudo random
// bytes instead: the protection of the rooms degrades, but the game keeps
// working.
func readRandom(b []byte) {
	if _, err := randRead(b); err != nil {
		log.Printf("crypto/rand is unavailable (%v): falling back to a weaker math/rand source", err)
		fallbackRead(b)
	}
}

// fallbackRead fills b with best effort pseudo random bytes.
//
// Each call builds its own ChaCha8 generator, seeded with the runtime
// random source, the clock, the process id and a sequence number, so two
// rooms never share the same fallback secret. A dedicated generator,
// rather than the global math/rand one, keeps the output unpredictable
// even when GODEBUG=randautoseed=0 makes the global source deterministic.
func fallbackRead(b []byte) {
	var seed [32]byte
	binary.LittleEndian.PutUint64(seed[0:8], uint64(time.Now().UnixNano()))
	binary.LittleEndian.PutUint64(seed[8:16], (uint64(os.Getpid())<<32)^fallbackSeq.Add(1))
	binary.LittleEndian.PutUint64(seed[16:24], mrand.Uint64())
	binary.LittleEndian.PutUint64(seed[24:32], mrand.Uint64())
	r := mrand.NewChaCha8(seed)
	r.Read(b) // never fails and always fills b
}
