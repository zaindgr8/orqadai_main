import { and, desc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { companyAiKeys, heartbeatRuns, toolConnectionInstalls, toolConnections, type Db } from "@paperclipai/db";
import {
  aiConnectionMetadataSchema,
  COMPANY_AI_KEY_FAILOVER_CATEGORIES,
  type AiConnectionBinding,
  type CompanyAiKeyRef,
  type CompanyAiKeys,
  type CompanyAiKeysUpdate,
} from "@paperclipai/shared";
import { unprocessable } from "../errors.js";
import { aiConnectionService } from "./ai-connections.js";

/** Main-key failures older than this never move runs to the backup. */
const FAILURE_WINDOW_MS = 6 * 60 * 60_000;
/** How long runs stay on the backup before the main key is tried again. */
const RATE_LIMIT_RETRY_MS = 15 * 60_000;
const DEFAULT_RETRY_MS = 60 * 60_000;
/** Run errors that record an exhausted allowance without a typed provider failure. */
const LIMIT_ERROR_CODES = ["native_provider_usage_limit", "provider_quota"];

type Row = typeof companyAiKeys.$inferSelect;

function refOf(connectionId: string | null, grantId: string | null): CompanyAiKeyRef | null {
  return connectionId && grantId ? { connectionId, grantId } : null;
}

/** Decides when the main key is failing, and what replaces it while it is. */
export function companyAiKeysService(db: Db) {
  async function row(companyId: string): Promise<Row | undefined> {
    const [found] = await db.select().from(companyAiKeys).where(eq(companyAiKeys.companyId, companyId));
    return found;
  }

  /**
   * The main key is failing when the latest recent run that used it (and
   * either succeeded or failed on the key itself) failed. Runs record the key
   * they actually used, so runs moved to the backup never count against it.
   */
  async function mainFailure(companyId: string, found: Row | undefined, now = new Date()): Promise<CompanyAiKeys["mainFailing"]> {
    if (!found?.mainGrantId || !found.backupGrantId) return null;
    const windowStart = new Date(Math.max(now.getTime() - FAILURE_WINDOW_MS, found.mainRetriedAt?.getTime() ?? 0));
    const category = sql<string | null>`${heartbeatRuns.resultJson} #>> '{providerFailure,category}'`;
    const [latest] = await db
      .select({
        status: heartbeatRuns.status,
        errorCode: heartbeatRuns.errorCode,
        category,
        retryAt: sql<string | null>`${heartbeatRuns.resultJson} #>> '{providerFailure,retryAt}'`,
        observedAt: sql<Date>`coalesce(${heartbeatRuns.finishedAt}, ${heartbeatRuns.updatedAt})`.mapWith(heartbeatRuns.updatedAt),
      })
      .from(heartbeatRuns)
      .where(and(
        eq(heartbeatRuns.companyId, companyId),
        gte(heartbeatRuns.startedAt, windowStart),
        sql`${heartbeatRuns.contextSnapshot} -> 'aiConnection' ->> 'grantId' = ${found.mainGrantId}`,
        or(
          eq(heartbeatRuns.status, "succeeded"),
          inArray(heartbeatRuns.errorCode, LIMIT_ERROR_CODES),
          inArray(category, [...COMPANY_AI_KEY_FAILOVER_CATEGORIES]),
        ),
      ))
      .orderBy(desc(sql`coalesce(${heartbeatRuns.finishedAt}, ${heartbeatRuns.updatedAt})`))
      .limit(1);
    if (!latest || latest.status === "succeeded") return null;
    const failure = latest.category ?? "quota_exhausted";
    const since = latest.observedAt;
    const reported = latest.retryAt ? Date.parse(latest.retryAt) : Number.NaN;
    const fallback = since.getTime() + (failure === "rate_limit" ? RATE_LIMIT_RETRY_MS : DEFAULT_RETRY_MS);
    // A provider's reported reset is honoured, but never holds the main key off longer than a day.
    const retryAt = Number.isFinite(reported) && reported > since.getTime()
      ? Math.min(reported, since.getTime() + 24 * 60 * 60_000)
      : fallback;
    if (retryAt <= now.getTime()) return null;
    return { category: failure, since: since.toISOString(), retryAt: new Date(retryAt).toISOString() };
  }

  async function get(companyId: string): Promise<CompanyAiKeys> {
    const found = await row(companyId);
    return {
      main: refOf(found?.mainConnectionId ?? null, found?.mainGrantId ?? null),
      backup: refOf(found?.backupConnectionId ?? null, found?.backupGrantId ?? null),
      mainFailing: await mainFailure(companyId, found),
      updatedAt: found?.updatedAt.toISOString() ?? null,
    };
  }

  /** Only keys shared with the whole company can serve every agent. */
  async function save(companyId: string, userId: string, update: CompanyAiKeysUpdate): Promise<CompanyAiKeys> {
    const accounts = await aiConnectionService(db).list(companyId, userId);
    for (const [label, ref] of [["main", update.main], ["backup", update.backup]] as const) {
      if (!ref) continue;
      const account = accounts.find((item) => item.id === ref.connectionId && item.grantId === ref.grantId);
      if (!account) throw unprocessable(`The ${label} key was not found. Refresh and choose it again.`);
      if (account.ownership !== "shared") throw unprocessable(`Share the ${label} key with the company before using it for every agent.`);
    }
    const values = {
      mainConnectionId: update.main?.connectionId ?? null,
      mainGrantId: update.main?.grantId ?? null,
      backupConnectionId: update.backup?.connectionId ?? null,
      backupGrantId: update.backup?.grantId ?? null,
      updatedByUserId: userId,
      updatedAt: new Date(),
    };
    await db.transaction(async (tx) => {
      await tx.insert(companyAiKeys).values({ companyId, ...values })
        .onConflictDoUpdate({ target: companyAiKeys.companyId, set: values });
      // The main and backup keys serve every employee, so both are allowed company-wide.
      const keys = [update.main, update.backup].filter((ref): ref is CompanyAiKeyRef => Boolean(ref));
      if (keys.length) await tx.insert(toolConnectionInstalls).values(keys.map((ref) => ({
        companyId, connectionId: ref.connectionId, targetType: "company" as const, targetId: companyId, createdByUserId: userId,
      }))).onConflictDoNothing();
    });
    return get(companyId);
  }

  /** Ignores earlier main-key failures, so the next run tries the main key again. */
  async function retryMain(companyId: string, userId: string): Promise<CompanyAiKeys> {
    const now = new Date();
    await db.update(companyAiKeys).set({ mainRetriedAt: now, updatedByUserId: userId, updatedAt: now })
      .where(eq(companyAiKeys.companyId, companyId));
    return get(companyId);
  }

  async function bindingFor(companyId: string, ref: CompanyAiKeyRef): Promise<AiConnectionBinding | null> {
    const [connection] = await db.select({ config: toolConnections.config }).from(toolConnections)
      .where(and(eq(toolConnections.companyId, companyId), eq(toolConnections.id, ref.connectionId)));
    const metadata = aiConnectionMetadataSchema.safeParse(connection?.config?.ai);
    if (!metadata.success) return null;
    return { provider: metadata.data.provider, method: metadata.data.method, mode: "shared", connectionId: ref.connectionId, grantId: ref.grantId };
  }

  /** Whether a run on this binding would be moved to a configured backup key. */
  async function coversWithBackup(companyId: string, binding: unknown): Promise<boolean> {
    const parsed = binding && typeof binding === "object" ? binding as Record<string, unknown> : {};
    if (parsed.mode !== "shared" || typeof parsed.grantId !== "string") return false;
    const found = await row(companyId);
    return Boolean(found?.backupGrantId && found.mainGrantId === parsed.grantId);
  }

  /**
   * The key a run should use: the backup while the main key is failing,
   * otherwise null (keep the agent's own key). A backup this agent cannot use
   * is reported, never forced, so the run keeps the main key.
   */
  async function runBinding(input: {
    companyId: string; agentId: string; userId: string | null; adapterType: string;
    binding: AiConnectionBinding; config: Record<string, unknown>;
  }): Promise<{ binding: AiConnectionBinding; failure: NonNullable<CompanyAiKeys["mainFailing"]> } | { skipped: string } | null> {
    if (input.binding.mode !== "shared") return null;
    const found = await row(input.companyId);
    if (!found?.mainGrantId || found.mainGrantId !== input.binding.grantId) return null;
    const backup = refOf(found.backupConnectionId, found.backupGrantId);
    if (!backup) return null;
    const failure = await mainFailure(input.companyId, found);
    if (!failure) return null;
    const binding = await bindingFor(input.companyId, backup);
    if (!binding) return { skipped: "The backup key is no longer available" };
    try {
      await aiConnectionService(db).select({
        companyId: input.companyId, agentId: input.agentId, userId: input.userId, adapterType: input.adapterType,
        binding, model: input.config.model, runnerProvider: input.config.provider, acpxAgent: input.config.acpxAgent,
      });
    } catch (error) {
      return { skipped: error instanceof Error ? error.message : "This agent cannot use the backup key" };
    }
    return { binding, failure };
  }

  return { get, save, retryMain, runBinding, coversWithBackup, mainFailure };
}
