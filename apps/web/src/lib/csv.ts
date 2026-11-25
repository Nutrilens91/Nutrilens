/** CSV export. Cells starting with = + - @ or tab are neutralised (spreadsheet formula injection). */
export function scansToCsv(
  scans: { id: string; productId: string; rulesVersion: string | null; source: string; method?: string; at: Date; result?: { product: { name: string } } | null }[],
): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) || /^[=+\-@\t]/.test(v) ? `"${v.replace(/^([=+\-@\t])/, "'$1").replace(/"/g, '""')}"` : v);
  const lines = ["id,product_id,product_name,method,rules_version,source,scanned_at"];
  for (const s of scans)
    lines.push(
      [s.id, s.productId, s.result?.product.name ?? "", s.method ?? "", s.rulesVersion ?? "", s.source, s.at.toISOString()].map(esc).join(","),
    );
  return lines.join("\r\n") + "\r\n";
}
