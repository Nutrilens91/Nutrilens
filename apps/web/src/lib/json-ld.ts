/**
 * The ONLY place allowed to use dangerouslySetInnerHTML (ESLint enforces it).
 * JSON.stringify does not escape "<", so a product name like "</script><script>…" could
 * break out of the tag. Escaping <, > and & closes that hole (loophole W2/W7).
 */
export function serializeJsonLd(data: unknown): string {
  return JSON.stringify(data)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(new RegExp(String.fromCharCode(0x2028), "g"), "\\u2028")
    .replace(new RegExp(String.fromCharCode(0x2029), "g"), "\\u2029");
}
