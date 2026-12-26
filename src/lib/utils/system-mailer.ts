// ═══════════════════════════════════════════════════════════════
// src/lib/utils/system-mailer.ts
// Sends automatic e-mails from the Youth Union's official mailbox
// (default: doanthanhnien@ptithcm.edu.vn) through the Gmail API.
//
// Provider priority:
//   1) Gmail API  — needs GOOGLE_MAIL_REFRESH_TOKEN (scope gmail.send) and the same OAuth
//                   client already used for Drive (GOOGLE_DRIVE_CLIENT_ID / _SECRET).
//   2) Resend     — optional fallback when RESEND_API_KEY is set.
// ═══════════════════════════════════════════════════════════════

export interface SystemEmailParams {
  to: string[];
  subject: string;
  text: string;
  html?: string;
}

export interface SystemEmailResult {
  ok: boolean;
  skipped?: boolean;
  notConfigured?: boolean;
  provider?: 'gmail' | 'resend';
  error?: string;
  recipients: string[];
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';

const g = globalThis as unknown as {
  __hddMailTokenCache?: { accessToken: string; expiresAtMs: number } | null;
};

export function normalizeRecipients(list: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const raw of list) {
    const email = String(raw || '').trim().toLowerCase();
    if (email && EMAIL_RE.test(email)) seen.add(email);
  }
  return Array.from(seen);
}

function getGmailConfig(): {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  sender: string;
} | null {
  const clientId = process.env.GOOGLE_DRIVE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim();
  const refreshToken = process.env.GOOGLE_MAIL_REFRESH_TOKEN?.trim();
  if (!clientId || !clientSecret || !refreshToken) return null;
  const sender =
    process.env.GOOGLE_MAIL_SENDER?.trim() ||
    process.env.NEXT_PUBLIC_GOOGLE_DRIVE_ARCHIVE_EMAIL?.trim() ||
    'doanthanhnien@ptithcm.edu.vn';
  return { clientId, clientSecret, refreshToken, sender };
}

export function isSystemMailerConfigured(): boolean {
  return Boolean(getGmailConfig() || process.env.RESEND_API_KEY?.trim());
}

function encodeHeader(value: string): string {
  if (/^[\x20-\x7e]*$/.test(value)) return value;
  return `=?UTF-8?B?${Buffer.from(value, 'utf-8').toString('base64')}?=`;
}

function base64Wrapped(value: string): string {
  return (Buffer.from(value, 'utf-8').toString('base64').match(/.{1,76}/g) || []).join('\r\n');
}

export function buildRawMimeMessage(params: {
  fromName: string;
  fromEmail: string;
  to: string[];
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}): string {
  const boundary = `hdd_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  const headers = [
    `From: ${encodeHeader(params.fromName)} <${params.fromEmail}>`,
    `To: ${params.to.join(', ')}`,
    ...(params.replyTo ? [`Reply-To: ${params.replyTo}`] : []),
    `Subject: ${encodeHeader(params.subject)}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
  ];

  const parts = [
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    base64Wrapped(params.text),
  ];
  if (params.html) {
    parts.push(
      `--${boundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      base64Wrapped(params.html)
    );
  }
  parts.push(`--${boundary}--`, '');

  return `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`;
}

async function getMailAccessToken(cfg: NonNullable<ReturnType<typeof getGmailConfig>>): Promise<string> {
  const cached = g.__hddMailTokenCache;
  if (cached && cached.expiresAtMs > Date.now() + 60_000) return cached.accessToken;

  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      refresh_token: cfg.refreshToken,
      grant_type: 'refresh_token',
    }).toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token) {
    throw new Error(`Gmail OAuth2 token error: ${data?.error_description || data?.error || res.status}`);
  }
  g.__hddMailTokenCache = {
    accessToken: data.access_token,
    expiresAtMs: Date.now() + (Number(data.expires_in) || 3500) * 1000,
  };
  return data.access_token;
}

async function sendViaGmail(
  cfg: NonNullable<ReturnType<typeof getGmailConfig>>,
  recipients: string[],
  params: SystemEmailParams
): Promise<SystemEmailResult> {
  try {
    const token = await getMailAccessToken(cfg);
    const fromName = process.env.EMAIL_FROM_NAME?.trim() || 'Đoàn TNCS Học viện PTITHCM';
    const raw = buildRawMimeMessage({
      fromName,
      fromEmail: cfg.sender,
      to: recipients,
      subject: params.subject,
      text: params.text,
      html: params.html,
    });
    const res = await fetch(GMAIL_SEND_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ raw: Buffer.from(raw, 'utf-8').toString('base64url') }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return {
        ok: false,
        provider: 'gmail',
        error: data?.error?.message || `Gmail API HTTP ${res.status}`,
        recipients,
      };
    }
    return { ok: true, provider: 'gmail', recipients };
  } catch (err: any) {
    return { ok: false, provider: 'gmail', error: err?.message || 'Lỗi gửi mail qua Gmail', recipients };
  }
}

async function sendViaResend(
  apiKey: string,
  recipients: string[],
  params: SystemEmailParams
): Promise<SystemEmailResult> {
  const from = process.env.EMAIL_FROM?.trim() || 'Hoạt động Đoàn PTITHCM <no-reply@ptithcm.com>';
  const replyTo =
    process.env.EMAIL_REPLY_TO?.trim() ||
    process.env.NEXT_PUBLIC_GOOGLE_DRIVE_ARCHIVE_EMAIL?.trim() ||
    '';
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: recipients,
        subject: params.subject,
        text: params.text,
        ...(params.html ? { html: params.html } : {}),
        ...(replyTo ? { reply_to: replyTo } : {}),
      }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      return {
        ok: false,
        provider: 'resend',
        error: data?.message || data?.error || `Resend HTTP ${res.status}`,
        recipients,
      };
    }
    return { ok: true, provider: 'resend', recipients };
  } catch (err: any) {
    return { ok: false, provider: 'resend', error: err?.message || 'Lỗi kết nối Resend', recipients };
  }
}

export async function sendSystemEmail(params: SystemEmailParams): Promise<SystemEmailResult> {
  const recipients = normalizeRecipients(params.to);
  if (recipients.length === 0) {
    return { ok: false, skipped: true, error: 'Không có địa chỉ email hợp lệ', recipients };
  }

  const gmailCfg = getGmailConfig();
  if (gmailCfg) return sendViaGmail(gmailCfg, recipients, params);

  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (resendKey) return sendViaResend(resendKey, recipients, params);

  return {
    ok: false,
    skipped: true,
    notConfigured: true,
    error: 'Chưa cấu hình gửi mail (cần GOOGLE_MAIL_REFRESH_TOKEN hoặc RESEND_API_KEY)',
    recipients,
  };
}
