"use client";

import { useEffect, useId, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Download,
  Image as ImageIcon,
  Link2,
  Share2,
  Smartphone,
  Code2,
  MessageSquareHeart,
} from "lucide-react";
import {
  isRenderStored,
  renderFileUrl,
  streamExplainerRender,
  VideoRequestError,
  type RenderFormat,
} from "~/features/explainer/api";
import { watchPath } from "~/features/explainer/file-url";
import type {
  VideoArtifact,
  VideoRenderStep,
} from "~/features/explainer/types";
import { useCanSendFeedback } from "~/features/explainer/feedback";
import { captureVideoEvent } from "~/features/explainer/watch-analytics";
import { SITE_URL } from "~/lib/site";
import { JobRow } from "./explainer-progress";
import styles from "./explainer-video.module.css";
import feedbackStyles from "./video-feedback.module.css";
import { VideoFeedbackForm } from "./video-feedback";

type Copied = "link" | "badge" | "picture" | null;

const RENDER_FAILED = "The MP4 could not be made. Try again.";
const COPY_BLOCKED = "Copying was blocked by the browser.";

function jobLabel(format: RenderFormat, step: VideoRenderStep) {
  if (step === "starting") return "Starting the renderer";
  if (step === "finishing") return "Adding the soundtrack";
  return `Rendering the ${format === "vertical" ? "9:16" : "16:9"} MP4 with captions`;
}

