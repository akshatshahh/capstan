import { z } from "zod";

export const StrategyKind = z.enum(["role", "label", "text", "css", "xpath", "box"]);

export const StrategySchema = z.object({
  kind: StrategyKind,
  value: z.string(),
  name: z.string().optional(),
  confidence: z.number().min(0).max(1).default(0.8),
  x: z.number().optional(),
  y: z.number().optional()
});

export const LocatorSchema = z.object({
  primary: StrategySchema,
  fallbacks: z.array(StrategySchema).min(1, "locator needs at least one fallback")
});

export const StepSchema = z.object({
  id: z.string(),
  action: z.enum(["goto", "click", "fill", "select", "extract", "assert"]),
  target: LocatorSchema.optional(),
  value: z.string().optional(),
  output: z.string().optional(),
  waitFor: z.enum(["visible", "hidden", "network-idle"]).optional(),
  timeoutMs: z.number().int().positive().max(30000).default(5000),
  retry: z.object({
    attempts: z.number().int().min(1).max(3),
    delayMs: z.number().int().min(0).max(3000)
  }).default({ attempts: 2, delayMs: 250 }),
  risk: z.enum(["safe", "reversible", "irreversible"]).default("safe")
});

export const RecoverySchema = z.object({
  code: z.string(),
  recovery: z.enum(["retry_load", "dismiss_interstitial", "refresh_session"]),
  target: LocatorSchema.optional(),
  dismiss: LocatorSchema.optional()
});

export const FaultSchema = z.object({
  code: z.string(),
  target: LocatorSchema,
  textMatches: z.string().optional()
});

export const CapabilitySchema = z.object({
  schemaVersion: z.literal("1.1"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  vendor: z.string(),
  surface: z.enum(["web", "desktop"]),
  entrypoint: z.string(),
  routeTemplates: z.record(z.string(), z.string()).default({}),
  approval: z.enum(["draft", "approved"]),
  inputs: z.record(z.string(), z.object({
    type: z.enum(["string", "number", "boolean"]),
    required: z.boolean(),
    sensitive: z.boolean().default(false),
    pattern: z.string().optional()
  })),
  outputs: z.record(z.string(), z.object({
    type: z.enum(["string", "number", "boolean"]),
    sensitive: z.boolean().default(false)
  })),
  steps: z.array(StepSchema).min(1),
  checkpoint: z.object({
    target: LocatorSchema,
    textMatches: z.string().optional()
  }),
  outcomes: z.array(z.object({
    code: z.string(),
    target: LocatorSchema,
    textMatches: z.string().optional()
  })).default([]),
  recoveries: z.array(RecoverySchema).default([]),
  faults: z.array(FaultSchema).default([]),
  tenantOverrides: z.record(z.string(), z.object({
    entrypoint: z.string().optional(),
    locatorOverrides: z.record(z.string(), LocatorSchema).optional(),
    checkpoint: z.object({
      target: LocatorSchema,
      textMatches: z.string().optional()
    }).optional()
  })).default({})
});

export type Strategy = z.infer<typeof StrategySchema>;
export type Locator = z.infer<typeof LocatorSchema>;
export type Capability = z.infer<typeof CapabilitySchema>;
export type Step = z.infer<typeof StepSchema>;

export type LocatorHit = {
  tier: "primary" | "fallback" | "last_resort";
  preference: number;
  kind: Strategy["kind"];
  confidence: number;
};

export type OperatorAction = {
  action: "click" | "fill" | "type";
  name?: string;
  value?: string;
};

export type ExpectedOutcome = {
  kind: "expected_outcome";
  status: "business_outcome";
  runId: string;
  code: string;
  stepId: string;
  stepIndex: number;
  durationMs: number;
};

export type RecoverableCondition = {
  kind: "recoverable";
  status: "recovered";
  runId: string;
  code: string;
  recovery: "retry_load" | "dismiss_interstitial" | "refresh_session";
  stepId: string;
  stepIndex: number;
  outputs: Record<string, unknown>;
  durationMs: number;
};

export type HardFailure = {
  kind: "hard_failure";
  status: "failure";
  runId: string;
  code: "POLICY_BLOCKED" | "LOCATOR_NOT_FOUND" | "CHECKPOINT_FAILED" | "TIMEOUT" | "SESSION_EXPIRED" | "UNEXPECTED_STATE" | "INVALID_INPUT" | "APPLICATION_ERROR";
  stepId?: string;
  stepIndex?: number;
  expected: string;
  observed: string;
  message: string;
  evidence?: string;
  retryable: boolean;
  durationMs: number;
};

export type InterventionRequired = {
  kind: "intervention_required";
  status: "intervention_required";
  runId: string;
  requestId: string;
  stepId?: string;
  stepIndex?: number;
  reason: string;
  resumeToken: string;
  evidence?: string;
  durationMs: number;
};

export type SuccessResult = {
  kind: "success";
  status: "success";
  runId: string;
  outputs: Record<string, unknown>;
  recoveries: Array<{ code: string; recovery: string; stepId: string }>;
  durationMs: number;
};

export type RunResult = SuccessResult | ExpectedOutcome | RecoverableCondition | HardFailure | InterventionRequired;

export type InterventionRequest = {
  requestId: string;
  resumeToken: string;
  reason: string;
  stepId?: string;
  evidence?: string;
  context: Record<string, unknown>;
};

export function rankedStrategies(locator: Locator): Array<Strategy & { tier: LocatorHit["tier"]; preference: number }> {
  return [
    { ...locator.primary, tier: "primary" as const, preference: 1 },
    ...locator.fallbacks.map((strategy, index) => ({
      ...strategy,
      tier: (strategy.kind === "box" ? "last_resort" : "fallback") as LocatorHit["tier"],
      preference: index + 2
    }))
  ];
}
