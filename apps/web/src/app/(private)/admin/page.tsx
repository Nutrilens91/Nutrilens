import type { Metadata } from "next";
import Link from "next/link";
import a from "@/components/admin.module.css";
import s from "@/components/ui.module.css";
import { catalogueStats, listPending } from "@/server/catalogue-admin";
import { catalogueCounts, COUNT_LABEL } from "@/server/catalogue-counts";
import { launchGates } from "@/server/launch-gates";
import { audit } from "@/server/ops";
import { reviewQueue } from "@/server/review";
import { requireStaff } from "@/server/session";

export const metadata: Metadata = { title: "Reviewer dashboard", robots: { index: false } };

/** Launch targets (IMPLEMENTATION_PLAN.md §6), shown against the live numbers. */
const VERIFIED_GATE = 500;
const NOT_FOUND_GATE = 0.35;
const PENDING_LIMIT = 50;

const dateTime = (d: Date) => d.toLocaleString("en-NG", { dateStyle: "medium", timeStyle: "short" });
const date = (d: Date) => d.toLocaleDateString("en-NG", { dateStyle: "medium" });
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pct = (n: number) => Math.max(0, Math.min(100, n));

function Icon({ d, size = 18 }: { d: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

const ICON = {
  inbox: "M22 12h-6l-2 3h-4l-2-3H2M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z",
  eyes: "M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  check: "M20 6L9 17l-5-5",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-3.5-3.5",
  arrow: "M5 12h14M13 6l6 6-6 6",
  alert: "M12 9v4M12 17h.01M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z",
  plus: "M12 5v14M5 12h14",
  upload: "M12 3v12M7 10l5 5 5-5M5 21h14",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  rules: "M9 11l3 3 8-8M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9",
  log: "M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9zM14 3v6h6M8 13h8M8 17h5",
  users: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  tag: "M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01",
  flag: "M4 21V4M4 4h13l-2 4 2 4H4",
} as const;

/** Staff only, with fresh two-step verification (S5). */
export default async function AdminPage() {
  const session = await requireStaff();
  await audit("admin.accessed", { actorId: session.userId });
  const [stats, counts, pending, queue, gates] = await Promise.all([
    catalogueStats(),
    catalogueCounts(),
    listPending(PENDING_LIMIT),
    reviewQueue(session),
    // Readiness is a summary here; the dashboard still works if it can't be computed.
    launchGates().catch(() => null),
  ]);

  // ---- Derived numbers
  // One definition of each figure (catalogue-counts.ts), as on Verify, Coverage and Launch gates.
  const verified = counts.packChecked;
  const rate = stats.lookups.notFoundRate;
  const rateOk = rate !== null && rate < NOT_FOUND_GATE;

  const urgent = queue.filter((i) => i.urgent);
  const firstUrgent = urgent[0];
  const reports = queue.filter((i) => i.type === "report").length;
  const submissions = queue.length - reports;
  const mine = queue.filter((i) => i.claimedByMe).length;
  const open = queue.filter((i) => !i.claimedBy);

  // Second reviews you can do come first: your own drafts need someone else.
  const reviewable = pending.filter(({ v }) => v.createdBy !== session.userId);
  const nextVersion = reviewable[0];
  const ordered = [...reviewable, ...pending.filter(({ v }) => v.createdBy === session.userId)];
  const pendingLabel = pending.length >= PENDING_LIMIT ? `${PENDING_LIMIT}+` : String(pending.length);

  const lookupsTotal = stats.lookups.hit + stats.lookups.offHit + stats.lookups.miss + stats.lookups.invalid;
  const segments = [
    { label: "Found", n: stats.lookups.hit, cls: a.fillGood },
    { label: "Via Open Food Facts", n: stats.lookups.offHit, cls: a.fillTeal },
    { label: "Not found", n: stats.lookups.miss, cls: a.fillWarn },
    { label: "Mistyped", n: stats.lookups.invalid, cls: a.fillGrey },
  ];
  let cursor = 0;
  const bars = segments.map((g) => {
    const w = lookupsTotal ? (g.n / lookupsTotal) * 100 : 0;
    const x = cursor;
    cursor += w;
    return { ...g, x, w };
  });

  const gatesMet = gates ? gates.gates.filter((g) => g.status === "met").length : 0;
  const gatesTotal = gates?.gates.length ?? 0;
  const gatesOpen = gates ? gates.gates.filter((g) => g.status !== "met") : [];
  const ringC = 2 * Math.PI * 32;
  const ringDash = gatesTotal ? (gatesMet / gatesTotal) * ringC : 0;

  // ---- The one sentence that says what to do next
  const next =
    urgent.length > 0
      ? `${plural(urgent.length, "safety report")} first, then ${plural(queue.length - urgent.length, "other item")} in the queue.`
      : queue.length > 0
        ? `${plural(queue.length, "item")} in the review queue${open.length < queue.length ? `, ${open.length} unclaimed` : ""}.`
        : reviewable.length > 0
          ? `The queue is clear. ${plural(reviewable.length, "product version")} ${reviewable.length === 1 ? "is" : "are"} waiting for your second review.`
          : "All caught up. A good moment to seed the most-scanned barcodes we don't have.";

  const today = new Date().toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long" });
  const admin = session.role === "admin";

  return (
    <div className={s.pageWide}>
      {/* ---- Header: where you are and the next action */}
      <header className={a.hero}>
        <div className={a.heroText}>
          <p className={a.eyebrow}>
            <span>{today}</span>
            <span aria-hidden="true">·</span>
            <span className={admin ? a.roleAdmin : a.roleReviewer}>Signed in as {session.role}</span>
          </p>
          <h1 className={s.h1}>Reviewer dashboard</h1>
          <p className={s.lead}>{next}</p>
        </div>
        <div className={a.heroActions}>
          {queue.length > 0 ? (
            <Link href="/admin/queue" className={s.btn}>
              Start reviewing
              <Icon d={ICON.arrow} />
            </Link>
          ) : nextVersion ? (
            <Link href={`/admin/products/${nextVersion.v.productId}`} className={s.btn}>
              Review next version
              <Icon d={ICON.arrow} />
            </Link>
          ) : (
            <Link href="/admin/off" className={s.btn}>
              Add from Open Food Facts
              <Icon d={ICON.arrow} />
            </Link>
          )}
          <Link href="/admin/products/new" className={s.btnSecondary}>
            <Icon d={ICON.plus} />
            New product
          </Link>
        </div>
      </header>

      {firstUrgent && (
        <Link href={`/admin/queue/reports/${firstUrgent.id}`} className={a.alert}>
          <span className={a.alertIcon}>
            <Icon d={ICON.alert} />
          </span>
          <span className={a.alertText}>
            {plural(urgent.length, "allergen report")} waiting. These are safety issues: open the oldest now.
          </span>
          <Icon d={ICON.arrow} />
        </Link>
      )}

      {/* ---- Key numbers */}
      <ul className={a.kpis} aria-label="Key numbers">
        <li>
          <Link href="/admin/queue" className={a.kpi}>
            <span className={a.kpiHead}>
              <span className={a.kpiLabel}>Review queue</span>
              <span className={a.kpiIcon}>
                <Icon d={ICON.inbox} />
              </span>
            </span>
            <span className={a.kpiValue}>{queue.length}</span>
            <span className={a.kpiSub}>
              {plural(submissions, "submission")} · {plural(reports, "report")}
              {mine > 0 ? ` · ${mine} claimed by you` : ""}
            </span>
            <span className={a.kpiFoot}>
              {urgent.length > 0 ? <span className={s.urgent}>{urgent.length} safety</span> : <span>Open queue</span>}
              <Icon d={ICON.arrow} size={16} />
            </span>
          </Link>
        </li>
        <li>
          <a href="#second-review" className={a.kpi}>
            <span className={a.kpiHead}>
              <span className={a.kpiLabel}>Waiting for a second reviewer</span>
              <span className={a.kpiIcon}>
                <Icon d={ICON.eyes} />
              </span>
            </span>
            <span className={a.kpiValue}>{pendingLabel}</span>
            <span className={a.kpiSub}>
              {reviewable.length === pending.length
                ? `${plural(reviewable.length, "version")} you can approve`
                : `${reviewable.length} you can approve · ${pending.length - reviewable.length} yours, need someone else`}
            </span>
            <span className={a.kpiFoot}>
              <span>See list</span>
              <Icon d={ICON.arrow} size={16} />
            </span>
          </a>
        </li>
        <li>
          <Link href="/admin/products?status=verified" className={a.kpi}>
            <span className={a.kpiHead}>
              <span className={a.kpiLabel}>{COUNT_LABEL.packChecked}</span>
              <span className={a.kpiIcon}>
                <Icon d={ICON.check} />
              </span>
            </span>
            <span className={a.kpiValue}>
              {verified}
              <span className={a.kpiOf}>/ {VERIFIED_GATE}</span>
            </span>
            <svg className={a.bar} role="img" aria-label={`${Math.round((verified / VERIFIED_GATE) * 100)}% of the launch gate`}>
              <rect width="100%" height="100%" className={a.track} />
              <rect width={`${pct((verified / VERIFIED_GATE) * 100)}%`} height="100%" className={verified >= VERIFIED_GATE ? a.fillGood : a.fillTeal} />
            </svg>
            <span className={a.kpiSub}>
              {counts.live} live · {counts.notYetChecked} not yet checked · {counts.pending} new, awaiting review
            </span>
          </Link>
        </li>
        <li>
          <div className={a.kpi}>
            <span className={a.kpiHead}>
              <span className={a.kpiLabel}>Not-found rate, last 7 days</span>
              <span className={a.kpiIcon}>
                <Icon d={ICON.search} />
              </span>
            </span>
            <span className={a.kpiValue}>
              {rate === null ? "–" : `${Math.round(rate * 100)}%`}
              <span className={a.kpiOf}>gate &lt; {NOT_FOUND_GATE * 100}%</span>
            </span>
            <svg className={a.bar} role="img" aria-label={rate === null ? "No lookups yet" : `${Math.round(rate * 100)}% not found; the gate is under 35%`}>
              <rect width="100%" height="100%" className={a.track} />
              {rate !== null && <rect width={`${pct(rate * 100)}%`} height="100%" className={rateOk ? a.fillGood : a.fillWarn} />}
              <rect x={`${NOT_FOUND_GATE * 100}%`} width="2" height="100%" className={a.gateTick} />
            </svg>
            <span className={a.kpiSub}>
              {rate === null ? "No lookups recorded yet." : rateOk ? "Under the beta gate." : "Above the beta gate: seed the misses below."}
            </span>
          </div>
        </li>
      </ul>

      <div className={s.split}>
        <div className={s.splitMain}>
          {/* ---- Second review */}
          <section className={a.panel} aria-labelledby="second-review">
            <div className={a.panelHead}>
              <h2 id="second-review" className={a.panelTitle}>
                Waiting for a second reviewer <span className={a.count}>{pendingLabel}</span>
              </h2>
              <span className={s.note}>Yours are listed last: someone else must approve them.</span>
            </div>
            {ordered.length === 0 ? (
              <p className={a.empty}>
                <Icon d={ICON.check} /> Nothing waiting.
              </p>
            ) : (
              <ul className={a.rows}>
                {ordered.map(({ v, by }) => {
                  const own = v.createdBy === session.userId;
                  return (
                    <li key={v.id}>
                      <Link href={`/admin/products/${v.productId}`} className={a.rowLink}>
                        <span className={a.rowAvatar} aria-hidden="true">
                          {(v.name || "?").trim().charAt(0).toUpperCase()}
                        </span>
                        <span className={a.rowMain}>
                          <span className={a.rowTitle}>
                            {v.name} <span className={a.rowSub}>v{v.versionNo}</span>
                          </span>
                          <span className={a.rowSub}>
                            {v.brand} · by {own ? "you" : (by ?? "a deleted account")} · {dateTime(v.createdAt)}
                            {v.verifies ? " · to verify" : ""}
                          </span>
                        </span>
                        <span className={a.rowEnd}>
                          {own ? <span className={`${s.pill} ${s.neutral}`}>Needs someone else</span> : <span className={`${s.pill} ${s.good}`}>Ready for you</span>}
                          <Icon d={ICON.arrow} size={16} />
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* ---- Seeding to-do list */}
          <section className={a.panel} aria-labelledby="misses">
            <div className={a.panelHead}>
              <h2 id="misses" className={a.panelTitle}>
                Most-scanned barcodes we don&apos;t have <span className={a.count}>{stats.topMisses.length}</span>
              </h2>
              {stats.topMisses.length > 1 && (
                <Link className={a.panelLink} href={`/admin/off?barcodes=${stats.topMisses.map((m) => m.barcode).join(",")}#barcodes`}>
                  Try all on Open Food Facts
                </Link>
              )}
            </div>
            <p className={s.note}>The seeding sprint&apos;s to-do list (D8). No user data is stored with these.</p>
            {stats.topMisses.length === 0 ? (
              <p className={a.empty}>
                <Icon d={ICON.check} /> None yet.
              </p>
            ) : (
              <ul className={a.rows}>
                {stats.topMisses.map((m, i) => (
                  <li key={m.barcode}>
                    <div className={a.rowStatic}>
                      <span className={a.rowAvatar} aria-hidden="true">
                        {i + 1}
                      </span>
                      <span className={a.rowMain}>
                        <span className={`${a.rowTitle} ${s.mono}`}>{m.barcode}</span>
                        <span className={a.rowSub}>
                          Scanned {m.count}× · last {date(m.lastAt)}
                        </span>
                      </span>
                      <span className={a.rowActions}>
                        <Link className={a.miniBtn} href={`/admin/off?barcodes=${m.barcode}#barcodes`} aria-label={`Look up ${m.barcode} on Open Food Facts`}>
                          Open Food Facts
                        </Link>
                        <Link className={a.miniBtnPrimary} href={`/admin/products/new?barcode=${m.barcode}`} aria-label={`Add ${m.barcode} by hand`}>
                          Add by hand
                        </Link>
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className={s.splitAside} aria-label="Health and tools">
          {/* ---- Launch readiness */}
          <section className={a.panel} aria-labelledby="readiness">
            <div className={a.panelHead}>
              <h2 id="readiness" className={a.panelTitle}>
                Launch readiness
              </h2>
              <Link className={a.panelLink} href="/admin/launch">
                Launch gates
              </Link>
            </div>
            {gates ? (
              <>
                <div className={a.readiness}>
                  <svg className={a.ring} viewBox="0 0 76 76" role="img" aria-label={`${gatesMet} of ${gatesTotal} gates met`}>
                    <circle cx="38" cy="38" r="32" className={a.ringTrack} />
                    <circle cx="38" cy="38" r="32" className={a.ringFill} strokeDasharray={`${ringDash} ${ringC}`} transform="rotate(-90 38 38)" />
                    <text x="38" y="45" textAnchor="middle" className={a.ringText}>
                      {gatesMet}
                    </text>
                  </svg>
                  <div className={s.stack}>
                    <p className={a.rowTitle}>
                      {gatesMet} of {gatesTotal} gates met
                    </p>
                    <span className={`${s.pill} ${gates.planGatesMet ? s.good : s.warn}`}>
                      {gates.planGatesMet ? "Plan's launch gates met" : "Plan's launch gates open"}
                    </span>
                  </div>
                </div>
                {gatesOpen.length > 0 && (
                  <ul className={a.gateList}>
                    {gatesOpen.slice(0, 4).map((g) => (
                      <li key={g.id}>
                        <span>{g.title}</span>
                        <span className={`${s.pill} ${g.status === "unknown" ? s.neutral : s.bad}`}>{g.status === "unknown" ? "Unknown" : "Not met"}</span>
                      </li>
                    ))}
                    {gatesOpen.length > 4 && <li className={s.note}>and {gatesOpen.length - 4} more</li>}
                  </ul>
                )}
              </>
            ) : (
              <p className={s.note}>Couldn&apos;t work out readiness just now. Open Launch gates for details.</p>
            )}
          </section>

          {/* ---- Lookups */}
          <section className={a.panel} aria-labelledby="lookups">
            <div className={a.panelHead}>
              <h2 id="lookups" className={a.panelTitle}>
                Barcode lookups, 7 days
              </h2>
              <span className={a.count}>{lookupsTotal}</span>
            </div>
            <svg className={a.barTall} role="img" aria-label={bars.map((b) => `${b.label} ${b.n}`).join(", ")}>
              <rect width="100%" height="100%" className={a.track} />
              {bars.map((b) => b.w > 0 && <rect key={b.label} x={`${b.x}%`} width={`${b.w}%`} height="100%" className={b.cls} />)}
            </svg>
            <dl className={a.legend}>
              {bars.map((b) => (
                <div key={b.label}>
                  <svg className={a.dot} viewBox="0 0 10 10" aria-hidden="true">
                    <rect width="10" height="10" rx="3" className={b.cls} />
                  </svg>
                  <dt>{b.label}</dt>
                  <dd>{b.n}</dd>
                </div>
              ))}
            </dl>
          </section>

          {/* ---- Tools */}
          <section className={a.panel} aria-labelledby="tools">
            <h2 id="tools" className={a.panelTitle}>
              Tools
            </h2>
            <ul className={a.tools}>
              <li>
                <Link className={a.tool} href="/admin/import">
                  <Icon d={ICON.upload} /> CSV import
                </Link>
              </li>
              <li>
                <Link className={a.tool} href="/admin/off">
                  <Icon d={ICON.globe} /> Open Food Facts
                </Link>
              </li>
              <li>
                <Link className={a.tool} href="/admin/rules">
                  <Icon d={ICON.rules} /> Rules
                </Link>
              </li>
              <li>
                <Link className={a.tool} href="/admin/audit">
                  <Icon d={ICON.log} /> Audit log
                </Link>
              </li>
              {admin && (
                <>
                  <li>
                    <Link className={a.tool} href="/admin/users">
                      <Icon d={ICON.users} /> Users
                    </Link>
                  </li>
                  <li>
                    <Link className={a.tool} href="/admin/offers">
                      <Icon d={ICON.tag} /> Offers
                    </Link>
                  </li>
                </>
              )}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
