import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

/**
 * Security guard-rails. Each rule maps to a loophole in IMPLEMENTATION_PLAN.md §4.6.
 * If a rule blocks you, don't disable it inline: discuss it, because these encode the
 * reasons NutriLens can't leak one user's health data to another.
 */

const CACHE_IN_PRIVATE = [
  {
    selector: "ExpressionStatement[directive=/^use cache/]",
    message: "W1: no 'use cache' in personal routes. Cache data in src/server with the user id as an explicit key, or not at all.",
  },
  {
    selector: "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator[id.name=/^(revalidate|dynamic|fetchCache)$/]",
    message: "W1: personal routes must stay dynamic and uncached; don't export revalidate/dynamic/fetchCache here.",
  },
  {
    selector: "Property[key.name='cache'][value.value='force-cache']",
    message: "W1: no force-cache fetches in personal routes.",
  },
];

const CACHE_IMPORTS = {
  name: "next/cache",
  importNames: ["unstable_cache", "cacheLife", "cacheTag"],
  message: "W1: no shared caching APIs in personal routes.",
};

const NO_STORE_OUTSIDE_DAL = {
  group: ["@nutrilens/db", "@nutrilens/db/*", "@/server/db"],
  message: "W9: pages and components read user data only through src/server/dal.ts (session-scoped, row-level security).",
};

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores([".next/**", "out/**", "build/**", "next-env.d.ts", "playwright-report/**", "test-results/**"]),

  // Everywhere in the app
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      // W7: no raw HTML. The single exception is the escaped JSON-LD component below.
      "react/no-danger": "error",
      // CSP blocks inline style attributes; use CSS modules.
      "react/forbid-dom-props": ["error", { forbid: [{ propName: "style", message: "Inline styles are blocked by our CSP. Use a CSS module." }] }],
      "no-restricted-imports": ["error", { patterns: [NO_STORE_OUTSIDE_DAL] }],
    },
  },
  {
    files: ["src/components/json-ld.tsx"],
    rules: { "react/no-danger": "off" },
  },
  {
    // The server layer is where database access lives.
    files: ["src/server/**/*.ts"],
    rules: { "no-restricted-imports": "off" },
  },
  {
    // C1: what orders the options sees products only. Commercial data (offers, prices, partners,
    // commission) must be unable to reach the feature builder, the ranker client or its reasons.
    files: ["src/server/rec-features.ts", "src/server/rec-lookups.ts", "src/server/recommender.ts", "src/lib/rec-reasons.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "(^|/)(offers?|partners?|offers-slot|affiliate|commission|pric(e|es|ing))(\.[a-z]+)?$",
              message: "C1: the recommender must not import offers, prices or partners. Offers are joined after ordering, by the caller.",
            },
          ],
        },
      ],
    },
  },

  // W2: public pages may never see who is viewing them.
  {
    files: ["src/app/(public)/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "next/headers", importNames: ["cookies"], message: "W2: public pages must not read cookies." },
            { name: "@/server/session", message: "W2: public pages must not read the session. Link to the private route instead." },
          ],
          patterns: [NO_STORE_OUTSIDE_DAL],
        },
      ],
    },
  },

  // W1: personal routes and APIs must never be shared-cached.
  {
    files: ["src/app/(private)/**/*.{ts,tsx}", "src/app/api/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...CACHE_IN_PRIVATE],
      "no-restricted-imports": ["error", { paths: [CACHE_IMPORTS], patterns: [NO_STORE_OUTSIDE_DAL] }],
    },
  },
]);
