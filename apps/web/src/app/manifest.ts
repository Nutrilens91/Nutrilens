import type { MetadataRoute } from "next";
import { color } from "@nutrilens/ui";

/**
 * Web app manifest (Phase 7). Installable on Android Chrome (PNG 192/512 + maskable) and used
 * by iOS Safari for the home-screen name; iOS takes its icon from apple-touch-icon (layout.tsx).
 * Icons are rendered from the SVGs by scripts/make-icons.mjs.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/home",
    name: "NutriLens: know what's in your food",
    short_name: "NutriLens",
    description: "Scan a packaged food and see how it fits your health needs, with better options sold in Nigeria.",
    lang: "en-NG",
    dir: "ltr",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    background_color: color.bg,
    theme_color: color.primary,
    categories: ["health", "food", "lifestyle"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
    ],
    shortcuts: [
      { name: "Scan a product", short_name: "Scan", url: "/scan", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
      { name: "History", url: "/history", icons: [{ src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" }] },
    ],
  };
}
