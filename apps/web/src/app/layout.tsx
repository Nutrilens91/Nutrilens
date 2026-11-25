import type { Metadata, Viewport } from "next";
import { Inter, Space_Grotesk } from "next/font/google";
import { connection } from "next/server";
import { color } from "@nutrilens/ui";
import { InstallPrompt } from "@/components/install-prompt";
import { ServiceWorkerRegistration } from "@/components/sw-register";
import "./globals.css";
// The shared UI stylesheet on every page: client components import it too, and without this the
// dev server preloaded their copy and warned it wasn't used (Retest 2 P4-12).
import "@/components/ui.module.css";

const inter = Inter({ subsets: ["latin"], variable: "--font-inter", display: "swap" });
const spaceGrotesk = Space_Grotesk({
  subsets: ["latin"],
  weight: ["500", "600", "700"],
  variable: "--font-space-grotesk",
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
    <html lang="en-NG" className={`${inter.variable} ${spaceGrotesk.variable}`}>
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
