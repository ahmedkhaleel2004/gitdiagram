/**
 * Every analytics event is also announced on `window` under this name
 * (detail: { name }), so the page can react to what someone just did (the
 * star reminder waits for a real win) whether or not PostHog is set up.
 */
export const ANALYTICS_EVENT = "gitdiagram:analytics";
