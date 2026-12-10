import "server-only";

import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";

import { readCookie } from "~/server/http/cookies";
import { errorText, logEvent } from "~/server/log";
import { sharedRead } from "~/server/shared-read";
import { upstashCommand } from "~/server/storage/upstash";

// The operator (the site's owner) runs the dashboard on their own server
// (workers/admin), which signs in here with the operator token,
// VIDEO_ADMIN_TOKEN, and holds a signed session cookie, never the token
// itself. A browser gets operator mode on gitdiagram.com through a one-time
// link that dashboard makes (createSessionTicket, claimSessionTicket).
//
// Signing out everywhere bumps a session generation number in Redis; every
// cookie carries (and is signed over) the generation it was issued in, so
// older cookies stop working. Rotating the token still signs every session
// out, and is the hard stop: while Redis cannot be read, a correctly signed,
// unexpired cookie is accepted (the last generation this instance read still
// applies), so the operator is never locked out of the dashboard by an outage.

const SESSION_DAYS = 30;
const GENERATION_KEY = "admin:v1:session-generation";
const GENERATION_CACHE_MS = 5_000;

export const ADMIN_SESSION_COOKIE =
  process.env.NODE_ENV === "production" ? "__Host-gd_admin" : "gd_admin";

function operatorToken(): string | null {
  const token = process.env.VIDEO_ADMIN_TOKEN?.trim();
  return token && token.length >= 32 ? token : null;
}

