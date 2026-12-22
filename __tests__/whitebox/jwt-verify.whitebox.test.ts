/**
 * @jest-environment node
 */
import crypto from 'crypto';

const b64u = (b: Buffer | string) => Buffer.from(b).toString('base64url');

function makeToken(privateKey: crypto.KeyObject, kid: string, overrides: Record<string, any> = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid }));
  const payload = b64u(
    JSON.stringify({
      sub: 'user-1',
      email: 'N22DCCN001@student.ptithcm.edu.vn',
      role: 'authenticated',
      aud: 'authenticated',
      iat: now,
      exp: now + 3600,
      user_metadata: { avatar_url: 'https://x/y.png' },
      ...overrides,
    })
  );
  const sig = crypto.sign('sha256', Buffer.from(`${header}.${payload}`), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });
  return `${header}.${payload}.${b64u(sig)}`;
}

describe('verifySupabaseAccessToken (ES256 via JWKS)', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'kid-1', alg: 'ES256', use: 'sig' };
  let fetchMock: jest.Mock;

  beforeEach(() => {
    jest.resetModules();
    delete (globalThis as any).__hddJwksCache;
    delete (globalThis as any).__hddJwksInflight;
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ keys: [jwk] }) }));
    (globalThis as any).fetch = fetchMock;
  });

  it('accepts a valid token and only fetches JWKS once', async () => {
    const { verifySupabaseAccessToken } = await import('@/lib/auth/jwt-verify');
    const t = makeToken(privateKey, 'kid-1');
    const a = await verifySupabaseAccessToken(t);
    const b = await verifySupabaseAccessToken(t);
    expect(a?.email).toBe('n22dccn001@student.ptithcm.edu.vn');
    expect(a?.id).toBe('user-1');
    expect(a?.userMetadata?.avatar_url).toBe('https://x/y.png');
    expect(b?.email).toBe(a?.email);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('rejects forged signature, expired token and wrong role', async () => {
    const { verifySupabaseAccessToken } = await import('@/lib/auth/jwt-verify');
    expect(await verifySupabaseAccessToken(makeToken(other.privateKey, 'kid-1'))).toBeNull();
    expect(await verifySupabaseAccessToken(makeToken(privateKey, 'kid-1', { exp: 1 }))).toBeNull();
    expect(await verifySupabaseAccessToken(makeToken(privateKey, 'kid-1', { role: 'anon' }))).toBeNull();
  });

  it('returns null (caller falls back) when JWKS is unreachable, without throwing', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    const { verifySupabaseAccessToken } = await import('@/lib/auth/jwt-verify');
    expect(await verifySupabaseAccessToken(makeToken(privateKey, 'kid-1'))).toBeNull();
  });

  it('rejects alg=none tokens', async () => {
    const { verifySupabaseAccessToken } = await import('@/lib/auth/jwt-verify');
    const header = b64u(JSON.stringify({ alg: 'none' }));
    const payload = b64u(JSON.stringify({ email: 'a@b.c', role: 'authenticated', aud: 'authenticated', exp: 9999999999 }));
    expect(await verifySupabaseAccessToken(`${header}.${payload}.`)).toBeNull();
  });
});
