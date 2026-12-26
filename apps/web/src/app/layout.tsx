import type { Metadata, Viewport } from "next";
import { DM_Sans, Fraunces } from "next/font/google";
import { connection } from "next/server";
import { color } from "@nutrilens/ui";
import { InstallPrompt } from "@/components/install-prompt";
import { ServiceWorkerRegistration } from "@/components/sw-register";
import "./globals.css";
// The shared UI stylesheet on every page: client components import it too, and without this the
// dev server preloaded their copy and warned it wasn't used (Retest 2 P4-12).
import "@/components/ui.module.css";

// Both are variable fonts, so one file each covers every weight in use. Only the headings carry the
// optical-size axis: on the body font it put every page over the 120 KB font budget (lighthouserc.json).
const bodyFont = DM_Sans({ subsets: ["latin"], variable: "--font-body", display: "swap" });
const displayFont = Fraunces({
  subsets: ["latin"],
  axes: ["opsz"],
  variable: "--font-display",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "NutriLens", template: "%s · NutriLens" },
  description:
    "Scan a packaged food and see how it fits your health needs, with better options sold in Nigeria. Product information, not medical advice.",
  applicationName: "NutriLens",
  manifest: "/manifest.webmanifest",
  formatDetection: { telephone: false },
  icons: {
    icon: [
      { url: "/icons/icon.svg", type: "image/svg+xml" },
      { url: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  // iOS Safari: home-screen name and full-screen launch (it ignores most of the manifest).
  appleWebApp: { capable: true, title: "NutriLens", statusBarStyle: "default" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Never block zooming (WCAG 1.4.4): no maximumScale / userScalable here.
  themeColor: color.primary,
  viewportFit: "cover",
};

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  // Render every page at request time so each gets a fresh CSP nonce (see next.config.ts).
  await connection();
  return (
    <html lang="en-NG" className={`${bodyFont.variable} ${displayFont.variable}`}>
      <body>
        <a className="skip-link" href="#main">
          Skip to content
        </a>
        <ServiceWorkerRegistration />
        {children}
        <InstallPrompt />
      </body>
    </html>
  );
}
