"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { useScrimKey } from "~/components/e6/scrim";
import { cn } from "~/lib/utils";

import styles from "./dialog.module.css";

const Dialog = DialogPrimitive.Root;

const DialogPortal = DialogPrimitive.Portal;

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    // Lets the page behind the browser's own bars take the scrim's tint
    // (globals.css) while a dialog is open.
    data-e6-scrim="dialog"
    className={cn(styles.overlay, className)}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

// How much less than the layout viewport the visible area must be for a
// keyboard to be up (toolbars that come and go take far less).
const KEYBOARD_MIN = 150;

// A flick faster than this (px per ms) closes the sheet however short it was.
const FLICK_VELOCITY = 0.4;
const DRAWER_EASE = "cubic-bezier(0.32, 0.72, 0, 1)";

/** Sets an inline style, or clears it with an empty value. */
function setStyle(element: HTMLElement | null, name: string, value: string) {
  if (!element) return;
  if (value) element.style.setProperty(name, value);
  else element.style.removeProperty(name);
}

function isTextEntry(element: Element | null) {
  if (!element) return false;
  if (element instanceof HTMLTextAreaElement) return true;
  if ((element as HTMLElement).isContentEditable) return true;
  if (!(element instanceof HTMLInputElement)) return false;
  return ![
    "button",
    "checkbox",
    "color",
    "file",
    "hidden",
    "image",
    "radio",
    "range",
    "reset",
    "submit",
  ].includes(element.type);
}

/**
 * On a phone the sheet stands on whatever the keyboard leaves visible: it
 * sits on the keyboard's top edge and is never taller than the visible
 * area, so its title and ✕ stay on screen. The numbers go to CSS variables
 * the phone layout reads; wider layouts ignore them.
 */
function useVisibleViewport(
  content: React.RefObject<HTMLElement | null>,
  probe: React.RefObject<HTMLElement | null>,
) {
  React.useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    let lastLift = 0;
    let lastKeyboard = false;
    const measure = () => {
      frame = 0;
      const element = content.current;
      const bottomEdge = probe.current;
      if (!element || !bottomEdge) return;
      // Pinch-zoomed: leave the sheet where the page puts it.
      if (Math.abs(viewport.scale - 1) > 0.01) {
        element.style.removeProperty("--sheet-lift");
        element.style.removeProperty("--sheet-room");
        element.removeAttribute("data-keyboard");
        return;
      }
      // The layout viewport's bottom edge against the visible area's (the
      // visible area can be panned down inside it: offsetTop).
      const layoutBottom = bottomEdge.getBoundingClientRect().top;
      const visibleBottom = viewport.offsetTop + viewport.height;
      const lift = Math.max(0, Math.round(layoutBottom - visibleBottom));
      element.style.setProperty("--sheet-lift", `${lift}px`);
      element.style.setProperty(
        "--sheet-room",
        `${Math.round(viewport.height)}px`,
      );
      // A keyboard covers much more than any toolbar does. While it is up,
      // Safari floats its address pill and the form bar over the bottom of
      // what is visible: the sheet keeps clear room there and lets its keys
      // scroll with the rest (dialog.module.css, [data-keyboard]).
      const keyboard = layoutBottom - viewport.height > KEYBOARD_MIN;
      if (keyboard !== element.hasAttribute("data-keyboard"))
        element.toggleAttribute("data-keyboard", keyboard);
      // The keyboard just came up and the sheet got shorter: keep the field
      // being typed into in view inside it, above the floating bars.
      const active = document.activeElement;
      if (
        (lift > lastLift || (keyboard && !lastKeyboard)) &&
        isTextEntry(active) &&
        element.contains(active)
      ) {
        window.requestAnimationFrame(() =>
          active?.scrollIntoView({ block: "nearest" }),
        );
      }
      lastLift = lift;
      lastKeyboard = keyboard;
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
    };
  }, [content, probe]);
}

/**
 * Drag the phone sheet down by its grip to close it: it follows the finger,
 * resists being pulled up, and closes past a third of its height or on a
 * quick flick; otherwise it settles back.
 */
