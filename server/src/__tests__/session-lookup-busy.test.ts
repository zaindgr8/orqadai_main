import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { actorMiddleware } from "../middleware/auth.js";
import { errorHandler } from "../middleware/error-handler.js";

function appRejecting(error: unknown) {
  const app = express();
  app.use(actorMiddleware({} as never, {
    deploymentMode: "authenticated",
    resolveSession: async () => { throw error; },
  }));
  app.get("/api/me", (req, res) => { res.json({ actor: req.actor.type }); });
  app.use(errorHandler);
  return app;
}

describe("session lookup failures", () => {
  it.each([
    ["every connection is taken", Object.assign(new Error("(EMAXCONNSESSION) max clients reached"), { code: "XX000" })],
    ["Better Auth could not read the session", Object.assign(new Error("Failed to get session"), { statusCode: 500, body: { code: "FAILED_TO_GET_SESSION" } })],
  ])("answers 503 rather than signed out when %s", async (_name, error) => {
    const res = await request(appRejecting(error)).get("/api/me");
    expect(res.status).toBe(503);
  });

  it("still treats an invalid session as signed out", async () => {
    const res = await request(appRejecting(new Error("bad cookie"))).get("/api/me");
    expect(res.status).toBe(200);
    expect(res.body.actor).toBe("none");
  });
});
