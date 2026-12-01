#!/usr/bin/env node
/**
 * pet.mjs — dependency-free CLI for the MCPet control API.
 *
 * Talks straight to the pet app's local HTTP control API (default 127.0.0.1:4380)
 * using the bearer token it writes to runtime.json at startup.
 *
 * Why this exists: the pet MCP server exposes a narrower tool surface than the
 * app itself. The HTTP API accepts the *live* action catalog, so custom actions
 * declared in pet.json (celebrate, dance, wave, sad, bounce, move_left,
 * move_right, ...) are reachable here even when pet_act rejects them. It also
 * supports multi-step scripts (up to 50 steps) via POST /api/script.
 *
 * Usage:
 *   node pet.mjs health
 *   node pet.mjs status
 *   node pet.mjs actions [--json]
 *   node pet.mjs act <action_id> [duration_ms]
 *   node pet.mjs event <event_type> [--say "text"]
 *   node pet.mjs say "text"
 *   node pet.mjs move <x> <y> [speed]
 *   node pet.mjs scale <0.5-3>
 *   node pet.mjs stop
 *   node pet.mjs choreos                    # list named routines
 *   node pet.mjs run <name>                 # play a named routine
 *   node pet.mjs script <file.json>         # play an explicit script payload
 *   node pet.mjs script --stdin
 *
 * Env:
 *   MCPET_RUNTIME   override path to runtime.json
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const APPDATA = process.env.APPDATA ?? join(homedir(), "AppData", "Roaming");
const RUNTIME_PATH =
  process.env.MCPET_RUNTIME ?? join(APPDATA, "mcpet", "runtime.json");
const CONFIG_PATH =
  process.env.MCPET_CONFIG ?? join(APPDATA, "mcpet", "config.json");

function serverBase() {
  try {
    const cfg = JSON.parse(readFileSync(CONFIG_PATH, "utf8"));
    const configured =
      cfg.server?.url ?? cfg.jarelaUrl ?? cfg.serverUrl;
    if (typeof configured === "string" && configured.trim()) {
      return configured.trim().replace(/\/+$/, "");
    }
  } catch {
    /* fall through to the documented default */
  }
  return "http://127.0.0.1:4312";
}

function permalink(threadId, agentId) {
  const params = new URLSearchParams();
  if (agentId) params.set("agent", agentId);
  params.set("thread", threadId);
  return `${serverBase()}/?${params.toString()}`;
}
const CHOREOS_PATH = join(HERE, "choreos.json");
const REQUEST_TIMEOUT_MS = 10_000;

const EVENT_TYPES = [
  "thinking",
  "working",
  "editing",
  "running",
  "testing",
  "waiting",
  "waving",
  "success",
  "error",
  "celebrating",
];

function die(message, code = 1) {
  console.error(`pet: ${message}`);
  process.exit(code);
}

function loadRuntime() {
  let raw;
  try {
    raw = readFileSync(RUNTIME_PATH, "utf8");
  } catch (error) {
    die(
      `cannot read ${RUNTIME_PATH} (${error.code ?? error.message}).\n` +
        `      Is the pet app running? It writes this file on startup.`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    die(`${RUNTIME_PATH} is not valid JSON`);
  }
  if (!parsed || typeof parsed.port !== "number" || typeof parsed.token !== "string") {
    die(`${RUNTIME_PATH} is missing port/token — the pet app may still be booting`);
  }
  return parsed;
}

let runtimeCache = null;
function runtime() {
  if (!runtimeCache) runtimeCache = loadRuntime();
  return runtimeCache;
}

async function call(method, path, body) {
  const { port, token } = runtime();
  const url = `http://127.0.0.1:${port}${path}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    if (error.name === "AbortError") die(`request to ${path} timed out`);
    if (error.cause?.code === "ECONNREFUSED") {
      die(
        `nothing listening on 127.0.0.1:${port} — the pet app may have exited.\n` +
          `      runtime.json is stale; restart the pet app.`,
      );
    }
    die(`request to ${path} failed: ${error.message}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await response.text();
  let payload;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    payload = { raw: text };
  }
  if (!response.ok) {
    const reason = payload?.error ?? `HTTP ${response.status}`;
    die(`${method} ${path} rejected: ${reason}`, 2);
  }
  return payload;
}

