"use client";

import { useTheme } from "next-themes";
import { Toaster as Sonner } from "sonner";

type ToasterProps = React.ComponentProps<typeof Sonner>;

const Toaster = ({ ...props }: ToasterProps) => {
  const { theme = "system" } = useTheme();

  return (
    <Sonner
      theme={theme as ToasterProps["theme"]}
      className="toaster group"
      // In the header bar, beside the GitHub stars (over the whole bar on a
      // phone): never over the diagram, its keys or a video's controls.
      position="top-right"
      offset={{ top: 9, right: 232 }}
      mobileOffset={{ top: 2, left: 8, right: 8 }}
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
