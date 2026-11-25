/**
 * Rules editor form ⇄ rules config (A4). Pure; the result is validated strictly by
 * validateRulesConfig before anything is saved.
 */
import { CONDITIONS, NUTRIENTS, SENSITIVITIES, type RulesConfig } from "@nutrilens/rules";

const lines = (v: string | undefined) =>
  (v ?? "")
    .split(/\r?\n/)
    .map((x) => x.trim())
    .filter(Boolean);
const num = (v: string | undefined) => (v === undefined || v.trim() === "" ? NaN : Number(v.replace(",", ".")));

export function rulesToFields(r: RulesConfig): Record<string, string> {
  const f: Record<string, string> = {
    redCap: String(r.redCap),
    missingWeightLimit: String(r.missingWeightLimit),
    alternativeMargin: String(r.alternativeMargin),
    alternativeMinCompleteness: String(r.alternativeMinCompleteness),
  };
  for (const kind of ["food", "drink"] as const)
    for (const n of NUTRIENTS) {
      f[`th.${kind}.${n}.lo`] = String(r.thresholds[kind][n][0]);
      f[`th.${kind}.${n}.hi`] = String(r.thresholds[kind][n][1]);
    }
  for (const c of CONDITIONS) for (const n of NUTRIENTS) f[`w.${c}.${n}`] = String(r.conditionWeights[c][n] ?? 0);
  for (const n of NUTRIENTS) f[`w.general.${n}`] = String(r.generalWeights[n] ?? 0);
  for (const id of SENSITIVITIES) {
    const l = r.lexicons[id];
    f[`lex.${id}.terms`] = l.terms.join("\n");
    f[`lex.${id}.possible`] = l.possible.join("\n");
    f[`lex.${id}.exclusions`] = l.exclusions.join("\n");
  }
  return f;
}

export function parseRulesForm(f: Record<string, string>): Record<string, unknown> {
  const thresholds: Record<string, Record<string, [number, number]>> = { food: {}, drink: {} };
  for (const kind of ["food", "drink"] as const)
    for (const n of NUTRIENTS) thresholds[kind]![n] = [num(f[`th.${kind}.${n}.lo`]), num(f[`th.${kind}.${n}.hi`])];
  const weights = (prefix: string) => Object.fromEntries(NUTRIENTS.map((n) => [n, num(f[`w.${prefix}.${n}`]) || 0]).filter(([, v]) => v !== 0));
  return {
    thresholds,
    conditionWeights: Object.fromEntries(CONDITIONS.map((c) => [c, weights(c)])),
    generalWeights: weights("general"),
    redCap: num(f.redCap),
    missingWeightLimit: num(f.missingWeightLimit),
    alternativeMargin: num(f.alternativeMargin),
    alternativeMinCompleteness: num(f.alternativeMinCompleteness),
    lexicons: Object.fromEntries(
      SENSITIVITIES.map((id) => [id, { terms: lines(f[`lex.${id}.terms`]), possible: lines(f[`lex.${id}.possible`]), exclusions: lines(f[`lex.${id}.exclusions`]) }]),
    ),
  };
}
