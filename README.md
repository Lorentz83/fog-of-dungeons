# Fog of Dungeons

Fog of Doungeons is a web service that implements a
<a href="https://en.wikipedia.org/wiki/Fog_of_war">fog of war</a>
for tabletop role-playing game like Dungeons & Dragons.

The game master can share a map which is initially covered by a thick
layer of fog and, while the game unroll, slowly clear the explored portions of the map.

## Install

This is a client server project, the server can be hosted anywhere (it
has been tested on Linux and MacOS, but it should work on Windows too).
Master and players just need a browser to connet and use it.

The software is written in Typescript and GO. First you need to compile
the typescript files in `./ts`, it generates the javascript files
which will embedded later in the go code in `./go`.

Assuming that you have installed `tsc` globally and that you have the
go toolchain installed, you can simply run `./local-build.sh`.

Alternatively, you can run `./build-docker.sh` which will create a
local image, and execute it with
`docker run -p 8080:8080 lorentz83/fog-of-dungeons:latest`.

Once the server is running, just point your browser to
http://localhost:8080.
Please note that if you want to share the map with the players you
shuld use your IP address instead of localhost, and likely have the
players connected to the same network.

### Configuration

By default the server serves the site on the root of the URL. To serve it
under a different path (e.g. behind a reverse proxy) use `--base_path`,
for example `--base_path=/beta` serves the site on `http://localhost:8080/beta/`.

Players connect to the master directly using WebRTC. By default no ICE
server is configured, so master and players can connect only if they are on
the same network. To let them connect across different networks, pass the
ICE servers to use with `--webrtc_config`. For example, to use the public
STUN server provided by Google:

```
--webrtc_config='{"iceServers": [{"urls": "stun:stun.l.google.com:19302"}]}'
```

You can use any other STUN or TURN server, a TURN server is needed when a
direct connection between the peers cannot be established (some strict
firewalls or NATs).

### Using podman or docker

You run the latest public image with

```
podman run -p 8080:8080 ghcr.io/lorentz83/fog-of-dungeons:latest
```

## Tests

The unit tests (Jest, jsdom) need Node.js only:

```
npm install
npm run test:unit
```

The end to end UI tests use Selenium and Jest, and need Node.js and a local
Chrome. They run against the server listening on the default port 8080, so
an already running instance (e.g. a dev server) can be used. Otherwise
start a dev server (Docker or Podman required), then run the tests from
another terminal:

```
./docker-dev-server.sh
npm install
npm run test:e2e
```

`npm test` runs both. Set `BASE_URL` to test a different server and
`HEADFUL=1` to see the browser.

## Known issues

This project is the result of some fun cowboy codeing done during a vacation.
It still needs be buttle tested, but I'm already aware of a few
limitations:

- It only works with modern browsers.
  - Last versin of Firefox, Chrome (and derivates) work both on mobile
    and pc.
  - Safari doesn't apply blur borders when removing fog (master only).
  - Many embedded Android browsers don't work and may not report errors
    correctly.
- Sometime the image is not loaded on the player side (a browser
  refresh usually fixes it).

## TODO

Not in any specific order:

- Document command line flags.
- Wire extra command line flags in Docker image.
- Add more tests.
- Room IDs are short and derived from the creation time, and joining as a
  player requires no secret: anyone who guesses or brute-forces a room ID can
  view the map. This is acceptable by design on a trusted network, but before
  hosting a public instance room IDs should be longer and fully random, or
  players should be required to know a join token.
- Document the protocol between client and server.
- Improve UX.
  - When the player enters in fullscreen, the map should rotate to match
    the display orientation.
  - Despite the master can work on mobile too, touch actions remove
    the fog, pinch actions move and zoom the map. This is not easy to
    discover or use.
- Add privacy policy page and links to github project.
- Add the license header in the files.
- Consider if hosting a public instance.
  - Check resource requirements.
  - Get some better ideas of scalability.
  - Consider how to protect from abuses.

## License

Fog of Dungeons is licensed under the GNU General Public License
version 3, see [LICENSE](LICENSE) for the full text. The licenses of
the third-party libraries statically linked in the binary are collected
in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

The source code is available at
<https://github.com/Lorentz83/fog-of-dungeons>. The container images
published on ghcr.io are built from that repository: the images tagged
`git-<sha>` are built exactly from the commit `<sha>`.

