import fs from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { catalogManifest, catalogTeams, resolveCatalogTeamRef } from "./index.js";
import { asBoolean, asString, parseFrontmatterMarkdown } from "./frontmatter.js";
import type { CatalogTeam } from "./types.js";

const EXPECTED_BUNDLED_KEYS = [
  "paperclipai/bundled/company-defaults/core-exec-team",
  "paperclipai/bundled/product/product-design",
  "paperclipai/bundled/software-development/product-engineering",
];

const EXPECTED_OPTIONAL_KEYS = [
  "paperclipai/optional/communications/speko-company-phone-agent",
  "paperclipai/optional/content/content-machine",
  "paperclipai/optional/industry/clinic",
  "paperclipai/optional/industry/consultancy",
  "paperclipai/optional/industry/ecommerce",
  "paperclipai/optional/industry/education-and-coaching",
  "paperclipai/optional/industry/marketing-agency",
  "paperclipai/optional/industry/real-estate",
  "paperclipai/optional/industry/restaurant",
  "paperclipai/optional/industry/salon-and-spa",
  "paperclipai/optional/marketing/sales-marketing",
];

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

describe("shipped teams catalog", () => {
  it("ships the expected bundled and optional team fixtures", () => {
    const bundledKeys = catalogTeams
      .filter((team) => team.kind === "bundled")
      .map((team) => team.key)
      .sort();
    const optionalKeys = catalogTeams
      .filter((team) => team.kind === "optional")
      .map((team) => team.key)
      .sort();

    expect(bundledKeys).toEqual(EXPECTED_BUNDLED_KEYS);
    expect(optionalKeys).toEqual(EXPECTED_OPTIONAL_KEYS);
  });

  it("keeps every shipped team free of executable scripts and external sources in Phase B", () => {
    const risky = catalogTeams.filter(
      (team) => team.trustLevel === "scripts_executables" || team.trustLevel === "external_sources",
    );
    expect(risky, formatViolations("script-bearing or external-source teams require later security review", risky)).toEqual([]);
  });

  it("populates browse/search-relevant fields for every shipped team", () => {
    const issues: string[] = [];
    for (const team of catalogTeams) {
      if (team.compatibility !== "compatible") {
        issues.push(`${team.key} compatibility=${team.compatibility}`);
      }
      if (!team.description || team.description.length < 40) {
        issues.push(`${team.key} description must be at least 40 characters for catalog browse/search`);
      }
      if (team.recommendedForCompanyTypes.length === 0) {
        issues.push(`${team.key} must list recommendedForCompanyTypes`);
      }
      if (team.tags.length === 0) {
        issues.push(`${team.key} must list tags`);
      }
      if (team.rootAgentSlugs.length === 0) {
        issues.push(`${team.key} must list a root agent slug`);
      }
    }
    expect(issues).toEqual([]);
  });

  it("uses canonical paperclipai keys derived from kind/category/slug", () => {
    const violations: string[] = [];
    for (const team of catalogTeams) {
      const expectedKey = `paperclipai/${team.kind}/${team.category}/${team.slug}`;
      const expectedId = `paperclipai:${team.kind}:${team.category}:${team.slug}`;
      if (team.key !== expectedKey) violations.push(`${team.key} should be ${expectedKey}`);
      if (team.id !== expectedId) violations.push(`${team.id} should be ${expectedId}`);
    }
    expect(violations).toEqual([]);
  });

  it("exposes a stable manifest header for downstream consumers", () => {
    expect(catalogManifest.schemaVersion).toBe(1);
    expect(catalogManifest.packageName).toBe("@paperclipai/teams-catalog");
    expect(catalogTeams.length).toBe(EXPECTED_BUNDLED_KEYS.length + EXPECTED_OPTIONAL_KEYS.length);
  });

  it("resolves shipped teams by id, key, and unique slug", () => {
    const sample = catalogTeams.find((team) => team.key === "paperclipai/bundled/company-defaults/core-exec-team");
    expect(sample, "expected core-exec-team to ship in the bundled catalog").toBeDefined();
    if (!sample) return;

    expect(resolveCatalogTeamRef(sample.id)).toMatchObject({ key: sample.key });
    expect(resolveCatalogTeamRef(sample.key)).toMatchObject({ key: sample.key });
    expect(resolveCatalogTeamRef(sample.slug)).toMatchObject({ key: sample.key });
  });

  it("preserves shipped agent roles, reporting lines, and skill assignments", () => {
    const expected = {
      "core-exec-team/ceo": { role: "ceo", reportsTo: null, skills: ["task-planning", "issue-triage"] },
      "core-exec-team/cto": { role: "engineering-manager", reportsTo: "ceo", skills: ["github-pr-workflow", "task-planning"] },
      "core-exec-team/qa": { role: "qa", reportsTo: "cto", skills: ["qa-acceptance"] },
      "product-engineering/cto": { role: "engineering-manager", reportsTo: null, skills: ["github-pr-workflow", "task-planning", "doc-maintenance"] },
      "product-engineering/qa": { role: "qa", reportsTo: "cto", skills: ["qa-acceptance"] },
      "product-engineering/senior-coder": { role: "engineer", reportsTo: "cto", skills: ["github-pr-workflow", "doc-maintenance"] },
      "product-design/ux-designer": { role: "designer", reportsTo: null, skills: ["wireframe", "design-critique", "task-planning"] },
      "speko-company-phone-agent/speko-company-phone-agent": { role: "general", reportsTo: null, skills: undefined },
      "content-machine/content-lead": { role: "content-strategist", reportsTo: null, skills: ["content-calendar"] },
      "sales-marketing/sales-marketing-lead": { role: "cmo", reportsTo: null, skills: ["business-profile", "marketing-calendar"] },
      "sales-marketing/market-researcher": { role: "researcher", reportsTo: "sales-marketing-lead", skills: ["business-profile", "market-brief"] },
      "sales-marketing/content-writer": { role: "general", reportsTo: "sales-marketing-lead", skills: ["business-profile", "content-drafting"] },
      "sales-marketing/sales-rep": { role: "general", reportsTo: "sales-marketing-lead", skills: ["business-profile", "outreach-drafting"] },
      "clinic/health-content-writer": { role: "general", reportsTo: "practice-manager", skills: ["clinic-profile"] },
      "clinic/patient-coordinator": { role: "general", reportsTo: "practice-manager", skills: ["clinic-profile",  "patient-messages"] },
      "clinic/practice-manager": { role: "general", reportsTo: null, skills: ["clinic-profile",  "patient-messages"] },
      "clinic/reviews-specialist": { role: "general", reportsTo: "practice-manager", skills: ["clinic-profile",  "patient-messages"] },
      "consultancy/business-development": { role: "general", reportsTo: "practice-lead", skills: ["consultancy-profile",  "prospect-research"] },
      "consultancy/practice-lead": { role: "general", reportsTo: null, skills: ["consultancy-profile",  "proposal-writing"] },
      "consultancy/research-analyst": { role: "researcher", reportsTo: "practice-lead", skills: ["consultancy-profile",  "prospect-research"] },
      "consultancy/thought-leadership-writer": { role: "general", reportsTo: "practice-lead", skills: ["consultancy-profile"] },
      "ecommerce/customer-support": { role: "general", reportsTo: "store-manager", skills: ["ecommerce-profile",  "customer-replies"] },
      "ecommerce/product-copywriter": { role: "general", reportsTo: "store-manager", skills: ["ecommerce-profile",  "product-page-writing"] },
      "ecommerce/store-analyst": { role: "researcher", reportsTo: "store-manager", skills: ["ecommerce-profile"] },
      "ecommerce/store-manager": { role: "general", reportsTo: null, skills: ["ecommerce-profile",  "promotion-planning"] },
      "education-and-coaching/community-and-content": { role: "general", reportsTo: "program-director", skills: ["education-and-coaching-profile"] },
      "education-and-coaching/curriculum-designer": { role: "general", reportsTo: "program-director", skills: ["education-and-coaching-profile",  "lesson-planning"] },
      "education-and-coaching/enrolment-advisor": { role: "general", reportsTo: "program-director", skills: ["education-and-coaching-profile"] },
      "education-and-coaching/program-director": { role: "general", reportsTo: null, skills: ["education-and-coaching-profile",  "lesson-planning"] },
      "marketing-agency/account-director": { role: "general", reportsTo: null, skills: ["marketing-agency-profile",  "client-reporting"] },
      "marketing-agency/campaign-creator": { role: "general", reportsTo: "account-director", skills: ["marketing-agency-profile"] },
      "marketing-agency/new-business": { role: "general", reportsTo: "account-director", skills: ["marketing-agency-profile"] },
      "marketing-agency/performance-analyst": { role: "researcher", reportsTo: "account-director", skills: ["marketing-agency-profile",  "client-reporting"] },
      "real-estate/lead-coordinator": { role: "general", reportsTo: "real-estate-lead", skills: ["real-estate-profile",  "enquiry-follow-up"] },
      "real-estate/listing-writer": { role: "general", reportsTo: "real-estate-lead", skills: ["real-estate-profile",  "listing-writing"] },
      "real-estate/market-analyst": { role: "researcher", reportsTo: "real-estate-lead", skills: ["real-estate-profile"] },
      "real-estate/real-estate-lead": { role: "general", reportsTo: null, skills: ["real-estate-profile",  "listing-writing"] },
      "restaurant/guest-relations": { role: "general", reportsTo: "restaurant-manager", skills: ["restaurant-profile",  "review-replies"] },
      "restaurant/local-insights": { role: "researcher", reportsTo: "restaurant-manager", skills: ["restaurant-profile"] },
      "restaurant/restaurant-manager": { role: "general", reportsTo: null, skills: ["restaurant-profile",  "menu-and-specials"] },
      "restaurant/social-media-lead": { role: "general", reportsTo: "restaurant-manager", skills: ["restaurant-profile",  "menu-and-specials"] },
      "salon-and-spa/booking-coordinator": { role: "general", reportsTo: "studio-manager", skills: ["salon-and-spa-profile",  "client-messages"] },
      "salon-and-spa/client-care": { role: "general", reportsTo: "studio-manager", skills: ["salon-and-spa-profile",  "client-messages"] },
      "salon-and-spa/social-media-creator": { role: "general", reportsTo: "studio-manager", skills: ["salon-and-spa-profile"] },
      "salon-and-spa/studio-manager": { role: "general", reportsTo: null, skills: ["salon-and-spa-profile",  "client-messages"] },
    };
    const observed: Record<string, unknown> = {};
    for (const team of catalogTeams) {
      for (const file of team.files.filter((entry) => entry.kind === "agent")) {
        const raw = fs.readFileSync(path.join(PACKAGE_DIR, team.path, file.path));
        const { frontmatter } = parseFrontmatterMarkdown(raw.toString("utf8"));
        observed[`${team.slug}/${frontmatter.slug}`] = {
          role: frontmatter.role,
          reportsTo: frontmatter.reportsTo,
          skills: frontmatter.skills,
        };
        // An edited role file must also regenerate its distributable manifest.
        expect(file.sizeBytes, `${team.key}/${file.path}`).toBe(raw.byteLength);
        expect(file.sha256, `${team.key}/${file.path}`).toBe(createHash("sha256").update(raw).digest("hex"));
      }
    }
    expect(observed).toEqual(expected);
  });

  it("declares a valid project for every shipped recurring task", () => {
    const issues: string[] = [];

    for (const team of catalogTeams) {
      for (const file of team.files.filter((entry) => entry.kind === "task")) {
        const absolutePath = path.join(PACKAGE_DIR, team.path, file.path);
        const parsed = parseFrontmatterMarkdown(fs.readFileSync(absolutePath, "utf8"));
        if (!asBoolean(parsed.frontmatter.recurring)) continue;

        const project = asString(parsed.frontmatter.project);
        if (!project) {
          issues.push(`${team.key}/${file.path} recurring task must declare a project`);
          continue;
        }
        if (!team.projectSlugs.includes(project)) {
          issues.push(`${team.key}/${file.path} project=${project} must match a team project`);
        }
      }
    }

    expect(issues).toEqual([]);
  });
});

function formatViolations(label: string, teams: CatalogTeam[]) {
  if (teams.length === 0) return label;
  const detail = teams.map((team) => `${team.key} (${team.trustLevel})`).join(", ");
  return `${label}: ${detail}`;
}
