# Buzzer Game Online

A free blind-timer party game. A green timer counts up, the digits vanish, and you stop it by feel.
Play solo, pass-the-phone (2 to 6), or online with up to 8 friends through a room code or share link.
Installable PWA, works offline for solo and pass-the-phone, no backend, no accounts, no ads.

Rename the game in one place: `APP_NAME` in `src/config.ts`.

## Modes

| Mode | Solo | Pass-the-phone | Online room | Teams |
| --- | --- | --- | --- | --- |
| Party Mode | yes | up to 6 | up to 8, a playlist of modes | no |
| Tic Tac Toe | no | 2 | 2 players, the rest watch, or teams | yes |
| Closest to X | yes | up to 6 | 2 to 8, all at once | yes |
| Survival | yes | up to 6 | 2 to 8 race on the same targets | no |
| Guess the Time | yes | up to 6 | 2 to 8, all at once | no |
| Match the Time | no | 2 to 6 | 2 to 8, roles rotate | no |
| Build the Time | yes | up to 6 | 2 to 8, all at once | yes (tag teams) |
| Steady Beat | yes | up to 6 | 2 to 8, all at once | no |
| Time Ladder | yes | up to 6 | up to 8, all climb at once | yes |
| Fastest Click | yes | up to 6 | up to 8, one GO for everyone | no |
| Speed Up | yes | up to 6 | up to 8 | no |
| Hot Seat | no | 2 to 6 | 2 to 8, the seat rotates | no |

## Develop

```bash
npm install
npm run dev      # http://localhost:5173/blind-buzzer/
npm test         # vitest: scoring, every mode, online room with a fake transport
npm run build    # typecheck + production build into dist/
npm run icons    # re-render PNG icons from public/icon.svg (needs Playwright)
```

To try online play on one machine without any network, run this in the browser console in each tab, then reload:
`localStorage.setItem('gutclock:transport', '"local"')`. Rooms then go over `BroadcastChannel` between tabs.

## Architecture

- `src/core/score.ts`: pure `scoreAttempt(target, elapsed)`. Time is `performance.now()` taken in the `pointerdown` handler; the draw loop never measures.
- `src/modes/*`: one file per mode, all implementing `Mode` (`init`, `tasks`, `submit`, `next`, `summary`). The same engine runs solo, pass-the-phone and online.
- `src/net/transport.ts`: the transport seam (`createRoom`, `joinRoom`, `send`, `onMessage`, `onPeerJoin`, `onPeerLeave`). `trysteroTransport.ts` (nostr signalling, public STUN only, lazy loaded), `fakeTransport.ts` (tests), `broadcastTransport.ts` (same-device dev).
- `src/net/room.ts`: host-owned versioned lobby snapshot, intent messages, heartbeat, host handover in the lobby, task timeouts. `src/net/protocol.ts` validates and clamps every peer message.
- `src/sfx.ts`: every sound synthesised with Web Audio.
- `src/styles.css`: one stylesheet with dark, light and high-contrast themes. The Archivo font is bundled in `public/fonts` (SIL Open Font License).

## Fairness note

Each phone times itself and only results travel, so lag never changes a score. The host is trusted, and a determined player can cheat from dev tools (for example, the host's own device knows every target). That is fine for friends.

## Deploy to GitHub Pages

The workflow in `.github/workflows/deploy.yml` tests, builds and deploys on every push to `main`.
One manual step: in the repo go to **Settings → Pages → Source** and choose **GitHub Actions**.
The site is then at `https://<user>.github.io/<repo>/`.
