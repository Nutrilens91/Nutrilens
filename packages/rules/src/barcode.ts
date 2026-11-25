/**
 * Retail barcodes (GTIN): EAN-13, EAN-8, UPC-A, UPC-E and GTIN-14.
 *
 * Typed barcodes are often wrong by one digit, so manual entry checks the check digit
 * before any lookup (loophole W3). Everything is stored as a canonical GTIN:
 * - EAN-8 stays 8 digits (it is its own number space).
 * - UPC-A (12) and UPC-E (8, expanded) become EAN-13 with a leading 0.
 * - GTIN-14 with a leading 0 becomes EAN-13; other GTIN-14s stay 14 digits.
 */

/** GS1 check digit for the digits *without* the check digit. */
export function gtinCheckDigit(body: string): number {
  let sum = 0;
  // Weights alternate 3,1,3,1... starting from the rightmost body digit.
  for (let i = 0; i < body.length; i++) {
    const d = body.charCodeAt(body.length - 1 - i) - 48;
    sum += d * (i % 2 === 0 ? 3 : 1);
  }
  return (10 - (sum % 10)) % 10;
}

export function hasValidCheckDigit(gtin: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(gtin)) return false;
  return gtinCheckDigit(gtin.slice(0, -1)) === Number(gtin.at(-1));
}

/** Expands an 8-digit UPC-E (number system 0 or 1) to its 12-digit UPC-A. */
export function expandUpcE(upce: string): string | null {
  if (!/^[01]\d{7}$/.test(upce)) return null;
  const ns = upce.charAt(0);
  const d = upce.slice(1, 7);
  const check = upce.charAt(7);
  const last = d.charAt(5);
  let body: string;
  if ("012".includes(last)) body = `${d.slice(0, 2)}${last}0000${d.slice(2, 5)}`;
  else if (last === "3") body = `${d.slice(0, 3)}00000${d.slice(3, 5)}`;
  else if (last === "4") body = `${d.slice(0, 4)}00000${d.charAt(4)}`;
  else body = `${d.slice(0, 5)}0000${last}`;
  const upca = `${ns}${body}${check}`;
  return hasValidCheckDigit(upca) ? upca : null;
}

export type BarcodeProblem = "empty" | "not_digits" | "length" | "check_digit";

export type BarcodeResult = { ok: true; gtin: string } | { ok: false; problem: BarcodeProblem };

/**
 * Validates and canonicalises a barcode typed by a person or read by a scanner.
 * Spaces and dashes are ignored. `hint` lets a scanner say an 8-digit code is UPC-E.
 */
export function parseBarcode(input: string, hint?: "upce"): BarcodeResult {
  const raw = input.replace(/[\s-]/g, "");
  if (!raw) return { ok: false, problem: "empty" };
  if (!/^\d+$/.test(raw)) return { ok: false, problem: "not_digits" };
  if (hint === "upce" && raw.length === 8) {
    const upca = expandUpcE(raw);
    return upca ? { ok: true, gtin: `0${upca}` } : { ok: false, problem: "check_digit" };
  }
  if (![8, 12, 13, 14].includes(raw.length)) return { ok: false, problem: "length" };
  if (!hasValidCheckDigit(raw)) return { ok: false, problem: "check_digit" };
  if (raw.length === 12) return { ok: true, gtin: `0${raw}` };
  if (raw.length === 14 && raw.startsWith("0")) return { ok: true, gtin: raw.slice(1) };
  return { ok: true, gtin: raw };
}

/** Human message for a barcode problem (shown under the manual-entry field). */
export function barcodeProblemText(p: BarcodeProblem): string {
  switch (p) {
    case "empty":
      return "Enter the numbers under the barcode.";
    case "not_digits":
      return "A barcode has numbers only.";
    case "length":
      return "Barcodes on food packs have 8, 12 or 13 digits. Check you typed them all.";
    case "check_digit":
      return "That barcode doesn't add up; one digit is probably mistyped. Check it against the pack.";
  }
}
