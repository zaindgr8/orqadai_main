import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { agents, companies, createDb, issues, routineTriggers, routines } from "@paperclipai/db";
import {
  getEmbeddedPostgresTestSupport,
  startEmbeddedPostgresTestDatabase,
} from "./helpers/embedded-postgres.js";
import { teamsCatalogService } from "../services/teams-catalog.js";

const support = await getEmbeddedPostgresTestSupport();

const INDUSTRY_TEAMS = [
  "real-estate",
  "ecommerce",
  "restaurant",
  "consultancy",
  "clinic",
  "salon-and-spa",
  "marketing-agency",
  "education-and-coaching",
];

describe.skipIf(!support.supported)("industry catalog teams", () => {
  let tempDb: Awaited<ReturnType<typeof startEmbeddedPostgresTestDatabase>> | null = null;
  let db!: ReturnType<typeof createDb>;

  beforeAll(async () => {
    tempDb = await startEmbeddedPostgresTestDatabase("paperclip-industry-teams-");
    db = createDb(tempDb.connectionString);
  }, 30_000);

  afterAll(async () => {
    await tempDb?.cleanup();
  });

  it.each(INDUSTRY_TEAMS)("installs %s as one lead and three reports, with every routine paused", async (slug) => {
    const [company] = await db.insert(companies).values({ name: `${slug} Co`, issuePrefix: slug.slice(0, 4).toUpperCase() }).returning();
    const result = await teamsCatalogService(db).installCatalogTeam(company!.id, slug, {
      actor: { actorType: "user", actorId: "owner-1", userId: "owner-1" },
    });
    expect(result.warnings.filter((warning) => warning.includes("schemaVersion"))).toEqual([]);

    const rows = await db.select().from(agents).where(eq(agents.companyId, company!.id));
    expect(rows).toHaveLength(4);
    const leads = rows.filter((agent) => agent.reportsTo === null);
    expect(leads).toHaveLength(1);
    expect(rows.filter((agent) => agent.reportsTo === leads[0]!.id)).toHaveLength(3);

    const teamRoutines = await db.select().from(routines).where(eq(routines.companyId, company!.id));
    const triggers = await db.select().from(routineTriggers).where(eq(routineTriggers.companyId, company!.id));
    expect(teamRoutines.length).toBeGreaterThanOrEqual(3);
    // Adding a team must not start spending: the owner switches each routine on.
    expect(teamRoutines.every((routine) => routine.status === "paused")).toBe(true);
    expect(triggers).toHaveLength(teamRoutines.length);

    const companyTasks = await db.select().from(issues).where(eq(issues.companyId, company!.id));
    expect(companyTasks.find((task) => task.title === "Learn our business")).toMatchObject({
      status: "backlog",
      assigneeAgentId: leads[0]!.id,
    });
  }, 60_000);
});
