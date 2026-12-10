import { cn } from "~/lib/utils";

/** A placeholder shape: a shallow dip in the slab that breathes softly. */
function Skeleton({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn(
        "animate-pulse rounded-md bg-[rgba(var(--e6-shade),calc(0.07*var(--e6-shade-a)))] shadow-[inset_0_1px_2px_rgba(var(--e6-shade),0.06)] motion-reduce:animate-none",
        className,
      )}
      {...props}
    />
  );
}

export { Skeleton };
