import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { alternatives, DEFAULT_RULES, type HealthNeeds } from "@nutrilens/rules";
import { connect, eq, migrate, schema, type DbHandle } from "@nutrilens/db";
import { isFresh, nairaToKobo, offerUrlProblem, parseAsOf, parsePartnerInput } from "./offers";
import type { Session } from "./session";

/**
 * Phase 6 partner offers (F11, A5, C1–C4, D9), against an in-memory Postgres (PGlite).
 * Includes the commercial-integrity test (C1): offers can't change scores or alternatives.
 */

process.env.JOBS_INLINE = "0";

const NOW = new Date("2026-11-16T12:00:00Z");
const daysAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);

describe("offer validation (pure)", () => {
  it("accepts only https links on the partner's own site or a subdomain", () => {
    const site = "https://shop.example.ng";
    expect(offerUrlProblem("https://shop.example.ng/p/123", site)).toBeNull();
    expect(offerUrlProblem("https://m.shop.example.ng/p/123", site)).toBeNull();
    expect(offerUrlProblem("http://shop.example.ng/p/123", site)).toMatch(/https/);
    expect(offerUrlProblem("https://evil.example/shop.example.ng", site)).toMatch(/must be on shop\.example\.ng/);
    expect(offerUrlProblem("https://shop.example.ng.evil.example/", site)).toMatch(/must be on/);
    expect(offerUrlProblem("https://notshop.example.ng/", site)).toMatch(/must be on/);
    expect(offerUrlProblem("https://user:pw@shop.example.ng/", site)).toMatch(/password/);
    expect(offerUrlProblem("https://shop.example.ng:8443/", site)).toMatch(/port/);
    expect(offerUrlProblem("javascript:alert(1)", site)).not.toBeNull();
    expect(offerUrlProblem("not a url", site)).not.toBeNull();
  });

  it("prices must be above zero; as_of can't be in the future", () => {
    expect(nairaToKobo("1250")).toBe(125_000);
    expect(nairaToKobo("1,250.50")).toBe(125_050);
    expect(nairaToKobo("₦900")).toBe(90_000);
    for (const bad of ["0", "0.00", "-5", "abc", "", "1.234", "99999999999"]) expect(nairaToKobo(bad)).toBeNull();
    expect(parseAsOf("2026-11-10", NOW)?.toISOString()).toBe("2026-11-10T00:00:00.000Z");
    expect(parseAsOf("2026-11-16T11:00:00Z", NOW)).not.toBeNull();
    expect(parseAsOf("2026-11-17", NOW)).toBeNull();
    expect(parseAsOf("10/11/2026", NOW)).toBeNull();
    expect(isFresh(new Date("2026-11-03T12:00:00Z"), NOW)).toBe(true);
    expect(isFresh(new Date("2026-11-01T12:00:00Z"), NOW)).toBe(false);
  });

  it("partners need an id, a name, an https website and a disclosure", () => {
    const ok = parsePartnerInput({ id: "shop-ng", name: "Shop NG", website: "https://Shop.Example.ng/some/path", disclosure: "We have a paid partnership.", active: "yes" });
    expect(ok.ok && ok.value).toEqual({ id: "shop-ng", name: "Shop NG", website: "https://shop.example.ng", disclosure: "We have a paid partnership.", active: true });
    const bad = parsePartnerInput({ id: "Bad Id", name: "", website: "http://shop.example.ng", disclosure: "short" });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.errors).toHaveLength(4);
  });
});

let h: DbHandle;
let offers: typeof import("./offers");
let results: typeof import("./results");
let catalogue: typeof import("./catalogue");
let admin: Session;
let reviewer: Session;

beforeAll(async () => {
  h = await connect();
  await migrate(h.db);
  (globalThis as unknown as { __nlDb?: Promise<DbHandle> }).__nlDb = Promise.resolve(h);
  catalogue = await import("./catalogue");
  offers = await import("./offers");
  results = await import("./results");
  await catalogue.seedDemoCatalogue(h.db);
  const [a] = await h.db.insert(schema.users).values({ email: "offers-admin@example.com", role: "admin" }).returning();
  const [r] = await h.db.insert(schema.users).values({ email: "offers-reviewer@example.com", role: "reviewer" }).returning();
  admin = { sessionId: a!.id, userId: a!.id, role: "admin", onboarded: true, mfaFresh: true };
  reviewer = { sessionId: r!.id, userId: r!.id, role: "reviewer", onboarded: true, mfaFresh: true };
}, 60_000);

