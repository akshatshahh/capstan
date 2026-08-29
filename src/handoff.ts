import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { InterventionRequest, OperatorAction } from "./schema.js";
import type { RunLogger } from "./logger.js";
import type { WebSurface } from "./surface.js";

export class HandoffController {
  private pending?: InterventionRequest;

  constructor(private surface: WebSurface, private log: RunLogger) {}

  get request() {
    return this.pending;
  }

  async escalate(reason: string, context: Record<string, unknown>, stepId?: string): Promise<InterventionRequest> {
    this.surface.cedeToOperator();
    const evidence = `evidence/runtime/${this.log.runId}-${stepId ?? "handoff"}.png`;
    await mkdir(dirname(evidence), { recursive: true });
    await this.surface.screenshot(evidence).catch(() => undefined);
    this.pending = {
      requestId: randomUUID(),
      resumeToken: randomUUID(),
      reason,
      stepId,
      evidence,
      context: { ...context, owner: "operator", url: this.surface.page.url(), liveBrowserContext: true }
    };
    await this.log.event("handoff.started", { ...this.pending, sameBrowserContext: true });
    return this.pending;
  }

  async resume(token: string, operatorNote: string, actions: OperatorAction[] = []) {
    if (!this.pending || token !== this.pending.resumeToken) throw new Error("invalid resume token");
    const observation = await this.surface.observe();
    await this.log.event("handoff.operator_action", {
      operatorNote,
      actions,
      observation,
      sameBrowserContext: true,
      owner: "operator"
    });
    this.surface.resumeAutomation();
    await this.log.event("handoff.completed", { owner: "automation", requestId: this.pending.requestId, actions });
    this.pending = undefined;
  }
}

export type OperatorHandler = (request: InterventionRequest) => Promise<
  { note: string; actions?: OperatorAction[] } | { abort: true }
>;
