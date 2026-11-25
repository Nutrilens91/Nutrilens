/**
 * Smoke test before handing a build over for testing (Retest 2 R5: a dev server running new code
 * before its restart returned 500s on most pages). Run against a running server:
 *
 *   npm run smoke                      (http://localhost:3000)
 *   BASE_URL=http://127.0.0.1:3100 npm run smoke
 *
 * Restart the dev server first after pulling changes: the database migrates when it starts.
 * Checks the main public pages load (200, no error page), that a search finds products, and that
 * a product page and its "See your match" link work. Exits 1 on any failure.
 */
const base = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/$/, "");
const failures = [];

async function get(path) {
  try {
    const res = await fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(60_000) });
    const body = res.status === 200 ? await res.text() : "";
    return { status: res.status, body };
  } catch (e) {
    return { status: 0, body: String(e) };
  }
}

function check(path, r, extra) {
  const broken = /Internal Server Error|Application error|Something went wrong|is not defined/i.test(r.body);
  const ok = r.status === 200 && !broken && (!extra || extra(r.body));
  console.log(`${ok ? "ok  " : "FAIL"} ${r.status} ${path}`);
  if (!ok) failures.push(path);
}

for (const path of ["/", "/browse", "/compare", "/rules", "/rules/diabetes", "/browse/scan", "/sign-in", "/sign-up", "/privacy"]) check(path, await get(path));

const search = await get("/browse?q=milo&guest=1");
check("/browse?q=milo", search, (b) => /href="\/p\/[^"]+"/.test(b));
const id = /href="\/p\/([^"]+)"/.exec(search.body)?.[1];
if (id) {
  check(`/p/${id}`, await get(`/p/${id}`), (b) => /Nutrition/.test(b));
  const match = await get(`/result/${id}`);
  // Signed out, "See your match" sends you to sign in: a redirect, never a 500.
  console.log(`${match.status >= 300 && match.status < 400 ? "ok  " : "FAIL"} ${match.status} /result/${id} (signed out: redirect)`);
  if (!(match.status >= 300 && match.status < 400)) failures.push(`/result/${id}`);
} else failures.push("no product found for 'milo'");

if (failures.length) {
  console.error(`\n${failures.length} check(s) failed: ${failures.join(", ")}. Check the server log for errors before handing over.`);
  process.exit(1);
}
console.log("\nSmoke test passed. Also open a signed-in result page and Insights once, and check the server log for \"Failed query\".");
