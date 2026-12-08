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
      toastOptions={{
        // E6: a raised tile with a purple key for its action.
        classNames: {
          toast:
            "toast e6-toast !p-3 !pl-4 !flex !items-center !justify-between !gap-4",
          title: "font-semibold text-[15px] m-0 !text-e6-ink",
          description: "!text-e6-muted",
          actionButton: "e6-toast-key !h-10 !px-5 !text-[15px]",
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
