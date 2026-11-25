// Starts Vitest with an upper-case Windows drive letter.
//
// VS Code opens terminals in "c:\…". Vitest 4.1 then loads its own runner through "c:/…" while
// test files import it through "C:/…": two copies of the module, and every test file fails with
// "Cannot read properties of undefined (reading 'config')". Normalising the working directory
// and the entry path BEFORE Vitest loads avoids that. On macOS/Linux this changes nothing.
import { fileURLToPath, pathToFileURL } from "node:url";

const upper = (p) => p.replace(/^[a-z]:/, (d) => d.toUpperCase());
process.chdir(upper(process.cwd()));
const entry = upper(fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url)));
process.argv[1] = entry;
await import(pathToFileURL(entry).href);
