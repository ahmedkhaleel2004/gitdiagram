import { useState, type CSSProperties } from "react";
import styles from "./explainer-video.module.css";

const VOLUME_KEY = "gitdiagram.video.volume";

function readVolume() {
  try {
    const saved = Number(window.localStorage.getItem(VOLUME_KEY));
    if (Number.isInteger(saved) && saved > 0 && saved <= 100) return saved;
  } catch {
    // Storage may be blocked.
  }
  return 70;
}

/** Zero mutes. The speaker key always brings back the last audible level. */
export function useVideoVolume() {
  const [level, setLevel] = useState(readVolume);
  const [muted, setMuted] = useState(false);

  function changeVolume(value: number) {
    setMuted(value === 0);
    if (value === 0) return;
    setLevel(value);
    try {
      window.localStorage.setItem(VOLUME_KEY, String(value));
    } catch {
      // The current player still uses the chosen level.
    }
  }

  return { volume: muted ? 0 : level, muted, setMuted, changeVolume };
}

export function VolumeSlider({
  volume,
  onChange,
}: {
  volume: number;
  onChange: (value: number) => void;
}) {
  return (
    <input
      type="range"
      aria-label="Volume"
      aria-valuetext={`${volume}%`}
      className={`${styles.slider} ${styles.volume}`}
      style={{ "--played": `${volume}%` } as CSSProperties}
      value={volume}
      onChange={(event) => onChange(event.currentTarget.valueAsNumber)}
    />
  );
}
