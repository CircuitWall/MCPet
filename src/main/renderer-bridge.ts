import { randomUUID } from "node:crypto";
import type { BrowserWindow } from "electron";
import type {
  PetCommandEnvelope,
  PetCommandResult,
} from "../shared/types";

interface PendingCommand {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class RendererBridge {
  private readonly pending = new Map<string, PendingCommand>();

  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  send(
    command: PetCommandEnvelope["command"],
    payload: Record<string, unknown>,
    timeoutMs = 5_000,
  ): Promise<unknown> {
    const window = this.getWindow();
    if (!window || window.isDestroyed()) {
      return Promise.reject(new Error("pet window is not running"));
    }

    const id = randomUUID();
    const envelope: PetCommandEnvelope = { id, command, payload };

    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`pet command timed out: ${command}`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      window.webContents.send("pet:command", envelope);
    });
  }

  handleResult(result: PetCommandResult): void {
    const pending = this.pending.get(result.id);
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pending.delete(result.id);
    if (result.ok) pending.resolve(result.result);
    else pending.reject(new Error(result.error ?? "pet command failed"));
  }

  rejectAll(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      this.pending.delete(id);
      pending.reject(new Error(reason));
    }
  }
}
