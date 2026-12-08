"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import { Check, ChevronRight, Copy, ExternalLink } from "lucide-react";

import type {
  CredentialKind,
  CredentialStatus,
} from "~/features/credentials/api";
import { useCredentialSetting } from "~/hooks/use-credential-setting";
import { GITHUB_REPO_URL } from "~/lib/site";

import styles from "./credential-dialog.module.css";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";

const CREDENTIAL_LABELS = {
  openai_api_key: {
    noun: "key",
    name: "API key",
    inputLabel: "OpenAI API key",
    placeholder: "sk-...",
    saved: "Key saved. Paste a new one to replace it.",
  },
  github_pat: {
    noun: "token",
    name: "GitHub token",
    inputLabel: "GitHub personal access token",
    placeholder: "github_pat_...",
    saved: "Token saved. Paste a new one to replace it.",
  },
} as const;

interface CredentialDialogProps {
  credential: CredentialKind;
  isOpen: boolean;
  onClose: () => void;
  onSaved?: () => void | Promise<void>;
  title: string;
  description: string;
  setup: {
    instructions: ReactNode;
    url: string;
    linkLabel: string;
    aiPrompt: string;
  };
  dataUsage: ReactNode;
  /**
   * A preferred way in, shown above the pasted-credential steps, which then
   * stay folded behind `alternativeLabel` until opened (or while a pasted
   * credential is saved).
   */
  primary?: (context: CredentialDialogPrimaryContext) => ReactNode;
  alternativeLabel?: string;
}

/** Scrolls what just opened into view inside the dialog, after it lays out. */
function revealSoon(element: Element | null) {
  if (!element) return;
  window.requestAnimationFrame(() => {
    const still = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    element.scrollIntoView?.({
      block: "nearest",
      behavior: still ? "auto" : "smooth",
    });
  });
}

/** A section opened: show what it holds. */
function revealOnOpen(event: SyntheticEvent<HTMLDetailsElement>) {
  if (event.currentTarget.open) revealSoon(event.currentTarget);
}

export interface CredentialDialogPrimaryContext {
  status: CredentialStatus | null;
  disconnectGitHub: () => Promise<boolean>;
  isPending: boolean;
  pendingAction: ReturnType<typeof useCredentialSetting>["pendingAction"];
}

