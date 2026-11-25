// Renders the PNG app icons from the SVG sources in public/icons (run once after changing them):
//   node apps/web/scripts/make-icons.mjs
// Android installs want 192/512 PNGs (SVG-only manifests aren't installable everywhere);
// iOS ignores the manifest icons and uses apple-touch-icon.png (opaque, full bleed: iOS rounds it).
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "icons");
const icon = readFileSync(join(dir, "icon.svg"));
const maskable = readFileSync(join(dir, "icon-maskable.svg"));

const jobs = [
  { src: icon, size: 192, out: "icon-192.png" },
  { src: icon, size: 512, out: "icon-512.png" },
  { src: maskable, size: 192, out: "icon-maskable-192.png" },
  { src: maskable, size: 512, out: "icon-maskable-512.png" },
  { src: maskable, size: 180, out: "apple-touch-icon.png", flatten: true },
];

for (const j of jobs) {
  let img = sharp(j.src, { density: 384 }).resize(j.size, j.size);
  if (j.flatten) img = img.flatten({ background: "#1e6b47" });
  await img.png({ compressionLevel: 9 }).toFile(join(dir, j.out));
  console.log(`icons/${j.out}`);
}
