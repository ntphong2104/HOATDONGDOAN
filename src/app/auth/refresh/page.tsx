'use client';

/**
 * Browser-side session refresh.
 *
 * When middleware sees an EXPIRED access token on a page navigation it redirects here instead of
 * refreshing the session on the server. Refreshing from the student's own browser means the
 * Supabase Auth rate limit (per source IP) is spread over every student instead of being hit by the
 * single VPS IP when hundreds of returning students open the site at the same time.
 */

import { useEffect } from 'react';
import { createClient } from '@/lib/supabase/client';
import { sanitizeRedirectPath } from '@/lib/security/redirect';

const REFRESH_TIMEOUT_MS = 8000;

function markRefreshAttempted() {
  // Loop guard read by middleware: after one attempt, never bounce back here again for 30s.
  document.cookie = 'hdd_rf=1; path=/; max-age=30; samesite=lax';
}

export default function AuthRefreshPage() {
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const next = sanitizeRedirectPath(params.get('next'), '/');
    let done = false;

    const finish = (target: string) => {
      if (done) return;
      done = true;
      window.location.replace(target);
    };

    const toLogin = () => {
      const url = new URL('/login', window.location.origin);
      if (next && next !== '/') url.searchParams.set('redirect', next);
      finish(`${url.pathname}${url.search}`);
    };

    // If refreshing hangs, continue anyway; server falls back to its own (guarded) refresh path.
    const timer = setTimeout(() => {
      markRefreshAttempted();
      finish(next);
    }, REFRESH_TIMEOUT_MS);

    (async () => {
      try {
        const supabase = createClient();
        // getSession() transparently exchanges the refresh token when the access token is expired
        // and rewrites the sb-*-auth-token cookies.
        const { data, error } = await supabase.auth.getSession();
        const nowSec = Math.floor(Date.now() / 1000);
        const session = data?.session;

        if (session?.access_token && (session.expires_at ?? 0) > nowSec + 5) {
          markRefreshAttempted();
          finish(next);
          return;
        }

        if (!session && !error) {
          // No usable refresh token: user really has to sign in again.
          toLogin();
          return;
        }

        // Transient error (network / Supabase busy): don't log the student out.
        markRefreshAttempted();
        finish(next);
      } catch {
        markRefreshAttempted();
        finish(next);
      } finally {
        clearTimeout(timer);
      }
    })();

    return () => clearTimeout(timer);
  }, []);

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        fontFamily: 'inherit',
        color: 'var(--text-secondary, #666)',
        fontSize: 15,
      }}
    >
      Đang làm mới phiên đăng nhập…
    </main>
  );
}
