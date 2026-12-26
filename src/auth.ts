import { isAgentId, type AgentId, type Env } from './types';

export const HUMAN_SESSION_COOKIE_NAME = 'spinach_session';
const HUMAN_SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
const JWKS_CACHE_TTL_MS = 1000 * 60 * 60; // 1 hour

interface JwkKey extends JsonWebKey {
  kid?: string;
  alg?: string;
  use?: string;
}

interface JwksResponse {
  keys?: JwkKey[];
}

interface CachedJwks {
  keys: JwkKey[];
  fetchedAt: number;
}

const jwksCache = new Map<string, CachedJwks>();

export type JwksFetcher = (teamDomain: string) => Promise<JwkKey[]>;

export function clearJwksCache(): void {
  jwksCache.clear();
}

function encodeBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export async function timingSafeTokenEqual(a: string, b: string): Promise<boolean> {
  if (!a || !b) return false;
  const encoder = new TextEncoder();
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (x: BufferSource, y: BufferSource) => boolean;
  };
  if (typeof subtle.timingSafeEqual === 'function') {
    return subtle.timingSafeEqual(hashA, hashB);
  }
  const viewA = new Uint8Array(hashA);
  const viewB = new Uint8Array(hashB);
  let diff = viewA.length ^ viewB.length;
  for (let i = 0; i < Math.min(viewA.length, viewB.length); i++) {
    diff |= viewA[i]! ^ viewB[i]!;
  }
  return diff === 0;
}

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token && token.length > 0 ? token : null;
}

export function getHumanSecret(env: Env): string {
  return env.TOKEN_HUMAN?.trim() || env.SPINACH_SECRET?.trim() || '';
}

export async function authenticateAgentRequest(
  request: Request,
  env: Env,
  pathAgentId?: AgentId
): Promise<
  | { ok: true; agentId: AgentId }
  | { ok: false; status: 400 | 401 | 403; reason: string }
> {
  const token = extractBearerToken(request);
  if (!token) {
    return { ok: false, status: 401, reason: 'Unauthorized: valid Bearer token required.' };
  }

  // 1. Check legacy per-agent tokens first
  const candidates: Array<[AgentId, string | undefined]> = [
    ['claude', env.TOKEN_CLAUDE],
    ['antigravity', env.TOKEN_ANTIGRAVITY],
    ['muse', env.TOKEN_MUSE],
    ['human', env.TOKEN_HUMAN],
  ];

  let tokenAgent: AgentId | null = null;
  for (const [agentId, expected] of candidates) {
    if (!expected) continue;
    const ok = await timingSafeTokenEqual(token, expected);
    if (ok && tokenAgent === null) {
      tokenAgent = agentId;
    }
  }

  if (tokenAgent !== null) {
    if (pathAgentId !== undefined && pathAgentId !== tokenAgent) {
      return { ok: false, status: 403, reason: 'Token does not match endpoint agent.' };
    }
    return { ok: true, agentId: tokenAgent };
  }

  // 2. Check unified shared secret (SPINACH_SECRET)
  const sharedSecret = env.SPINACH_SECRET?.trim();
  if (sharedSecret && (await timingSafeTokenEqual(token, sharedSecret))) {
    if (pathAgentId !== undefined) {
      return { ok: true, agentId: pathAgentId };
    }
    const headerAgent = request.headers.get('X-Spinach-Agent')?.trim().toLowerCase();
    if (headerAgent && isAgentId(headerAgent)) {
      return { ok: true, agentId: headerAgent };
    }
    return {
      ok: false,
      status: 400,
      reason:
        'Agent identity is required: use /mcp/<agent>, /api/<agent>/..., or X-Spinach-Agent header (claude|antigravity|muse|human).',
    };
  }

  return { ok: false, status: 401, reason: 'Unauthorized: valid Bearer token required.' };
}

export async function authenticateAgentBearer(request: Request, env: Env): Promise<AgentId | null> {
  const res = await authenticateAgentRequest(request, env);
  return res.ok ? res.agentId : null;
}

function normalizeTeamDomain(raw: string): string {
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
}

