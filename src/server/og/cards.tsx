import { ImageResponse } from "next/og";
import type { ReactNode } from "react";
import {
  E6,
  Kicker,
  MONO,
  Pocket,
  Slab,
  Tile,
  Wordmark,
  getPictureFonts,
  truncate,
} from "~/server/og/e6";

const socialImageSize = {
  width: 1200,
  height: 630,
} as const;

const SOCIAL_IMAGE_CACHE_HEADERS = {
  "Cache-Control": "public, max-age=300, stale-while-revalidate=86400",
  "CDN-Cache-Control": "public, max-age=86400, stale-while-revalidate=86400",
  "Vercel-CDN-Cache-Control":
    "public, max-age=86400, stale-while-revalidate=86400",
} as const;

type RepoCardData = {
  username: string;
  repo: string;
  defaultBranch: string | null;
  language: string | null;
  stargazerCount: number | null;
  isPrivate: boolean | null;
};

function formatStarCount(value: number) {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/u, "")}m`;
  }

  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/u, "")}k`;
  }

  return `${value}`;
}

function fitOwnerSize(owner: string) {
  if (owner.length > 26) return 40;
  if (owner.length > 18) return 46;
  return 52;
}

function fitRepoSize(repo: string) {
  if (repo.length > 28) return 66;
  if (repo.length > 20) return 80;
  return 96;
}

function Star() {
  return (
    <svg
      width="20"
      height="20"
      viewBox="0 0 24 24"
      style={{ marginRight: 9, marginTop: -1 }}
    >
      <path
        d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"
        fill={E6.key}
        stroke={E6.accent}
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** A small pill milled into the slab, holding one fact. */
function FactPill({ children }: { children: ReactNode }) {
  return (
    <Pocket
      radius={23}
      style={{
        alignItems: "center",
        height: 46,
        padding: "0 20px",
        fontSize: 21,
        color: E6.ink2,
      }}
    >
      {children}
    </Pocket>
  );
}

function RepoCard(data: RepoCardData) {
  // Only what is known: a fact GitHub didn't return is left out.
  const facts = [
    data.stargazerCount !== null &&
      `${formatStarCount(data.stargazerCount)} stars`,
    data.language,
    data.defaultBranch,
    data.isPrivate !== null && (data.isPrivate ? "Private" : "Public"),
  ].filter((fact): fact is string => Boolean(fact));
  const owner = truncate(data.username, 40);
  const repo = truncate(data.repo, 40);

  return (
    <Slab padding="46px 58px 46px">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Wordmark size={30} />
        <Kicker size={15}>Architecture diagram</Kicker>
      </div>

      <div
        style={{
          display: "flex",
          flexDirection: "column",
          marginTop: "auto",
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: fitOwnerSize(owner),
            fontWeight: 400,
            lineHeight: 1.1,
            letterSpacing: "-0.02em",
            color: E6.muted,
          }}
        >
          {`${owner} /`}
        </div>
        <div
          style={{
            display: "flex",
            marginTop: 4,
            maxWidth: 1060,
            fontSize: fitRepoSize(repo),
            fontWeight: 700,
            lineHeight: 1.02,
            letterSpacing: "-0.035em",
            color: E6.ink,
            whiteSpace: "nowrap",
            overflow: "hidden",
          }}
        >
          {repo}
        </div>
        <div
          style={{
            display: "flex",
            marginTop: 20,
            fontSize: 25,
            lineHeight: 1.4,
            color: E6.ink2,
          }}
        >
          Free, interactive diagrams for any GitHub repository.
        </div>
      </div>

      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginTop: 40,
        }}
      >
        <div style={{ display: "flex", gap: 12 }}>
          {facts.map((fact, index) => (
            <FactPill key={fact}>
              {index === 0 && data.stargazerCount !== null && <Star />}
              {fact}
            </FactPill>
          ))}
        </div>
        <div
          style={{
            display: "flex",
            fontFamily: MONO,
            fontSize: 17,
            color: E6.muted,
          }}
        >
          gitdiagram.com
        </div>
      </div>
    </Slab>
  );
}

/** The repository card as Satori elements (tests and benchmarks draw this). */
export function repoCardElement(data: RepoCardData) {
  return <RepoCard {...data} />;
}

export async function createRepoSocialImage(data: RepoCardData) {
  const fonts = await getPictureFonts();

  return new ImageResponse(repoCardElement(data), {
    ...socialImageSize,
    fonts,
    headers: SOCIAL_IMAGE_CACHE_HEADERS,
  });
}

type ReportCardData = {
  kicker: string;
  title: string;
  figures: Array<{ value: string; label: string }>;
};

function ReportCard({ kicker, title, figures }: ReportCardData) {
  return (
    <Slab padding="46px 58px 48px">
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        }}
      >
        <Wordmark size={30} />
        <Kicker size={15}>{kicker}</Kicker>
      </div>
      <div
        style={{
          display: "flex",
          marginTop: 56,
          fontSize: 58,
          fontWeight: 700,
          lineHeight: 1.06,
          letterSpacing: "-0.035em",
          color: E6.ink,
        }}
      >
        {/* Hyphenated words stay whole (a non-breaking hyphen). */}
        {title.replace(/-/gu, "\u2011")}
      </div>
      <div
        style={{
          display: "flex",
          gap: 18,
          marginTop: "auto",
        }}
      >
        {figures.map((figure) => (
          <Tile
            key={figure.label}
            top={E6.tileTop}
            bottom={E6.tileBot}
            radius={18}
            style={{
              alignItems: "center",
              flex: 1,
              padding: "20px 24px",
            }}
          >
            <div
              style={{
                display: "flex",
                flexShrink: 0,
                fontSize: 60,
                fontWeight: 700,
                lineHeight: 1,
                letterSpacing: "-0.04em",
                color: E6.accent,
              }}
            >
              {figure.value}
            </div>
            <div
              style={{
                display: "flex",
                marginLeft: 20,
                fontSize: 20,
                lineHeight: 1.35,
                color: E6.ink2,
              }}
            >
              {figure.label}
            </div>
          </Tile>
        ))}
      </div>
    </Slab>
  );
}

export async function createReportSocialImage(data: ReportCardData) {
  const fonts = await getPictureFonts();

  return new ImageResponse(<ReportCard {...data} />, {
    ...socialImageSize,
    fonts,
    headers: SOCIAL_IMAGE_CACHE_HEADERS,
  });
}
