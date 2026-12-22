/**
 * @jest-environment node
 */

jest.mock('@supabase/ssr', () => ({
  createServerClient: jest.fn(() => ({
    auth: { getUser: jest.fn(async () => ({ data: { user: null }, error: new Error('no session') })) },
    from: jest.fn(() => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }),
    })),
  })),
}));

const b64u = (s: string) => Buffer.from(s).toString('base64url');

function expiredCookie() {
  const header = b64u(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: 'k' }));
  const payload = b64u(
    JSON.stringify({ email: 'a@student.ptithcm.edu.vn', role: 'authenticated', aud: 'authenticated', exp: 1000 })
  );
  const token = `${header}.${payload}.sig`;
  return `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: token, refresh_token: 'r' }))}`;
}

function req(path: string, cookie?: string, headers: Record<string, string> = {}) {
  // NextRequest is unreliable under the repo's global Request polyfill; use a minimal equivalent.
  const url = new URL(`https://ptithcm.com${path}`);
  const jar = new Map<string, string>();
  (cookie || '').split(';').forEach((c) => {
    const i = c.indexOf('=');
    if (i > 0) jar.set(c.slice(0, i).trim(), c.slice(i + 1).trim());
  });
  const hdrs = new Map<string, string>(
    Object.entries({ host: 'ptithcm.com', ...headers }).map(([k, v]) => [k.toLowerCase(), v])
  );
  return {
    method: 'GET',
    url: url.toString(),
    nextUrl: Object.assign(url, { clone: () => new URL(url.toString()) }),
    headers: { get: (k: string) => hdrs.get(k.toLowerCase()) ?? null, forEach: (f: any) => hdrs.forEach((v, k) => f(v, k)) },
    cookies: {
      get: (n: string) => (jar.has(n) ? { name: n, value: jar.get(n) } : undefined),
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      set: (n: string, v: string) => void jar.set(n, v),
    },
  } as any;
}

describe('middleware: expired session is refreshed in the browser', () => {
  beforeEach(() => {
    jest.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://abc.supabase.co';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon';
    (globalThis as any).__hddMaintenanceCache = { enabled: false, timestamp: Date.now() };
  });

  it('redirects expired-token page navigations to /auth/refresh with the original target', async () => {
    const { middleware } = await import('@/middleware');
    const res = await middleware(req('/events?x=1', expiredCookie()));
    expect(res.status).toBe(307);
    const loc = new URL(res.headers.get('location') as string);
    expect(loc.pathname).toBe('/auth/refresh');
    expect(loc.searchParams.get('next')).toBe('/events?x=1');
  });

  it('also covers the public home page', async () => {
    const { middleware } = await import('@/middleware');
    const res = await middleware(req('/', expiredCookie()));
    expect(new URL(res.headers.get('location') as string).pathname).toBe('/auth/refresh');
  });

  it('does not loop: hdd_rf cookie disables the bounce', async () => {
    const { middleware } = await import('@/middleware');
    const res = await middleware(req('/events', `${expiredCookie()}; hdd_rf=1`));
    expect(res.headers.get('location') || '').not.toContain('/auth/refresh');
  });

  it('never bounces /login, /auth/*, API calls, or prefetches', async () => {
    const { middleware } = await import('@/middleware');
    for (const p of ['/login', '/auth/refresh', '/auth/callback', '/maintenance']) {
      const res = await middleware(req(p, expiredCookie()));
      expect(res.headers.get('location') || '').not.toContain('/auth/refresh?');
    }
    const api = await middleware(req('/api/me', expiredCookie()));
    expect(api.headers.get('location') || '').not.toContain('/auth/refresh');
    const pre = await middleware(req('/events', expiredCookie(), { 'next-router-prefetch': '1' }));
    expect(pre.headers.get('location') || '').not.toContain('/auth/refresh');
  });

  it('does not touch requests without a session cookie', async () => {
    const { middleware } = await import('@/middleware');
    const res = await middleware(req('/events'));
    expect(res.headers.get('location') || '').not.toContain('/auth/refresh');
  });
});
