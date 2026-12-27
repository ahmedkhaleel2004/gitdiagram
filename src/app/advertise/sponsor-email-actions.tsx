"use client";

import { useEffect, useRef, useState } from "react";
import { Check, Copy, Mail } from "lucide-react";
import styles from "./sponsor-page.module.css";

/**
 * Email Ahmed, and the address itself printed on its own key, which copies
 * it. The key keeps its width when it says "Copied".
 */
export function SponsorEmailActions({
  email,
  mailto,
}: {
  email: string;
  mailto: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(email);
      setCopied(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.location.href = mailto;
    }
  };

  return (
    <div className={styles.contactActions}>
      <a href={mailto} className={`e6-key ${styles.contactPrimary}`}>
        <Mail aria-hidden="true" />
        Email Ahmed
      </a>
      <button
        type="button"
        onClick={handleCopy}
        className={`e6-key-quiet ${styles.contactCopy}`}
        aria-label={copied ? `Copied ${email}` : `Copy email ${email}`}
      >
        {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        <span className={styles.contactCopyText}>
          <span data-on={!copied || undefined}>{email}</span>
          <span data-on={copied || undefined} aria-hidden="true">
            Copied
          </span>
        </span>
        <span className="sr-only" aria-live="polite">
          {copied ? "Copied email" : ""}
        </span>
      </button>
    </div>
  );
}
