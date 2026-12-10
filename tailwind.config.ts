import { type Config } from "tailwindcss";
import defaultTheme from "tailwindcss/defaultTheme";

export default {
  darkMode: "class",
  content: ["./src/**/*.tsx"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-archivo)", ...defaultTheme.fontFamily.sans],
        mono: ["var(--font-martian)", ...defaultTheme.fontFamily.mono],
      },
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      colors: {
        // E6 tokens (src/styles/globals.css): bg-e6-slab, text-e6-muted, ...
        e6: {
          table: "var(--e6-table)",
          slab: "var(--e6-slab)",
          well: "var(--e6-well)",
          pocket: "var(--e6-pocket)",
          tile: "var(--e6-tile-top)",
          ink: "var(--e6-ink)",
          "ink-2": "var(--e6-ink-2)",
          muted: "var(--e6-muted)",
          faint: "var(--e6-faint)",
          edge: "var(--e6-edge)",
          key: "var(--e6-key)",
          inlay: "var(--e6-inlay)",
          accent: "var(--e6-accent)",
          danger: "var(--e6-danger)",
        },
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        muted: {
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
      },
    },
  },
} satisfies Config;
