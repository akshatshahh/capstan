import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { CapabilitySchema } from "../src/schema.js";
import { redact } from "../src/policy.js";

describe("capability contract", () => {
  it("validates the checked-in artifact", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    expect(CapabilitySchema.parse(artifact).steps).toHaveLength(4);
  });
  it("rejects locators without a primary strategy", () => {
    const artifact = JSON.parse(readFileSync("artifacts/member-balance.json", "utf8"));
    artifact.steps[1].target = { fallbacks: [] };
    expect(CapabilitySchema.safeParse(artifact).success).toBe(false);
  });
  it("redacts sensitive keys and long identifiers", () => {
    expect(redact({ memberId: "10001", note: "account 123456789" })).toEqual({ memberId: "[REDACTED]", note: "account [REDACTED]" });
  });
});
