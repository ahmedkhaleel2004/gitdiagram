"use client";

import { useEffect, useState } from "react";

export function useGenerationClock({
  running,
  startedAt,
}: {
  running: boolean;
  startedAt?: number;
}) {
  const [mountedAt] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [running]);
  return {
    now,
    seconds: Math.max(0, Math.floor((now - (startedAt ?? mountedAt)) / 1000)),
  };
}
