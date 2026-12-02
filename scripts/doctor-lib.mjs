/**
 * Pure helpers for scripts/doctor.mjs. Everything that touches the machine
 * (file reads, fetch) is injected so the checks can be unit tested.
 */

const MIN_NODE_MAJOR = 20;

/** @returns {{name: string, ok: boolean, detail: string, hint?: string}} */
export function checkNode(version) {
  const major = Number.parseInt(String(version).replace(/^v/, ""), 10);
  const ok = Number.isFinite(major) && major >= MIN_NODE_MAJOR;
  return {
    name: "Node.js",
    ok,
    detail: String(version),
    hint: ok ? undefined : `Install Node ${MIN_NODE_MAJOR} or newer.`,
  };
}

export function checkRuntime(path, readFile) {
  const name = "Runtime file";
  let raw;
  try {
    raw = readFile(path);
  } catch {
    return {
      name,
      ok: false,
      detail: `not readable: ${path}`,
      hint: "The pet app is not running. Start the pet (npm run dev or the built app), then re-run.",
    };
  }
  let runtime;
  try {
    runtime = JSON.parse(raw);
  } catch {
    return { name, ok: false, detail: `invalid JSON: ${path}`, hint: "Restart the pet to rewrite it." };
  }
  if (!Number.isInteger(runtime?.port) || typeof runtime?.token !== "string" || !runtime.token) {
    return {
      name,
      ok: false,
      detail: `missing port or token: ${path}`,
      hint: "Restart the pet to rewrite it.",
    };
  }
  return { name, ok: true, detail: `port ${runtime.port} (${path})`, runtime };
}

export async function checkApi(runtime, fetchImpl, timeoutMs = 3000) {
  const name = "Control API";
  const url = `http://127.0.0.1:${runtime.port}/api/status`;
  try {
    const response = await fetchImpl(url, {
      headers: { authorization: `Bearer ${runtime.token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) {
      return {
        name,
        ok: false,
        detail: "bearer token rejected",
        hint: "runtime.json is stale. Restart the pet (the token rotates on launch).",
      };
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      return { name, ok: false, detail: `HTTP ${response.status}`, hint: "Check the pet's console output." };
    }
    return { name, ok: true, detail: `active pet: ${data.pet?.id ?? "unknown"}` };
  } catch (error) {
    return {
      name,
      ok: false,
      detail: error instanceof Error ? error.message : String(error),
      hint: "runtime.json points at a port nothing is listening on. Restart the pet.",
    };
  }
}

/** Standard stdio `mcpServers` entry using absolute paths. */
export function mcpEntry(serverName, nodePath, serverPath) {
  return { mcpServers: { [serverName]: { command: nodePath, args: [serverPath] } } };
}

export function formatReport(results) {
  const lines = results.map((r) => {
    const status = r.ok ? "PASS" : "FAIL";
    const hint = !r.ok && r.hint ? `\n       -> ${r.hint}` : "";
    return `${status}  ${r.name}: ${r.detail}${hint}`;
  });
  const failed = results.filter((r) => !r.ok).length;
  lines.push("", failed === 0 ? "All checks passed." : `${failed} check(s) failed.`);
  return lines.join("\n");
}
