import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      // The engine must stay pure: no network, storage or clock access.
      "no-restricted-globals": ["error", "fetch", "localStorage", "sessionStorage", "document", "window"],
      "no-restricted-properties": ["error", { object: "Date", property: "now", message: "Pass time in; the engine must be deterministic." }],
    },
  },
  {
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/no-non-null-assertion": "off" },
  },
);
