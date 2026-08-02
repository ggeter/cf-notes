import type { Context } from 'hono';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import type { AppContext, Env } from './env';

const SESSION_COOKIE = 'session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 30; // 30 days
const encoder = new TextEncoder();

function toBase64Url(bytes: ArrayBuffer): string {
  let binary = '';
  const view = new Uint8Array(bytes);

  for (let i = 0; i < view.length; i++) {
    binary += String.fromCharCode(view[i]);
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
}

async function sign(secret: string, value: string): Promise<string> {
  const key = await hmacKey(secret);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(value));

  return `${value}.${toBase64Url(signature)}`;
}

async function unsign(secret: string, signed: string): Promise<string | null> {
  const separator = signed.lastIndexOf('.');

  if (separator < 0) {
    return null;
  }

  const value = signed.slice(0, separator);
  const expected = await sign(secret, value);

  if (expected.length !== signed.length) {
    return null;
  }

  let diff = 0;

  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ signed.charCodeAt(i);
  }

  return diff === 0 ? value : null;
}

export async function createSession(
  env: Env,
  userId: number
): Promise<string> {
  const sessionId = crypto.randomUUID();
  const now = Date.now();

  await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  )
    .bind(sessionId, userId, now, now + SESSION_TTL_MS)
    .run();

  return sessionId;
}

export async function resolveUserId(c: Context<AppContext>): Promise<number | null> {
  const signed = getCookie(c, SESSION_COOKIE);

  if (!signed) {
    return null;
  }

  const sessionId = await unsign(c.env.SESSION_SECRET, signed);

  if (!sessionId) {
    return null;
  }

  const row = await c.env.DB.prepare(
    'SELECT user_id AS userId, expires_at AS expiresAt FROM sessions WHERE id = ?'
  )
    .bind(sessionId)
    .first<{ userId: number; expiresAt: number }>();

  if (!row) {
    return null;
  }

  if (row.expiresAt < Date.now()) {
    await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
    return null;
  }

  return row.userId;
}

export async function setSessionCookie(
  c: Context<AppContext>,
  sessionId: string
): Promise<void> {
  const signed = await sign(c.env.SESSION_SECRET, sessionId);

  setCookie(c, SESSION_COOKIE, signed, {
    httpOnly: true,
    secure: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export async function clearSession(c: Context<AppContext>): Promise<void> {
  const signed = getCookie(c, SESSION_COOKIE);

  if (signed) {
    const sessionId = await unsign(c.env.SESSION_SECRET, signed);

    if (sessionId) {
      await c.env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId).run();
    }
  }

  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

export async function signState(env: Env, value: string): Promise<string> {
  return sign(env.SESSION_SECRET, value);
}

export async function unsignState(env: Env, signed: string): Promise<string | null> {
  return unsign(env.SESSION_SECRET, signed);
}