function out(value, asJson) {
  if (asJson) {
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  if (typeof value === "string") {
    console.log(value);
    return;
  }
  console.log(JSON.stringify(value, null, 2));
}

function loadChoreos() {
  let raw;
  try {
    raw = readFileSync(CHOREOS_PATH, "utf8");
  } catch {
    die(`no choreography file at ${CHOREOS_PATH}`);
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    die(`${CHOREOS_PATH} is not valid JSON: ${error.message}`);
  }
}

function usage() {
  console.log(`pet.mjs — MCPet control CLI

  health                      is the app up?
  status                      full pet status
  actions [--json]            list available actions
  act <id> [duration_ms]      play one animation
  event <type> [--say text]   semantic status (${EVENT_TYPES.join(", ")})
  say "text" [--url href]     speech bubble (<=280 chars); --url makes it clickable
        --ttl ms                bubble lifetime, default 8000
  permalink <thread> [agent]  print the host deep link for a thread
  notify <title> [opts]       system notification (title 1-80)
        --body text             body, <=280 chars
        --severity s            info | success | warning | error
        --ttl ms                500-60000, default 8000
        --thread id             host thread for choice callbacks
        --choice id=Label       up to 4; a notification with choices
                                persists until the user picks one
  move <x> <y> [speed]        move the window
  scale <0.5-3>               resize
  stop                        cancel animation, script and bubble
  choreos                     list named routines
  run <name>                  play a named routine
  script <file.json|--stdin>  play an explicit script payload`);
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (!command || command === "-h" || command === "--help") {
    usage();
    return;
  }

  switch (command) {
    case "health": {
      const result = await call("GET", "/api/health");
      out(result);
      return;
    }

    case "status": {
      const result = await call("GET", "/api/status");
      out(result);
      return;
    }

    case "actions": {
      const result = await call("GET", "/api/actions");
      if (argv.includes("--json")) {
        out(result, true);
        return;
      }
      const actions = result.actions ?? [];
      console.log(`${actions.length} actions (look supported: ${result.look?.supported})\n`);
      for (const action of actions) {
        const tags = [action.built_in ? "built-in" : "custom"];
        if (action.loop) tags.push("loop");
        console.log(
          `  ${String(action.id ?? action.action_id).padEnd(16)} ` +
            `${String(action.cycle_ms).padStart(5)}ms  ${action.label ?? ""}  [${tags.join(", ")}]`,
        );
      }
      return;
    }

    case "act": {
      const actionId = argv[1];
      if (!actionId) die("act needs an action id (try: node pet.mjs actions)");
      const body = { action_id: actionId };
      if (argv[2] !== undefined) {
        const duration = Number(argv[2]);
        if (!Number.isFinite(duration)) die("duration_ms must be a number");
        body.duration_ms = duration;
      }
      out(await call("POST", "/api/act", body));
      return;
    }

    case "event": {
      const eventType = argv[1];
      if (!EVENT_TYPES.includes(eventType)) {
        die(`event needs one of: ${EVENT_TYPES.join(", ")}`);
      }
      const body = { event_type: eventType };
      const sayAt = argv.indexOf("--say");
      if (sayAt !== -1) {
        const message = argv[sayAt + 1];
        if (!message) die("--say needs text");
        body.message = message;
      }
      out(await call("POST", "/api/event", body));
      return;
    }

    case "say": {
      const text = argv[1];
      if (!text) die('say needs text, e.g. node pet.mjs say "hi"');
      if (text.length > 280) die("bubble text must be <= 280 characters");
      const body = { text };

      const urlAt = argv.indexOf("--url");
      if (urlAt !== -1) {
        const href = argv[urlAt + 1];
        if (!href) die("--url needs an absolute URL");
        if (href.length > 2048) die("--url must be <= 2048 characters");
        try {
          new URL(href);
        } catch {
          die("--url must be absolute, e.g. http://127.0.0.1:4312/?thread=<id>");
        }
        body.url = href;
      }

      const ttlAt = argv.indexOf("--ttl");
      if (ttlAt !== -1) {
        const ms = Number(argv[ttlAt + 1]);
        if (!Number.isFinite(ms)) die("--ttl must be a number of milliseconds");
        body.ttl_ms = ms;
      }

      out(await call("POST", "/api/say", body));
      return;
    }

    case "permalink": {
      const threadId = argv[1];
      if (!threadId) die("permalink needs a thread id");
      console.log(permalink(threadId, argv[2]));
      return;
    }

    case "notify": {
      const title = argv[1];
      if (!title || title.startsWith("--")) {
        die('notify needs a title, e.g. node pet.mjs notify "Build failed" --body "..."');
      }
      if (title.length > 80) die("notification title must be <= 80 characters");

      const takeValue = (flag) => {
        const at = argv.indexOf(flag);
        if (at === -1) return undefined;
        const value = argv[at + 1];
        if (value === undefined || value.startsWith("--")) die(`${flag} needs a value`);
        return value;
      };

      const body = { title };

      const text = takeValue("--body");
      if (text !== undefined) {
        if (text.length > 280) die("notification body must be <= 280 characters");
        body.body = text;
      }

      const severity = takeValue("--severity");
      if (severity !== undefined) {
        const allowed = ["info", "success", "warning", "error"];
        if (!allowed.includes(severity)) {
          die(`--severity must be one of: ${allowed.join(", ")}`);
        }
        body.severity = severity;
      }

      const ttl = takeValue("--ttl");
      if (ttl !== undefined) {
        const ms = Number(ttl);
        if (!Number.isFinite(ms)) die("--ttl must be a number of milliseconds");
        body.ttl_ms = ms;
      }

      const thread = takeValue("--thread");
      if (thread !== undefined) body.thread_id = thread;

      const choices = [];
      for (let i = 0; i < argv.length; i += 1) {
        if (argv[i] !== "--choice") continue;
        const spec = argv[i + 1];
        if (!spec) die("--choice needs id=Label");
        const eq = spec.indexOf("=");
        if (eq <= 0 || eq === spec.length - 1) {
          die(`--choice must be id=Label, got \"${spec}\"`);
        }
        choices.push({ id: spec.slice(0, eq), label: spec.slice(eq + 1) });
      }
      if (choices.length > 4) die("at most four --choice entries are allowed");
      if (choices.length) body.choices = choices;

      out(await call("POST", "/api/notify", body));
      return;
    }

    case "move": {
      const x = Number(argv[1]);
      const y = Number(argv[2]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) die("move needs numeric x and y");
      const body = { x, y };
      if (argv[3] !== undefined) {
        const speed = Number(argv[3]);
        if (!Number.isFinite(speed)) die("speed must be a number");
        body.speed = speed;
      }
      out(await call("POST", "/api/move", body));
      return;
    }

    case "scale": {
      const scale = Number(argv[1]);
      if (!Number.isFinite(scale)) die("scale needs a number between 0.5 and 3");
      out(await call("POST", "/api/scale", { scale }));
      return;
    }

    case "stop": {
      out(await call("POST", "/api/stop", {}));
      return;
    }

    case "choreos": {
      const choreos = loadChoreos();
      const names = Object.keys(choreos);
      console.log(`${names.length} routines in ${CHOREOS_PATH}\n`);
      for (const name of names) {
        const routine = choreos[name];
        const steps = Array.isArray(routine.steps) ? routine.steps.length : 0;
        const loop = routine.loop ? ", loop" : "";
        console.log(`  ${name.padEnd(16)} ${steps} step${steps === 1 ? "" : "s"}${loop}`);
        if (routine.description) console.log(`    ${routine.description}`);
      }
      return;
    }

    case "run": {
      const name = argv[1];
      if (!name) die("run needs a routine name (try: node pet.mjs choreos)");
      const choreos = loadChoreos();
      const routine = choreos[name];
      if (!routine) die(`no routine named "${name}"`);
      const body = {
        name,
        loop: Boolean(routine.loop),
        steps: routine.steps,
      };
      out(await call("POST", "/api/script", body));
      return;
    }

    case "script": {
      const source = argv[1];
      if (!source) die("script needs a file path or --stdin");
      let raw;
      if (source === "--stdin") {
        const chunks = [];
        for await (const chunk of process.stdin) chunks.push(chunk);
        raw = Buffer.concat(chunks).toString("utf8");
      } else {
        try {
          raw = readFileSync(source, "utf8");
        } catch (error) {
          die(`cannot read ${source} (${error.code ?? error.message})`);
        }
      }
      let body;
      try {
        body = JSON.parse(raw);
      } catch (error) {
        die(`script payload is not valid JSON: ${error.message}`);
      }
      out(await call("POST", "/api/script", body));
      return;
    }

    default:
      die(`unknown command "${command}" — run with --help`);
  }
}

main().catch((error) => die(error?.message ?? String(error)));
