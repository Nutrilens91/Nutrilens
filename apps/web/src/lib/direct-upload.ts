/**
 * Browser side of direct-to-storage uploads (server/uploads.ts). Runs in client components only.
 *
 * 1. Shrinks the photo on the phone (about 300 KB instead of 4 MB, which matters on mobile data)
 *    and re-draws it, so the file sent is a fresh JPEG made by the browser, not the original.
 * 2. Asks /api/uploads for a single-use ticket, then PUTs the photo straight to private storage.
 * Returns the ticket; forms send only that.
 */

export async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    if (blob) return blob;
  } catch {
    /* fall through: the server re-checks everything anyway */
  }
  return file;
}

export class UploadError extends Error {}

const TYPES = ["image/jpeg", "image/png", "image/webp"];

export async function uploadPhoto(file: File, signal?: AbortSignal): Promise<string> {
  const blob = await shrink(file);
  const type = TYPES.includes(blob.type) ? blob.type : "";
  if (!type) throw new UploadError("Use a JPEG, PNG or WebP photo.");
  let res: Response;
  try {
    res = await fetch("/api/uploads", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ contentType: type, bytes: blob.size }),
      signal,
    });
  } catch {
    throw new UploadError("No connection. Check your data or Wi-Fi and try again.");
  }
  const data = (await res.json().catch(() => ({}))) as { ticket?: string; url?: string; headers?: Record<string, string>; error?: string };
  if (!res.ok || !data.ticket || !data.url) throw new UploadError(data.error ?? "Couldn't start the upload. Try again.");
  let put: Response;
  try {
    // credentials: our dev stand-in needs the session; a real bucket URL is cross-origin and gets none.
    put = await fetch(data.url, { method: "PUT", body: blob, headers: data.headers, signal, credentials: "same-origin" });
  } catch {
    throw new UploadError("The upload didn't finish. Check your connection and try again.");
  }
  if (!put.ok) throw new UploadError("The upload didn't finish. Try choosing the photo again.");
  return data.ticket;
}
