import { createHmac, randomBytes } from 'node:crypto';
import { env } from '../../config/env.js';

export function createSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token) {
  return createHmac('sha256', env.SESSION_SECRET ?? 'development-only-hrms-session-key').update(token).digest('hex');
}

export function parseCookies(header) {
  if (!header) return {};
  return Object.fromEntries(header.split(';').flatMap((part) => {
    const separator = part.indexOf('=');
    if (separator < 0) return [];
    const key = part.slice(0, separator).trim();
    try { return [[key, decodeURIComponent(part.slice(separator + 1).trim())]]; }
    catch { return []; }
  }));
}

export function serializeSessionCookie(name, value, maxAgeSeconds, secure) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`;
}

export function serializeClearedCookie(name, secure) {
  return `${name}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? '; Secure' : ''}`;
}