import { z } from "zod";

export const LocatorSchema = z.object({
  role: z.string().optional(),
  name: z.string().optional(),
  label: z.string().optional(),
  text: z.string().optional(),
  css: z.string().optional(),
  fallbacks: z.array(z.object({
    kind: z.enum(["role", "label", "text", "css"]),
    value: z.string(),
    name: z.string().optional()
  })).default([])
}).refine(v => Boolean(v.role || v.label || v.text || v.css), "locator needs a primary strategy");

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
  risk: z.enum(["read", "reversible", "irreversible"]).default("read")
});

export const CapabilitySchema = z.object({
  schemaVersion: z.literal("1.0"),
  id: z.string(),
  name: z.string(),
  description: z.string(),
  vendor: z.string(),
  surface: z.enum(["web", "desktop"]),
  entrypoint: z.string(),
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
  tenantOverrides: z.record(z.string(), z.object({
    entrypoint: z.string().optional(),
    locatorOverrides: z.record(z.string(), LocatorSchema).optional()
  })).default({})
});

export type Locator = z.infer<typeof LocatorSchema>;
export type Capability = z.infer<typeof CapabilitySchema>;
export type Step = z.infer<typeof StepSchema>;

export type RunResult =
  | { status: "success"; runId: string; outputs: Record<string, unknown>; durationMs: number }
  | { status: "business_outcome"; runId: string; code: string; stepId: string; durationMs: number }
  | {
    status: "failure";
    runId: string;
    code: "POLICY_BLOCKED" | "LOCATOR_NOT_FOUND" | "CHECKPOINT_FAILED" | "TIMEOUT" | "SESSION_EXPIRED" | "UNEXPECTED_STATE" | "INVALID_INPUT";
    stepId?: string;
    message: string;
    evidence?: string;
    retryable: boolean;
    durationMs: number;
  }
  | {
    status: "intervention_required";
    runId: string;
    requestId: string;
    stepId?: string;
    reason: string;
    resumeToken: string;
    evidence?: string;
    durationMs: number;
  };

export type InterventionRequest = {
  requestId: string;
  resumeToken: string;
  reason: string;
  stepId?: string;
  evidence?: string;
  context: Record<string, unknown>;
};
