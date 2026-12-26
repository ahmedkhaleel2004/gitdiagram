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
        md: "calc(var(--radius) - 2px)",
      },
      colors: {
        // E6 tokens (src/styles/globals.css): text-e6-ink, text-e6-muted, ...
        e6: {
          ink: "var(--e6-ink)",
          "ink-2": "var(--e6-ink-2)",
          muted: "var(--e6-muted)",
        },
        foreground: "hsl(var(--foreground))",
      },
    },
  },
} satisfies Config;
