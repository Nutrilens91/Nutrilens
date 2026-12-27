"use client";

import { barcodeProblemText, parseBarcode } from "@nutrilens/rules/barcode";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, useTransition } from "react";
import {
  cameraHelp,
  cameraProblem,
  chromeIntentUrl,
  detectInAppBrowser,
  platformOf,
  type InAppBrowser,
} from "@/lib/in-app-browser";
import { UploadError, uploadPhoto } from "@/lib/direct-upload";
import f from "./forms.module.css";
import s from "./ui.module.css";

/**
 * Barcode scanner with fallbacks (loopholes W3/W4):
 * 1. Native BarcodeDetector (Chrome on Android) when it supports EAN-13.
 * 2. Otherwise the ZXing decoder in WebAssembly, self-hosted and loaded only when needed.
 * 3. A photo of the pack and one box for the barcode or the name, always visible.
 * The barcode is read on the device and only its number is sent. A photo without one (2026-12-27:
 * people photograph the front of the pack) is uploaded for the AI to read the product's name,
 * for signed-in people and only when `readsPhotos`.
 */

type Mode = "user" | "guest";
type Method = "scan" | "photo" | "manual";
type Hit = { text: string; format: string };
type Source = HTMLVideoElement | Blob;
interface Decoder {
  detect(src: Source, canvas: HTMLCanvasElement | null): Promise<Hit | null>;
}

interface NativeDetector {
  detect(src: unknown): Promise<{ rawValue: string; format: string }[]>;
}
interface NativeDetectorCtor {
  new (o: { formats: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
}

async function nativeDecoder(): Promise<Decoder | null> {
  const BD = (window as unknown as { BarcodeDetector?: NativeDetectorCtor }).BarcodeDetector;
  if (!BD) return null;
  try {
    const supported = await BD.getSupportedFormats();
    const formats = ["ean_13", "ean_8", "upc_a", "upc_e"].filter((x) => supported.includes(x));
    if (!formats.includes("ean_13")) return null;
    const d = new BD({ formats });
    return {
      async detect(src) {
        const input = src instanceof Blob ? await createImageBitmap(src) : src;
        const r = await d.detect(input);
        return r[0] ? { text: r[0].rawValue, format: r[0].format } : null;
      },
    };
  } catch {
    return null;
  }
}

async function zxingDecoder(): Promise<Decoder> {
  const z = await import("zxing-wasm/reader");
  z.prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? `/vendor/${path}` : prefix + path) },
  });
  const opts = { formats: ["EAN13", "EAN8", "UPCA", "UPCE"] as ("EAN13" | "EAN8" | "UPCA" | "UPCE")[], tryHarder: true, maxNumberOfSymbols: 1 };
  return {
    async detect(src, canvas) {
      let input: Blob | ImageData;
      if (src instanceof Blob) input = src;
      else {
        const w = src.videoWidth;
        const h = src.videoHeight;
        const ctx = canvas?.getContext("2d", { willReadFrequently: true });
        if (!w || !h || !canvas || !ctx) return null;
        canvas.width = w;
        canvas.height = h;
        ctx.drawImage(src, 0, 0, w, h);
        input = ctx.getImageData(0, 0, w, h);
      }
      const r = await z.readBarcodes(input, opts);
      const hit = r.find((x) => x.isValid);
      return hit ? { text: hit.text, format: hit.format } : null;
    },
  };
}

const noSubscribe = () => () => {};

let decoderPromise: Promise<Decoder> | null = null;
function getDecoder(): Promise<Decoder> {
  decoderPromise ??= nativeDecoder().then((d) => d ?? zxingDecoder());
  return decoderPromise;
}

