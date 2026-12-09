/**
 * Database CLI.
 *   tsx src/cli.ts migrate                 apply migrations (DATABASE_URL, or PGlite at DATABASE_DIR)
 *   tsx src/cli.ts set-role <email> <role> promote a user to reviewer/admin (audited)
 */
import { connect, migrate } from "./client";
import { auditLog, users } from "./schema";
import { eq } from "drizzle-orm";
import { fileURLToPath } from "node:url";

async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  // The dev server's PGlite database by default (apps/web/.data/dev), wherever npm runs this from:
  // `npm run db:set-role` runs inside packages/db, where ".data/dev" was the wrong folder (F6).
  const dataDir = process.env.DATABASE_DIR ?? fileURLToPath(new URL("../../../apps/web/.data/dev", import.meta.url));
  if (!process.env.DATABASE_URL) console.log(`Database: ${dataDir} (stop the dev server first: PGlite allows one process at a time)`);
  const h = await connect({ url: process.env.DATABASE_URL, dataDir });
  try {
    if (cmd === "migrate") {
      const applied = await migrate(h.db);
      console.log(applied.length ? `Applied: ${applied.join(", ")}` : "Up to date");
    } else if (cmd === "set-role") {
      const [email, role] = args;
      if (!email || !role || !["user", "reviewer", "admin"].includes(role)) throw new Error("usage: set-role <email> <user|reviewer|admin>");
      const [u] = await h.db.update(users).set({ role: role as "user" | "reviewer" | "admin" }).where(eq(users.email, email.toLowerCase())).returning({ id: users.id });
      if (!u) throw new Error("No user with that email");
      await h.db.insert(auditLog).values({ action: "role.set", target: `user:${u.id}`, metadata: { role, via: "cli" } });
      console.log(`Set ${email} to ${role}`);
    } else {
      throw new Error("Commands: migrate | set-role <email> <role>");
    }
  } finally {
    await h.close();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  // The driver's own reason (wrong password, certificate, host not found) sits in `cause`;
  // without it a failed connection only shows the query that was attempted.
  for (let c = e instanceof Error ? e.cause : undefined; c; c = c instanceof Error ? c.cause : undefined) {
    console.error(`Cause: ${c instanceof Error ? `${c.message}${"code" in c && c.code ? ` (${String(c.code)})` : ""}` : String(c)}`);
  }
  process.exit(1);
});