afterAll(async () => h?.close());

describe("partners and price import (A5)", () => {
  it("only admins manage partners; every change is audited", async () => {
    const input = { id: "shop-ng", name: "Shop NG", website: "https://shop.example.ng", disclosure: "NutriLens has a paid partnership with Shop NG.", active: true };
    expect(await offers.savePartner(reviewer, input, "create")).toEqual({ ok: false, error: "Only admins can manage partners." });
    expect(await offers.savePartner(admin, input, "create")).toEqual({ ok: true });
    expect((await offers.savePartner(admin, input, "create")).ok).toBe(false);
    expect(await offers.savePartner(admin, { ...input, id: "market-ng", name: "Market NG", website: "https://market.example.ng" }, "create")).toEqual({ ok: true });
    const log = await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "partner.created"));
    expect(log.map((l) => l.target).sort()).toEqual(["partner:market-ng", "partner:shop-ng"]);
  });

  it("imports valid rows, refuses bad ones line by line, and upserts by partner + product", async () => {
    const csv = [
      "partner_id,barcode,product_id,price_naira,url,as_of",
      `shop-ng,2000000000015,,1200,https://shop.example.ng/noodles,${daysAgo(1)}`, // noodles by barcode
      `market-ng,,noodles,950,https://www.market.example.ng/n,${daysAgo(2)}`, // cheaper, by id
      `market-ng,,noodlesB,800,https://market.example.ng/b,${daysAgo(20)}`, // too old to show
      `shop-ng,,noodlesC,500,http://shop.example.ng/c,${daysAgo(1)}`, // http
      `shop-ng,,noodlesC,500,https://evil.example/c,${daysAgo(1)}`, // other host
      `shop-ng,,noodlesC,0,https://shop.example.ng/c,${daysAgo(1)}`, // price 0
      `shop-ng,,noodlesC,500,https://shop.example.ng/c,2999-01-01`, // future
      `nobody,,noodlesC,500,https://shop.example.ng/c,${daysAgo(1)}`, // unknown partner
      `shop-ng,,no-such-product,500,https://shop.example.ng/c,${daysAgo(1)}`, // unknown product
    ].join("\n");
    expect(await offers.importOffers(reviewer, csv)).toEqual({ error: "Only admins can import prices." });
    const r = await offers.importOffers(admin, csv);
    if ("error" in r) throw new Error(r.error);
    expect(r.imported).toBe(3);
    expect(r.problems).toHaveLength(6);
    expect(r.problems.join("\n")).toMatch(/Line 5: url must start with https/);
    expect(r.problems.join("\n")).toMatch(/Line 6: url must be on shop\.example\.ng/);
    expect(r.problems.join("\n")).toMatch(/Line 7: price_naira/);
    expect(r.problems.join("\n")).toMatch(/Line 8: as_of/);
    expect(r.problems.join("\n")).toMatch(/Line 9: unknown partner_id/);
    expect(r.problems.join("\n")).toMatch(/Line 10: no product with id no-such-product/);

    // A newer price for the same partner + product replaces the old one.
    const again = await offers.importOffers(admin, `partner_id,product_id,price_naira,url,as_of\nshop-ng,noodles,1100,https://shop.example.ng/noodles2,${daysAgo(0)}`);
    expect("error" in again ? again.error : again.imported).toBe(1);
    const rows = await h.db.select().from(schema.offers).where(eq(schema.offers.productId, "noodles"));
    expect(rows).toHaveLength(2);
    expect(rows.find((x) => x.partnerId === "shop-ng")?.priceKobo).toBe(110_000);
    expect((await h.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "offer.imported"))).length).toBe(4);
  });

  it("shows fresh offers from active partners, cheapest first; never the URL", async () => {
    const list = await offers.offersForProduct("noodles");
    expect(list.map((o) => [o.partnerName, o.priceKobo])).toEqual([
      ["Market NG", 95_000],
      ["Shop NG", 110_000],
    ]);
    expect(JSON.stringify(list)).not.toContain("https://");
    expect(await offers.offersForProduct("noodlesB")).toEqual([]); // 20 days old: hidden (D9)
  });

  it("/go targets: only the stored URL of a live offer", async () => {
    const [shop] = await offers.offersForProduct("noodles").then((l) => l.filter((o) => o.partnerName === "Shop NG"));
    expect(await offers.offerTarget(shop!.id)).toBe("https://shop.example.ng/noodles2");
    const [stale] = await h.db.select().from(schema.offers).where(eq(schema.offers.productId, "noodlesB"));
    expect(await offers.offerTarget(stale!.id)).toBeNull();
    expect(await offers.offerTarget("https://evil.example")).toBeNull();
    expect(await offers.offerTarget("00000000-0000-0000-0000-000000000000")).toBeNull();

    // Turning off the partner hides its offers at once.
    const p = (await offers.getPartner("shop-ng"))!;
    await offers.savePartner(admin, { ...p, active: false }, "edit");
    expect(await offers.offerTarget(shop!.id)).toBeNull();
    expect((await offers.offersForProduct("noodles")).map((o) => o.partnerName)).toEqual(["Market NG"]);
    await offers.savePartner(admin, { ...p, active: true }, "edit");

    // Turning off one offer hides just that one.
    expect(await offers.setOfferActive(admin, shop!.id, false)).toBe(true);
    expect(await offers.offerTarget(shop!.id)).toBeNull();
    expect(await offers.setOfferActive(admin, shop!.id, true)).toBe(true);
  });

  it("counts clicks per offer per day with no user data", async () => {
    const [o] = await offers.offersForProduct("noodles");
    await offers.countClick(o!.id);
    await offers.countClick(o!.id);
    const rows = await h.db.select().from(schema.offerClicks).where(eq(schema.offerClicks.offerId, o!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.count).toBe(2);
    expect(Object.keys(rows[0]!).sort()).toEqual(["count", "day", "offerId"]);
    const listed = await offers.adminListOffers();
    expect(listed.find((x) => x.o.id === o!.id)?.clicks).toBe(2);
  });
});

