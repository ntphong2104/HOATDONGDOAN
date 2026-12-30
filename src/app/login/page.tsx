'use client';

import { useState, useEffect, Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { useGoogleOneTap } from '@/hooks/useGoogleOneTap';
import { sanitizeRedirectPath } from '@/lib/security/redirect';
import {
  YouthUnionIcon,
  ShieldCheckIcon,
} from '@/components/icons';
import DualLogos from '@/components/DualLogos';
import ThemeToggleButton from '@/components/ThemeToggleButton';
import AppleShowcase from './AppleShowcase';
import styles from './login.module.css';

function LoginContent() {
  const [loading, setLoading] = useState(false);
  const [oneTapError, setOneTapError] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const errorParam = searchParams.get('error');
  const redirectParam = searchParams.get('redirect') || searchParams.get('next');

  const [errorParamDismissed, setErrorParamDismissed] = useState(false);

  // Activate Google One Tap prompt automatically on page load
  useGoogleOneTap(undefined, (isLoading, err) => {
    setLoading(isLoading);
    if (err) setOneTapError(err);
  });

  const [supabase] = useState(() => createClient());

  useEffect(() => {
    let active = true;

    const checkAlreadyLoggedIn = async () => {
      try {
        const res = await fetch('/api/me');
        if (!active) return;
        if (res.ok) {
          const data = await res.json();
          if (!active) return;
          if (data.success && data.data) {
            const rawRedirect =
              new URLSearchParams(window.location.search).get('redirect') ||
              new URLSearchParams(window.location.search).get('next');
            const safeRedirect = sanitizeRedirectPath(rawRedirect, '');
            if (safeRedirect) {
              window.location.href = safeRedirect;
            } else if (data.data.tier === 'super_admin' || data.data.isSuperAdmin) {
              window.location.href = '/super-admin';
            } else if (['youth_union', 'ctsv', 'facility'].includes(data.data.tier)) {
              window.location.href = '/admin/proposals';
            } else if (data.data.tier === 'event_admin' || data.data.isEventAdmin) {
              window.location.href = '/admin';
            } else if (data.data.tier === 'security') {
              window.location.href = '/security';
            } else if (data.data.tier === 'checker') {
              window.location.href = '/scanner';
            } else {
              window.location.href = '/';
            }
          }
        }
      } catch {}
    };
    checkAlreadyLoggedIn();
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async () => {
    setLoading(true);
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const secureOrigin =
      currentOrigin.includes('localhost') || currentOrigin.includes('127.0.0.1')
        ? currentOrigin
        : currentOrigin.replace(/^http:\/\//, 'https://');

    const safeRedirectParam = sanitizeRedirectPath(redirectParam, '');
    const callbackUrl = safeRedirectParam
      ? `${secureOrigin}/auth/callback?next=${encodeURIComponent(safeRedirectParam)}`
      : `${secureOrigin}/auth/callback`;

    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: callbackUrl,
      },
    });

    if (error) {
      setLoading(false);
    }
  };

  let modalInfo: { title: string; message: string; type: 'warning' | 'error' } | null = null;
  if (oneTapError) {
    modalInfo = {
      title: 'Thông báo đăng nhập',
      message: oneTapError,
      type: 'warning',
    };
  } else if (!errorParamDismissed) {
    if (errorParam === 'invalid_domain') {
      modalInfo = {
        title: 'Yêu cầu email Học viện',
        message:
          'Vui lòng sử dụng tài khoản email Học viện (@student.ptithcm.edu.vn hoặc @ptithcm.edu.vn) để đăng nhập.',
        type: 'warning',
      };
    } else if (errorParam === 'not_registered') {
      modalInfo = {
        title: 'Tài khoản chưa được đăng ký',
        message:
          'Email của bạn chưa có trong danh sách sinh viên hoặc đơn vị. Vui lòng liên hệ Văn phòng Đoàn để được cấp quyền.',
        type: 'error',
      };
    } else if (errorParam === 'auth_failed') {
      modalInfo = {
        title: 'Đăng nhập không thành công',
        message: 'Không thể xác thực tài khoản Google. Vui lòng thử lại hoặc chọn đúng email Học viện.',
        type: 'error',
      };
    }
  }

  const closeModal = () => {
    setErrorParamDismissed(true);
    setOneTapError(null);
    if (typeof window !== 'undefined') {
      window.history.replaceState({}, '', '/login');
    }
  };

  return (
    <div className={styles.loginShell}>
      {/* Top Institutional Bar over Photo Stage */}
      <header className={styles.topBar}>
        <div className={styles.topBarInner}>
          <div className={styles.brandGroup}>
            <DualLogos size="sm" hideTitles />
            <div className={styles.brandText}>
              <span className={styles.brandTitle}>HOẠT ĐỘNG ĐOÀN</span>
              <span className={styles.brandSubtitle}>
                Học Viện Công Nghệ Bưu Chính Viễn Thông - Phân Hiệu TP.HCM
              </span>
            </div>
          </div>

          <div className={styles.topBarActions}>
            <ThemeToggleButton />
          </div>
        </div>
      </header>

      {/* Main Split / Fullscreen Stage */}
      <main className={styles.stageLayout}>
        <AppleShowcase />

        {/* Focused Sign-In Panel (Floating Bottom-Right on Desktop, Grounded Sheet on Mobile) */}
        <section className={styles.authSheet} aria-label="Đăng nhập hệ thống">
          <div className={styles.authBody}>
            <div className={styles.authHeader}>
              <span className={styles.authEyebrow}>Cổng thông tin Đoàn viên · PTIT TP.HCM</span>
              <h1 className={styles.authHeading}>Đăng nhập</h1>
              <p className={styles.authDesc}>
                Điểm danh QR động, đăng ký hoạt động và theo dõi minh chứng rèn luyện.
              </p>
            </div>

            <button
              className={styles.googlePrimaryBtn}
              onClick={handleLogin}
              disabled={loading}
              type="button"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="currentColor"
                aria-hidden="true"
                className={styles.googleMonoIcon}
              >
                <path d="M21.35 11.1H12v2.92h5.37c-.24 1.38-1.02 2.55-2.19 3.33l.02.13 3.18 2.46.22.02c2.03-1.87 3.2-4.63 3.2-7.88 0-.34-.03-.67-.08-.98h-.37ZM12 21c2.75 0 5.07-.91 6.76-2.47l-3.22-2.5c-.88.6-2.02.98-3.54.98-2.7 0-4.99-1.82-5.81-4.27l-.12.01-3.3 2.56-.04.12C4.41 18.77 7.93 21 12 21ZM6.19 12.74A6.14 6.14 0 0 1 5.86 12c0-.26.03-.51.07-.75l-.01-.15-3.34-2.6-.11.05A9.97 9.97 0 0 0 1.4 12c0 1.62.39 3.15 1.07 4.5l3.72-2.89v-.87ZM12 6.98c1.56 0 2.95.54 4.05 1.59l2.96-2.96C17.06 3.8 14.75 3 12 3 7.93 3 4.41 5.23 2.73 8.55l3.4 2.7C6.96 8.8 9.28 6.98 12 6.98Z" />
              </svg>
              <span>{loading ? 'Đang chuyển đến Google...' : 'Tiếp tục với Google'}</span>
            </button>

            <p className={styles.domainHint}>
              Email Học viện @student.ptithcm.edu.vn hoặc @ptithcm.edu.vn
            </p>
          </div>
        </section>
      </main>

      {/* Auth Feedback Modal */}
      {modalInfo && (
        <div className={styles.modalOverlay} onClick={closeModal}>
          <div
            className={styles.modalContent}
            role="dialog"
            aria-modal="true"
            aria-labelledby="login-error-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className={`${styles.modalIconBox} ${
                modalInfo.type === 'warning' ? styles.modalIconWarning : styles.modalIconError
              }`}
            >
              {modalInfo.type === 'warning' ? (
                <YouthUnionIcon size={24} color="currentColor" />
              ) : (
                <ShieldCheckIcon size={24} color="currentColor" />
              )}
            </div>
            <h2 id="login-error-title" className={styles.modalTitle}>
              {modalInfo.title}
            </h2>
            <p className={styles.modalMessage}>{modalInfo.message}</p>
            <button
              type="button"
              className={styles.modalConfirmBtn}
              onClick={closeModal}
            >
              Đã hiểu và thử lại
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className={styles.loadingFallback}>Đang tải...</div>}>
      <LoginContent />
    </Suspense>
  );
}
