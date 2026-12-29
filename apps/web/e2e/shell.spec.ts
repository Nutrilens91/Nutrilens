import { expect, test, type Page } from "@playwright/test";
import { lastMessage, linkToken, uniqueEmail } from "./helpers";

/** Real-browser flows on phone and desktop viewports. */

function watchCspViolations(page: Page): string[] {
  const violations: string[] = [];
  page.on("console", (msg) => {
    const t = msg.text();
    if (/Content Security Policy|Refused to (apply|execute|load)/i.test(t)) violations.push(t);
  });
  return violations;
}

test("guest → sign up → onboarding → personal result → guest history merged → sign out, with zero CSP violations", async ({ page }, info) => {
  const violations = watchCspViolations(page);

  // Guest browsing (general ratings only), remembered on this device.
  await page.goto("/");
  await page.getByRole("link", { name: "Try as a guest" }).click();
  await expect(page.getByRole("heading", { name: "Browse products" })).toBeVisible();
  await page.getByRole("link", { name: /Classic Malt Drink/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Classic Malt Drink");

  // Sign up.
  const email = uniqueEmail(info.project.name);
  await page.goto("/sign-up");
  await page.getByLabel("Email").fill(email);
  // No password on sign-up: it is chosen from the emailed link (fix plan P4-07).
  await expect(page.getByLabel(/^Password/)).toHaveCount(0);
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Check your email" })).toBeVisible();

  // Open the emailed link and confirm.
  const token = linkToken((await lastMessage(email, /verify-email/)).body, "/verify-email");
  await page.goto(`/verify-email?token=${token}`);
  await page.getByLabel(/^Password/).fill("a long browser password");
  await page.getByRole("button", { name: "Confirm and continue" }).click();

  // Onboarding: 18+, consent (unticked by default), needs.
  await expect(page.getByText("Setting up NutriLens · Age check")).toBeVisible();
  await page.getByLabel("I am 18 or older.").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByText("Setting up NutriLens · Your consent")).toBeVisible();
  const consent = page.getByLabel(/I agree to NutriLens storing/);
  await expect(consent).not.toBeChecked();
  await consent.check();
  await page.getByRole("button", { name: "Agree and continue" }).click();
  // Named, not numbered (fix plan P4-05: the first screen read "Step 3 of 3").
  await expect(page.getByText("Setting up NutriLens · Your health needs")).toBeVisible();
  // Four steps (UX audit 2026-11-28); ticks are kept when moving between them.
  await expect(page.getByRole("heading", { name: "Step 1 of 4: Health conditions" })).toBeVisible();
  await page.getByLabel("High blood pressure", { exact: true }).check();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveText("Saved");
  // Type 1, type 2 and prediabetes are one choice.
  await page.getByRole("radio", { name: "Type 1 diabetes", exact: true }).check();
  await page.getByRole("radio", { name: "Prediabetes", exact: true }).check();
  await expect(page.getByRole("radio", { name: "Type 1 diabetes", exact: true })).not.toBeChecked();
  await page.getByRole("radio", { name: "None of these", exact: true }).check();
  await page.getByRole("button", { name: /^Next: Life stage/ }).click();
  await page.getByRole("button", { name: /^Next: Diet and faith/ }).click();
  await page.getByRole("button", { name: /^Next: Allergies and intolerances/ }).click();
  await page.getByLabel("Crustaceans (crayfish, shrimp, crab)", { exact: true }).check();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveText("Saved");
  // The search box filters by visible label.
  await page.getByLabel("Search the list").fill("pressure");
  await expect(page.getByLabel("High blood pressure", { exact: true })).toBeChecked();
  await page.getByLabel("Search the list").fill("");
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(page).toHaveURL(/\/home$/);

  // Guest history is merged into the account only after the person agrees (fix list 2026-11-28 P1-9).
  await page.getByRole("button", { name: "Add to my history" }).click();
  await expect(page.getByText("viewed as guest")).toBeVisible();

  // Navigation layout per viewport.
  const nav = page.getByRole("navigation", { name: "Main" });
  const box = (await nav.boundingBox())!;
  const vp = page.viewportSize()!;
  if (info.project.name === "mobile") {
    expect(box.y + box.height).toBeGreaterThan(vp.height - 2);
  } else {
    expect(box.x).toBeLessThan(2);
    expect(box.width).toBeLessThan(400);
  }

  // Personal result: search from home, pick a result (that creates a stored scan).
  // The home box and the header search share the "Name, brand or barcode" hint: use the home one.
  await page.locator("#home-q").fill("chicken");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  await page.getByRole("button", { name: /Chicken Instant Noodles/ }).click();
  await expect(page).toHaveURL(/\/scans\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { name: "Not suitable" })).toBeVisible();
  await expect(page.getByText("Your health profile says you have a crustacean allergy. This product contains crayfish").first()).toBeVisible();

  // Profile shows the saved needs; sign out.
  await nav.getByRole("link", { name: "Profile" }).click();
  await expect(page.getByLabel("High blood pressure")).toBeChecked();
  // Never one tap in the header (UX audit 2026-11-28): it is the second step of the Account menu
  // (owner request 2026-12-29), and on the profile page behind a confirmation.
  const bar = page.getByRole("banner");
  await expect(bar.getByRole("button", { name: "Sign out" })).toHaveCount(0);
  await bar.locator("summary[aria-label='Account menu']").click();
  await expect(bar.getByRole("button", { name: "Sign out" })).toBeVisible();
  await bar.locator("summary[aria-label='Account menu']").click();
  await page.locator("summary", { hasText: /^Sign out$/ }).click();
  await page.getByRole("button", { name: "Yes, sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/home");
  // Signed out: sent to sign-in, which remembers where to return to.
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fhome$/);

  expect(violations, violations.join("\n")).toEqual([]);
});

test("public product page works signed out", async ({ page }) => {
  const violations = watchCspViolations(page);
  await page.goto("/p/maltC");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Zero Sugar Malt");
  // No badge (owner's decision, 2026-12-24): where the data comes from is a sentence in "About this product".
  await page.locator("summary", { hasText: "About this product" }).click();
  await expect(page.getByText("Entered by the public on a shared database").first()).toBeVisible();
  await page.locator("summary", { hasText: "Full nutrition label" }).click();
  await expect(page.locator("table").getByText("Not on label").first()).toBeVisible();
  expect(violations, violations.join("\n")).toEqual([]);
});

test("skip link reaches main content", async ({ page }, info) => {
  test.skip(info.project.name === "mobile", "keyboard check on desktop");
  await page.goto("/");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
});