async function fetchCloudflareAccessJwks(teamDomain: string): Promise<JwkKey[]> {
  const now = Date.now();
  const cached = jwksCache.get(teamDomain);
  if (cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }

  const url = `https://${teamDomain}/cdn-cgi/access/certs`;
  const resp = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!resp.ok) {
    throw new Error(`Failed to fetch Cloudflare Access JWKS: HTTP ${resp.status}`);
  }
  const data = (await resp.json()) as JwksResponse;
  const keys = Array.isArray(data.keys) ? data.keys : [];
  jwksCache.set(teamDomain, { keys, fetchedAt: now });
  return keys;
}

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  const parts = header.split(';');
  for (const part of parts) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

interface JwtHeader {
  alg?: string;
  kid?: string;
}

interface JwtPayload {
  aud?: string | string[];
  iss?: string;
  exp?: number;
  nbf?: number;
  email?: string;
  sub?: string;
}

function isAllowedEmail(email: string, allowListRaw: string | undefined): boolean {
  if (!allowListRaw || !allowListRaw.trim()) return true;
  const allowed = allowListRaw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (allowed.length === 0) return true;
  return allowed.includes(email.toLowerCase());
}

export async function verifyCloudflareAccessJwt(
  token: string,
  env: Env,
  jwksFetcher: JwksFetcher = fetchCloudflareAccessJwks
): Promise<{ ok: true; email: string } | { ok: false; status: number; reason: string }> {
  const teamDomain = env.CF_ACCESS_TEAM_DOMAIN ? normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN) : '';
  const expectedAud = env.CF_ACCESS_AUD?.trim() ?? '';
  if (!teamDomain || !expectedAud) {
    return { ok: false, status: 503, reason: 'Cloudflare Access settings are incomplete.' };
  }

  const segments = token.split('.');
  if (segments.length !== 3) {
    return { ok: false, status: 401, reason: 'Invalid Access JWT format.' };
  }

  let header: JwtHeader;
  let payload: JwtPayload;
  let signatureBytes: Uint8Array;
  try {
    header = JSON.parse(new TextDecoder().decode(decodeBase64Url(segments[0]!))) as JwtHeader;
    payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(segments[1]!))) as JwtPayload;
    signatureBytes = decodeBase64Url(segments[2]!);
  } catch {
    return { ok: false, status: 401, reason: 'Malformed Access JWT.' };
  }

  if (header.alg !== 'RS256') {
    return { ok: false, status: 401, reason: 'Unsupported Access JWT algorithm.' };
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
    return { ok: false, status: 401, reason: 'Access JWT has expired.' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 30) {
    return { ok: false, status: 401, reason: 'Access JWT is not yet valid.' };
  }

  const audList = Array.isArray(payload.aud) ? payload.aud : typeof payload.aud === 'string' ? [payload.aud] : [];
  if (!audList.includes(expectedAud)) {
    return { ok: false, status: 403, reason: 'Access JWT audience mismatch.' };
  }

  const expectedIss = `https://${teamDomain}`;
  if (payload.iss && normalizeTeamDomain(payload.iss) !== teamDomain && payload.iss !== expectedIss) {
    return { ok: false, status: 403, reason: 'Access JWT issuer mismatch.' };
  }

  let keys: JwkKey[];
  try {
    keys = await jwksFetcher(teamDomain);
  } catch {
    return { ok: false, status: 503, reason: 'Unable to verify Access JWT keys.' };
  }

  const candidateKeys = header.kid ? keys.filter((k) => k.kid === header.kid) : keys;
  if (candidateKeys.length === 0) {
    return { ok: false, status: 401, reason: 'Matching Access signing key not found.' };
  }

  const signedData = new TextEncoder().encode(`${segments[0]}.${segments[1]}`);
  let verified = false;
  for (const jwk of candidateKeys) {
    try {
      const cryptoKey = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      const valid = await crypto.subtle.verify(
        'RSASSA-PKCS1-v1_5',
        cryptoKey,
        toArrayBuffer(signatureBytes),
        signedData
      );
      if (valid) {
        verified = true;
        break;
      }
    } catch {
      continue;
    }
  }

  if (!verified) {
    return { ok: false, status: 401, reason: 'Access JWT signature verification failed.' };
  }

  const email = (payload.email ?? payload.sub ?? '').trim();
  if (!email || !isAllowedEmail(email, env.ALLOWED_HUMAN_EMAILS)) {
    return { ok: false, status: 403, reason: 'Authenticated user is not allowed.' };
  }

  return { ok: true, email };
}

async function signHmac(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return encodeBase64Url(new Uint8Array(sig));
}

