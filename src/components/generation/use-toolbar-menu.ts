import { useEffect, useId, useRef, useState, type RefObject } from "react";

/** Shared dismissal and keyboard focus for the two toolbar popovers. */
export function useToolbarMenu(
  trigger: RefObject<HTMLButtonElement | null>,
  disabled: boolean,
) {
  const container = useRef<HTMLDivElement>(null);
  const id = useId();
  const [opened, setOpen] = useState(false);
  const [pointerMotion, setPointerMotion] = useState(false);
  const open = opened && !disabled;
  if (opened && disabled) setOpen(false);

  useEffect(() => {
    if (!open) return;
    function outside(event: Event) {
      if (
        event.target instanceof Node &&
        !container.current?.contains(event.target)
      )
        setOpen(false);
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setPointerMotion(false);
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open, trigger]);

  return {
    id,
    container,
    open,
    pointerMotion,
    toggle: (detail: number) => {
      setPointerMotion(detail !== 0);
      setOpen(!open);
    },
    close: () => setOpen(false),
  };
}