export function CredentialDialog({
  credential,
  isOpen,
  onClose,
  onSaved,
  title,
  description,
  setup,
  dataUsage,
  primary,
  alternativeLabel,
}: CredentialDialogProps) {
  const inputId = useId();
  const hintId = useId();
  const labels = CREDENTIAL_LABELS[credential];
  const [showAlternative, setShowAlternative] = useState(false);
  const {
    clear,
    disconnectGitHub,
    error,
    isConfigured,
    isPending,
    pendingAction,
    save,
    setValue,
    status,
    value,
  } = useCredentialSetting({ credential, isOpen });
  const errors = {
    load: `Could not load the saved-${labels.noun} status.`,
    save: `Could not save the ${labels.name}. Please try again.`,
    clear: `Could not clear the ${labels.name}. Please try again.`,
    disconnect: "Could not disconnect GitHub. Please try again.",
  };
  const showForm = !primary || showAlternative || isConfigured;
  // The token steps, once asked for, come into view (a phone sheet would
  // otherwise open them below its fold).
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (showAlternative) revealSoon(formRef.current);
  }, [showAlternative]);
  const errorAlert = error && (
    <p role="alert" className={styles.alert}>
      {errors[error]}
    </p>
  );
  const dataUsageDetails = (
    <details className={styles.details} onToggle={revealOnOpen}>
      <summary>
        <ChevronRight className={styles.chevron} aria-hidden="true" />
        How your data is used
      </summary>
      <p>
        {dataUsage} You can also{" "}
        <a href={GITHUB_REPO_URL} target="_blank" rel="noopener noreferrer">
          self-host
        </a>
        .
      </p>
    </details>
  );

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isPending || !value.trim()) return;
    if (await save()) {
      onClose();
      await onSaved?.();
    }
  };

  const handleClear = async () => {
    if (await clear()) {
      if (onSaved) {
        onClose();
        await onSaved();
      }
    }
  };

  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={styles.dialog}
        onOpenAutoFocus={(event) => {
          // Radix skips links when it picks what to focus; a primary action
          // that is a link marks itself so it still gets the first focus.
          const target = (
            event.currentTarget as HTMLElement | null
          )?.querySelector<HTMLElement>("[data-dialog-autofocus]");
          if (target) {
            event.preventDefault();
            target.focus();
            return;
          }
          // On a touch screen the field comes first but doesn't take focus
          // by itself: that would throw the keyboard up over the sheet
          // before anyone has a key to paste.
          if (window.matchMedia?.("(pointer: coarse)").matches) {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus({
              preventScroll: true,
            });
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {primary?.({ status, disconnectGitHub, isPending, pendingAction })}
        {!showForm && (
          <>
            <div className={styles.stack}>
              {dataUsageDetails}
              {errorAlert}
            </div>
            {/* The same foot as the form's: the other way in where the
                form keeps "Clear", Cancel where the form keeps it. */}
            <div className={styles.footer}>
              <button
                type="button"
                onClick={() => setShowAlternative(true)}
                className={styles.textButton}
              >
                {alternativeLabel}
              </button>
              <div className={`${styles.footerKeys} ${styles.footerOne}`}>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPending}
                  className={`e6-key-quiet ${styles.quiet}`}
                >
                  Cancel
                </button>
              </div>
            </div>
          </>
        )}
        {primary && showForm && (
          <p className={`e6-kicker ${styles.or}`}>Or use a {labels.noun}</p>
        )}
        {showForm && (
          <form ref={formRef} onSubmit={handleSubmit} className={styles.form}>
            {/* The field first: what to do, and where it is kept. */}
            <div className={styles.field}>
              <label htmlFor={inputId} className={styles.fieldLabel}>
                Paste your {labels.noun}
              </label>
              <Input
                id={inputId}
                type="password"
                aria-label={labels.inputLabel}
                aria-describedby={hintId}
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                placeholder={
                  isConfigured
                    ? `Paste a replacement ${labels.noun}`
                    : labels.placeholder
                }
                value={value}
                onChange={(event) => setValue(event.target.value)}
                disabled={isPending}
                className="ph-no-capture"
                required
              />
              <p id={hintId} className={styles.note}>
                {isConfigured
                  ? labels.saved
                  : "Saved in this browser for 30 days. Clear it anytime."}
              </p>
            </div>
            {/* Then, folded away, how to get one. */}
            <details className={styles.helpFold} onToggle={revealOnOpen}>
              <summary>
                <ChevronRight className={styles.chevron} aria-hidden="true" />
                Need a {labels.noun}?
              </summary>
              <div className={styles.help}>
                <p className={styles.helpText}>{setup.instructions}</p>
                <div className={styles.pair}>
                  <a
                    href={setup.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`e6-key-quiet ${styles.quiet} ${styles.small}`}
                  >
                    {setup.linkLabel}
                    <ExternalLink aria-hidden="true" />
                  </a>
                  <CopySetupPrompt prompt={setup.aiPrompt} />
                </div>
                <p className={`${styles.note} ${styles.helper}`}>
                  The prompt walks any AI chat through it, step by step.
                </p>
              </div>
            </details>
            {dataUsageDetails}
            {errorAlert}
            <div className={styles.footer}>
              {isConfigured && (
                <button
                  type="button"
                  onClick={() => void handleClear()}
                  disabled={isPending}
                  className={styles.textButton}
                >
                  {pendingAction === "clear"
                    ? "Clearing..."
                    : `Clear ${labels.noun}`}
                </button>
              )}
              <div className={styles.footerKeys}>
                <button
                  type="button"
                  onClick={onClose}
                  disabled={isPending}
                  className={`e6-key-quiet ${styles.quiet}`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!value.trim() || isPending}
                  className={`e6-key ${styles.key}`}
                >
                  {pendingAction === "save"
                    ? "Saving..."
                    : onSaved
                      ? "Save & retry"
                      : `Save ${labels.noun}`}
                </button>
              </div>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function CopySetupPrompt({ prompt }: { prompt: string }) {
  const [status, setStatus] = useState<"idle" | "copied" | "failed">("idle");

  const copyPrompt = async () => {
    try {
      await navigator.clipboard.writeText(prompt);
      setStatus("copied");
    } catch {
      setStatus("failed");
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void copyPrompt()}
        className={`e6-key-quiet ${styles.quiet} ${styles.small}`}
      >
        {status === "copied" ? (
          <Check aria-hidden="true" />
        ) : (
          <Copy aria-hidden="true" />
        )}
        <span aria-live="polite">
          {status === "copied"
            ? "Copied! Paste into your AI"
            : "Copy prompt for my AI"}
        </span>
      </button>
      {status === "failed" && (
        <div className={`${styles.stack} ${styles.fallback}`}>
          <p role="alert" className={styles.alert}>
            Couldn’t copy. Select the prompt below to copy it manually.
          </p>
          <textarea
            aria-label="AI setup prompt"
            readOnly
            value={prompt}
            onFocus={(event) => event.currentTarget.select()}
            className={styles.prompt}
          />
        </div>
      )}
    </>
  );
}