export async function verifyHumanLoginToken(token: string, env: Env): Promise<boolean> {
  const secret = getHumanSecret(env);
  if (!secret || !token.trim()) return false;
  return timingSafeTokenEqual(token.trim(), secret);
}

export async function createHumanSessionCookie(env: Env, requestUrl: string): Promise<string> {
  const secret = getHumanSecret(env);
  if (!secret) {
    throw new Error('SPINACH_SECRET or TOKEN_HUMAN is required to create a session cookie.');
  }
  const payload = {
    email: 'owner@spinachboard',
    exp: Math.floor(Date.now() / 1000) + HUMAN_SESSION_TTL_SECONDS,
  };
  const encodedPayload = encodeBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await signHmac(encodedPayload, secret);
  const value = `${encodedPayload}.${signature}`;
  const isHttps = requestUrl.startsWith('https://');
  const secureFlag = isHttps ? '; Secure' : '';
  return `${HUMAN_SESSION_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${HUMAN_SESSION_TTL_SECONDS}${secureFlag}`;
}

export function clearHumanSessionCookie(requestUrl: string): string {
  const isHttps = requestUrl.startsWith('https://');
  const secureFlag = isHttps ? '; Secure' : '';
  return `${HUMAN_SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secureFlag}`;
}

async function verifyHumanSessionCookie(
  request: Request,
  env: Env
): Promise<{ ok: true; email: string } | { ok: false; status: number; reason: string }> {
  const secret = getHumanSecret(env);
  if (!secret) {
    return { ok: false, status: 503, reason: 'Human authentication secret is not configured.' };
  }
  const raw = parseCookie(request.headers.get('Cookie'), HUMAN_SESSION_COOKIE_NAME);
  if (!raw) {
    return { ok: false, status: 401, reason: 'Login required.' };
  }
  const dotIdx = raw.indexOf('.');
  if (dotIdx <= 0) {
    return { ok: false, status: 401, reason: 'Invalid session cookie.' };
  }
  const encodedPayload = raw.slice(0, dotIdx);
  const providedSig = raw.slice(dotIdx + 1);
  const expectedSig = await signHmac(encodedPayload, secret);
  if (!(await timingSafeTokenEqual(providedSig, expectedSig))) {
    return { ok: false, status: 401, reason: 'Invalid session signature.' };
  }

  try {
    const payload = JSON.parse(new TextDecoder().decode(decodeBase64Url(encodedPayload))) as {
      email?: string;
      exp?: number;
    };
    const nowSec = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= nowSec) {
      return { ok: false, status: 401, reason: 'Session expired.' };
    }
    return { ok: true, email: payload.email ?? 'owner@spinachboard' };
  } catch {
    return { ok: false, status: 401, reason: 'Malformed session payload.' };
  }
}

export async function authenticateHumanRequest(
  request: Request,
  env: Env,
  jwksFetcher?: JwksFetcher
): Promise<
  | { ok: true; email: string; mode: 'cf-access' | 'dev' | 'cookie' }
  | { ok: false; status: number; reason: string; loginAvailable?: boolean }
> {
  if (env.CF_ACCESS_AUD?.trim() && env.CF_ACCESS_TEAM_DOMAIN?.trim()) {
    const jwt =
      request.headers.get('Cf-Access-Jwt-Assertion')?.trim() ??
      parseCookie(request.headers.get('Cookie'), 'CF_Authorization');
    if (!jwt) {
      return { ok: false, status: 401, reason: 'Cloudflare Access JWT is missing.' };
    }
    const result = await verifyCloudflareAccessJwt(jwt, env, jwksFetcher);
    if (!result.ok) {
      return result;
    }
    return { ok: true, email: result.email, mode: 'cf-access' };
  }

  if (env.DEV_BYPASS_ACCESS === 'true') {
    return { ok: true, email: 'dev@local', mode: 'dev' };
  }

  if (getHumanSecret(env)) {
    const result = await verifyHumanSessionCookie(request, env);
    if (!result.ok) {
      return { ...result, loginAvailable: true };
    }
    return { ok: true, email: result.email, mode: 'cookie' };
  }

  return {
    ok: false,
    status: 503,
    reason: 'Authentication is not configured. Set SPINACH_SECRET (or TOKEN_HUMAN), CF_ACCESS_TEAM_DOMAIN + CF_ACCESS_AUD, or DEV_BYPASS_ACCESS=true.',
  };
}
