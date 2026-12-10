import type { SponsorSurface } from "./sponsor-content";

type Picture = {
  width: number;
  height: number;
  highlight: SponsorSurface["preview"]["highlight"];
};

/** The placement's slot, outlined in purple over its picture. */
export function Highlight({
  picture,
  className,
}: {
  picture: Picture;
  className?: string;
}) {
  return (
    <svg
      className={className}
      viewBox={`0 0 ${picture.width} ${picture.height}`}
      aria-hidden="true"
    >
      <rect
        {...picture.highlight}
        rx="10"
        fill="none"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
