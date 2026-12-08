"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import styles from "./editorial.module.css";

/**
 * A code sample milled into the slab, under a label row: its caption
 * engraved on the left, a Copy key on the right. The code keeps its lines
 * whole and scrolls sideways when it is wider than the well (a command
 * never wraps mid-way). Copies exactly the text shown.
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
      <figcaption className={styles.codeHead}>
        <span className="e6-kicker">{caption}</span>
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
      </figcaption>
      <pre tabIndex={0}>
        <code>{text}</code>
      </pre>
    </figure>
  );
}
