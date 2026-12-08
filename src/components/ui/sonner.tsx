"use client";

import { useSyncExternalStore } from "react";
import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

/** Where the header turns into the phone bar (header.module.css). */
const PHONE = "(max-width: 760px)";
const subscribePhone = (onChange: () => void) => {
  if (typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
};
const isPhone = () =>
  typeof window.matchMedia === "function" && window.matchMedia(PHONE).matches;

// Above the bottom edge (and the iPhone's home bar) on a phone.
const PHONE_BOTTOM = "calc(12px + env(safe-area-inset-bottom, 0px))";

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();
  const phone = useSyncExternalStore(subscribePhone, isPhone, () => false);

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // Wide screens: the bottom-right corner, well in from the edges,
      // clear of the header and the diagram's toolbar. Phones: a small
      // tile just above the bottom edge, never over the header.
      position={phone ? "bottom-center" : "bottom-right"}
      offset={
        phone
          ? { bottom: PHONE_BOTTOM, left: 12, right: 12 }
          : { bottom: 28, right: 28 }
      }
      mobileOffset={{ bottom: PHONE_BOTTOM, left: 12, right: 12 }}
      style={{ "--width": "330px" } as React.CSSProperties}
      toastOptions={{
        // E6: a raised tile with a purple key for its action.
        classNames: {
          toast:
            "toast e6-toast !py-[7px] !pr-2 !pl-4 !flex !items-center !justify-between !gap-3",
          title: "font-semibold text-[15px] m-0 !text-e6-ink",
          description: "!text-e6-muted",
          actionButton: "e6-toast-key !h-10 !px-4 !text-[15px]",
          closeButton: "e6-toast-close",
          cancelButton:
            "text-e6-muted underline underline-offset-4 hover:text-e6-ink",
        },
        duration: 5000,
      }}
      {...props}
    />
  );
};

export { Toaster };
