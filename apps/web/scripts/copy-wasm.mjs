// Self-host the ZXing barcode decoder (WebAssembly) so it is never fetched from a CDN:
// the CSP allows scripts and WASM from our own origin only, and no third party learns who scans.
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const wasm = require.resolve("zxing-wasm/reader/zxing_reader.wasm");
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "vendor");
mkdirSync(out, { recursive: true });
copyFileSync(wasm, join(out, "zxing_reader.wasm"));
console.log("copied zxing_reader.wasm → public/vendor/");
