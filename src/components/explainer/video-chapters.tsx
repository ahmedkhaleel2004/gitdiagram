"use client";

import { useEffect, useMemo, useState } from "react";

import type { VideoArtifact } from "~/features/explainer/types";
import styles from "./explainer-video.module.css";
import { teaserText } from "./video-grid";

export interface VideoScene {
  /** When the scene's first line starts (seconds). */
  start: number;
  /** The scene's first spoken line: what it is about. */
  line: string;
}

/**
 * A film's scenes in order: where each starts and its first spoken line.
 * The planner's own scene names are working labels ("1", "hope"), so the
 * narration names each one instead.
 */
export function videoScenes(video: VideoArtifact): VideoScene[] {
  const scenes: VideoScene[] = [];
  let last: string | undefined;
  video.plan.beats.forEach((beat, index) => {
    if (index > 0 && beat.scene === last) return;
    last = beat.scene;
    const start = video.timing.beats[index]?.start;
    if (start === undefined || !beat.narration.trim()) return;
    scenes.push({ start, line: teaserText(beat.narration) });
  });
  return scenes;
}

const clock = (seconds: number) => {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
};

/**
 * The watch page's scene list: each scene's start and first line, a press
 * plays the film from there, and the scene on screen is marked.
 */
export function VideoChapters({
  video,
  onTime,
  playFrom,
}: {
  video: VideoArtifact;
  onTime: (listener: (time: number) => void) => () => void;
  playFrom: (time: number) => void;
}) {
  const scenes = useMemo(() => videoScenes(video), [video]);
  // The scene on screen: the last one that has started.
  const [current, setCurrent] = useState(0);
  useEffect(
    () =>
      onTime((time) => {
        let index = 0;
        scenes.forEach((scene, at) => {
          if (at > 0 && time + 0.05 >= scene.start) index = at;
        });
        setCurrent(index);
      }),
    [onTime, scenes],
  );
  if (scenes.length < 2) return null;
  return (
    <section className={styles.chapters} aria-labelledby="video-scenes">
      <h2 id="video-scenes" className={`e6-kicker ${styles.chaptersTitle}`}>
        Scenes
      </h2>
      <ol className={`e6-pocket ${styles.chapterList}`}>
        {scenes.map((scene, index) => (
          <li key={scene.start}>
            <button
              type="button"
              className={styles.chapter}
              aria-current={index === current ? "true" : undefined}
              onClick={() => playFrom(index === 0 ? 0 : scene.start)}
            >
              <span className={styles.chapterTime}>
                {clock(index === 0 ? 0 : scene.start)}
              </span>
              <span className={styles.chapterLine}>{scene.line}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}