export function Scanner({ mode, readsPhotos = false }: { mode: Mode; readsPhotos?: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const [camera, setCamera] = useState<"off" | "starting" | "on">("off");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  // The typed barcode was rejected: mark the field invalid and tie the error to it (WCAG 3.3.1).
  const [manualInvalid, setManualInvalid] = useState(false);
  const manualRef = useRef<HTMLInputElement>(null);
  const [fetching, setFetching] = useState(false);
  // Guest lookups are a page navigation; the transition ends when it does, including when the
  // answer is "not found" on this same page (a plain flag would stay set and lock the buttons).
  const [navigating, startNavigation] = useTransition();
  const busy = fetching || navigating;
  const router = useRouter();
  // The user agent only exists in the browser; "" during server rendering.
  const ua = useSyncExternalStore(noSubscribe, () => navigator.userAgent, () => "");
  const href = useSyncExternalStore(noSubscribe, () => location.href, () => "");
  const app: InAppBrowser | null = ua ? detectInAppBrowser(ua) : null;
  const inApp = app ? { app, intent: platformOf(ua) === "android" ? chromeIntentUrl(href) : null, ios: platformOf(ua) === "ios" } : null;

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCamera("off");
  }, []);

  useEffect(() => {
    const onHide = () => document.visibilityState === "hidden" && stopCamera();
    document.addEventListener("visibilitychange", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      stopCamera();
    };
  }, [stopCamera]);

  const submit = useCallback(
    async (raw: string, format: string, method: Method) => {
      const parsed = parseBarcode(raw, /upc[_-]?e/i.test(format) ? "upce" : undefined);
      if (!parsed.ok) {
        setError(barcodeProblemText(parsed.problem));
        if (method === "manual") {
          setManualInvalid(true);
          manualRef.current?.focus();
        }
        return;
      }
      setError("");
      setManualInvalid(false);
      setMessage("");
      if (mode === "guest") {
        startNavigation(() => router.push(`/browse/scan?barcode=${parsed.gtin}`));
        return;
      }
      setFetching(true);
      setMessage(`Found ${parsed.gtin}. Looking it up…`);
      try {
        const res = await fetch("/api/scans", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ barcode: parsed.gtin, method }),
        });
        const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
        if (data.url) {
          startNavigation(() => router.push(data.url!));
          return;
        }
        setMessage("");
        if (res.status === 404) startNavigation(() => router.push(`/scan?missing=${parsed.gtin}`));
        else setError(data.error === "rate_limited" ? "Too many scans in a short time. Wait a little and try again." : "Something went wrong. Try again.");
      } catch {
        setMessage("");
        setError("No connection. Check your data or Wi-Fi and try again.");
      } finally {
        setFetching(false);
      }
    },
    [mode, router],
  );

  async function startCamera() {
    setError("");
    if (!window.isSecureContext) return setError(cameraHelp("insecure", "other"));
    if (!navigator.mediaDevices?.getUserMedia) return setError(cameraHelp("unsupported", "other"));
    setCamera("starting");
    setMessage("Starting the camera…");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      setCamera("on");
      setMessage(readsPhotos ? "Point the camera at the barcode. No barcode? Show the front of the pack and take a picture." : "Point the camera at the barcode.");
      const decoder = await getDecoder();
      let last = "";
      const tick = async () => {
        if (!streamRef.current) return;
        try {
          const hit = await decoder.detect(video, canvasRef.current);
          // Two identical reads in a row before accepting (fewer misreads).
          if (hit && hit.text === last) {
            stopCamera();
            await submit(hit.text, hit.format, "scan");
            return;
          }
          last = hit?.text ?? "";
        } catch {
          /* a bad frame; keep going */
        }
        timerRef.current = window.setTimeout(tick, 180);
      };
      void tick();
    } catch (e) {
      stopCamera();
      setMessage("");
      setError(cameraHelp(cameraProblem(e), platformOf(navigator.userAgent)));
    }
  }

  async function onPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (file) await readPhoto(file);
  }

  /** A barcode anywhere in the photo wins; without one, the name (or the label) is read from it. */
  async function readPhoto(file: File) {
    setError("");
    setMessage("Reading your photo…");
    let hit: Hit | null = null;
    try {
      hit = await (await getDecoder()).detect(file, canvasRef.current);
    } catch {
      /* no barcode reader, or a photo it can't open: try the name */
    }
    if (hit) return void (await submit(hit.text, hit.format, "photo"));
    if (!readsPhotos) {
      setMessage("");
      setError(`Couldn't find a barcode in that photo. Try again closer, in good light, or type the product's name${mode === "guest" ? ". Sign in to check a product from a photo of the pack" : ""}.`);
      return;
    }
    setFetching(true);
    setMessage("No barcode in that photo. Reading the product's name…");
    try {
      const res = await fetch("/api/label-check", {
        method: "POST",
        body: new URLSearchParams({ photo_front: await uploadPhoto(file) }),
        headers: { Accept: "application/json" },
      });
      const data = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (data.url) startNavigation(() => router.push(data.url!));
      else setError(data.error ?? "Couldn't read that photo. Type the product's name instead.");
    } catch (err) {
      setError(err instanceof UploadError ? err.message : "No connection. Check your data or Wi-Fi and try again.");
    } finally {
      setMessage("");
      setFetching(false);
    }
  }

  /** The picture the camera shows now, for a pack with no barcode in view. */
  function takePicture() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video?.videoWidth || !canvas) return;
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    canvas.toBlob((b) => {
      stopCamera();
      if (b) void readPhoto(new File([b], "pack.jpg", { type: "image/jpeg" }));
    }, "image/jpeg", 0.9);
  }

  function onManual(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const value = String(new FormData(e.currentTarget).get("barcode") ?? "").trim();
    // Letters: a name, not a barcode.
    if (/\p{L}/u.test(value)) return startNavigation(() => router.push(`${mode === "guest" ? "/browse" : "/search"}?q=${encodeURIComponent(value.slice(0, 80))}`));
    void submit(value, "", "manual");
  }

  return (
    <div className={s.scanner}>
      {inApp && (
        <div className={s.banner} role="note">
          <p>
            You&apos;re in {inApp.app}&apos;s built-in browser, where the camera often doesn&apos;t work.{" "}
            {inApp.intent ? (
              <a href={inApp.intent}>Open NutriLens in Chrome</a>
            ) : inApp.ios ? (
              <>Tap the ••• or share menu and choose &quot;Open in Safari&quot;.</>
            ) : (
              <>Open this page in your phone&apos;s browser.</>
            )}{" "}
            Typing the barcode or the name works here too.
          </p>
        </div>
      )}

      <div className={s.viewfinder} hidden={camera === "off"}>
        <video ref={videoRef} muted playsInline aria-label="Camera preview" />
        <span className={s.aim} aria-hidden="true" />
      </div>
      <canvas ref={canvasRef} className={s.hiddenCanvas} aria-hidden="true" />

      <div className={s.row3}>
        {camera === "off" ? (
          <button type="button" className={s.btn} onClick={() => void startCamera()} disabled={busy}>
            Scan with camera
          </button>
        ) : (
          <>
            {readsPhotos && (
              <button type="button" className={s.btn} onClick={takePicture} disabled={busy || camera !== "on"}>
                Take a picture
              </button>
            )}
            <button type="button" className={s.btnSecondary} onClick={stopCamera}>
              Stop camera
            </button>
          </>
        )}
        <label className={s.btnSecondary}>
          {readsPhotos ? "Upload a photo of the pack" : "Upload a photo of the barcode"}
          <input type="file" accept="image/*" capture="environment" className="visually-hidden" onChange={(e) => void onPhoto(e)} disabled={busy} />
        </label>
      </div>

      <p role="status" className={s.lead}>
        {navigating ? "Looking it up…" : message}
      </p>
      {error && (
        <p role="alert" id="scanner-error" className={f.error}>
          {error}
        </p>
      )}

      <form
        className={f.form}
        method={mode === "guest" ? "get" : "post"}
        action={mode === "guest" ? "/browse/scan" : "/api/scans"}
        onSubmit={onManual}
        noValidate
      >
        {mode === "user" && <input type="hidden" name="method" value="manual" />}
        <label className={f.field}>
          Or type the barcode or the product name
          <input
            className={f.input}
            name="barcode"
            autoComplete="off"
            maxLength={80}
            enterKeyHint="search"
            placeholder="e.g. 5 000159 484695 or Milo"
            aria-describedby={manualInvalid && error ? "barcode-hint scanner-error" : "barcode-hint"}
            aria-invalid={manualInvalid && !!error ? true : undefined}
            ref={manualRef}
            onChange={() => manualInvalid && setManualInvalid(false)}
          />
          <span id="barcode-hint" className={f.hint}>
            The 8–13 numbers under the bars, or the name on the front of the pack.
          </span>
        </label>
        <button className={s.btnSecondary} type="submit" disabled={busy}>
          Look it up
        </button>
      </form>
    </div>
  );
}
