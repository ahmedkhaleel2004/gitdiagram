"use client";

import { useTheme } from "next-themes";

import { useHydrated } from "~/hooks/use-hydrated";
import { cn } from "~/lib/utils";

interface ThemeToggleProps {
  className?: string;
  onToggle?: () => void;
  /** "switch": the rocker alone. "row": a menu row, words left, rocker right. */
  variant?: "switch" | "row";
}

function Rocker() {
  // The knob's side follows the .dark class (set before first paint), so a
  // stored dark theme never shows the knob jumping across on load.
  return (
    <>
      <svg
        className="e6-switch-sun"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="2.8" />
        <path d="M8 1.5v1.3M8 13.2v1.3M1.5 8h1.3M13.2 8h1.3M3.4 3.4l.9.9M11.7 11.7l.9.9M3.4 12.6l.9-.9M11.7 4.3l.9-.9" />
      </svg>
      <svg
        className="e6-switch-moon"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M13.5 9.6A5.6 5.6 0 016.4 2.5a5.6 5.6 0 107.1 7.1z" />
      </svg>
      {/* The knob wears the theme on show: a sun in light, a moon in dark. */}
      <span className="e6-switch-knob">
        <svg
          className="e6-knob-sun"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="2.6" />
          <path d="M8 2.2v1.1M8 12.7v1.1M2.2 8h1.1M12.7 8h1.1M3.9 3.9l.8.8M11.3 11.3l.8.8M3.9 12.1l.8-.8M11.3 4.7l.8-.8" />
        </svg>
        <svg
          className="e6-knob-moon"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12.8 9.5A5 5 0 016.5 3.2a5 5 0 106.3 6.3z" />
        </svg>
      </span>
    </>
  );
}

/** Light or dark. Light is the default for everyone (see providers.tsx). */
export function ThemeToggle({
  className,
  onToggle,
  variant = "switch",
}: ThemeToggleProps) {
  const { resolvedTheme, setTheme } = useTheme();
  const mounted = useHydrated();
  const isDark = mounted && resolvedTheme === "dark";
  const toggle = () => {
    setTheme(isDark ? "light" : "dark");
    onToggle?.();
  };

  if (variant === "row") {
    return (
      <button
        type="button"
        role="switch"
        aria-checked={isDark}
        onClick={toggle}
        className={className}
      >
        Dark mode
        <span className="e6-switch pointer-events-none" aria-hidden="true">
          <Rocker />
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isDark}
      aria-label="Dark mode"
      onClick={toggle}
      className={cn("e6-switch", className)}
    >
      <Rocker />
      {/* A pointer's tooltip: what pressing it does (the .dark class
          picks the line, so it is right before the page hydrates). */}
      <span className="e6-switch-tip" aria-hidden="true">
        <span className="e6-switch-tip-light">Switch to dark mode</span>
        <span className="e6-switch-tip-dark">Switch to light mode</span>
      </span>
    </button>
  );
}
