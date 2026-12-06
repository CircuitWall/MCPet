# MCPet

MCPet is a thin desktop pet for MCP hosts. It renders a
sprite-sheet pet in a transparent Electron window and exposes its actions over
MCP, so an agent host can drive it without an LLM turn in the pet itself.

## What it does

- Transparent, frameless, always-on-top pet window.
- Sprite animation using the Codex/OpenPet atlas format:
  8 columns, 192x208 cells, 9 rows (V1) or 11 rows (V2), plus optional
  `frame` grids and named `animations` action sets from `pet.json`.
- V2 pets follow the mouse cursor with their look-direction cells while it
  moves, then settle back to idle.
- Away detection: after a configurable period without mouse or keyboard input
  the user is marked away; any input makes the idle pet wave and show a
  configurable welcome-back message.
- Mouse reactions: resting on the pet plays a configurable action, and a
  nearby cursor makes the pet creep over and then run home.
- Single-instance guard enforced across user-data profiles.
- Speech bubbles.
- Click the pet to chat with an agent in an input box above the pet; replies
  appear in the same box, which grows with the conversation up to a readable
  width and height before the transcript scrolls.
- Outbound webhook events for user input and presence, with configurable
  destination, headers, event types, and JSON payload templates.
- Drag to move the window; the pet runs in the drag direction and idles when
  movement stops.
- MCP-driven smooth movement to a screen coordinate at a chosen speed.
- Click-through transparent window padding; only the pet sprite and a visible
  bubble or chat box capture the mouse.
- Local loopback control API on `127.0.0.1` with a per-launch bearer token.
- Stdio MCP bridge (`mcp/server.mjs`) exposing:
  - `pet_status`
  - `pet_actions`
  - `pet_act`
  - `pet_look`
  - `pet_move`
  - `pet_scale`
  - `pet_say`
  - `pet_stop`
  - `pet_event`
  - `pet_script`

The pet has no assistant, provider profiles, plugin platform, or marketplace.
The host's agents are the brain; this app is the body. Every host-specific
value — server URL, webhook destination, reply headers, event types, roles,
callback field names, and templates — lives in configuration.

See [docs/architecture.md](docs/architecture.md) for the module map, the four
integration surfaces, invariants, and current structural limits.

## Run

```bash
npm install
npm run dev
```

`npm run build` produces the Electron bundles in `out/`. `npm run deploy` (or
`make deploy`) typechecks, rebuilds `out/`, stops the running pet, installs a
self-contained copy under `%LOCALAPPDATA%\Programs\MCPet`, refreshes the
`MCPet` Start Menu shortcut (its icon is drawn from the active pet), and
restarts the pet from that install. The install carries the Electron runtime,
the built app, the stdio MCP bridge, the project config, and the bridge's
production dependencies, so it does not read from the repository; rerun deploy
after changing `mcpet.config.json`, pets, or source. `make launch` builds and
runs the repository copy in the foreground when you want to test without
installing. Run from WSL, deploy detects the environment and hands the
build/install to the Windows Node/npm toolchain, because `node_modules`
contains Windows-only TypeScript and Electron binaries. A full electron-builder
installer is not set up.

To uninstall the deployed app, quit the pet, remove
`%LOCALAPPDATA%\Programs\MCPet`, and delete the `MCPet` Start Menu shortcut.

### Make targets

With GNU Make installed, the same tasks are available as `make` targets:

| Target | Runs |
| --- | --- |
| `make install` | `npm install` |
| `make dev` | `npm run dev` (hot reload) |
| `make build` | `npm run build` |
| `make start` | `npm run start` (preview built app) |
| `make launch` | build, then launch the app in the foreground |
| `make deploy` | `npm run deploy`; typecheck, rebuild, install under `%LOCALAPPDATA%\Programs\MCPet`, refresh the MCPet Start Menu shortcut, and restart from the install |
| `make test-unit` | `npm run test:unit`; run the Vitest unit suite (settings, webhook templates/coalescing, chat transport, callback API, Markdown) |
| `make test-integration` | `npm run test:integration`; Windows only: launch isolated pets and test hover, creep, user status, and idle activities |
| `make test` | `npm test`; unit tests plus the reconnect check; any OS, no running app needed |
| `make test-all` | `make test`, then the Windows-only integration suite |
| `make doctor` | `npm run doctor`; check the runtime file, control API, and MCP bridge, and print the host config |
| `make typecheck` | `npm run typecheck` |
| `make check` | alias for `typecheck` |
| `make mcp` | run the stdio MCP bridge in the foreground |
| `make smoke` | `npm run smoke:mcp`; requires the app to be running |
| `make smoke-reconnect` | `npm run smoke:reconnect`; fake-pet reconnect regression, no app required |
| `make clean` | remove `out/`, `dist/`, and `release/` |
| `make distclean` | `clean` plus remove `node_modules/` |
| `make rebuild` | `clean` then `build` |

`make` or `make help` lists them. GNU Make is not bundled with Windows; install
it with winget, chocolatey, or scoop, or run the targets from an environment
that provides it.