function useSheetDrag(
  content: React.RefObject<HTMLElement | null>,
  overlay: React.RefObject<HTMLElement | null>,
  close: () => void,
) {
  const drag = React.useRef<{
    pointerId: number;
    startY: number;
    startTime: number;
    offset: number;
    height: number;
  } | null>(null);

  const settle = (element: HTMLElement, scrim: HTMLElement | null) => {
    setStyle(element, "transition", `transform 320ms ${DRAWER_EASE}`);
    setStyle(element, "transform", "");
    setStyle(scrim, "transition", `filter 320ms ${DRAWER_EASE}`);
    setStyle(scrim, "filter", "");
    window.setTimeout(() => {
      setStyle(element, "transition", "");
      setStyle(scrim, "transition", "");
    }, 340);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    // One finger at a time; a second touch mid-drag is ignored.
    if (drag.current || event.button !== 0) return;
    const element = content.current;
    if (!element) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setStyle(element, "transition", "none");
    setStyle(overlay.current, "transition", "none");
    drag.current = {
      pointerId: event.pointerId,
      startY: event.clientY,
      startTime: event.timeStamp,
      offset: 0,
      height: element.getBoundingClientRect().height,
    };
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const state = drag.current;
    const element = content.current;
    if (!state || !element || event.pointerId !== state.pointerId) return;
    const pulled = event.clientY - state.startY;
    // Upwards it gives a little and then stiffens, never a hard wall.
    const offset = pulled >= 0 ? pulled : -Math.min(18, Math.sqrt(-pulled) * 2);
    state.offset = offset;
    setStyle(element, "transform", `translateY(${offset}px)`);
    // The scrim thins with filter: opacity() (see dialog.module.css).
    setStyle(
      overlay.current,
      "filter",
      offset > 0
        ? `opacity(${Math.max(0, 1 - offset / state.height).toFixed(3)})`
        : "",
    );
  };

  const onPointerEnd = (event: React.PointerEvent<HTMLElement>) => {
    const state = drag.current;
    const element = content.current;
    if (!state || event.pointerId !== state.pointerId) return;
    drag.current = null;
    if (!element) return;
    const elapsed = Math.max(1, event.timeStamp - state.startTime);
    const velocity = state.offset / elapsed;
    const dismiss =
      event.type === "pointerup" &&
      (state.offset > state.height / 3 ||
        (velocity > FLICK_VELOCITY && state.offset > 12));
    if (dismiss) {
      // The closing animation picks up from where the finger let go.
      setStyle(element, "transition", "");
      setStyle(overlay.current, "transition", "");
      close();
    } else {
      settle(element, overlay.current);
    }
  };

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
  };
}

/**
 * Pins an in-page sheet (or its dim) to the part of the page on screen:
 * the page cannot scroll while a dialog is open, so it stays there.
 */
function placeInPage(element: HTMLElement | null) {
  if (!element) return;
  const viewport = window.visualViewport;
  const top = window.scrollY + (viewport?.offsetTop ?? 0);
  const height = viewport?.height ?? window.innerHeight;
  element.style.setProperty("--page-top", `${Math.round(top)}px`);
  element.style.setProperty("--page-bottom", `${Math.round(top + height)}px`);
}

