"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import styles from "./editorial.module.css";

/**
 * A code sample milled into the slab, with its caption engraved above it and
 * a Copy key beside the caption. Copies exactly the text shown.
 */
export function CopyCode({ caption, text }: { caption: string; text: string }) {
  const [copied, setCopied] = useState<boolean | "failed">(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
    } catch {
      setCopied("failed");
    }
    timer.current = window.setTimeout(() => setCopied(false), 2000);
  };

  return (
    <figure className={styles.codeBlock}>
      <div className={styles.codeHead}>
        <figcaption className="e6-kicker">{caption}</figcaption>
        <button
          type="button"
          className={`e6-key-quiet ${styles.copyKey}`}
          onClick={copy}
          aria-label={`Copy: ${caption}`}
        >
          {copied === true ? (
            <Check aria-hidden="true" />
          ) : (
            <Copy aria-hidden="true" />
          )}
          <span aria-live="polite">
            {copied === true
              ? "Copied"
              : copied === "failed"
                ? "Select to copy"
                : "Copy"}
          </span>
        </button>
      </div>
      {/* One-line commands wrap at their spaces on a narrow screen;
          longer code keeps its lines and scrolls. */}
      <pre data-wrap={!text.includes("\n") || undefined}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}