function triggerDownload(href: string) {
  const link = document.createElement("a");
  link.href = href;
  link.download = "";
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/**
 * Everything a viewer needs to pass a video on: the MP4 for feeds (landscape
 * and 9:16, captions burned in), the watch link, the phone's share sheet, and
 * a README badge or picture. People in the priority places can also send
 * feedback on it.
 */
export function ExplainerShare({
  video,
  position,
}: {
  video: VideoArtifact;
  /** How far into the film the viewer is, in seconds. */
  position?: () => number;
}) {
  const { owner, repo } = video.meta;
  const [job, setJob] = useState<{
    format: RenderFormat;
    progress: number;
    step: VideoRenderStep;
  } | null>(null);
  // Asking whether the MP4 is stored, before one is made.
  const [asking, setAsking] = useState<RenderFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The video was replaced after this page loaded; its MP4 is no longer made.
  const [stale, setStale] = useState(false);
  const [copied, setCopied] = useState<Copied>(null);
  const canFeedback = useCanSendFeedback();
  const [feedback, setFeedback] = useState(false);
  // Phones show the two keys most people want; the rest fold behind one.
  const [moreOpen, setMoreOpen] = useState(false);
  const moreId = useId();
  const render = useRef<AbortController | null>(null);
  const copyTimer = useRef<number | undefined>(undefined);
  // Copied links point at the live site, even from a preview or localhost.
  const url = `${SITE_URL}${watchPath(owner, repo)}`;
  const canShare = typeof navigator.share === "function";

  // Leaving the video stops waiting for its MP4 (and its download).
  useEffect(
    () => () => {
      render.current?.abort();
      window.clearTimeout(copyTimer.current);
    },
    [],
  );

  const download = async (format: RenderFormat) => {
    captureVideoEvent("video_shared", video, { method: `mp4_${format}` });
    const controller = new AbortController();
    render.current = controller;
    setError(null);
    setAsking(format);
    const file = renderFileUrl(video, format);
    let finished = false;
    try {
      const stored = await isRenderStored(file, controller.signal);
      if (controller.signal.aborted) return;
      if (stored) {
        triggerDownload(file);
        return;
      }
      setAsking(null);
      setJob({ format, progress: 0, step: "starting" });
      await streamExplainerRender(
        owner,
        repo,
        format,
        video.createdAt,
        (event) => {
          if (event.status === "rendering")
            setJob({
              format,
              progress: event.progress,
              step: event.step ?? "rendering",
            });
          else if (event.status === "complete") finished = true;
          else throw new Error(event.error);
        },
        controller.signal,
      );
      if (!finished) throw new Error(RENDER_FAILED);
      if (!controller.signal.aborted) triggerDownload(file);
    } catch (caught) {
      if (controller.signal.aborted) return;
      if (caught instanceof VideoRequestError && caught.stale) setStale(true);
      else setError(caught instanceof Error ? caught.message : RENDER_FAILED);
    } finally {
      if (!controller.signal.aborted) {
        setAsking(null);
        setJob(null);
      }
      if (render.current === controller) render.current = null;
    }
  };

  const copy = async (text: string, what: Exclude<Copied, null>) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(what);
      setError((shown) => (shown === COPY_BLOCKED ? null : shown));
      captureVideoEvent("video_shared", video, { method: what });
      window.clearTimeout(copyTimer.current);
      copyTimer.current = window.setTimeout(() => setCopied(null), 1800);
    } catch {
      setError(COPY_BLOCKED);
    }
  };

  const badge = `[![Watch a one-minute video tour of ${repo}](${SITE_URL}/video-badge.svg)](${url})`;
  // The latest video's poster (a play button on the title card), so the
  // picture stays right when the video is made again.
  const poster = `${SITE_URL}/api/video/file?${new URLSearchParams({ username: owner, repo, format: "poster" }).toString()}`;
  const picture = `[![${owner}/${repo}, explained in a one-minute video](${poster})](${url})`;
  const label = (format: RenderFormat, idle: string) =>
    asking === format
      ? "Getting MP4…"
      : job?.format === format
        ? "Making MP4…"
        : idle;
  const downloading = asking !== null || job !== null;

  return (
    <div className={styles.share}>
      <p className={`e6-kicker ${styles.shareLabel}`}>Download and share</p>
      <div className={styles.shareRow}>
        <button
          type="button"
          className={`e6-key-quiet ${styles.key}`}
          onClick={() => void download("landscape")}
          disabled={downloading || stale}
        >
          <Download size={15} aria-hidden="true" />
          {label("landscape", "Download MP4")}
        </button>
        {canShare ? (
          <button
            key="share"
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() =>
              void navigator
                .share({
                  title: `${owner}/${repo}, explained in a minute`,
                  url,
                })
                .then(() =>
                  captureVideoEvent("video_shared", video, {
                    method: "native",
                  }),
                )
                .catch(() => undefined)
            }
          >
            <Share2 size={15} aria-hidden="true" />
            Share
          </button>
        ) : (
          <button
            key="copy"
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() => void copy(url, "link")}
          >
            {copied === "link" ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Link2 size={15} aria-hidden="true" />
            )}
            <span>{copied === "link" ? "Link copied" : "Copy link"}</span>
          </button>
        )}
        <button
          type="button"
          className={`e6-key-quiet ${styles.key} ${styles.moreKey}`}
          onClick={() => setMoreOpen((open) => !open)}
          aria-expanded={moreOpen}
          aria-controls={moreId}
        >
          More formats
          <ChevronDown size={15} aria-hidden="true" />
        </button>
        <div
          id={moreId}
          className={styles.shareMore}
          data-open={moreOpen || undefined}
        >
          <button
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() => void download("vertical")}
            disabled={downloading || stale}
            title="9:16 for Shorts, Reels and TikTok"
          >
            <Smartphone size={15} aria-hidden="true" />
            {label("vertical", "Vertical MP4")}
          </button>
          <button
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() => void copy(badge, "badge")}
            title="Markdown for a README badge that opens this video"
          >
            {copied === "badge" ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <Code2 size={15} aria-hidden="true" />
            )}
            <span>{copied === "badge" ? "Badge copied" : "README badge"}</span>
          </button>
          <button
            type="button"
            className={`e6-key-quiet ${styles.key}`}
            onClick={() => void copy(picture, "picture")}
            title="Markdown for a README picture that opens this video"
          >
            {copied === "picture" ? (
              <Check size={15} aria-hidden="true" />
            ) : (
              <ImageIcon size={15} aria-hidden="true" />
            )}
            <span>
              {copied === "picture" ? "Picture copied" : "README picture"}
            </span>
          </button>
          {canFeedback && (
            <button
              type="button"
              className={`e6-key-quiet ${styles.key} ${feedbackStyles.button}`}
              onClick={() => setFeedback((value) => !value)}
              aria-expanded={feedback}
            >
              <MessageSquareHeart size={15} aria-hidden="true" />
              Send feedback
            </button>
          )}
        </div>
      </div>
      {feedback && (
        <VideoFeedbackForm
          username={owner}
          repo={repo}
          position={position}
          onClose={() => setFeedback(false)}
        />
      )}
      {/* Announces each step once; the percentage beside it is not read out. */}
      <span className="sr-only" role="status">
        {asking ? "Getting the MP4" : job ? jobLabel(job.format, job.step) : ""}
      </span>
      {job && (
        <div className={styles.shareJob}>
          <JobRow
            label={jobLabel(job.format, job.step)}
            fraction={job.progress}
          />
          <div className={styles.shareNote}>
            The first download can take about a minute; after that it is instant
            for everyone.
          </div>
        </div>
      )}
      {stale ? (
        <div key="stale" className={styles.error} role="alert">
          This video was just updated.{" "}
          <button
            type="button"
            className={styles.metaButton}
            onClick={() => window.location.reload()}
          >
            Reload to get the new one
          </button>
        </div>
      ) : (
        error && (
          <div key="error" className={styles.error} role="alert">
            {error}
          </div>
        )
      )}
    </div>
  );
}
