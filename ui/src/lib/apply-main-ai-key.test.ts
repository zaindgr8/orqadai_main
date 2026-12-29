import { describe, expect, it } from "vitest";
import type { Agent, AiManagedConnectionSummary } from "@paperclipai/shared";
import { planMainKey, sharedKeyBinding } from "./apply-main-ai-key";

const main = { id: "11111111-1111-4111-8111-111111111111", grantId: "22222222-2222-4222-8222-222222222222", provider: "anthropic", method: "api_key", name: "Company Claude", ownership: "shared" } as AiManagedConnectionSummary;
const agent = (id: string, adapterType: string, extra: Partial<Agent> = {}) =>
  ({ id, name: id, status: "idle", adapterType, adapterConfig: {}, runtimeConfig: {}, ...extra }) as Agent;

describe("planMainKey", () => {
  it("switches compatible employees, including those with their own key, and keeps the rest", () => {
    const own = { provider: "anthropic", method: "api_key", mode: "shared", connectionId: "33333333-3333-4333-8333-333333333333", grantId: "44444444-4444-4444-8444-444444444444" } as const;
    const rows = planMainKey([
      agent("fresh", "claude_local"),
      agent("own", "claude_local", { runtimeConfig: { aiConnection: own } }),
      agent("done", "claude_local", { runtimeConfig: { aiConnection: sharedKeyBinding(main) } }),
      agent("gemini", "gemini_local"),
      agent("gone", "claude_local", { status: "terminated" }),
    ], main);
    expect(rows.map(row => [row.agent.id, row.kind, row.kind === "switch" ? row.ownKey : undefined])).toEqual([
      ["fresh", "switch", false],
      ["own", "switch", true],
      ["done", "already", undefined],
      ["gemini", "skip", undefined],
    ]);
  });

  it("moves employees onto a model a custom key offers", () => {
    const custom = { ...main, routing: { kind: "gateway", protocol: "messages", auth: "bearer", models: [{ id: "deepseek-v4" }] } } as AiManagedConnectionSummary;
    const [row] = planMainKey([agent("writer", "claude_local", { adapterConfig: { model: "claude-opus-5-5" } })], custom);
    expect(row).toMatchObject({ kind: "switch", model: "deepseek-v4" });
  });
});
