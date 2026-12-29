import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  agents,
  companies,
  companyAiKeys,
  connectionGrants,
  createDb,
  heartbeatRuns,
  toolApplications,
  toolConnections,
} from "@paperclipai/db";
import { companyAiKeysUpdateSchema } from "@paperclipai/shared";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { companyAiKeysService } from "../services/company-ai-keys.js";

const support = await getEmbeddedPostgresTestSupport();

describe.skipIf(!support.supported)("company main and backup AI keys", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: ReturnType<typeof createDb>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-company-ai-keys-");
    db = createDb(tempDb.connectionString);
  }, 30_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  async function fixture() {
    const [company] = await db.insert(companies).values({ name: "Keys Co", issuePrefix: `K${randomUUID().slice(0, 4).toUpperCase()}` }).returning();
    const [agent] = await db.insert(agents).values({
      companyId: company!.id, name: "Writer", role: "general", adapterType: "process",
      adapterConfig: {}, runtimeConfig: {}, permissions: {},
    }).returning();
    const [application] = await db.insert(toolApplications).values({
      companyId: company!.id, applicationKey: `ai-${randomUUID().slice(0, 8)}`, name: "AI", type: "mcp_http", status: "active",
    }).returning();
    const key = async (name: string) => {
      const [connection] = await db.insert(toolConnections).values({
        companyId: company!.id, applicationId: application!.id, name, uid: `test/${randomUUID()}`,
        transport: "mcp_remote", status: "active", enabled: true, healthStatus: "ok", credentialPolicy: "shared", config: {},
      }).returning();
      const [grant] = await db.insert(connectionGrants).values({
        companyId: company!.id, connectionId: connection!.id, kind: "organization", credentialSecretRefs: [], status: "active",
      }).returning();
      return { connectionId: connection!.id, grantId: grant!.id };
    };
    const main = await key("Main");
    const backup = await key("Backup");
    await db.insert(companyAiKeys).values({
      companyId: company!.id, mainConnectionId: main.connectionId, mainGrantId: main.grantId,
      backupConnectionId: backup.connectionId, backupGrantId: backup.grantId,
    });
    let minutesAgo = 50;
    const run = async (grantId: string, outcome: { status: "succeeded" } | { status: "failed"; category: string }) => {
      const at = new Date(Date.now() - minutesAgo-- * 60_000);
      await db.insert(heartbeatRuns).values({
        companyId: company!.id, agentId: agent!.id, invocationSource: "assignment", status: outcome.status,
        startedAt: at, finishedAt: at,
        contextSnapshot: { aiConnection: { grantId } },
        resultJson: outcome.status === "failed" ? { providerFailure: { category: outcome.category } } : {},
      });
    };
    return { companyId: company!.id, main, backup, run, service: companyAiKeysService(db) };
  }

  it("uses the main key until a run on it fails on the key itself", async () => {
    const f = await fixture();
    expect((await f.service.get(f.companyId)).mainFailing).toBeNull();
    await f.run(f.main.grantId, { status: "succeeded" });
    await f.run(f.main.grantId, { status: "failed", category: "timeout" });
    // A timeout says nothing about the key.
    expect((await f.service.get(f.companyId)).mainFailing).toBeNull();
    await f.run(f.main.grantId, { status: "failed", category: "quota_exhausted" });
    expect((await f.service.get(f.companyId)).mainFailing).toMatchObject({ category: "quota_exhausted" });
  });

  it("counts only runs that used the main key, and recovers after a success", async () => {
    const f = await fixture();
    await f.run(f.main.grantId, { status: "failed", category: "authentication" });
    // Runs moved to the backup record the backup key, so their failures never count against the main key.
    await f.run(f.backup.grantId, { status: "failed", category: "rate_limit" });
    expect((await f.service.get(f.companyId)).mainFailing).toMatchObject({ category: "authentication" });
    await f.run(f.main.grantId, { status: "succeeded" });
    expect((await f.service.get(f.companyId)).mainFailing).toBeNull();
  });

  it("tries the main key again when asked, and after its cool-down", async () => {
    const f = await fixture();
    // A rate limit 50 minutes ago is past its 15-minute cool-down: the main key is used again.
    await f.run(f.main.grantId, { status: "failed", category: "rate_limit" });
    expect((await f.service.get(f.companyId)).mainFailing).toBeNull();
    await f.run(f.main.grantId, { status: "failed", category: "quota_exhausted" });
    const failing = (await f.service.get(f.companyId)).mainFailing!;
    expect(Date.parse(failing.retryAt) - Date.parse(failing.since)).toBe(60 * 60_000);
    expect((await f.service.retryMain(f.companyId, "owner-1")).mainFailing).toBeNull();
  });

  it("only moves runs bound to the main key, and only when a backup exists", async () => {
    const f = await fixture();
    expect(await f.service.coversWithBackup(f.companyId, { mode: "shared", ...f.main })).toBe(true);
    expect(await f.service.coversWithBackup(f.companyId, { mode: "shared", ...f.backup })).toBe(false);
    expect(await f.service.coversWithBackup(f.companyId, { mode: "responsible_user", provider: "openai" })).toBe(false);
    await f.run(f.main.grantId, { status: "failed", category: "quota_exhausted" });
    const binding = { provider: "openai" as const, method: "api_key" as const, mode: "responsible_user" as const };
    expect(await f.service.runBinding({ companyId: f.companyId, agentId: randomUUID(), userId: null, adapterType: "codex_local", binding, config: {} })).toBeNull();
  });

  it("rejects the same key as main and backup", () => {
    const ref = { connectionId: randomUUID(), grantId: randomUUID() };
    expect(companyAiKeysUpdateSchema.safeParse({ main: ref, backup: ref }).success).toBe(false);
    expect(companyAiKeysUpdateSchema.safeParse({ main: ref, backup: null }).success).toBe(true);
  });
});
