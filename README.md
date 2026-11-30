# jarela-pet

A thin desktop pet for Jarela. It renders a sprite-sheet pet in a transparent
Electron window and exposes its actions over MCP, so a Jarela agent can drive
it without an LLM turn in the pet itself.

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
- Click hooks: clicking the pet or a bubble can open Jarela.
- Drag to move the window; the pet runs in the drag direction and idles when
  movement stops.
- MCP-driven smooth movement to a screen coordinate at a chosen speed.
- Click-through transparent window padding; only the pet sprite and a visible
  bubble capture the mouse.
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
Jarela is the brain; this app is the body.

## Run

```bash
npm install
npm run dev
```

`npm run build` produces the Electron bundles in `out/`. `npm run deploy` (or
`make deploy`) typechecks, rebuilds `out/`, stops the running pet, and starts
the new build detached. Run from WSL, deploy detects the environment and hands
the build/restart to the Windows Node/npm toolchain, because `node_modules`
contains Windows-only TypeScript and Electron binaries. Packaging
(electron-builder) is not set up yet.

### Make targets

With GNU Make installed, the same tasks are available as `make` targets:

| Target | Runs |
| --- | --- |
| `make install` | `npm install` |
| `make dev` | `npm run dev` (hot reload) |
| `make build` | `npm run build` |
| `make start` | `npm run start` (preview built app) |
| `make deploy` | `npm run deploy`; typecheck, rebuild, stop the running pet, and start the new build |
| `make test-integration` | `npm run test:integration`; launch isolated pets and test hover, creep, user status, and idle activities |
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

- **Click the pet** → waves and opens `http://127.0.0.1:4312` if Jarela is running.
- **Click the speech bubble** → opens Jarela.
- **Drag** → moves the window; the pet runs left/right in the drag direction,
  animating faster with faster movement, then idles when you stop.
- **Right-click → Pet** → switch between installed pet packs.
- **Right-click** → Open Jarela / Quit.

## Project config

`jarela-pet.config.json` at the repo root stores defaults shared by the app and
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
    "approach": { "radiusPx": 240, "distancePx": 60 },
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
  "launchUrl": "http://127.0.0.1:4312",
  "openJarelaOnPetClick": true,
  "openJarelaOnPetDoubleClick": false,
  "mcp": {
    "serverName": "jarela-pet",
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

- `defaultPet` — pet pack ID used when no per-user config exists yet. A
  `config.json` in the user-data directory (see below) takes precedence.
- `scale` — default pet size multiplier (0.5-3). The window grows with the
  sprite. Per-user values still override it.
- `userStatus.awayTimeoutMs` — mouse or keyboard inactivity before the user is
  considered away, in milliseconds (5000-3600000, default 300000). Per-user
  values still override it.
- `userStatus.welcomeBackMessage` — bubble text when the user returns
  (default `"welcome back!"`, max 280 characters). Per-user values still
  override it.
- `petActions.hover.action` — action played when the cursor rests on the pet
  (default `"jumping"`; empty disables it).
- `petActions.hover.delayMs` — hover dwell before the action plays
  (0-60000, default 1500; 0 disables it).
- `petActions.hover.message` — optional bubble shown with the hover action
  (default `"boing!"`; empty disables it).
- `petActions.approach.radiusPx` — cursor distance that *triggers* a creep
  toward the cursor (0-2000, default 240; 0 disables it). This does not control
  how far the pet moves.
- `petActions.approach.distancePx` — how far the pet actually creeps toward
  the cursor (10-2000, default 60). The pet then runs back to where it started.
  Increase this to extend the reach; `radiusPx` alone only widens the trigger
  zone. Long creeps speed up so they finish in roughly five seconds.
- `petActions.idleActivities` — autonomous one-shot actions (max 16). Each
  entry has `action`, `minDelayMs`, `maxDelayMs`, `when` (`present`, `away`,
  or `any`), and optional `durationMs`, `message`, and `messageTtlMs`. Delays
  are 1000-86400000 ms; durations 100-600000 ms.
- `petActions.sleepSchedule.enabled` — turn the automatic bedtime on or off.
  The checked-in project config enables it.
- `petActions.sleepSchedule.start` / `end` — local 24-hour `HH:MM` window;
  it may cross midnight (defaults `22:00`-`08:00`). Equal values disable the
  window.
- `petActions.sleepSchedule.resleepAfterMs` — how long the pet waits after a
  user interaction before sleeping again while still inside the window
  (default 60000). `0` retries on the next scheduler check.
- `duringAction.hover` — `suppress` (drop the hover while busy), `queue` (play
  it after the current action), or `interrupt` (replace the action now).
  Default `suppress`.
- `duringAction.approach` — `cancel` (agent actions stop a creep) or
  `continue`. Default `cancel`.
- `duringAction.welcomeBack` — `defer` (wave after the current action),
  `suppress` (skip this greeting), or `interrupt` (wave now). Default `defer`.
- `duringAction.idleActivities` — `pause` (play a due activity after the
  current action) or `suppress` (skip it and reschedule). Default `pause`.
- `launchUrl` — URL opened by pet and bubble clicks. Supports `http:`,
  `https:`, and custom protocol handlers such as `jarela://open`. `file:`,
  `javascript:`, `data:`, `vbscript:`, and `about:` are rejected.
- `openJarelaOnPetClick`, `openJarelaOnPetDoubleClick` — default click-launch
  behavior. Per-user values in `config.json` still override them.
- `mcp.serverName` — name the stdio bridge registers with Jarela.
- `mcp.requestTimeoutMs` — timeout for bridge calls to the control API
  (100-60000 ms).

Both processes read the file at startup, so restart the app or Jarela's MCP
client after editing it. If you already have a user-data `config.json`, its
values win over the project defaults; delete that file or edit its grouped
settings to change the behavior.

## Connect to Jarela

1. Start the pet (`npm run dev` or a built app).
2. Add a stdio MCP server in Jarela.

**Jarela MCP panel:** set Name to `jarela-pet`, Transport to `stdio`, and put
only this object in **Advanced spec (JSON)**:

```json
{
  "command": "node",
  "args": ["C:\\Users\\andre\\workspace\\jarela-pet\\mcp\\server.mjs"]
}
```

Do **not** paste the wrapper (`name`, `transport`, `enabled`, `spec`) into the
advanced spec field — the panel adds those fields itself.

**Direct API body:** if you call `POST /api/v1/mcp-servers` yourself, send the
full wrapper:

```json
{
  "name": "jarela-pet",
  "transport": "stdio",
  "enabled": true,
  "spec": {
    "command": "node",
    "args": ["C:\\Users\\andre\\workspace\\jarela-pet\\mcp\\server.mjs"]
  }
}
```

Newer Jarela builds also normalize a full wrapper or a standard
`{ "mcpServers": { "name": { "command": ... } } }` config automatically; the
stored MCP row always becomes the inner spec.

The bridge reads the app's runtime file automatically:

- Windows: `%APPDATA%\jarela-pet\runtime.json`
- macOS: `~/Library/Application Support/jarela-pet/runtime.json`
- Linux: `~/.config/jarela-pet/runtime.json`

It contains the chosen loopback port and a per-launch bearer token. You can
override with `JARELA_PET_URL` and `JARELA_PET_TOKEN`. The app rewrites this
file every 5 seconds while running, and the bridge re-reads it per call, so a
pet restart recovers without restarting Jarela. Run
`npm run smoke:reconnect` to exercise that path against fake pets.

3. Enable the `pet_*` tools on the agent.
4. Test:

```text
Call pet_status, then pet_act with action_id "waving", then pet_say with
"Hello from Jarela."
```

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

`pet_event` is the intended hook for a Jarela presence bridge: map active runs,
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

## Click and bubble hooks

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
    "approach": { "radiusPx": 240, "distancePx": 60 },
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
  "launchUrl": "http://127.0.0.1:4312",
  "openJarelaOnPetClick": true,
  "openJarelaOnPetDoubleClick": false,
  "openJarelaOnBubbleClick": true,
  "alwaysOnTop": true
}
```

The app writes this grouped shape. Existing flat behavior keys are still read
and are migrated the next time settings are saved.

- `scale`: pet size multiplier from 0.5 to 3. The window resizes to fit the
  scaled sprite.
- `launchUrl`: URL opened by the click actions. Any absolute URL is accepted,
  including custom protocol handlers such as `jarela://open`; `file:`,
  `javascript:`, `data:`, `vbscript:`, and `about:` are rejected.
- `openJarelaOnPetClick`: clicking the pet waves and opens `launchUrl`.
- `openJarelaOnPetDoubleClick`: double-clicking the pet opens `launchUrl`.
  Enabling it delays single-click launches by ~300 ms so the two gestures can be
  told apart; the default `false` keeps single-click launches immediate.
- `openJarelaOnBubbleClick`: clicking a speech bubble with no attached URL opens
  `launchUrl`.
- `pet_say` can attach one URL to a bubble. Clicking that bubble opens the URL
  instead; it uses the same scheme filter as `launchUrl`.
- The pet-click launch target is user-configured. The agent can attach a URL to
  a bubble, but it cannot change `launchUrl`; attached URLs are validated
  against the allowed-scheme filter before anything opens.

## Sprite format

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
cells at x=1 and x=5, row 6. The Pikachu pack declares its own `sleep` using
the six waiting cells in row 6. A pack without a `sleep` animation has no
sleep action in `pet_actions`.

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
  five seconds. Hover is suppressed while an approach is actively moving, but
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

The tests are Windows-only and take about a minute. The cursor tests move the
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

## Known gaps / roadmap

- Hot reload / rescan when a new pet pack or `pet.json` action set is added
  while the app is running.
- OpenPets `activities/*.webp` strips (the built-in scheduler uses atlas
  action sets instead).
- Per-pack scale/offset and hit actions.
- Pixel-level alpha hit-testing inside the transparent parts of a sprite cell.
- Tray icon and start-at-login.
- Config UI (currently a JSON file).
- Packaging with electron-builder.
- Jarela presence bridge (run state, dreaming, task notifications) using
  `pet_event`.
- Tests around the control API and bridge.

## License

TBD. This is a new local project; pick a license before distributing it.
