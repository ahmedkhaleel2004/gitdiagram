import type { PostHog } from "posthog-js";

import { ANALYTICS_EVENT } from "~/lib/analytics-event";
import { dropNoiseExceptions } from "~/lib/exception-noise";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
let posthogPromise: Promise<PostHog> | null = null;

async function getReplayRegion() {
  // Clear previous overrides on every page load, including lookup failures.
  const region = { replay_region_country: "", replay_region_code: "" };
  try {
    const response = await fetch("/api/analytics-context", {
      cache: "no-store",
      credentials: "omit",
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) return region;
    const data: unknown = await response.json();
    if (
      data &&
      typeof data === "object" &&
      "country" in data &&
      "region" in data
    ) {
      if (typeof data.country === "string" && /^[A-Z]{2}$/.test(data.country)) {
        region.replay_region_country = data.country;
      }
      if (
        typeof data.region === "string" &&
        /^[A-Z0-9]{1,3}$/.test(data.region)
      ) {
        region.replay_region_code = data.region;
      }
    }
  } catch {
    // Country/device targeting and ordinary sampling still work without region.
  }
  return region;
}

/**
 * Resolves once the page has loaded and the browser is idle, or at the
 * visitor's first press or key, whichever is first. PostHog is the biggest
 * script on most pages (about 250 KB): it waits for this so it never
 * competes with the page's own first paint and hydration. Events captured
 * before then are sent once it has loaded.
 */
function pageSettled(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => resolve();
    for (const type of ["pointerdown", "keydown"] as const)
      window.addEventListener(type, done, {
        once: true,
        passive: true,
        capture: true,
      });
    const idle = () => {
      if (typeof window.requestIdleCallback === "function")
        window.requestIdleCallback(done, { timeout: 2000 });
      else setTimeout(done, 1000);
    };
    if (document.readyState === "complete") idle();
    else window.addEventListener("load", idle, { once: true });
  });
}

function getPostHog() {
  if (!posthogKey) return null;

  posthogPromise ??= pageSettled().then(() =>
    Promise.all([
      // Bundle the recorder and capture extensions into Next.js chunks so their
      // standalone filenames cannot be blocked independently of the SDK.
      import("posthog-js/full/no-external"),
      import("posthog-js/customizations"),
      getReplayRegion(),
    ]).then(([{ default: posthog }, customizations, region]) => {
      posthog.init(posthogKey, {
        defaults: "2026-06-25",
        // Use a non-default first-party path to reduce adblock filter hits.
        api_host: "/phx9a",
        ui_host: "https://us.posthog.com",
        loaded: (client) => {
          // Flag-only overrides target anonymous first visits without person profiles.
          client.setPersonPropertiesForFlags(region, false);
          customizations.setAllPersonProfilePropertiesAsPersonPropertiesForFlags(
            client,
          );
        },
        autocapture: {
          dom_event_allowlist: ["click", "submit"],
          capture_copied_text: false,
        },
        capture_pageview: false,
        capture_pageleave: true,
        capture_dead_clicks: true,
        rageclick: true,
        capture_heatmaps: true,
        capture_performance: { web_vitals: true, network_timing: false },
        capture_exceptions: {
          capture_unhandled_errors: true,
          capture_unhandled_rejections: true,
          capture_console_errors: false,
        },
        before_send: dropNoiseExceptions,
        // Extensions are bundled above; config, flags and events still use the proxy.
        disable_external_dependency_loading: true,
        disable_session_recording: false,
        enable_recording_console_log: false,
        session_recording: {
          // All sessions: 100%, no minimum, managed in PostHog settings.
          // Startup credits cover replay; no replay billing cap is set.
          // Input masking and secret-field exclusions remain independent.
          maskAllInputs: true,
          blockSelector:
            ".ph-no-capture, input[type='hidden'], input[type='file']",
          strictMinimumDuration: true,
          recordHeaders: false,
          recordBody: false,
          maskCapturedNetworkRequestFn: (request) => {
            // PostHog also calls this with only { name } for page URL metadata.
            // Dropping that removes rrweb's viewport event and leaves playback blank.
            // Real network entries remain excluded, including their payloads.
            if (Object.keys(request).some((key) => key !== "name")) return null;
            try {
              const url = new URL(request.name);
              return { ...request, name: `${url.origin}${url.pathname}` };
            } catch {
              return null;
            }
          },
        },
        disable_surveys: true,
        person_profiles: "identified_only",
      });
      return posthog;
    }),
  );

  return posthogPromise;
}

export function captureAnalyticsEvent(
  eventName: string,
  properties?: Record<string, boolean | number | string | null>,
) {
  // Announced on the page too, with or without PostHog.
  if (typeof window !== "undefined")
    window.dispatchEvent(
      new CustomEvent(ANALYTICS_EVENT, { detail: { name: eventName } }),
    );
  const posthog = getPostHog();
  if (!posthog) return;

  void posthog.then((client) => {
    client.capture(eventName, properties);
  });
}
