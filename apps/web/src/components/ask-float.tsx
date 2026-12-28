"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { AskChat, type AskChatTarget } from "./ask-chat";
import r from "./result.module.css";
import s from "./ui.module.css";

/** Sent by AskOpener; handled (preventDefault) by the panel when it is on the page. */
const OPEN = "nl:ask";

function askHref(target: AskChatTarget, tell = false) {
  const q = new URLSearchParams();
  if (target.scan) q.set("scan", target.scan);
  if (target.product) q.set("product", target.product);
  if (target.for) q.set("for", target.for);
  if (tell) q.set("tell", "1");
  return `/ask?${q.toString()}`;
}

/** A click that should stay a link: new tab, new window. */
const modified = (e: React.MouseEvent) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;

/**
 * "Ask AI" on a result (2026-12-28): a button that floats over the page and opens the conversation
 * without leaving the result, as a bottom sheet on a phone and a side panel on a wide screen. The
 * chat stays mounted once opened, so closing the panel keeps the conversation while the page is open.
 *
 * `on`: the person ticked "Write advice for me with AI". Without it nothing is sent: the panel says
 * what turning it on would send, and where. Without JavaScript the button is a link to the Ask page
 * (or to that setting).
 */
export function AskFloat({
  on,
  target,
  productName,
  suggestions,
  maxLength,
  maxPack,
  pack = false,
  who = null,
}: {
  on: boolean;
  target: AskChatTarget;
  productName: string;
  suggestions: readonly string[];
  maxLength: number;
  maxPack: number;
  /** The rules gave no day verdict: the conversation starts from what the pack says. */
  pack?: boolean;
  who?: string | null;
}) {
  const uid = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const button = useRef<HTMLAnchorElement>(null);
  const [opened, setOpened] = useState(false);

  function open(tell = false) {
    const d = dialog.current;
    if (!d) return;
    setOpened(true);
    if (!d.open) {
      // Wide screens: the result stays usable beside the panel. Phones: the sheet covers it.
      if (window.matchMedia("(min-width: 960px)").matches) d.show();
      else d.showModal();
    }
    if (tell)
      requestAnimationFrame(() => {
        const box = d.querySelector<HTMLDetailsElement>("details[data-pack-box]");
        if (!box) return;
        box.open = true;
        box.querySelector("textarea")?.focus();
      });
  }

  function close() {
    dialog.current?.close();
    button.current?.focus();
  }

  useEffect(() => {
    const onOpen = (e: Event) => {
      e.preventDefault();
      open(true);
    };
    // Escape closes a modal dialog by itself, but not the side panel.
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && dialog.current?.open && !dialog.current.matches(":modal")) close();
    };
    window.addEventListener(OPEN, onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(OPEN, onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  return (
    <>
      {/* Room at the end of the page, so the button never sits on the last line. */}
      <div className={r.askSpace} aria-hidden="true" />
      <Link
        ref={button}
        href={on ? askHref(target) : "/profile#privacy"}
        prefetch={false}
        className={r.askFab}
        data-ask={on ? "on" : "off"}
        onClick={(e) => {
          if (modified(e)) return;
          e.preventDefault();
          open();
        }}
      >
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M21 11.5a8 8 0 0 1-8 8H4l2-3.3A8 8 0 1 1 21 11.5z" />
          <path d="M9 11.5h7" />
        </svg>
        Ask AI
      </Link>
      <dialog ref={dialog} className={r.askPanel} aria-labelledby={`${uid}-h`}>
        <div className={r.askHead}>
          <div>
            <h2 id={`${uid}-h`}>Ask AI</h2>
            <p>
              About {productName}
              {who ? `, for ${who}` : ""}
            </p>
          </div>
          <button type="button" className={r.askClose} onClick={close} aria-label="Close">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        {opened && (
          <div className={r.askBody}>
            {on ? (
              <AskChat target={target} suggestions={suggestions} maxLength={maxLength} maxPack={maxPack} packOpen={pack} who={who} />
            ) : (
              <div className={s.stack}>
                <p className={s.cardTitle}>AI advice is turned off</p>
                <p>Turn it on to ask questions about a product, and to get tips on each result written from your profile and food log.</p>
                <p>It is off until you turn it on, because it sends your health needs to our AI provider. You can turn it off again at any time.</p>
                <Link className={s.btn} href="/profile#privacy">
                  Turn it on in your profile
                </Link>
                <button type="button" className={s.btnSecondary} onClick={close}>
                  Not now
                </button>
              </div>
            )}
          </div>
        )}
      </dialog>
    </>
  );
}

/** A link to the Ask page's pack box that opens the panel instead, when the panel is on the page. */
export function AskOpener({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) {
  return (
    <Link
      href={href}
      prefetch={false}
      className={className}
      onClick={(e) => {
        if (modified(e)) return;
        if (!window.dispatchEvent(new CustomEvent(OPEN, { cancelable: true }))) e.preventDefault();
      }}
    >
      {children}
    </Link>
  );
}
