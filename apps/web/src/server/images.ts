import "server-only";

/**
 * Upload safety (loophole S3):
 * - Only JPEG, PNG or WebP, detected from the file's own bytes (not its name or claimed type).
 * - Size and pixel limits, so a decompression bomb can't exhaust the server.
 * - Re-encoded to WebP: anything hidden in the original file is dropped, and so is all
 *   metadata (EXIF, including GPS location and the phone's model).
 * - Rotated upright from the EXIF orientation before the metadata goes.
 */

export type PhotoProblem = "too_large" | "not_image" | "too_small" | "unreadable";

export function sniffImage(buf: Buffer): "jpeg" | "png" | "webp" | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  return null;
}

export interface CleanPhoto {
  data: Buffer;
  width: number;
  height: number;
}

export async function cleanPhoto(input: Buffer, maxBytes: number): Promise<CleanPhoto | PhotoProblem> {
  if (input.length > maxBytes) return "too_large";
  if (!sniffImage(input)) return "not_image";
  const sharp = (await import("sharp")).default;
  try {
    const img = sharp(input, { limitInputPixels: 60_000_000, failOn: "error" });
    const meta = await img.metadata();
    if (!meta.width || !meta.height) return "unreadable";
    if (Math.min(meta.width, meta.height) < 300) return "too_small";
    const { data, info } = await img
      .rotate()
      .resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    return "unreadable";
  }
}

export function photoProblemText(p: PhotoProblem): string {
  switch (p) {
    case "too_large":
      return "That photo is too large (10 MB at most).";
    case "not_image":
      return "Use a JPEG, PNG or WebP photo.";
    case "too_small":
      return "That photo is too small to read. Take it closer, at least 300 pixels on each side.";
    case "unreadable":
      return "We couldn't open that photo. Try taking it again.";
  }
}