describe("C1: offers can't change scores or alternatives", () => {
  const NEEDS: HealthNeeds = { conditions: ["hypertension"], sensitivities: [], customAvoid: [] };
  const strip = (r: Awaited<ReturnType<typeof results.buildResult>>) => ({ assessment: r.assessment, generalScore: r.generalScore, alternatives: r.alternatives, chips: r.chips });

  it("results are identical with and without offers in the database", async () => {
    const product = (await catalogue.getProduct("noodles"))!;
    await h.db.delete(schema.offerClicks);
    await h.db.delete(schema.offers);
    // Different user ids → different cache keys, so each result is computed afresh.
    const without = strip(await results.buildResult(product, NEEDS, "11111111-1111-1111-1111-111111111111", "view"));

    // Very cheap offers for the worst option, a pricey one for the best: none of it may matter.
    await offers.importOffers(
      admin,
      [
        "partner_id,product_id,price_naira,url,as_of",
        `shop-ng,noodles,1,https://shop.example.ng/a,${daysAgo(0)}`,
        `shop-ng,noodlesB,9999999,https://shop.example.ng/b,${daysAgo(0)}`,
        `market-ng,noodlesC,1,https://market.example.ng/c,${daysAgo(0)}`,
      ].join("\n"),
    );
    expect((await offers.offersForProduct("noodles")).length).toBe(1);
    const withOffers = strip(await results.buildResult(product, NEEDS, "22222222-2222-2222-2222-222222222222", "view"));
    expect(withOffers).toEqual(without);
    expect(without.alternatives.length).toBeGreaterThan(0);

    // And the ranking function itself only takes products: same answer from the same inputs.
    const candidates = await catalogue.categoryProducts(product.categoryId, { verifiedOnly: true });
    for (const c of candidates) expect(Object.keys(c).some((k) => /price|offer|commission|partner/i.test(k))).toBe(false);
    expect(alternatives(product, candidates, NEEDS, DEFAULT_RULES)).toEqual(alternatives(product, candidates, NEEDS, DEFAULT_RULES));
  });

  it("the ranking code never imports offer data", () => {
    const resultsSrc = readFileSync(new URL("./results.ts", import.meta.url), "utf8");
    const altSrc = readFileSync(new URL("../../../../packages/rules/src/alternatives.ts", import.meta.url), "utf8");
    for (const src of [resultsSrc, altSrc]) {
      expect(src).not.toMatch(/from\s+["'][^"']*offers["']/);
      expect(src).not.toMatch(/schema\.(offers|partners|offerClicks)/);
    }
  });
});
