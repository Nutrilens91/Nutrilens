import { expect, test } from "@playwright/test";
import { pageFor, passMfa } from "./browser";
import { E2E_USERS_ADMIN } from "./constants";
import { createUser } from "./helpers";

/**
 * Users and roles (plan A6), through the real pages: an admin finds an account, makes it a
 * reviewer (who must then set up two-step verification), and takes the role away again, which
 * signs them out. Reviewers can't open the page; nobody can change their own role.
 */

test.describe("users and roles", () => {
  test.beforeEach(({}, info) => {
    test.skip(info.project.name !== "desktop", "runs once");
  });

  test("admin promotes and demotes an account; every step is enforced and audited", async ({ browser, baseURL }) => {
    test.setTimeout(120_000);
    const admin = await createUser(baseURL!, { email: E2E_USERS_ADMIN });
    const ap = await pageFor(browser, baseURL!, admin.ctx);
    await passMfa(ap);
    const shopper = await createUser(baseURL!, { consent: false });

    // 1. Find the account.
    await ap.goto("/admin");
    await ap.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Users" }).click();
    await expect(ap.getByRole("heading", { name: "Users and roles" })).toBeVisible();
    await ap.getByLabel("Email, phone or account id").fill(shopper.email);
    await ap.getByRole("button", { name: "Search" }).click();
    await ap.getByRole("link", { name: shopper.email }).click();
    await expect(ap.getByRole("heading", { name: shopper.email })).toBeVisible();

    // 2. A reason is required (the browser asks for it; the server checks too, see users-admin.test.ts).
    await ap.getByLabel("New role").selectOption("reviewer");
    await expect(ap.getByLabel("Reason (goes in the audit log)").first()).toHaveAttribute("required", "");

    // 3. Promote.
    await ap.getByLabel("Reason (goes in the audit log)").first().fill("joined the review team");
    await ap.getByRole("button", { name: "Change role" }).click();
    await expect(ap.getByText(/Role changed\. They must set up two-step verification/)).toBeVisible();
    await expect(ap.getByRole("cell", { name: "role.set" })).toBeVisible();

    // 4. The new reviewer is sent to set up two-step verification, then reaches /admin, but not Users.
    const sp = await pageFor(browser, baseURL!, shopper.ctx);
    await sp.goto("/admin");
    await expect(sp).toHaveURL(/\/mfa$/);
    await passMfa(sp);
    await expect(sp.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Users" })).toHaveCount(0);
    expect((await sp.goto("/admin/users"))!.status()).toBe(404);

    // 5. Demote: their claims are released and they're signed out everywhere.
    await ap.getByLabel("New role").selectOption("user");
    await ap.getByLabel("Reason (goes in the audit log)").first().fill("left the team");
    await ap.getByRole("button", { name: "Change role" }).click();
    await expect(ap.getByText(/Staff role removed/)).toBeVisible();
    const after = await shopper.ctx.get("/home", { maxRedirects: 0 });
    expect(after.status()).toBe(307);
    expect(after.headers()["location"]).toMatch(/^\/sign-in/);

    // 6. Your own account: no role form, no security actions.
    await ap.goto("/admin/users?role=admin");
    await ap.getByRole("link", { name: E2E_USERS_ADMIN }).click();
    await expect(ap.getByText("You can't change your own role. Another admin has to.")).toBeVisible();
    await expect(ap.getByRole("button", { name: "Change role" })).toHaveCount(0);
    await expect(ap.getByRole("button", { name: "Sign out on every device" })).toHaveCount(0);
  });
});
