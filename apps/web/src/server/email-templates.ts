/**
 * Every email NutriLens sends, as one branded HTML layout plus a plain-text copy (mail apps
 * that block HTML, screen readers, spam filters all read the text part).
 *
 * Pure functions: no config, no database, so tests can render them. Callers pass the app's
 * base URL and the person's link. Nothing a user typed is ever put into a template unescaped,
 * and safety-alert emails never say anything about the person's health.
 */

export interface EmailMessage {
  subject: string;
  text: string;
  html: string;
}

export interface EmailBlock {
  /** Hidden one-line summary most inboxes show after the subject. */
  preheader: string;
  heading: string;
  paragraphs: string[];
  button?: { label: string; url: string };
  /** Small print under the button, e.g. "valid for 24 hours" or "ignore this if it wasn't you". */
  footnote?: string;
  /** Why the person gets this email, shown at the very bottom. */
  reason: string;
}

// Brand colours from packages/ui/src/tokens.css, as literals (mail clients ignore CSS variables).
const C = {
  page: "#e4ebdd", // sage-100
  card: "#ffffff",
  ink: "#1f261d",
  muted: "#3b4637",
  brand: "#34452f", // sage-700
  button: "#d23c26", // tomato-600, 4.7:1 under white text
  rule: "#c9d5bd",
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** Only http(s) links go into an email button; anything else is dropped. */
function safeUrl(url: string): string | null {
  return /^https?:\/\/[^\s"'<>]+$/.test(url) ? url : null;
}

export function renderEmail(subject: string, b: EmailBlock, appUrl: string): EmailMessage {
  const url = b.button ? safeUrl(b.button.url) : null;

  const textParts = [b.heading, "", ...b.paragraphs.flatMap((p) => [p, ""])];
  if (b.button && url) textParts.push(`${b.button.label}: ${url}`, "");
  if (b.footnote) textParts.push(b.footnote, "");
  textParts.push("—", "NutriLens", appUrl, "", b.reason);
  const text = textParts.join("\n");

  const font = `font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif`;
  const p = (s: string) => `<p style="margin:0 0 16px;${font};font-size:16px;line-height:24px;color:${C.ink}">${escapeHtml(s)}</p>`;
  const button =
    b.button && url
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px"><tr><td style="border-radius:10px;background:${C.button}">` +
        `<a href="${escapeHtml(url)}" style="display:inline-block;padding:14px 24px;${font};font-size:16px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:10px">${escapeHtml(b.button.label)}</a>` +
        `</td></tr></table>` +
        `<p style="margin:0 0 16px;${font};font-size:13px;line-height:20px;color:${C.muted}">If the button doesn't work, copy this link into your browser:<br><a href="${escapeHtml(url)}" style="color:${C.brand};word-break:break-all">${escapeHtml(url)}</a></p>`
      : "";
  const footnote = b.footnote ? `<p style="margin:0;${font};font-size:14px;line-height:20px;color:${C.muted}">${escapeHtml(b.footnote)}</p>` : "";

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${escapeHtml(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(b.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">
<tr><td style="padding:0 8px 16px;${font};font-size:20px;font-weight:700;color:${C.brand}">NutriLens</td></tr>
<tr><td style="background:${C.card};border-radius:16px;padding:32px 28px">
<h1 style="margin:0 0 16px;${font};font-size:22px;line-height:30px;color:${C.ink}">${escapeHtml(b.heading)}</h1>
${b.paragraphs.map(p).join("\n")}
${button}
${footnote}
</td></tr>
<tr><td style="padding:20px 8px 0;${font};font-size:12px;line-height:18px;color:${C.muted}">
${escapeHtml(b.reason)}<br>
<a href="${escapeHtml(appUrl)}" style="color:${C.brand}">NutriLens</a> · Know what's in your food.
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
  return { subject, text, html };
}

// ---------------------------------------------------------------- the emails

const ACCOUNT_REASON = "You're getting this because this email address was entered on NutriLens.";

/** Confirm-by-email sign-up: the link creates the account (password chosen on that page). */
export function signupConfirmEmail(appUrl: string, link: string): EmailMessage {
  return renderEmail(
    "Confirm your NutriLens account",
    {
      preheader: "One step left: confirm your email and choose a password.",
      heading: "Welcome to NutriLens",
      paragraphs: ["Confirm your email and choose your password to finish creating your account."],
      button: { label: "Confirm my email", url: link },
      footnote: "This link works for 24 hours. If you didn't sign up, ignore this email and no account will be created.",
      reason: ACCOUNT_REASON,
    },
    appUrl,
  );
}

/** Sign-up with an address that already has an account (never reveals that on the page itself). */
export function signupExistingEmail(appUrl: string): EmailMessage {
  return renderEmail(
    "You already have a NutriLens account",
    {
      preheader: "Sign in, or reset your password if you've forgotten it.",
      heading: "You already have an account",
      paragraphs: [
        "Someone (hopefully you) tried to create a NutriLens account with this email, but there's already one for it.",
        `Forgot your password? Reset it here: ${appUrl}/forgot-password`,
      ],
      button: { label: "Sign in", url: `${appUrl}/sign-in` },
      footnote: "If this wasn't you, you can ignore this email. Nothing has changed on your account.",
      reason: ACCOUNT_REASON,
    },
    appUrl,
  );
}

/** Direct sign-up: the account exists already; this says hello and asks to confirm the address. */
export function welcomeEmail(appUrl: string, confirmLink: string | null): EmailMessage {
  return renderEmail(
    "Welcome to NutriLens",
    {
      preheader: confirmLink ? "Confirm your email so you can reset your password and get alerts." : "Scan a pack to see what's really in it.",
      heading: "Welcome to NutriLens",
      paragraphs: [
        "Your account is ready. Scan the barcode on any packaged food to see how it rates for salt, sugar and fat, and which options suit your needs.",
        ...(confirmLink ? ["Please confirm this email address. Until you do, we can't send you a password reset link or alerts about products you've saved."] : []),
      ],
      button: confirmLink ? { label: "Confirm my email", url: confirmLink } : { label: "Start scanning", url: `${appUrl}/scan` },
      footnote: confirmLink ? "This link works for 3 days. If you didn't create this account, ignore this email." : undefined,
      reason: "You're getting this because a NutriLens account was created with this email address.",
    },
    appUrl,
  );
}

/** An existing, signed-in account asks to confirm its email (from the profile page). */
export function confirmExistingEmail(appUrl: string, link: string): EmailMessage {
  return renderEmail(
    "Confirm your email for NutriLens",
    {
      preheader: "Confirm this address so you can reset your password and get alerts.",
      heading: "Confirm your email",
      paragraphs: ["Press the button to confirm this is your email address. Once it's confirmed you can reset your password if you forget it, and choose to get alerts by email."],
      button: { label: "Confirm my email", url: link },
      footnote: "This link works for 3 days. If you didn't ask for this, ignore this email.",
      reason: "You're getting this because someone signed in to NutriLens asked to confirm this address.",
    },
    appUrl,
  );
}

export function resetPasswordEmail(appUrl: string, link: string): EmailMessage {
  return renderEmail(
    "Reset your NutriLens password",
    {
      preheader: "Choose a new password. The link works for 1 hour.",
      heading: "Reset your password",
      paragraphs: ["We got a request to reset the password for your NutriLens account. Choose a new one with the button below."],
      button: { label: "Choose a new password", url: link },
      footnote: "This link works for 1 hour. If you didn't ask for this, ignore this email; your password won't change.",
      reason: "You're getting this because a password reset was requested for this email address.",
    },
    appUrl,
  );
}

/** Security notice after the password changed (from the profile page or by reset). */
export function passwordChangedEmail(appUrl: string, when: Date): EmailMessage {
  const at = when.toLocaleString("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short" });
  return renderEmail(
    "Your NutriLens password was changed",
    {
      preheader: "If this was you, there's nothing to do.",
      heading: "Your password was changed",
      paragraphs: [`The password for your NutriLens account was changed on ${at} (Lagos time). Other devices were signed out.`, "If this was you, there's nothing else to do."],
      button: { label: "Wasn't me: reset my password", url: `${appUrl}/forgot-password` },
      footnote: "If you didn't change it, reset your password straight away. That signs everyone else out.",
      reason: "You're getting this security notice because it's about your account. It can't be turned off.",
    },
    appUrl,
  );
}

/** Email copy of an in-app notification. The caller supplies body text that is safe to send. */
export function notificationEmail(appUrl: string, subject: string, body: string): EmailMessage {
  return renderEmail(
    subject,
    {
      preheader: body.slice(0, 110),
      heading: subject,
      paragraphs: [body],
      button: { label: "Open NutriLens", url: `${appUrl}/notifications` },
      reason: "You can turn these emails off in your NutriLens profile.",
    },
    appUrl,
  );
}
