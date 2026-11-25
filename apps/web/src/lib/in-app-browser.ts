/**
 * In-app browsers (WhatsApp, Instagram, Facebook, TikTok…) often block or break the camera
 * (loophole W4). Links to NutriLens get shared there a lot, so we detect them and offer
 * "Open in your browser". Pure, unit-tested.
 */

export type InAppBrowser = "WhatsApp" | "Instagram" | "Facebook" | "TikTok" | "X" | "Snapchat" | "LINE" | "an app";

export function detectInAppBrowser(ua: string): InAppBrowser | null {
  if (/WhatsApp/i.test(ua)) return "WhatsApp";
  if (/Instagram/i.test(ua)) return "Instagram";
  if (/FBAN|FBAV|FB_IAB|FBIOS/i.test(ua)) return "Facebook";
  if (/musical_ly|BytedanceWebview|TikTok/i.test(ua)) return "TikTok";
  if (/Twitter/i.test(ua)) return "X";
  if (/Snapchat/i.test(ua)) return "Snapchat";
  if (/\bLine\//.test(ua)) return "LINE";
  // Generic Android WebView ("; wv)") and iOS WebView (iPhone/iPad without "Safari/").
  if (/Android.*;\s?wv\)/.test(ua)) return "an app";
  if (/(iPhone|iPad|iPod).*AppleWebKit/.test(ua) && !/Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua)) return "an app";
  return null;
}

export function platformOf(ua: string): "android" | "ios" | "other" {
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  return "other";
}

/** Android: an intent link that opens the same page in Chrome. */
export function chromeIntentUrl(href: string): string | null {
  try {
    const u = new URL(href);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=${u.protocol.slice(0, -1)};package=com.android.chrome;end`;
  } catch {
    return null;
  }
}

export type CameraProblem = "denied" | "no_camera" | "in_use" | "insecure" | "unsupported" | "other";

export function cameraProblem(err: unknown): CameraProblem {
  const name = (err as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "denied";
  if (name === "NotFoundError" || name === "OverconstrainedError" || name === "DevicesNotFoundError") return "no_camera";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "in_use";
  return "other";
}

export function cameraHelp(problem: CameraProblem, platform: "android" | "ios" | "other"): string {
  switch (problem) {
    case "denied":
      if (platform === "ios") return "Camera access is off. Open Settings → Safari → Camera and choose Allow, then reload this page. You can also type the barcode or upload a photo below.";
      if (platform === "android") return "Camera access is blocked. Tap the icon left of the web address → Permissions → Camera → Allow, then reload. You can also type the barcode or upload a photo below.";
      return "Camera access is blocked. Allow the camera in your browser's site settings and reload, or type the barcode below.";
    case "no_camera":
      return "No camera found on this device. Type the numbers under the barcode, or upload a photo of it.";
    case "in_use":
      return "Another app is using the camera. Close it and try again, or type the barcode below.";
    case "insecure":
      return "The camera only works on a secure (https) connection. Type the barcode below instead.";
    case "unsupported":
      return "This browser can't use the camera here. Type the barcode or upload a photo below.";
    default:
      return "The camera didn't start. Try again, or type the barcode below.";
  }
}