/** Whether VIDEO_ADMIN_TOKEN is set, and long enough to be used. */
export function isOperatorConfigured(): boolean {
  return operatorToken() !== null;
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/** Compares digests, so neither the content nor the length leaks in timing. */
function sameText(a: string, b: string): boolean {
  return timingSafeEqual(digest(a), digest(b));
}

export function isOperatorToken(presented: string): boolean {
  const token = operatorToken();
  return Boolean(token) && sameText(presented.trim(), token!);
}

// The generation this instance read last (value null: Redis could not be
// read and nothing was known before), and when.
let generationCache: { at: number; value: number | null } | null = null;

async function readGeneration(): Promise<number | null> {
  const known = generationCache?.value ?? null;
  try {
    const raw = await upstashCommand<string | null>(["GET", GENERATION_KEY]);
    const value = Number(raw ?? 0);
    if (!Number.isSafeInteger(value) || value < 0)
      throw new Error("Bad session generation.");
    generationCache = { at: Date.now(), value };
    return value;
  } catch (error) {
    logEvent("warn", "admin.session_generation.unavailable", {
      error: errorText(error),
    });
    // Remember the failure briefly too, so an outage does not add a Redis
    // timeout to every admin request.
    generationCache = { at: Date.now(), value: known };
    return known;
  }
}

const sharedGenerationRead = sharedRead(readGeneration);

/** The current session generation, read at most every few seconds. */
async function sessionGeneration(now = Date.now()): Promise<number | null> {
  if (generationCache && now - generationCache.at < GENERATION_CACHE_MS)
    return generationCache.value;
  return sharedGenerationRead();
}

function sign(token: string, payload: string): string {
  return createHmac("sha256", token).update(payload).digest("base64url");
}

/** A signature only the operator's server can make, or null without a token. */
export function operatorSignature(payload: string): string | null {
  const token = operatorToken();
  return token ? sign(token, payload) : null;
}

/** Whether `signature` is the operator's signature of `payload`. */
export function isOperatorSignature(
  payload: string,
  signature: string,
): boolean {
  const expected = operatorSignature(payload);
  return expected !== null && sameText(signature, expected);
}

export async function createAdminSession(now = Date.now()): Promise<{
  value: string;
  maxAgeSeconds: number;
} | null> {
  const token = operatorToken();
  if (!token) return null;
  // Read fresh, not cached: right after "sign out everywhere" on another
  // instance, a cached generation would issue a cookie already revoked.
  const generation = (await readGeneration()) ?? 0;
  const maxAgeSeconds = SESSION_DAYS * 86_400;
  const expires = now + maxAgeSeconds * 1000;
  const signature = sign(token, `admin-session:v2:${expires}:${generation}`);
  return {
    value: `v2.${expires}.${generation}.${signature}`,
    maxAgeSeconds,
  };
}

/**
 * The generation a correctly signed, unexpired session cookie was issued in,
 * or null for anything else. Cookies from before generations existed (v1)
 * count as generation 0, so they last until the first sign-out everywhere.
 */
function generationOf(
  value: string | undefined | null,
  now: number,
): number | null {
  const token = operatorToken();
  if (!token || !value) return null;
  const parts = value.split(".");
  const expires = Number(parts[1]);
  if (!Number.isSafeInteger(expires) || expires <= now) return null;
  if (parts[0] === "v1" && parts.length === 3)
    return sameText(parts[2]!, sign(token, `admin-session:v1:${expires}`))
      ? 0
      : null;
  if (parts[0] !== "v2" || parts.length !== 4) return null;
  const generation = Number(parts[2]);
  if (!/^\d{1,15}$/.test(parts[2]!) || !Number.isSafeInteger(generation))
    return null;
  return sameText(
    parts[3]!,
    sign(token, `admin-session:v2:${expires}:${generation}`),
  )
    ? generation
    : null;
}

/**
 * Checks a session cookie against the current generation in Redis. While
 * the generation is unknown (Redis unreadable and never read), any correctly
 * signed, unexpired cookie is accepted.
 */
export async function verifyAdminSession(
  value: string | undefined | null,
  now = Date.now(),
): Promise<boolean> {
  const own = generationOf(value, now);
  if (own === null) return false;
  const generation = await sessionGeneration(now);
  return generation === null || own === generation;
}

/** Whether the request carries a valid dashboard session (checked in Redis). */
export function verifyAdminRequest(request: Request): Promise<boolean> {
  return verifyAdminSession(readCookie(request, ADMIN_SESSION_COOKIE));
}

/** The session cookie as a Set-Cookie value; a max age of 0 clears it. */
export function adminSessionCookie(
  value: string,
  maxAgeSeconds: number,
): string {
  return [
    `${ADMIN_SESSION_COOKIE}=${value}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`,
    ...(process.env.NODE_ENV === "production" ? ["Secure"] : []),
  ].join("; ");
}

/**
 * Shows operator tools (Regenerate video) on public pages in this browser.
 * Not a secret: the server checks the session on every operator action.
 */
export function adminToolsCookie(on: boolean): string {
  return on
    ? `${ADMIN_TOOLS_COOKIE}=1; Path=/; SameSite=Lax; Max-Age=${SESSION_DAYS * 86_400}`
    : `${ADMIN_TOOLS_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0`;
}

export const ADMIN_TOOLS_COOKIE = "gd_admin_tools";

const TICKET_SECONDS = 60;
const ticketKey = (ticket: string) =>
  `admin:v1:ticket:${createHash("sha256").update(ticket).digest("hex")}`;

/**
 * A one-time link secret, good for a minute, that signs a browser in when
 * opened (claimSessionTicket). Only a signed-in operator may make one.
 * Throws when Redis is unavailable.
 */
export async function createSessionTicket(): Promise<string> {
  const ticket = randomBytes(32).toString("base64url");
  await upstashCommand(["SET", ticketKey(ticket), "1", "EX", TICKET_SECONDS]);
  return ticket;
}

/** Whether the ticket was real and unused; using it spends it. */
export async function claimSessionTicket(ticket: string): Promise<boolean> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(ticket)) return false;
  const value = await upstashCommand<string | null>([
    "GETDEL",
    ticketKey(ticket),
  ]);
  return value === "1";
}

/** Signs every browser out of operator mode. Throws when Redis is unavailable. */
export async function revokeAdminSessions(): Promise<number> {
  const value = Number(await upstashCommand<number>(["INCR", GENERATION_KEY]));
  generationCache = { at: Date.now(), value };
  return value;
}
