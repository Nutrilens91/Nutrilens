import { beforeEach, describe, expect, it, vi } from "vitest";

/** The scheduled job run (Vercel Cron): closed without a secret, and only the right secret runs jobs. */

const state = vi.hoisted(() => ({ secret: "", runDue: vi.fn(async () => 3) }));
vi.mock("@/server/config", () => ({
  config: {
    get cronSecret() {
      return state.secret;
    },
  },
}));
vi.mock("@/server/jobs", () => ({ runDue: state.runDue }));
vi.mock("@/server/worker", () => ({}));

import { GET } from "./route";

const call = (auth?: string) => GET(new Request("https://app.example/api/cron/jobs", { headers: auth ? { authorization: auth } : {} }));

describe("GET /api/cron/jobs", () => {
  beforeEach(() => {
    state.secret = "s3cret-s3cret-s3cret";
    state.runDue.mockClear();
  });

  it("does not exist when no secret (or a short one) is configured", async () => {
    for (const secret of ["", "short"]) {
      state.secret = secret;
      expect((await call(`Bearer ${secret}`)).status).toBe(404);
    }
    expect(state.runDue).not.toHaveBeenCalled();
  });

  it("refuses a missing or wrong secret without running anything", async () => {
    expect((await call()).status).toBe(401);
    expect((await call("Bearer wrong-wrong-wrong-wrong")).status).toBe(401);
    expect((await call("s3cret-s3cret-s3cret")).status).toBe(401);
    expect(state.runDue).not.toHaveBeenCalled();
  });

  it("runs the due jobs for the right secret and reports only a count", async () => {
    const res = await call("Bearer s3cret-s3cret-s3cret");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ran: 3 });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(state.runDue).toHaveBeenCalledTimes(1);
  });

  it("answers 500 with no detail when a run fails", async () => {
    state.runDue.mockRejectedValueOnce(new Error("connection to db.internal refused"));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await call("Bearer s3cret-s3cret-s3cret");
    err.mockRestore();
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ ok: false });
  });
});
