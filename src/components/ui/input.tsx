import * as React from "react";

import { cn } from "~/lib/utils";

import styles from "./input.module.css";

export function Input({ className, ...props }: React.ComponentProps<"input">) {
  return (
    <input className={cn("e6-well", styles.input, className)} {...props} />
  );
}
