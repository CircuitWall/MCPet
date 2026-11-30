import { randomUUID } from "node:crypto";
import type {
  PetScriptInput,
  PetScriptStatus,
  PetScriptStep,
} from "../shared/types";

export interface ScriptRunnerDeps {
  playStep(step: PetScriptStep, signal: AbortSignal): Promise<unknown> | unknown;
  log?(message: string, error?: unknown): void;
}

interface RunningScript {
  id: string;
  name: string | null;
  loop: boolean;
  steps: PetScriptStep[];
  stepIndex: number;
  cycle: number;
  startedAt: number;
  stepStartedAt: number;
  stepDurationMs: number;
}

/**
 * Drives a timed sequence of pet actions and speech bubbles. Steps are already
 * validated and normalized by the control API (action resolved, duration
 * filled in), so the runner only owns timing and lifecycle.
 */
export class ScriptRunner {
  private running: RunningScript | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private controller: AbortController | null = null;
  private token = 0;

  constructor(private readonly deps: ScriptRunnerDeps) {}

  start(input: PetScriptInput): PetScriptStatus {
    this.cancel();
    if (input.steps.length === 0) {
      throw new Error("a script needs at least one step");
    }

    this.running = {
      id: randomUUID(),
      name: input.name,
      loop: input.loop,
      steps: input.steps.map((step) => ({ ...step })),
      stepIndex: 0,
      cycle: 0,
      startedAt: Date.now(),
      stepStartedAt: 0,
      stepDurationMs: 0,
    };
    this.controller = new AbortController();

    this.enterStep(this.token, 0, 0);
    const snapshot = this.snapshot();
    if (!snapshot) throw new Error("script failed to start");
    return snapshot;
  }

  cancel(): void {
    this.token += 1;
    this.clearTimer();
    this.controller?.abort();
    this.controller = null;
    this.running = null;
  }

  snapshot(): PetScriptStatus | null {
    const running = this.running;
    if (!running) return null;

    const now = Date.now();
    const stepEndsAt = running.stepStartedAt + running.stepDurationMs;
    const currentStep = running.steps[running.stepIndex];

    return {
      id: running.id,
      name: running.name,
      status: "running",
      loop: running.loop,
      steps: running.steps.map((step) => ({ ...step })),
      step_index: running.stepIndex,
      step_count: running.steps.length,
      cycle: running.cycle,
      current_step: { ...currentStep },
      started_at: new Date(running.startedAt).toISOString(),
      step_started_at: new Date(running.stepStartedAt).toISOString(),
      step_ends_at: new Date(stepEndsAt).toISOString(),
      step_remaining_ms: Math.max(0, stepEndsAt - now),
    };
  }

  private enterStep(token: number, index: number, cycle: number): void {
    const running = this.running;
    if (!running || token !== this.token) return;

    const step = running.steps[index];
    running.stepIndex = index;
    running.cycle = cycle;
    running.stepStartedAt = Date.now();
    running.stepDurationMs = step.duration_ms;

    const signal = this.controller?.signal;
    void Promise.resolve()
      .then(() => (signal ? this.deps.playStep(step, signal) : undefined))
      .catch((error) => this.deps.log?.("script step failed", error));

    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (token !== this.token) return;
      this.advance(token);
    }, step.duration_ms);
    this.timer.unref?.();
  }

  private advance(token: number): void {
    const running = this.running;
    if (!running || token !== this.token) return;

    const next = running.stepIndex + 1;
    if (next < running.steps.length) {
      this.enterStep(token, next, running.cycle);
      return;
    }
    if (running.loop) {
      this.enterStep(token, 0, running.cycle + 1);
      return;
    }

    // The last step's action has its own duration, so the renderer settles back
    // to idle on its own; the script is complete.
    this.running = null;
    this.clearTimer();
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}
