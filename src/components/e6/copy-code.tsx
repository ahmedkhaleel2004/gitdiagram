"use client";

import { Check, Copy } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import styles from "./editorial.module.css";

/** A one-line command's words, each kept whole when the line wraps (a
 *  "--flag" never splits at its hyphens); the spaces between stay text, so
 *  a selection copies the command as it is. */
function words(text: string) {
  return text.split(" ").flatMap((word, index) => [
    ...(index ? [" "] : []),
    <span key={index} className={styles.word}>
      {word}
    </span>,
  ]);
}

/**
 * A code sample milled into the slab, with its caption engraved above it and
 * a Copy key set in the well's top-right corner. Copies exactly the text
 * shown.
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
      <figcaption className="e6-kicker">{caption}</figcaption>
      <div className={styles.codeWell}>
        {/* One-line commands wrap at their spaces on a narrow screen;
            longer code keeps its lines and scrolls. */}
        <pre data-wrap={!text.includes("\n") || undefined}>
          <code>{text.includes("\n") ? text : words(text)}</code>
        </pre>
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
          <span aria-live="polite" className={styles.copyLabel}>
            {copied === true
              ? "Copied"
              : copied === "failed"
                ? "Select to copy"
                : "Copy"}
          </span>
        </button>
      </div>
    </figure>
  );
}
