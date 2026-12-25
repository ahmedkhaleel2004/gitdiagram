"use client";

import { usePathname } from "next/navigation";
import { useRef, useState, type ReactNode } from "react";

import { readyLazy } from "~/components/ready-lazy";
import { editorial } from "~/components/e6/editorial";

const loadApiKeyDialog = () =>
  import("./api-key-dialog").then((module) => module.ApiKeyDialog);
const loadPrivateReposDialog = () =>
  import("./private-repos-dialog").then((module) => module.PrivateReposDialog);
const ApiKeyDialog = readyLazy(loadApiKeyDialog, "ApiKeyDialog");
const PrivateReposDialog = readyLazy(
  loadPrivateReposDialog,
  "PrivateReposDialog",
);

/** The header's dialogs a page of text can open in place. */
export type TextPageDialog = "openai-key" | "private-repos";

/**
 * Words in a paragraph that open one of the header's dialogs right here
 * (the same dialog as the header's key, fetched on hover or focus), so an
 * answer that says "add your own key" is one press from doing it. Focus
 * comes back to the words when it closes.
 */
export function TextPageDialogLink({
  dialog,
  children,
}: {
  dialog: TextPageDialog;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();
  const [load, { preload }] =
    dialog === "openai-key"
      ? [loadApiKeyDialog, ApiKeyDialog]
      : [loadPrivateReposDialog, PrivateReposDialog];
  const close = () => {
    setOpen(false);
    // After the dialog has put focus back where it found it.
    window.setTimeout(() => opener.current?.focus({ preventScroll: true }), 0);
  };
  return (
    <>
      <button
        ref={opener}
        type="button"
        className={`e6-link ${editorial.inlineButton}`}
        aria-haspopup="dialog"
        onFocus={() => void preload()}
        onPointerEnter={() => void preload()}
        // Not caught, unlike the preload: after a deploy took the old chunk
        // away, a press reloads the page once (chunk-reload.ts).
        onClick={() => void load().then(() => setOpen(true))}
      >
        {children}
      </button>
      {open &&
        (dialog === "openai-key" ? (
          <ApiKeyDialog isOpen onClose={close} />
        ) : (
          <PrivateReposDialog
            isOpen
            source="menu"
            returnTo={pathname}
            onClose={close}
          />
        ))}
    </>
  );
}
