/*
 * Stands in for libraries the Cloudflare Workers never run, in their build
 * alone (next.config.js): what only a browser runs, and Chromium's driver.
 */
throw new Error(
  "This library is left out of the Workers build: it runs only in a browser or a render container (NOT_ON_WORKERS in next.config.js).",
);

export {};
