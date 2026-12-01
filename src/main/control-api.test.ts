import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  startControlApi,
  type ControlApi,
  type ControlApiDeps,
} from "./control-api";
import type {
  PetNotification,
  PetScriptStatus,
  PetSettings,
} from "../shared/types";

function deps(): ControlApiDeps & { chatCallback: ReturnType<typeof vi.fn> } {
  return {
    getStatus: vi.fn(async () => ({ ok: true })),
    dispatch: vi.fn(async () => ({})),
    moveTo: vi.fn(() => ({ x: 0, y: 0, moving: false })),
    stopMove: vi.fn(),
    startScript: vi.fn(() => ({}) as unknown as PetScriptStatus),
    cancelScript: vi.fn(),
    getActionCatalog: vi.fn(() => []),
    getLookSupport: vi.fn(() => false),
    setScale: vi.fn((scale: number) => ({ scale })),
    notify: vi.fn(() => ({}) as unknown as PetNotification),
    chooseNotification: vi.fn(async () => ({ ok: true as const })),
    subscribeAgentEvents: vi.fn(async () => ({}) as unknown as PetSettings),
    unsubscribeAgentEvents: vi.fn(async () => ({}) as unknown as PetSettings),
    chatCallback: vi.fn(() => true),
  };
}

let directory: string;
let api: ControlApi;
let stubs: ReturnType<typeof deps>;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "mcpet-control-"));
  stubs = deps();
  api = await startControlApi(stubs, join(directory, "runtime.json"));
});

afterEach(() => {
  api.close();
  rmSync(directory, { recursive: true, force: true });
});

function callback(
  body: unknown,
  options: { token?: string | null; origin?: string } = {},
): Promise<Response> {
  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.token !== null) {
    headers.authorization = `Bearer ${options.token ?? api.token}`;
  }
  if (options.origin) headers.origin = options.origin;
  return fetch(`http://127.0.0.1:${api.port}/api/chat/callback`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("POST /api/chat/callback", () => {
  it("forwards a bridge reply to the chat and acknowledges it", async () => {
    const response = await callback({
      type: "reply",
      bridge_id: "b1",
      remote_jid: "mcpet.chat",
      text: "**hi**",
      delivery_id: "mcpet-chat-1",
    });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, handled: true });
    expect(stubs.chatCallback).toHaveBeenCalledWith({
      type: "reply",
      bridge_id: "b1",
      remote_jid: "mcpet.chat",
      text: "**hi**",
      delivery_id: "mcpet-chat-1",
    });
  });

  it("accepts typing hints", async () => {
    const response = await callback({
      type: "typing",
      bridge_id: "b1",
      remote_jid: "mcpet.chat",
      typing: true,
    });
    expect(response.status).toBe(200);
    expect(stubs.chatCallback).toHaveBeenCalledWith({
      type: "typing",
      bridge_id: "b1",
      remote_jid: "mcpet.chat",
      typing: true,
    });
  });

  it("passes unknown callback bodies through for the chat to ignore", async () => {
    const response = await callback({ type: "other" });
    expect(response.status).toBe(200);
    expect(stubs.chatCallback).toHaveBeenCalledWith({ type: "other" });
  });

  it("requires the bearer token", async () => {
    const response = await callback({ type: "reply", text: "x" }, { token: null });
    expect(response.status).toBe(401);
    expect(stubs.chatCallback).not.toHaveBeenCalled();
  });

  it("rejects browser origins before auth", async () => {
    const response = await callback(
      { type: "reply", text: "x" },
      { origin: "https://example.com" },
    );
    expect(response.status).toBe(403);
    expect(stubs.chatCallback).not.toHaveBeenCalled();
  });
});
