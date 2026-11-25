import { serializeJsonLd } from "@/lib/json-ld";

/** The ONLY component allowed to use dangerouslySetInnerHTML (ESLint enforces it). */
export function JsonLd({ data }: { data: Record<string, unknown> }) {
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }} />;
}
