/**
 * Local (zero-network per request) verification of Supabase access tokens.
 *
 * Supports:
 *  - ES256 / RS256 signed tokens (Supabase asymmetric JWT signing keys) via the public JWKS
 *    endpoint `${SUPABASE_URL}/auth/v1/.well-known/jwks.json` (cached, deduped, stale-tolerant).
 *  - HS256 signed tokens when `SUPABASE_JWT_SECRET` is configured (legacy projects).
 *
 * Uses only WebCrypto so it runs in both the Edge (middleware) and Node runtimes.
 * Previously only HS256 + SUPABASE_JWT_SECRET was supported, so on ES256 projects every request
 * fell back to `supabase.auth.getUser()` (a network call) and collapsed under load (504/429).
 */

export interface VerifiedJwtClaims {
  email: string;
  id: string;
  exp: number;
  userMetadata: Record<string, any> | null;
}

interface JwksCache {
  keys: Map<string, CryptoKey>;
  fetchedAt: number;
  lastAttemptAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000; // refresh at most every 10 min
const JWKS_MIN_RETRY_MS = 15 * 1000; // never hammer JWKS endpoint (also for unknown kid)
const JWKS_FETCH_TIMEOUT_MS = 3000;

const g = globalThis as unknown as {
  __hddJwksCache?: JwksCache;
  __hddJwksInflight?: Promise<void> | null;
};

function getJwksCache(): JwksCache {
  return g.__hddJwksCache || (g.__hddJwksCache = { keys: new Map(), fetchedAt: 0, lastAttemptAt: 0 });
}

function b64urlToBytes(input: string): Uint8Array {
  const padded = input.length % 4 === 0 ? input : input + '='.repeat(4 - (input.length % 4));
  const bin = atob(padded.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlToJson(input: string): any {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(input)));
}

function getSupabaseOrigin(): string | null {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.hostname === 'placeholder.supabase.co') return null;
    return u.origin;
  } catch {
    return null;
  }
}

async function importJwk(jwk: any): Promise<CryptoKey | null> {
  try {
    if (jwk.kty === 'EC' && jwk.crv === 'P-256') {
      return await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, ext: true },
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    }
    if (jwk.kty === 'RSA') {
      return await crypto.subtle.importKey(
        'jwk',
        { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
    }
  } catch {}
  return null;
}

async function refreshJwks(): Promise<void> {
  const cache = getJwksCache();
  const origin = getSupabaseOrigin();
  if (!origin) return;

  if (g.__hddJwksInflight) return g.__hddJwksInflight;

  cache.lastAttemptAt = Date.now();
  g.__hddJwksInflight = (async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), JWKS_FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(`${origin}/auth/v1/.well-known/jwks.json`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!res.ok) return;
      const body = await res.json();
      const next = new Map<string, CryptoKey>();
      for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
        if (!jwk?.kid) continue;
        const key = await importJwk(jwk);
        if (key) next.set(jwk.kid, key);
      }
      if (next.size > 0) {
        cache.keys = next;
        cache.fetchedAt = Date.now();
      }
    } catch {
      // Keep serving from the stale cache on network failure.
    } finally {
      clearTimeout(timer);
      g.__hddJwksInflight = null;
    }
  })();
  return g.__hddJwksInflight;
}

async function getJwksKey(kid: string | undefined): Promise<CryptoKey | null> {
  const cache = getJwksCache();
  const now = Date.now();
  const find = () => (kid ? cache.keys.get(kid) : cache.keys.size === 1 ? [...cache.keys.values()][0] : undefined);

  let key = find();
  const expired = now - cache.fetchedAt > JWKS_TTL_MS;
  const canRetry = now - cache.lastAttemptAt > JWKS_MIN_RETRY_MS;

  if ((!key || expired) && canRetry) {
    await refreshJwks();
    key = find();
  } else if (!key && g.__hddJwksInflight) {
    await g.__hddJwksInflight;
    key = find();
  }
  return key || null;
}

async function verifyHs256(signingInput: string, signature: Uint8Array, secret: string): Promise<boolean> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'verify',
  ]);
  return crypto.subtle.verify('HMAC', key, signature as BufferSource, enc.encode(signingInput));
}

/**
 * Verify a Supabase access token locally. Returns null when the token is invalid, expired,
 * of an unsupported algorithm, or the verification key is currently unavailable
 * (callers should then fall back to `supabase.auth.getUser()`).
 */
export async function verifySupabaseAccessToken(rawToken: string): Promise<VerifiedJwtClaims | null> {
  try {
    const parts = rawToken.split('.');
    if (parts.length !== 3) return null;
    const [headerB64, payloadB64, signatureB64] = parts;

    const header = b64urlToJson(headerB64);
    const alg = header?.alg;
    const signingInput = `${headerB64}.${payloadB64}`;
    const signature = b64urlToBytes(signatureB64);
    const data = new TextEncoder().encode(signingInput);

    let valid = false;
    if (alg === 'HS256') {
      const secret = process.env.SUPABASE_JWT_SECRET;
      if (!secret) return null;
      valid = await verifyHs256(signingInput, signature, secret);
    } else if (alg === 'ES256') {
      const key = await getJwksKey(header?.kid);
      if (!key) return null;
      // JWS ES256 signatures are raw r||s (IEEE P1363), which is what WebCrypto expects.
      valid = await crypto.subtle.verify(
        { name: 'ECDSA', hash: 'SHA-256' },
        key,
        signature as BufferSource,
        data as BufferSource
      );
    } else if (alg === 'RS256') {
      const key = await getJwksKey(header?.kid);
      if (!key) return null;
      valid = await crypto.subtle.verify(
        { name: 'RSASSA-PKCS1-v1_5' },
        key,
        signature as BufferSource,
        data as BufferSource
      );
    } else {
      return null;
    }
    if (!valid) return null;

    const payload = b64urlToJson(payloadB64);
    const nowSec = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= nowSec) return null;
    if (typeof payload.nbf === 'number' && payload.nbf > nowSec + 5) return null;
    if (payload.role !== 'authenticated' || payload.aud !== 'authenticated') return null;

    const email = typeof payload.email === 'string' ? payload.email.toLowerCase().trim() : '';
    if (!email) return null;

    const meta =
      payload.user_metadata && typeof payload.user_metadata === 'object' && !Array.isArray(payload.user_metadata)
        ? (payload.user_metadata as Record<string, any>)
        : null;

    return {
      email,
      id: typeof payload.sub === 'string' ? payload.sub : '',
      exp: payload.exp,
      userMetadata: meta,
    };
  } catch {
    return null;
  }
}

/** Reject after `ms` so a slow upstream can never hang a request until nginx times out. */
export function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
    promise.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      }
    );
  });
}
