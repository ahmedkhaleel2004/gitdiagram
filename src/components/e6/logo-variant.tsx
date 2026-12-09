"use client";

import { useEffect, useId, useState } from "react";

import { LOGO_LOCKUPS, type LogoId } from "~/features/brand/logo-lockups";
import { drawMark, MARKS, type MarkShape } from "~/features/brand/logo-marks";
import { WORDMARKS } from "~/features/brand/logo-wordmarks";
import { cn } from "~/lib/utils";

import styles from "./logo-variant.module.css";

type Paint = MarkShape["fill"];

/** A mark from the trial family, drawn as SVG. Loaded only once a visitor
 *  picks a lockup other than today's. */
export function VariantMark({
  markId,
  className,
}: {
  markId: string;
  className?: string;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const mark = MARKS.find(({ id }) => id === markId);
  if (!mark) return null;
  const spec = mark.spec as Parameters<typeof drawMark>[0];
  const drawing = drawMark(spec);
  const gradients: { id: string; from: string; to: string; diag: boolean }[] =
    [];
  const paint = (value: Paint | undefined) => {
    if (!value) return "none";
    if (typeof value === "string") return value;
    const id = `${uid}g${gradients.length}`;
    gradients.push({ id, ...value, diag: value.angle === "diag" });
    return `url(#${id})`;
  };
  const shape = (item: MarkShape, at: number) => {
    const props = {
      fill: paint(item.fill),
      stroke:
        item.role === "rim" || item.role === "edge"
          ? undefined
          : paint(item.stroke),
      strokeWidth: item.strokeWidth,
      strokeOpacity: item.opacity,
      strokeLinejoin: "round" as const,
      strokeLinecap: item.linecap ? ("round" as const) : undefined,
      className:
        item.role === "rim"
          ? styles.rim
          : item.role === "edge"
            ? styles.edge
            : undefined,
    };
    return item.kind === "polygon" ? (
      <polygon key={at} points={item.geometry} {...props} />
    ) : (
      <path key={at} d={item.geometry} {...props} />
    );
  };
  const under = drawing.under.map(shape);
  const body = drawing.shapes.map(shape);
  const over = drawing.over.map(shape);
  const themed = {
    "--rim-light": spec.rim?.light ?? "none",
    "--rim-dark": spec.rim?.dark ?? "none",
    "--edge-light": spec.edges?.light ?? "none",
    "--edge-dark": spec.edges?.dark ?? "none",
  } as React.CSSProperties;

  return (
    <span className={cn(styles.mark, className)} aria-hidden="true">
      <svg viewBox={drawing.viewBox} style={themed}>
        <defs>
          {gradients.map(({ id, from, to, diag }) => (
            <linearGradient
              key={id}
              id={id}
              x1="0"
              y1="0"
              x2={diag ? 1 : 0}
              y2="1"
            >
              <stop offset="0" stopColor={from} />
              <stop offset="1" stopColor={to} />
            </linearGradient>
          ))}
          {drawing.clip && (
            <clipPath id={`${uid}c`}>
              <path d={drawing.clip} />
            </clipPath>
          )}
        </defs>
        {under}
        <g clipPath={drawing.clip ? `url(#${uid}c)` : undefined}>{body}</g>
        {over}
      </svg>
    </span>
  );
}

const loadedFonts = new Map<string, Promise<void>>();

function loadFont(font: string) {
  let loading = loadedFonts.get(font);
  if (!loading) {
    const face = new FontFace(
      `GD logo ${font}`,
      `url(/fonts/logo/${font}.woff2)`,
    );
    document.fonts.add(face);
    loading = face.load().then(
      () => undefined,
      (error: unknown) =>
        console.error(`Logo font ${font} did not load`, error),
    );
    loadedFonts.set(font, loading);
  }
  return loading;
}

function VariantWordmark({ wordId }: { wordId: string }) {
  const word = WORDMARKS.find(({ id }) => id === wordId);
  const external =
    word && word.font !== "archivo" && word.font !== "martian"
      ? word.font
      : null;
  const [ready, setReady] = useState(!external);
  useEffect(() => {
    if (!external) return setReady(true);
    let live = true;
    setReady(false);
    void loadFont(external).then(() => live && setReady(true));
    return () => {
      live = false;
    };
  }, [external]);
  if (!word) return <span>GitDiagram</span>;

  const family =
    word.font === "archivo"
      ? "var(--e6-font)"
      : word.font === "martian"
        ? "var(--e6-mono)"
        : `"GD logo ${word.font}", var(--e6-font)`;
  const wdth = "wdth" in word ? word.wdth : undefined;
  const style: React.CSSProperties = {
    fontFamily: family,
    fontWeight: word.weight,
    fontVariationSettings: wdth ? `"wdth" ${wdth}` : "normal",
    letterSpacing: `${word.tracking}em`,
    fontSize: `${word.size}em`,
    visibility: ready ? undefined : "hidden",
  };
  const tone = "tone" in word ? word.tone : undefined;
  const text = word.text;
  const visual =
    tone === "git" ? (
      <>
        <span className={styles.tone}>{text.slice(0, 3)}</span>
        {text.slice(3)}
      </>
    ) : tone === "diagram" ? (
      <>
        {text.slice(0, 3)}
        <span className={styles.tone}>{text.slice(3)}</span>
      </>
    ) : (
      text
    );
  // Capitals or lowercase are a look: the name is still read as GitDiagram.
  return text === "GitDiagram" ? (
    <span className={styles.word} style={style}>
      {visual}
    </span>
  ) : (
    <span className={styles.word} style={style}>
      <span aria-hidden="true">{visual}</span>
      <span className="sr-only">GitDiagram</span>
    </span>
  );
}

/** A whole lockup for the header: its mark and its wordmark. */
export function LogoVariant({
  id,
  markClassName,
}: {
  id: LogoId;
  markClassName?: string;
}) {
  const lockup = LOGO_LOCKUPS.find((item) => item.id === id);
  if (!lockup) return null;
  return (
    <>
      <VariantMark markId={lockup.mark} className={markClassName} />
      <VariantWordmark wordId={lockup.word} />
    </>
  );
}