/** Marks the dialog scrolled (off its top) and with more below. */
function markScroll(element: HTMLElement | null, body: HTMLElement) {
  if (!element) return;
  const scrolled = body.scrollTop > 4;
  const more = body.scrollHeight - body.scrollTop - body.clientHeight > 4;
  if (scrolled !== element.hasAttribute("data-scrolled"))
    element.toggleAttribute("data-scrolled", scrolled);
  if (more !== element.hasAttribute("data-more"))
    element.toggleAttribute("data-more", more);
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> & {
    /**
     * On a phone, the sheet and its dim sit in the page where it is on
     * screen instead of being fixed to the screen: Safari then shows them
     * under its bars as they are (the sheet's texture runs on under its
     * toolbar), where a fixed one gets a flat band of colour there. For a
     * sheet with no text fields (the keyboard would move the page).
     */
    inPage?: boolean;
  }
>(
  (
    {
      className,
      children,
      onOpenAutoFocus,
      onCloseAutoFocus,
      inPage = false,
      ...props
    },
    ref,
  ) => {
    const contentRef = React.useRef<HTMLDivElement | null>(null);
    const overlayRef = React.useRef<HTMLDivElement | null>(null);
    const probeRef = React.useRef<HTMLSpanElement | null>(null);
    const closeRef = React.useRef<HTMLButtonElement | null>(null);
    // Where the page was and what had focus when the dialog opened.
    const opened = React.useRef<{
      scrollX: number;
      scrollY: number;
      focus: Element | null;
    } | null>(null);

    const setContentRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        contentRef.current = node;
        if (inPage) placeInPage(node);
        if (typeof ref === "function") ref(node);
        else if (ref) ref.current = node;
      },
      [inPage, ref],
    );
    const setOverlayRef = React.useCallback(
      (node: HTMLDivElement | null) => {
        overlayRef.current = node;
        if (inPage) placeInPage(node);
      },
      [inPage],
    );
    // Still on screen if the page moves under it after all (focus landing
    // in the sheet, the phone turned, the status bar tapped).
    React.useEffect(() => {
      if (!inPage) return;
      const place = () => {
        placeInPage(contentRef.current);
        placeInPage(overlayRef.current);
      };
      window.addEventListener("resize", place);
      window.addEventListener("scroll", place, { passive: true });
      return () => {
        window.removeEventListener("resize", place);
        window.removeEventListener("scroll", place);
      };
    }, [inPage]);

    useVisibleViewport(contentRef, probeRef);
    const scrimKey = useScrimKey();
    // Whether there is more below (a fade over the keys pinned at the
    // foot says so): checked as the body scrolls and as its contents
    // change (a section opened, a field revealed). A ref, not an effect:
    // the portal draws the body a render after this component's effects ran.
    const watchBody = React.useCallback((body: HTMLDivElement | null) => {
      if (!body || typeof ResizeObserver === "undefined") return;
      const update = () => markScroll(contentRef.current, body);
      const observer = new ResizeObserver(update);
      observer.observe(body);
      for (const child of body.children) observer.observe(child);
      const mutations = new MutationObserver(() => {
        for (const child of body.children) observer.observe(child);
        update();
      });
      mutations.observe(body, { childList: true, subtree: true });
      return () => {
        observer.disconnect();
        mutations.disconnect();
      };
    }, []);
    const dragHandlers = useSheetDrag(contentRef, overlayRef, () =>
      closeRef.current?.click(),
    );

    return (
      <DialogPortal>
        {/* A theme flip draws a fresh scrim, so Safari re-reads its colour. */}
        <DialogOverlay
          key={scrimKey}
          ref={setOverlayRef}
          data-in-page={inPage || undefined}
        />
        <span ref={probeRef} className={styles.probe} aria-hidden="true" />
        {/* The phone sheet's colour on the bottom edge from the first frame,
            while the sheet itself is still rising: Safari on iPhone reads
            that edge once for the bar under its toolbar. */}
        {!inPage && <span className={styles.foot} aria-hidden="true" />}
        <DialogPrimitive.Content
          ref={setContentRef}
          className={cn(styles.content, className)}
          data-in-page={inPage || undefined}
          onOpenAutoFocus={(event) => {
            // Runs before focus moves in, so this is still the opener.
            opened.current = {
              scrollX: window.scrollX,
              scrollY: window.scrollY,
              focus: document.activeElement,
            };
            onOpenAutoFocus?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            const state = opened.current;
            opened.current = null;
            if (!state) return;
            // On a touch screen, focus goes back to what opened the dialog,
            // but never to a text field: that would pop its keyboard up for
            // no reason, so then it rests on the page instead.
            if (
              !event.defaultPrevented &&
              window.matchMedia?.("(pointer: coarse)").matches
            ) {
              event.preventDefault();
              const opener = state.focus as HTMLElement | null;
              if (opener?.isConnected && !isTextEntry(opener)) {
                opener.focus({ preventScroll: true });
              } else {
                (document.activeElement as HTMLElement | null)?.blur?.();
              }
            }
            // A keyboard inside the sheet can scroll the page underneath; put
            // it back where it was.
            if (
              Math.abs(window.scrollY - state.scrollY) > 1 ||
              Math.abs(window.scrollX - state.scrollX) > 1
            ) {
              window.scrollTo({
                left: state.scrollX,
                top: state.scrollY,
                behavior: "instant",
              });
            }
          }}
          {...props}
        >
          {/* The phone sheet's grip: drag it down to close. */}
          <span className={styles.grip} aria-hidden="true" {...dragHandlers}>
            <span className={styles.gripBar} />
          </span>
          <div
            ref={watchBody}
            className={styles.body}
            onScroll={(event) =>
              markScroll(contentRef.current, event.currentTarget)
            }
          >
            {children}
          </div>
          <DialogPrimitive.Close ref={closeRef} className={styles.close}>
            <X aria-hidden="true" />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        </DialogPrimitive.Content>
      </DialogPortal>
    );
  },
);
DialogContent.displayName = DialogPrimitive.Content.displayName;

const DialogHeader = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn(styles.header, className)} {...props} />
);
DialogHeader.displayName = "DialogHeader";

const DialogTitle = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Title>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cn(styles.title, className)}
    {...props}
  />
));
DialogTitle.displayName = DialogPrimitive.Title.displayName;

const DialogDescription = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Description>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cn(styles.description, className)}
    {...props}
  />
));
DialogDescription.displayName = DialogPrimitive.Description.displayName;

export { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle };
