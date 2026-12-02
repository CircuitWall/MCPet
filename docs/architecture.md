# Architecture

Milestone snapshot, 2026-12-01. This is the map of how the pet talks to a
host and how the code is layered; behavior details live in the README.

## Surfaces

The app exposes four distinct interfaces. Keeping them separate is the main
architectural invariant.

| Surface | Direction | Where it lives | Contract |
| --- | --- | --- | --- |
| Actuator (`pet_act`, `pet_say`, `pet_look`, `pet_move`, `pet_script`, …) | agent → pet | `mcp/server.mjs` → control API → renderer | Local bearer-token HTTP |
| Telemetry (`user_input`, `user_presence`) | pet → host | `src/main/webhook.ts` | Configurable webhook, role `system` by default |
| Chat | user ↔ agent | `src/main/chat.ts` + control API callback | Configurable webhook + reply callback |
| Agent events | host → agent | `src/main/agent-events.ts` | Configurable SSE stream + thread runs |

**Invariant:** the pet never writes into host threads. Chat and telemetry go
through the webhook; the host owns thread creation and turns. The agent-event
pipe is a separate, opt-in feature that forwards host events to an agent.

Every host-specific value is configuration: the server URL and endpoint
paths, the webhook destination, reply header names, event types, roles, device
label, callback field names, timeouts, and payload templates.

## Layers

```
renderer (src/renderer/src)
  main.ts        pet animation, chat panel state, hit regions, Markdown view
  markdown.ts    marked + DOMPurify (pure; jsdom-testable)
        │ IPC (preload, window.mcpet)  ▲ pet:chat-event
        ▼                             │
main (src/main)
  index.ts       app lifecycle, presence poll, IPC, window
  settings.ts    PURE: project/user config parsing + normalization + migration
  config.ts      IO: read/write config.json, project defaults, legacy data dir
  chat.ts        chat transport state machine (webhook event + callback)
  webhook.ts     telemetry state machine (template render + coalescing)
  control-api.ts loopback control API, incl. POST /api/chat/callback
  agent-events.ts    host event stream consumer (opt-in)
  pets.ts / scripts.ts / notifications.ts / renderer-bridge.ts
        │
        ▼
  Host API (configured) via the webhook and reply callback
```

- **Pure logic is separated from IO.** `settings.ts` has no Electron/fs
  imports; `config.ts` is the thin file layer. `markdown.ts` holds all
  sanitizer policy. Transports take dependencies (`getSettings`, `emit`,
  `getCallbackTarget`) so they are unit-testable without Electron.
- **The renderer never renders raw agent text.** Agent replies are Markdown →
  DOMPurify → DOM; links are intercepted and opened through the validated URL
  bridge. User messages stay plain text.
- **The control API is the only local entry point.** It binds loopback,
  rejects browser `Origin`, requires the per-launch bearer token, and caps
  request bodies. The same token doubles as the webhook reply token.

## Chat data flow

1. Renderer submits text → `pet:chat-send` IPC.
2. `PetChat.send` posts `{type, role, data:{text}}` (all from `chat`) to
   `webhook.url` with the reply URL / token / device headers named in
   `webhook.replyHeaders`.
3. The receiver routes by event type, runs the agent, and posts a callback
   whose field names and reply/typing values come from `chat.callback`.
4. `POST /api/chat/callback` authenticates and calls
   `PetChat.handleCallback`, which maps the configured fields, emits `delta` +
   `done` to the renderer, and resolves the turn.
5. The renderer appends the reply as a Markdown bubble.

One chat turn is in flight at a time. The pending turn is armed before the
webhook request so an early callback cannot be dropped; callbacks with a
mismatched echoed delivery id are ignored, and a follow-up is allowed as soon
as the callback settles the turn. The reply timeout comes from `chat`.

## Telemetry data flow

The 50 ms presence poll feeds `WebhookClient.observe` with state, away, idle,
and away durations. Transitions are rendered through the configured template
and posted with `minIntervalMs` coalescing. Presence transitions throttled by
that window are deferred and flushed, never dropped. The first sample only
seeds the baseline; ordinary activity is ignored, and input events fire only
when the user returns from away. A return posts both the presence transition
and a user input event that reports the idle span that just ended.

## Testing strategy

- Unit (`vitest`, no Electron, no OS automation): pure settings + migration,
  template rendering, webhook coalescing, chat transport and callback races,
  the control-API callback route, and Markdown sanitization.
- Integration (Windows, isolated user-data dir, real cursor): animation
  behavior, presence, webhook delivery, scripts, activities, sleep.
- `npm test` runs unit first, then the integration suite.

## Known structural limits (follow-ups)

- **Bridge correlation id.** The reply callback carries no request id unless
  the receiver echoes one; a very late reply (after the configured timeout)
  could be attributed to the next turn. The pet honors an echoed delivery id
  when present.
- **Empty replies.** A NO_REPLY/suppressed turn produces no callback, so the
  chat box waits for the full timeout. A completion signal (or an explicit
  empty reply callback) would fix it.
- **No streaming.** Callbacks deliver final text only; live deltas are a
  future bridge capability.
- **Telemetry cost.** Every routed event starts an agent turn even when no
  reply is sent. Sender coalescing is the only control today; an ingest-only
  route (ledger without a turn) is the structural fix.
- **One reply target per remote id.** Two devices sharing an event type would
  overwrite each other; use distinct event types per device.
- **Loopback callbacks.** The reply target is loopback-only, so the webhook
  receiver must run on the same machine as the pet.
