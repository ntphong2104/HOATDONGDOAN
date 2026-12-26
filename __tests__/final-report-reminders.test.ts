import {
  sendSystemEmail,
  normalizeRecipients,
  isSystemMailerConfigured,
  buildRawMimeMessage,
} from '@/lib/utils/system-mailer';
import {
  shouldSendReminder,
  buildOverdueReminderEmail,
  REMINDER_INTERVAL_DAYS,
} from '@/lib/utils/final-report-reminders';

describe('System mailer', () => {
  const originalFetch = global.fetch;
  const envKeys = [
    'RESEND_API_KEY',
    'GOOGLE_MAIL_REFRESH_TOKEN',
    'GOOGLE_DRIVE_CLIENT_ID',
    'GOOGLE_DRIVE_CLIENT_SECRET',
    'GOOGLE_MAIL_SENDER',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of envKeys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    (globalThis as any).__hddMailTokenCache = null;
  });

  afterEach(() => {
    global.fetch = originalFetch;
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    (globalThis as any).__hddMailTokenCache = null;
  });

  test('normalizeRecipients dedupes, lowercases and drops invalid addresses', () => {
    expect(
      normalizeRecipients(['A@x.vn', 'a@x.vn', ' b@y.vn ', 'not-an-email', '', null, undefined])
    ).toEqual(['a@x.vn', 'b@y.vn']);
  });

  test('skips (does not throw or call the network) when no mail provider is configured', async () => {
    const fetchSpy = jest.fn();
    global.fetch = fetchSpy as any;
    expect(isSystemMailerConfigured()).toBe(false);
    const res = await sendSystemEmail({ to: ['unit@x.vn'], subject: 's', text: 't' });
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(res.notConfigured).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('sends from the Doan mailbox through the Gmail API with a valid UTF-8 MIME message', async () => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'cid';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'csecret';
    process.env.GOOGLE_MAIL_REFRESH_TOKEN = 'mail-refresh';
    process.env.GOOGLE_MAIL_SENDER = 'doanthanhnien@ptithcm.edu.vn';

    const calls: Array<{ url: string; init?: RequestInit }> = [];
    global.fetch = jest.fn(async (url: any, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
      }
      return { ok: true, status: 200, json: async () => ({ id: 'gm1' }) };
    }) as any;

    expect(isSystemMailerConfigured()).toBe(true);
    const res = await sendSystemEmail({
      to: ['unit@x.vn', 'bad'],
      subject: 'Nhắc nộp báo cáo',
      text: 'Nội dung tiếng Việt',
      html: '<p>Nội dung</p>',
    });
    expect(res.ok).toBe(true);
    expect(res.provider).toBe('gmail');
    expect(res.recipients).toEqual(['unit@x.vn']);

    const sendCall = calls.find((c) => c.url.includes('gmail.googleapis.com'))!;
    expect((sendCall.init!.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    const raw = JSON.parse(String(sendCall.init!.body)).raw as string;
    const mime = Buffer.from(raw, 'base64url').toString('utf-8');
    expect(mime).toContain('<doanthanhnien@ptithcm.edu.vn>');
    expect(mime).toContain('To: unit@x.vn');
    expect(mime).toContain('Subject: =?UTF-8?B?');
    expect(mime).toContain('multipart/alternative');
  });

  test('MIME builder keeps ASCII subjects readable and encodes the Vietnamese sender name', () => {
    const mime = buildRawMimeMessage({
      fromName: 'Đoàn TNCS',
      fromEmail: 'doanthanhnien@ptithcm.edu.vn',
      to: ['a@x.vn'],
      subject: 'Plain subject',
      text: 'hello',
    });
    expect(mime).toContain('Subject: Plain subject');
    expect(mime).toContain('From: =?UTF-8?B?');
  });

  test('reports Gmail API errors instead of throwing', async () => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'cid';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'csecret';
    process.env.GOOGLE_MAIL_REFRESH_TOKEN = 'mail-refresh';
    global.fetch = jest.fn(async (url: any) => {
      if (String(url).includes('oauth2.googleapis.com/token')) {
        return { ok: true, status: 200, json: async () => ({ access_token: 'tok', expires_in: 3600 }) };
      }
      return { ok: false, status: 403, json: async () => ({ error: { message: 'Insufficient Permission' } }) };
    }) as any;
    const res = await sendSystemEmail({ to: ['unit@x.vn'], subject: 's', text: 't' });
    expect(res.ok).toBe(false);
    expect(res.error).toContain('Insufficient Permission');
  });

  test('falls back to Resend when only RESEND_API_KEY is configured', async () => {
    process.env.RESEND_API_KEY = 're_test_key';
    const fetchSpy = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ id: 'm1' }) }));
    global.fetch = fetchSpy as any;
    const res = await sendSystemEmail({ to: ['unit@x.vn'], subject: 'Chủ đề', text: 'Nội dung' });
    expect(res.ok).toBe(true);
    expect(res.provider).toBe('resend');
    const [url] = fetchSpy.mock.calls[0] as unknown as [string];
    expect(url).toBe('https://api.resend.com/emails');
  });
});

describe('Overdue final-report reminders', () => {
  const NOW = Date.parse('2026-12-26T02:00:00Z');
  const DAY = 86_400_000;

  test('throttles to one reminder per unit every 3 days', () => {
    expect(REMINDER_INTERVAL_DAYS).toBe(3);
    expect(shouldSendReminder(null, NOW)).toBe(true);
    expect(shouldSendReminder(new Date(NOW - 1 * DAY).toISOString(), NOW)).toBe(false);
    expect(shouldSendReminder(new Date(NOW - 2.9 * DAY).toISOString(), NOW)).toBe(false);
    expect(shouldSendReminder(new Date(NOW - 3 * DAY).toISOString(), NOW)).toBe(true);
    expect(shouldSendReminder('garbage', NOW)).toBe(true);
  });

  test('email names the unit formally, lists programs with days late, links to the report tab, and escapes HTML', () => {
    const mail = buildOverdueReminderEmail({
      unitName: 'lcdcntt@student.ptithcm.edu.vn',
      siteUrl: 'https://ptithcm.com/',
      items: [
        { event_name: 'Họp BCH <b>Khóa 2026</b>', end_date: '2026-09-23', days_since_end: 94 },
        { event_name: 'Minigame', end_date: '2026-11-19', days_since_end: 37 },
      ],
    });
    expect(mail.subject).toContain('Liên Chi đoàn Khoa Công nghệ Thông tin');
    expect(mail.subject).toContain('khóa');
    expect(mail.text).toContain('trễ 89 ngày');
    expect(mail.text).toContain('https://ptithcm.com/admin?tab=reports');
    expect(mail.html).toContain('&lt;b&gt;');
    expect(mail.html).not.toContain('<b>Khóa');
    expect(mail.text).not.toContain('@student.ptithcm.edu.vn');
  });
});