- **Click the pet** → waves and toggles the chat box above the pet. It sizes
  itself to the conversation up to a readable limit in both width and height,
  then scrolls. Type a message and press Enter to talk to the agent; the reply
  appears in the same box. Escape closes it (and the pet window shrinks back).
- **Click a speech bubble** → opens the URL attached by `pet_say`, if any.
- **Drag** → moves the window; the pet runs left/right in the drag direction,
  animating faster with faster movement, then idles when you stop. Dragging is
  clamped so the pet cannot be dragged completely off the desktop.
- **Self-healing window** → if Windows drops the pet's always-on-top state,
  minimizes it (Show Desktop / Win+D), a monitor change leaves it off screen,
  or the renderer crashes, the pet repairs itself within a couple of seconds
  instead of staying hidden behind other windows.
- **Right-click → Pet** → switch between installed pet packs.
- **Right-click → Copy MCP config** → choose a ready-to-paste host format:
  `mcpServers` JSON with absolute paths to Node and `mcp/server.mjs` (so it
  works in hosts launched without your shell's PATH), the bare server entry, a
  server object with `id`/`name`/`transport`, or a `claude mcp add` command.
- **Right-click → Hide pet** → the pet moves into the tray: the window hides
  and a mini icon of the active pet appears. Showing it removes the tray
  icon, so the pet lives in one place. Presence tracking and agent control
  keep running while it is hidden.
- **Tray icon** → the active pet's idle frame, scaled down. Left-click shows
  the pet on Windows/Linux; its menu has Show pet and Quit. On macOS,
  clicking the menu-bar icon opens that menu.
- **Right-click → Quit** → close the pet.

## Project config

`mcpet.config.json` at the repo root stores defaults shared by the app and
the MCP bridge:

```json
{
  "defaultPet": "placeholder",
  "scale": 1.5,
  "userStatus": {
    "awayTimeoutMs": 300000,
    "welcomeBackMessage": "welcome back!"
  },
  "petActions": {
    "hover": { "action": "jumping", "delayMs": 1500, "message": "boing!" },
    "approach": { "radiusPx": 240, "distancePx": 60, "cooldownMs": 60000 },
    "idleActivities": [
      { "action": "dance", "minDelayMs": 600000, "maxDelayMs": 1200000, "when": "present" },
      { "action": "bounce", "minDelayMs": 300000, "maxDelayMs": 600000, "when": "present" }
    ],
    "sleepSchedule": {
      "enabled": true,
      "start": "22:00",
      "end": "08:00",
      "resleepAfterMs": 60000
    }
  },
  "duringAction": {
    "hover": "suppress",
    "approach": "cancel",
    "welcomeBack": "defer",
    "idleActivities": "pause"
  },
  "server": {
    "url": "http://127.0.0.1:4312",
    "eventsPath": "/api/v1/events",
    "threadsPath": "/api/v1/threads"
  },
  "webhook": {
    "enabled": false,
    "url": "",
    "requestTimeoutMs": 5000,
    "replyHeaders": {
      "url": "X-Reply-Url",
      "token": "X-Reply-Token",
      "device": "X-Device-Name"
    },
    "events": {
      "userInput": {
        "enabled": true,
        "minIntervalMs": 30000,
        "template": {
          "type": "mcpet.user_input",
          "role": "system",
          "id": "{{id}}",
          "data": {
            "at": "{{at}}",
            "state": "{{state}}",
            "idle_for_ms": "{{idleForMs}}"
          }
        }
      },
      "userPresence": {
        "enabled": true,
        "minIntervalMs": 1000,
        "template": {
          "type": "mcpet.user_presence",
          "role": "system",
          "id": "{{id}}",
          "data": {
            "state": "{{state}}",
            "previous": "{{previousState}}",
            "present": "{{present}}",
            "idle_for_ms": "{{idleForMs}}",
            "away_for_ms": "{{awayForMs}}",
            "at": "{{at}}"
          }
        }
      }
    }
  },
  "chat": {
    "enabled": true,
    "eventType": "mcpet.chat",
    "role": "device",
    "deviceName": "MCPet",
    "replyTimeoutMs": 180000,
    "callback": {
      "typeField": "type",
      "replyType": "reply",
      "typingType": "typing",
      "textField": "text",
      "remoteField": "remote_id",
      "deliveryIdField": "delivery_id"
    }
  },
  "agentEvents": {
    "enabled": false,
    "agentId": "",
    "threadId": "",
    "types": ["task_completed", "health_alert"]
  },
  "mcp": {
    "serverName": "mcpet",
    "requestTimeoutMs": 5000
  }
}
```

Behavior settings are grouped into `userStatus` (presence), `petActions`
(reactions the pet can perform), and `duringAction` (what those reactions do
while another action is playing). The older flat keys — `awayTimeoutMs`,
`welcomeBackMessage`, `hoverAction`, `hoverDelayMs`, `hoverMessage`,
`approachRadiusPx`, `approachDistancePx`, and `idleActivities` — are still
accepted. Grouped values win when both forms are present.

Host integration:

- `server.url` — base URL of the host API (default
  `http://127.0.0.1:4312`).
- `server.eventsPath` — SSE path for host events, relative to `server.url`
  (default `/api/v1/events`).
- `server.threadsPath` — thread API path, relative to `server.url` (default
  `/api/v1/threads`).
- `webhook.enabled` — turn the outbound activity webhook on.
- `webhook.url` — full receiver URL. The on-pet chat box posts to this URL
  too; it must be loopback because the receiver calls back to the pet's
  loopback control API.
- `webhook.requestTimeoutMs` — per-request timeout for webhook POSTs
  (500-60000, default 5000).
- `webhook.replyHeaders.url` / `.token` / `.device` — header names the
  receiver uses to learn the reply URL, bearer token, and device label.
- `webhook.events.userInput` / `.userPresence` — telemetry events; each has
  `enabled`, `minIntervalMs` (1000-3600000), and a JSON `template` body.
  See [Forward user activity](#forward-user-activity).
- `chat.enabled` — turn the on-pet chat box transport on.
- `chat.eventType` — routing event type posted for a chat turn (default
  `mcpet.chat`).
- `chat.role` — role the receiver should attribute the turn to (default
  `device`).
- `chat.deviceName` — device label sent with each delivery.
- `chat.replyTimeoutMs` — how long to wait for the reply callback
  (1000-3600000, default 180000).
- `chat.callback.typeField` / `.replyType` / `.typingType` / `.textField` /
  `.remoteField` / `.deliveryIdField` — field names and values in the
  receiver's callback body, so any receiver's wire shape can be mapped.
  See [Chat with an agent](#chat-with-an-agent).
- `agentEvents.enabled` — forward host events to an agent.
- `agentEvents.agentId` / `.threadId` — target agent and optional thread.
- `agentEvents.types` — host event types to forward (`task_completed`,
  `health_alert`, `bridge_message_received`).
- `mcp.serverName` — name the stdio bridge registers with the host; also the
  key used in the copied `mcpServers` entry.
- `mcp.requestTimeoutMs` — timeout for bridge calls to the control API
  (100-60000 ms).

Both processes read the file at startup, so restart the app or the host's MCP
client after editing it. If you already have a user-data `config.json`, its
values win over the project defaults; delete that file or edit its grouped
settings to change the behavior.

## Connect to an MCP host

MCPet works with any agent host that can launch a stdio MCP server. The pet
app must be running; the host starts the bridge (`mcp/server.mjs`) itself.

1. Start the pet (`npm run dev` or a built app).
2. Run `npm run doctor` (or `make doctor`). It checks the runtime file, the
   control API, and the bridge, then prints a config entry with absolute paths.
   The pet's **Copy MCP config** submenu copies any of the formats in the
   table below.
3. Register the server in your host, using whichever form it accepts:

| Host style | What to provide |
| --- | --- |
| JSON file with `mcpServers` (Claude Desktop, Cursor, Windsurf, and others) | The full snippet below |
| Claude Code | `claude mcp add mcpet -- node /absolute/path/to/mcp/server.mjs` |
| Panel that takes one server object | Only the inner `{"command": ..., "args": [...]}` |
| Panel with separate fields | Transport `stdio`, command `node`, args = the absolute path to `mcp/server.mjs` |
| Host that wants an `id`/`name`/`transport` object | `{"id": "mcpet", "name": "mcpet", "transport": "stdio", "command": "node", "args": ["/absolute/path/to/mcp/server.mjs"]}` |

```json
{
  "mcpServers": {
    "mcpet": {
      "command": "node",
      "args": ["/absolute/path/to/mcpet/mcp/server.mjs"]
    }
  }
}
```

Use the absolute path to this repository's `mcp/server.mjs`. If the host is
launched from a GUI and cannot find `node`, put the absolute path to Node in
`command` instead (`which node`, or `where node` on Windows); `npm run doctor`
prints it for you. The key (`mcpet`) comes from `mcp.serverName` in
`mcpet.config.json`.

The bridge reads the app's runtime file automatically:

- Windows: `%APPDATA%\mcpet\runtime.json`
- macOS: `~/Library/Application Support/mcpet/runtime.json`
- Linux: `~/.config/mcpet/runtime.json`

It contains the chosen loopback port and a per-launch bearer token. Override
the lookup with `MCPET_RUNTIME` (path to a runtime file), or with `MCPET_URL`
and `MCPET_TOKEN`. The app rewrites this file every 5 seconds while running,
and the bridge re-reads it per call, so a pet restart recovers without
restarting the host. `npm run smoke:reconnect` exercises that path against
fake pets.

4. Enable the `pet_*` tools on the agent.
5. Test:

```text
Call pet_status, then pet_act with action_id "waving", then pet_say with
"Hello from the pet."
```

If something fails, `npm run doctor` names the failing step.

## Chat with an agent

Clicking the pet opens a small input box above it. Type a message and press
Enter; Escape closes it. The pet does **not** write into host threads. It
posts one chat event (default type `mcpet.chat`, role `device`) to
`webhook.url`, attaching a per-delivery reply callback:

- The receiver's route for the chat event type decides the agent. For a
  webhook bridge, a route with remote id `mcpet*`/`mcpet.chat` and
  **respond to: Device / companion chat** delivers the reply; `silent_mode`
  still suppresses it.
- The receiver renders the turn in that agent's thread with its normal bridge
  card and channel-scoped history. The pet's message is device-originated, not
  foreground chat input.
- The pet's control API (`POST /api/chat/callback`) receives the reply,
  authenticated by the per-launch token sent in the configured reply-token
  header. The field names and the reply/typing values are configured in
  `chat.callback`; replies are final-text only (no deltas) unless the receiver
  streams them.
- Agent replies render as GitHub-flavored Markdown: emphasis, lists, fenced
  code, tables, blockquotes, and links. Raw HTML and images are stripped
  before insertion (DOMPurify); links open through the same validated URL
  bridge as bubbles.
- `webhook.url` must point at the receiver and be loopback (the callback is
  loopback). `chat.enabled` turns the box's transport on; `webhook.enabled`
  only controls the telemetry events. If no route matches the chat event
  type, the box shows an error instead of hanging.
- An agent-driven action — `pet_act`, `pet_say`, `pet_look`, `pet_move`
  travel, `pet_stop`, a script step, or a notification — dismisses the chat
  box unless the input is focused (the user is typing). A closed box keeps
  the draft for the next open.

## Forward user activity

The pet can POST user input and presence transitions to any HTTP receiver,
using the JSON body you configure. Two events are available:

- `userInput` — the first mouse or keyboard input after the user returns
  from away (no input for `userStatus.awayTimeoutMs`). The event reports the
  idle span that just ended in `idleForMs`. Ordinary activity, and quiet
  stretches shorter than the away timeout, never notify the host.
  `minIntervalMs` (default 30 s) still caps accidental repeats. The return
  also posts the `userPresence` event, so a receiver that routes both sees
  two deliveries for one return.
- `userPresence` — the user became present or away. Away is decided by
  `userStatus.awayTimeoutMs`, the same threshold the pet uses for its own
  reactions.

Both are off until `webhook.enabled` is true and `url` points at a receiver.
Configure it in `mcpet.config.json` (or the user `config.json`):

```json
"webhook": {
  "enabled": true,
  "url": "http://127.0.0.1:4312/api/v1/bridges/<bridge-id>/webhook",
  "replyHeaders": {
    "url": "X-Reply-Url",
    "token": "X-Reply-Token",
    "device": "X-Device-Name"
  }
}
```

The checked-in config contains the full default templates for both events;
omitting `events` keeps them. The reply headers are only needed by the chat
box; telemetry deliveries carry no reply target. If your receiver uses
different header names, set them here.

### Payload templates

Each event's `template` is a JSON value rendered with `{{placeholder}}`
substitution and POSTed as the request body. A string that is exactly one
placeholder keeps its JSON type, so `"idle_for_ms": "{{idleForMs}}"` posts a
number; placeholders embedded in text are stringified. Unknown placeholders
are left as-is. Bodies over 64 KiB are skipped.

| Placeholder | Value |
| --- | --- |
| `{{event}}` | `userInput` or `userPresence` |
| `{{at}}` | ISO-8601 UTC timestamp |
| `{{timestamp}}` | epoch milliseconds |
| `{{id}}` | unique delivery id (safe to pass as a delivery id) |
| `{{state}}` | `active`, `idle`, or `away` |
| `{{present}}` | `true` while the user is present |
| `{{away}}` | `true` while the user is away |
| `{{previousState}}` | state before the transition, or `null` |
| `{{idleForMs}}` | milliseconds since the last system-wide input; on `userInput` it is the idle span that just ended |
| `{{awayForMs}}` | away duration; on a return it is the completed span; `null` when present |

Nothing is posted while `webhook.enabled` is false or the URL is not `http(s)`.

## MCP tools

| Tool | Input | Behavior |
| --- | --- | --- |
| `pet_status` | none | App running, active pet, current action with duration/remaining time, running script with step and progress, look angle, `userStatus` (`atComputer`, `active`/`idle`/`away`, idle time), window position, movement target, bubble text |
| `pet_actions` | none | Action IDs (standard rows plus `pet.json` action sets), descriptions, frame durations, `cycle_ms` / `default_duration_ms`, and look-direction support |
| `pet_act` | `{ action_id, duration_ms? }` | Play an animation by ID from `pet_actions`; with `duration_ms` it plays until that time elapses, otherwise one cycle for one-shot actions and until stopped for looping action sets |
| `pet_look` | `{ angle, ttl_ms? }` | Override the gaze on V2 packs; 0° = up, clockwise, snapped to 22.5°. Automatic cursor gaze resumes when the TTL expires or another action runs |
| `pet_move` | `{ x, y, speed? }` | Move the sprite center to `x`, `y` (clamped to the work area). With `speed` (10-5000 px/s) the pet runs smoothly and idles on arrival; without it, jumps instantly |
| `pet_stop` | none | Cancel script and movement, stop the animation, hide the bubble, return to idle |
| `pet_scale` | `{ scale }` | Set the size multiplier (0.5-3); the window resizes to fit |
| `pet_say` | `{ text, ttl_ms?, url? }` | Show a speech bubble (max 280 chars); clicking it opens `url` when supplied |
| `pet_event` | `{ event_type, message?, duration_ms?, message_ttl_ms? }` | Semantic status: `thinking`, `working`, `editing`, `running`, `testing`, `waiting`, `waving`, `success`, `error`, `celebrating` |
| `pet_script` | `{ steps, loop?, name? }` | Run a timed sequence of actions and bubbles; each step has an action (or semantic event), optional message, and duration |

`pet_event` is the intended hook for a host presence bridge: map active runs,
dreaming, and task completion to semantic events without an LLM turn.

### Scripts and action durations

Every action tool accepts an optional `duration_ms` (100-600000). The action's
frames loop until that time elapses, then the pet returns to idle. Without it,
non-looping actions play one natural cycle and hand off to their `fallback`;
looping action sets keep playing until `pet_stop` or another action.
`pet_actions` reports each action's `loop`, `fallback`, `cycle_ms`, and
`default_duration_ms` so callers can pick a sensible value.

`pet_script` plays an ordered sequence without blocking the MCP call:

```json
{
  "name": "greeting",
  "loop": false,
  "steps": [
    { "action_id": "waving", "message": "Hello!", "duration_ms": 1500 },
    { "event_type": "thinking", "message": "Let me check.", "duration_ms": 2000 },
    { "action_id": "jumping", "duration_ms": 900, "message_ttl_ms": 900 }
  ]
}
```

Each step needs exactly one of `action_id` or `event_type` (the semantic event
maps to its action). A step may also include `message`; the bubble appears as
the action starts, so speaking and acting happen together. A step with only a
message is a bubble-only step: it holds idle for the step duration and shows
the bubble. For example:

```json
{ "message": "Just a bubble.", "duration_ms": 1200 }
```

`duration_ms` defaults to the action's animation cycle; `message_ttl_ms`
defaults to the step duration, capped at 60 seconds. Up to 50 steps are
allowed. `loop: true` repeats until stopped. Starting a script cancels the
previous one; `pet_stop`, `pet_act`, `pet_event`, `pet_look`, and `pet_move`
also cancel a running script.

`pet_status` reflects the live state:

```json
{
  "currentAction": "waving",
  "action": {
    "id": "waving",
    "duration_ms": 1500,
    "started_at": "2026-11-30T12:00:00.000Z",
    "ends_at": "2026-11-30T12:00:01.500Z",
    "remaining_ms": 900
  },
  "script": {
    "id": "…",
    "name": "greeting",
    "status": "running",
    "loop": false,
    "step_index": 0,
    "step_count": 3,
    "cycle": 0,
    "current_step": { "action_id": "waving", "message": "Hello!", "duration_ms": 1500 },
    "step_remaining_ms": 900
  }
}
```

`script` is `null` when no script is running.

## User config

Settings live in `config.json` beside `runtime.json`:

```json
{
  "activePetId": "placeholder",
  "scale": 1.5,
  "userStatus": {
    "awayTimeoutMs": 300000,
    "welcomeBackMessage": "welcome back!"
  },
  "petActions": {
    "hover": { "action": "jumping", "delayMs": 1500, "message": "boing!" },
    "approach": { "radiusPx": 240, "distancePx": 60, "cooldownMs": 60000 },
    "idleActivities": [
      { "action": "dance", "minDelayMs": 600000, "maxDelayMs": 1200000, "when": "present" },
      { "action": "bounce", "minDelayMs": 300000, "maxDelayMs": 600000, "when": "present" }
    ],
    "sleepSchedule": {
      "enabled": true,
      "start": "22:00",
      "end": "08:00",
      "resleepAfterMs": 60000
    }
  },
  "duringAction": {
    "hover": "suppress",
    "approach": "cancel",
    "welcomeBack": "defer",
    "idleActivities": "pause"
  },
  "webhook": {
    "enabled": true,
    "url": "http://127.0.0.1:4312/api/v1/bridges/<bridge-id>/webhook",
    "events": { "userInput": { "...": "see project config above" } }
  },
  "chat": { "enabled": true, "eventType": "mcpet.chat" },
  "alwaysOnTop": true
}
```

The app writes this grouped shape. Existing flat behavior keys are still read
and are migrated the next time settings are saved. `webhook` is stored with its full templates; the entry above is
abbreviated.

- `server`: host base URL and endpoint paths; see
  [Project config](#project-config).
- `scale`: pet size multiplier from 0.5 to 3. The window resizes to fit the
  scaled sprite.
- `webhook`: outbound user input and presence events; see
  [Forward user activity](#forward-user-activity). Its `url` is also what the
  on-pet chat box posts to; the receiver's route for the chat event type
  decides the agent. See [Chat with an agent](#chat-with-an-agent).
- `chat`: on-pet chat transport (event type, role, device label, reply
  timeout, callback field mapping).
- `agentEvents`: forward host events to an agent (agent id, thread id, event
  types).
- `pet_say` can attach one URL to a bubble. Clicking that bubble opens the
  URL; `file:`, `javascript:`, `data:`, `vbscript:`, and `about:` URLs are
  rejected before anything opens.

## Sprite format

For a step-by-step walkthrough of creating a pack and extending its action
set, see [docs/custom-pets.md](docs/custom-pets.md).

Installed pets live under `src/renderer/public/pets/<id>/`:

```text
placeholder/   # starter SVG cat, V1
pikachu/       # imported 1536x1872 WebP atlas, V1
claude/        # imported 1536x2288 WebP atlas, V2 with gaze rows
```

Each pack is:

```text
pet.json
spritesheet.webp   # or spritesheet.svg / spritesheet.png
```

`pet.json`:

```json
{
  "id": "placeholder",
  "displayName": "Placeholder",
  "description": "A starter pet.",
  "spritesheetPath": "spritesheet.svg",
  "frame": { "width": 192, "height": 208, "columns": 8, "rows": 9 },
  "animations": {
    "celebrate": {
      "frames": [32, 33, 34, 35, 36, 24, 25, 26, 27],
      "fps": 8,
      "loop": false,
      "fallback": "idle"
    }
  }
}
```

The renderer loads the active pack from its `pet.json` (validated by the main
process) and uses `spritesheetPath` for the image. `spriteVersionNumber: 2`
enables the 8x11 V2 atlas and its 16 look-direction cells; rows 0-8 are shared
with V1. Claude is V2 and follows the cursor automatically while idle. Pikachu
and the placeholder pack are V1 (9 rows), so `pet_look` reports unsupported for
them. Switch packs from the right-click **Pet** menu, or set `activePetId` in
`config.json` and restart.

### Action sets

`animations` is the latest Codex `pet.json` action-set field. It maps names to
frame sequences, so a pack can add actions such as `dance` or `celebrate`, or
override a standard action, without new atlas rows.

- `frames` — frame cells as global, row-major sprite indices (for an 8x9
  atlas, row 4 starts at index 32), or as `{ "x": column, "y": row }` objects
  with zero-based atlas coordinates. At least one frame and no more than the
  grid's frame count.
- `fps` — playback rate for every frame; defaults to `8`, must be `> 0` and
  `<= 60`.
- `loop` — defaults to `true`. A non-looping animation hands off to `fallback`
  when it ends.
- `fallback` — animation name to play next; defaults to `idle`. It must name an
  animation the pet provides.

Standard rows are always available unless overridden by an animation with the
same name. `frame` describes the atlas grid: it defaults to 192x208 8x9 (8x11
for V2) and must cover the spritesheet exactly. A pack whose grid or animation
indices are invalid is skipped, so the app falls back to another installed
pack. `pet_actions` reports the resolved action set over MCP.

Sleep is not a standard atlas row. Packs can declare it by pointing at frames
where the character already has its eyes closed:

```json
"animations": {
  "sleep": {
    "frames": [
      { "x": 1, "y": 6 },
      { "x": 5, "y": 6 }
    ],
    "fps": 1,
    "loop": true,
    "fallback": "idle"
  }
}
```

The Claude pack declares `move_right`, `move_left`, `wave`, `bounce`, `sad`,
`celebrate`, `dance`, and `sleep`. Its `celebrate` set jumps first and then
waves; `dance` loops the same sequence; `sleep` uses the closed-eye waiting
cells at x=1 and x=5, row 6.

The Pikachu atlas does not follow the standard row order, so its pack remaps
the standard actions: the run cycles face left on row 1 and right on row 3,
the arms-up greeting on row 2 is `waving`, the electric poses on row 5 are
`running` (work), the calm sitting row 7 is `waiting`/`review`, and the sad
cells at x=4-5 of row 6 are `failed`. It also declares `dance` (row 8) and
`bounce` (row 4), and `sleep` using the four closed-eye cells at x=0-3, row 6
(the two rightmost cells of that row are crying, not sleeping). A pack without
a `sleep` animation has no sleep action in `pet_actions`.

### Gaze

On a V2 pack, the pet's eyes follow the global mouse cursor while it moves.
The vector from the pet's face to the cursor is quantized to the same 16
22.5-degree directions as `pet_look`; there is a small dead zone over the face
that returns to the idle animation. A glance holds for about 1.2 seconds after
the cursor stops, then the pet returns to idle until the cursor moves again.
Gaze is suspended during actions, drags, and smooth movement, and resumes when
the pet returns to idle. `pet_look` overrides the automatic gaze; the override
lasts until `ttl_ms` elapses or another action runs. The control API reports
the visible angle as `status.lookAngle`.

### User status

System-wide mouse and keyboard activity counts as user activity, using the OS
idle clock. `pet_status` returns it as `userStatus`:

```json
{
  "away": false,
  "atComputer": true,
  "state": "active",
  "idleForMs": 1200,
  "awayForMs": null,
  "awayAfterMs": 300000
}
```

`active` means input within the idle window, `idle` means quiet but still
present, and `away` means no mouse or keyboard input for `awayTimeoutMs`
(default 5 minutes). The idle window is 60 seconds, or half the away timeout
when that is shorter.

When the user moves the mouse or types again, `away` clears. If the pet is
idle and not in a manual look, drag, movement, or script hold, it waves and
shows `welcomeBackMessage` (default "welcome back!") for about 2.5 seconds. If
the pet is busy, `duringAction.welcomeBack` decides whether the greeting waits
(`defer`, the default), is skipped (`suppress`), or interrupts the action
(`interrupt`).

User-status tracking uses only the OS idle timer; it does not read keystrokes,
text content, or the focused app's caret position.

### Mouse reactions

Two configurable reactions run while the pet is idle:

- **Hover** — after the cursor rests on the pet for
  `petActions.hover.delayMs`, the pet plays `petActions.hover.action` and
  optionally shows `petActions.hover.message`. Jumping and bounce actions also
  add a visible hop of up to ~100 px so the reaction is easy to see. Leaving
  and re-entering the pet arms it again. An unknown action falls back to
  `jumping`.
- **Approach** — when the cursor stays within `petActions.approach.radiusPx`
  of the pet (but not on it) for about 0.7 seconds, the pet creeps toward it,
  up to `petActions.approach.distancePx` from home. Like a small animal
  approaching prey, if the cursor moves while it creeps or pauses, the pet is
  startled and flees home at ~1200 px/s. It then waits for the cursor to stay
  still for about 1.2 s before cautiously trying again. If the cursor stays
  still throughout, it pauses ~0.6 s and returns home normally at ~800 px/s.
  Short creeps move at ~120 px/s; longer ones speed up to keep each leg near
  five seconds. At most one approach starts per `petActions.approach.cooldownMs`
  (default 60 seconds; set it to 0 to allow immediate repeats), and a dwell
  swallowed by the cooldown needs a fresh cursor move before it can try again.
  Hover is suppressed while an approach is actively moving, but
  if the cursor lands on the pet, the approach is abandoned and the hover
  reaction takes over.

Set `petActions.hover.action` to `""` or `petActions.hover.delayMs` to `0` to
disable hover; set `petActions.approach.radiusPx` to `0` to disable approach.
Dragging and agent moves cancel an approach. Agent actions cancel it by
default; set `duringAction.approach` to `"continue"` to let an in-flight creep
finish. Clicking still waves; double-click behavior is unchanged. Config is
read at startup, so run `make deploy` (or `npm run deploy`) after editing it.

### During an action

`duringAction` decides how automatic reactions behave when an action is
already playing:

| Key | Values | Default |
| --- | --- | --- |
| `hover` | `suppress`, `queue`, `interrupt` | `suppress` |
| `approach` | `cancel`, `continue` | `cancel` |
| `welcomeBack` | `defer`, `suppress`, `interrupt` | `defer` |
| `idleActivities` | `pause`, `suppress` | `pause` |

- `hover: "queue"` remembers the hover action and plays it once the pet is
  idle again. `hover: "interrupt"` replaces the running action immediately.
- `welcomeBack: "defer"` plays the return wave after the action finishes;
  `"suppress"` drops it and `"interrupt"` waves now.
- `idleActivities: "pause"` leaves a due activity pending until the action
  ends. `"suppress"` skips the missed occurrence and schedules the next delay.

Manual looks, dragging, and agent-driven travel are not interrupted by these
policies; the pet waits for them unless an agent explicitly starts a new
action.

### Scheduled sleep

`petActions.sleepSchedule` puts the pet to sleep during a local-time window.
The checked-in project config enables `22:00`-`08:00` with a 60-second
re-sleep delay:

```json
"sleepSchedule": {
  "enabled": true,
  "start": "22:00",
  "end": "08:00",
  "resleepAfterMs": 60000
}
```

While the window is active, the pet enters its pack's `sleep` action once it
is idle. Dragging it, clicking it, or starting any other action wakes it.
After that interaction it stays awake while you keep using it, then falls
back to sleep once it has been idle for `resleepAfterMs` and is still inside
the window. The scheduler checks every five seconds and supports windows that
cross midnight. Packs without a `sleep` action do not sleep. Set
`enabled` to `false` to turn the schedule off, or set `start` equal to `end`
to disable the window.

### Idle activities

`petActions.idleActivities` lets the pet act on its own while idle:

```json
"petActions": {
  "idleActivities": [
    { "action": "dance", "minDelayMs": 600000, "maxDelayMs": 1200000, "when": "present" },
    { "action": "bounce", "minDelayMs": 300000, "maxDelayMs": 600000, "when": "present", "message": "boing" },
    { "action": "waiting", "minDelayMs": 900000, "maxDelayMs": 1800000, "when": "away" }
  ]
}
```

Each entry picks a random delay in `[minDelayMs, maxDelayMs]`, then plays for
`durationMs` (default: one action cycle). `when` is `present`, `away`, or
`any`. An optional `message` shows a bubble. Activities only fire when the pet
is idle: no script, notification, movement, hover, approach, or running action
is active. A due activity is handled according to
`duringAction.idleActivities` while the pet is busy. The action must exist in
the active pet's action set; unknown actions are skipped.

Idle activities use atlas action sets, not the OpenPets `activities/*.webp`
strip format. Sleeping has no standard atlas row; declare an
`animations.sleep` with x/y frame cells (see above), then use `sleep` as an
activity action or through `pet_act`.

The Pikachu and Claude packs are local test assets. Their character art is
not covered by this repository's license and should not be redistributed
without checking the original rights.

Rows follow the standard layout:

| Row | State |
| ---: | --- |
| 0 | `idle` (6 frames) |
| 1 | `running-right` (8) |
| 2 | `running-left` (8) |
| 3 | `waving` (4) |
| 4 | `jumping` (5) |
| 5 | `failed` (8) |
| 6 | `waiting` (6) |
| 7 | `running` (6) |
| 8 | `review` (6) |
| 9 | look directions 0°–157.5° (V2, 8) |
| 10 | look directions 180°–337.5° (V2, 8) |

## Unit tests

`npm run test:unit` (or `make test-unit`) runs Vitest over `src/**/*.test.ts`
with no Electron process and no OS automation:

- `settings.test.ts` — project/stored config parsing, bounds, grouped-vs-flat
  behavior keys, webhook template cloning, and serialized round-trips.
- `webhook.test.ts` — template rendering (type-preserving placeholders)
  and the coalescing state machine: presence transitions, away suppression,
  idle-to-active input gating, `minIntervalMs` throttling, disabled events,
  invalid URLs.
- `chat.test.ts` — the bridge-only chat transport: device event + reply
  headers, callback completion (including callbacks that beat the HTTP
  response), duplicate/late callbacks, unrouted/HTTP/timeout failures, busy
  guard, and missing configuration.
- `control-api.test.ts` — the token-authenticated `POST /api/chat/callback`
  route against a live loopback server.
- `markdown.test.ts` — GFM rendering and DOMPurify stripping of scripts,
  images, inline styles, and `javascript:` links (jsdom).

`npm test` runs the unit suite and the fake-pet reconnect check. Both are
platform-independent and need no running app. `npm run test:all` adds the
Windows-only integration suite below.

## Integration tests

`npm run test:integration` (or `make test-integration`) builds the app and
launches a separate pet instance with its own user-data directory and lock
file. It drives the Windows cursor and asserts through the live control API:

- MCP `pet_status` reports `userStatus`
- Hovering the pet plays the jump and `petActions.hover.message`
- A cursor in the approach radius moves the pet and returns it home
- Moving the cursor during the creep scares the pet back home
- Landing on the pet during a creep hands over to hover
- A long creep still returns home
- Away detection fires and the return plays the welcome message
- A hover that arrives during an action queues until the action ends
- The sleep action resolves x/y atlas cells and plays
- The scheduled sleep window puts the pet to sleep
- Dragging wakes it, and it re-sleeps after idling
- An idle activity fires and shows its configured bubble

The integration tests are Windows-only and take about a minute. The cursor tests move the
system cursor and restore it afterwards. A production pet can keep running,
but it will see the same cursor movement. The idle-activity and sleep checks
launch separate isolated instances, so they cannot be disturbed by the
interaction tests.

## Security

- Control API binds `127.0.0.1` only.
- Requests require `Authorization: Bearer <runtime token>`.
- Requests with an `Origin` header are rejected (blocks browser/DNS-rebinding
  callers).
- Renderer runs with `contextIsolation`, `sandbox`, and no `nodeIntegration`.
- The MCP bridge only calls the local control API; it does not expose shell,
  filesystem, or model access.
- A second launch exits instead of creating another pet. Electron's per-profile
  lock is backed by a shared `instance.lock` in the app-data directory, so even
  a launch with a different `--user-data-dir` cannot duplicate the pet.
- The chat box sends only the text the user typed to the configured webhook
  default) and streams the reply back. It never reads the content of system
  input.
- The webhook integration posts timing metadata only — state, presence, idle
  and away durations, timestamps — to the configured `http(s)` URL, shaped by
  the configured template. It never posts keystrokes, window titles, or other
  application content.

## Known gaps / roadmap

- Hot reload / rescan when a new pet pack or `pet.json` action set is added
  while the app is running.
- OpenPets `activities/*.webp` strips (the built-in scheduler uses atlas
  action sets instead).
- Per-pack scale/offset and hit actions.
- Pixel-level alpha hit-testing inside the transparent parts of a sprite cell.
- Start-at-login.
- Config UI (currently a JSON file).
- Packaging with electron-builder.
- Host presence bridge (run state, dreaming, task notifications) using
  `pet_event`.
- Tests around the control API and bridge.

## License

TBD. This is a new local project; pick a license before distributing it.
