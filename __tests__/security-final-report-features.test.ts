/**
 * Security tests for: Drive archive, final-report workflow, media queue, system mailer,
 * template link, event-detail privacy and overdue-lock data scoping.
 */

jest.mock('@/lib/supabase/auth-helper', () => ({
  getAuthContext: jest.fn(),
  canManageEvent: jest.fn(),
}));
jest.mock('@/lib/supabase/server', () => ({
  createAdminClient: jest.fn(),
  createClient: jest.fn(),
}));
jest.mock('@/lib/constants/event-meta-store', () => {
  const actual = jest.requireActual('@/lib/constants/event-meta-store');
  return {
    ...actual,
    getEventMeta: jest.fn(async () => ({})),
    saveEventMeta: jest.fn(async () => ({})),
    saveProposalMeta: jest.fn(async () => ({})),
    getCachedEventResponse: jest.fn(() => null),
    setCachedEventResponse: jest.fn(),
    invalidateEventCache: jest.fn(),
  };
});
jest.mock('@/lib/constants/proposals-store', () => ({
  getStoredProposals: jest.fn(() => []),
  saveProposalToStore: jest.fn(),
  addStoredProposalLog: jest.fn(),
}));

import { getAuthContext, canManageEvent } from '@/lib/supabase/auth-helper';
import { createAdminClient } from '@/lib/supabase/server';
import { getEventMeta, getCachedEventResponse } from '@/lib/constants/event-meta-store';
import { GET as getEventDetail } from '@/app/api/events/[id]/route';
import { POST as submitReport, PATCH as reviewReport } from '@/app/api/events/[id]/final-report/route';
import { GET as getTemplate, PUT as putTemplate } from '@/app/api/settings/final-report-template/route';
import { GET as cronGet } from '@/app/api/cron/reconcile/route';
import { GET as getFinalReports } from '@/app/api/events/final-reports/route';
import { GET as getDriveBackfill } from '@/app/api/admin/drive-backfill/route';
import { GET as getPendingCounts } from '@/app/api/admin/pending-counts/route';
import { POST as createProposal } from '@/app/api/proposals/route';
import { redactEventReportFields, EVENT_REPORT_PRIVATE_FIELDS } from '@/lib/utils/official-attendance';
import { listEventsWithFinalReportStatus, resolveExactUnitName } from '@/lib/utils/final-report-lock';
import { buildFinalReportDocumentHtml } from '@/lib/google-drive/report-doc-builder';
import { buildFinalReportDocxBuffer } from '@/lib/google-drive/report-docx-builder';
import { buildRawMimeMessage, sendSystemEmail } from '@/lib/utils/system-mailer';

/** Chainable + thenable fake Supabase client. Ignores filters; returns the table's rows. */
function fakeSupabase(tables: Record<string, any[]>, upserts: any[] = []) {
  const chain = (table: string): any => {
    const rows = tables[table] || [];
    const api: any = {};
    for (const m of ['select', 'eq', 'neq', 'ilike', 'in', 'order', 'limit', 'like', 'not', 'update', 'delete', 'insert', 'range']) {
      api[m] = () => api;
    }
    api.upsert = (v: any) => {
      upserts.push(v);
      return Promise.resolve({ data: null, error: null });
    };
    api.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    api.single = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    api.then = (res: any, rej: any) => Promise.resolve({ data: rows, error: null }).then(res, rej);
    return api;
  };
  return { from: (t: string) => chain(t) };
}

const mockedAuth = getAuthContext as jest.Mock;
const mockedCanManage = canManageEvent as jest.Mock;
const mockedAdminClient = createAdminClient as jest.Mock;
const mockedMeta = getEventMeta as jest.Mock;
const mockedCache = getCachedEventResponse as jest.Mock;

const req = (url: string, method = 'GET', body?: any) =>
  new Request(`http://localhost${url}`, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

const privateEventRow = {
  event_id: 'ev-1',
  event_name: 'Họp BCH',
  event_date: '2026-09-23',
  created_by: 'lcdcntt@student.ptithcm.edu.vn',
  status: 'active',
  semester: 'HK1',
  final_report_url: 'https://drive.google.com/file/d/SECRETREPORT123456/view',
  final_report_submitted_by: 'bi.thu@student.ptithcm.edu.vn',
  final_report_note: 'ghi chú nội bộ',
  drive_folder_url: 'https://drive.google.com/drive/folders/SECRETFOLDER123456',
  media_folder_url: 'https://drive.google.com/drive/folders/SECRETMEDIA123456',
};

beforeEach(() => {
  jest.clearAllMocks();
  mockedCache.mockReturnValue(null);
  mockedMeta.mockResolvedValue({});
});

describe('Event detail privacy (endpoint is reachable without login)', () => {
  test('redactEventReportFields blanks every private field but keeps public status flags', () => {
    const input: Record<string, any> = { event_name: 'X', attendance_finalized: true, final_report_status: 'approved' };
    for (const k of EVENT_REPORT_PRIVATE_FIELDS) input[k] = 'secret';
    const out = redactEventReportFields(input);
    for (const k of EVENT_REPORT_PRIVATE_FIELDS) expect(out[k]).toBeNull();
    expect(out.event_name).toBe('X');
    expect(out.final_report_status).toBe('approved');
    expect(out.attendance_finalized).toBe(true);
  });

  test('anonymous visitor never receives report / archive / submitter data', async () => {
    mockedAuth.mockResolvedValue(null);
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [privateEventRow] }));
    const res = await getEventDetail(req('/api/events/ev-1'), params('ev-1'));
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain('SECRETREPORT');
    expect(text).not.toContain('SECRETFOLDER');
    expect(text).not.toContain('SECRETMEDIA');
    expect(text).not.toContain('bi.thu@student');
    expect(text).not.toContain('ghi chú nội bộ');
  });

  test('logged-in student who cannot manage the event is also redacted', async () => {
    mockedAuth.mockResolvedValue({ email: 'sv@student.ptithcm.edu.vn', tier: 'student' });
    mockedCanManage.mockResolvedValue(false);
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [privateEventRow] }));
    const res = await getEventDetail(req('/api/events/ev-1'), params('ev-1'));
    expect(JSON.stringify(await res.json())).not.toContain('SECRETREPORT');
  });

  test('event manager still sees the report data (admin pages keep working)', async () => {
    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin' });
    mockedCanManage.mockResolvedValue(true);
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [privateEventRow] }));
    const res = await getEventDetail(req('/api/events/ev-1'), params('ev-1'));
    expect(JSON.stringify(await res.json())).toContain('SECRETREPORT');
  });

  test('cache HIT path is redacted for anonymous users too', async () => {
    mockedCache.mockReturnValue({ ...privateEventRow, event_name: 'Cached' });
    mockedAuth.mockResolvedValue(null);
    mockedAdminClient.mockResolvedValue(fakeSupabase({}));
    const res = await getEventDetail(req('/api/events/ev-1'), params('ev-1'));
    expect(res.headers.get('X-Cache')).toBe('HIT');
    expect(JSON.stringify(await res.json())).not.toContain('SECRETREPORT');
  });
});

describe('Cross-unit data isolation in the final-report list', () => {
  const tables = {
    events: [
      { event_id: 'e1', event_name: 'Sự kiện LCĐ CNTT', event_date: '2026-09-01', created_by: 'lcdcntt@student.ptithcm.edu.vn', status: 'active', semester: 'HK1' },
      { event_id: 'e2', event_name: 'Sự kiện CLB Vovinam', event_date: '2026-09-02', created_by: 'clb.vovinam@student.ptithcm.edu.vn', status: 'active', semester: 'HK1' },
    ],
    event_proposals: [
      { created_event_id: 'e1', organization_unit: 'LCĐ Khoa Công nghệ Thông tin', end_date: null },
      { created_event_id: 'e2', organization_unit: 'CLB VOVINAM', end_date: null },
    ],
    event_roles: [],
    system_settings: [],
    officer_roles: [],
    super_admins: [],
  };

  test('exact unit resolution only matches official accounts (no fuzzy / default fallback)', () => {
    expect(resolveExactUnitName('lcdcntt@student.ptithcm.edu.vn')).toBe('LCĐ Khoa Công nghệ Thông tin');
    expect(resolveExactUnitName('n22dccn999@student.ptithcm.edu.vn')).toBe('');
    expect(resolveExactUnitName('')).toBe('');
    expect(resolveExactUnitName(null)).toBe('');
  });

  test('an ordinary student cannot read any unit’s reports, even if a caller passes a unit name', async () => {
    const items = await listEventsWithFinalReportStatus(fakeSupabase(tables), {
      onlyForEmail: 'n22dccn999@student.ptithcm.edu.vn',
      // legacy/forged option must be ignored
      ...({ onlyForUnit: 'LCĐ Khoa Công nghệ Thông tin' } as any),
    });
    expect(items).toEqual([]);
  });

  test('a unit account only sees its own events, never another unit’s', async () => {
    const items = await listEventsWithFinalReportStatus(fakeSupabase(tables), {
      onlyForEmail: 'lcdcntt@student.ptithcm.edu.vn',
    });
    const ids = items.map((i) => i.event_id);
    expect(ids).toContain('e1');
    expect(ids).not.toContain('e2');
  });
});

describe('5-day overdue Final Report lock on POST /api/proposals', () => {
  const futureDate = '2099-05-10';
  const baseBody = {
    title: 'Kế hoạch mới',
    organization_unit: 'LCĐ Khoa Công nghệ Thông tin',
    start_date: futureDate,
    start_time: '08:00',
    end_date: futureDate,
    end_time: '10:00',
    participant_count: 50,
    room_name: 'Không mượn',
  };
  const overdueTables = {
    events: [
      {
        event_id: 'ev-overdue-1',
        event_name: 'Chương trình quá hạn',
        event_date: '2026-01-01',
        created_by: 'lcdcntt@student.ptithcm.edu.vn',
        status: 'active',
        semester: 'HK1',
      },
    ],
    event_proposals: [
      { created_event_id: 'ev-overdue-1', organization_unit: 'LCĐ Khoa Công nghệ Thông tin', end_date: '2026-01-01' },
    ],
    event_roles: [],
    system_settings: [],
    officer_roles: [],
    super_admins: [],
  };

  test('blocks a non-privileged unit with an overdue event (403 OVERDUE_FINAL_REPORT_LOCK)', async () => {
    mockedAuth.mockResolvedValue({
      email: 'lcdcntt@student.ptithcm.edu.vn',
      tier: 'event_admin',
      isEventAdmin: true,
    });
    mockedAdminClient.mockResolvedValue(fakeSupabase(overdueTables));
    const res = await createProposal(req('/api/proposals', 'POST', baseBody));
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.code).toBe('OVERDUE_FINAL_REPORT_LOCK');
    expect(json.overdueEvents).toHaveLength(1);
    expect(json.overdueEvents[0].event_id).toBe('ev-overdue-1');
  });

  test('allows youth_union and super_admin even when overdue events exist', async () => {
    for (const authUser of [
      { email: 'doanthanhnien@ptithcm.edu.vn', tier: 'youth_union', isEventAdmin: true },
      { email: 'admin@ptithcm.edu.vn', tier: 'super_admin', isSuperAdmin: true },
    ]) {
      mockedAuth.mockResolvedValue(authUser);
      mockedAdminClient.mockResolvedValue(fakeSupabase(overdueTables));
      const res = await createProposal(req('/api/proposals', 'POST', {
        ...baseBody,
        title: `Kế hoạch ${authUser.tier}`,
      }));
      expect(res.status).not.toBe(403);
      const json = await res.json();
      expect(json.code).not.toBe('OVERDUE_FINAL_REPORT_LOCK');
    }
  });
});

describe('Final-report workflow authorization', () => {
  const event = { ...privateEventRow, created_by: 'lcdcntt@student.ptithcm.edu.vn' };

  test('a different unit cannot submit a report for someone else’s event (403, nothing saved)', async () => {
    mockedAuth.mockResolvedValue({ email: 'clb.vovinam@student.ptithcm.edu.vn', tier: 'event_admin', isEventAdmin: true });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [event], event_roles: [] }));
    const res = await submitReport(
      req('/api/events/ev-1/final-report', 'POST', { final_report_url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view' }),
      params('ev-1')
    );
    expect(res.status).toBe(403);
  });

  test('form mode is protected by the same ownership check', async () => {
    mockedAuth.mockResolvedValue({ email: 'sv@student.ptithcm.edu.vn', tier: 'student' });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [event], event_roles: [] }));
    const res = await submitReport(
      req('/api/events/ev-1/final-report', 'POST', {
        mode: 'form',
        report_form: { summaryAndResults: 'x', strengthsAndLessons: 'y', reporterName: 'z' },
      }),
      params('ev-1')
    );
    expect(res.status).toBe(403);
  });

  test.each(['approve', 'reject', 'sync_media_now'])('unit accounts cannot call PATCH %s (403)', async (action) => {
    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin', isEventAdmin: true });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [event] }));
    const res = await reviewReport(req('/api/events/ev-1/final-report', 'PATCH', { action, note: 'x' }), params('ev-1'));
    expect(res.status).toBe(403);
  });

  test('unknown PATCH actions are rejected for admins (400) and never change state', async () => {
    mockedAuth.mockResolvedValue({ email: 'doanthanhnien@ptithcm.edu.vn', tier: 'youth_union' });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [event] }));
    const res = await reviewReport(req('/api/events/ev-1/final-report', 'PATCH', { action: 'drop_table' }), params('ev-1'));
    expect(res.status).toBe(400);
  });

  test('form submission with a non-Drive / javascript media link is rejected before any Drive call', async () => {
    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin', isEventAdmin: true });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [event] }));
    mockedMeta.mockResolvedValue({ requires_final_report: true, final_report_status: 'pending', attendance_finalized: false });
    for (const bad of ['javascript:alert(1)', 'https://evil.example.com/x', 'file:///etc/passwd', 'http://drive.google.com/file/d/1AbCdEfGhIjKlMn/view']) {
      const res = await submitReport(
        req('/api/events/ev-1/final-report', 'POST', {
          mode: 'form',
          media_folder_url: bad,
          report_form: { summaryAndResults: 'a', strengthsAndLessons: 'b', reporterName: 'c' },
        }),
        params('ev-1')
      );
      expect(res.status).toBe(400);
    }
  });
});

describe('Report template link', () => {
  test('anonymous cannot read or write', async () => {
    mockedAuth.mockResolvedValue(null);
    expect((await getTemplate()).status).toBe(401);
    expect((await putTemplate(req('/api/settings/final-report-template', 'PUT', { url: 'https://x.vn' }))).status).toBe(401);
  });

  test('only Youth Union / Super Admin can change it; units get 403', async () => {
    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin' });
    const res = await putTemplate(req('/api/settings/final-report-template', 'PUT', { url: 'https://docs.google.com/document/d/1Abc' }));
    expect(res.status).toBe(403);
  });

  test('admin cannot store dangerous schemes (javascript:, data:, http:)', async () => {
    mockedAuth.mockResolvedValue({ email: 'doanthanhnien@ptithcm.edu.vn', tier: 'youth_union' });
    const upserts: any[] = [];
    mockedAdminClient.mockResolvedValue(fakeSupabase({}, upserts));
    for (const bad of ['javascript:alert(1)', 'data:text/html,<script>1</script>', 'http://plain.example.com', 'ftp://x.vn']) {
      const res = await putTemplate(req('/api/settings/final-report-template', 'PUT', { url: bad }));
      expect(res.status).toBe(400);
    }
    expect(upserts).toHaveLength(0);
    const ok = await putTemplate(req('/api/settings/final-report-template', 'PUT', { url: 'https://docs.google.com/document/d/1Abc' }));
    expect(ok.status).toBe(200);
    expect(upserts).toHaveLength(1);
  });
});

describe('Cron endpoint (drives mail + archive jobs)', () => {
  const original = process.env.CRON_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
  });

  test('fails closed when the secret is not configured', async () => {
    delete process.env.CRON_SECRET;
    const res = await cronGet(req('/api/cron/reconcile'));
    expect(res.status).toBe(500);
  });

  test('rejects missing and wrong bearer tokens', async () => {
    process.env.CRON_SECRET = 'a-very-long-and-random-cron-secret-1234567890';
    expect((await cronGet(req('/api/cron/reconcile'))).status).toBe(401);
    const wrong = new Request('http://localhost/api/cron/reconcile', { headers: { authorization: 'Bearer nope' } });
    expect((await cronGet(wrong)).status).toBe(401);
  });
});

describe('Document & e-mail injection', () => {
  const base = {
    eventName: 'Họp',
    organizationUnit: 'CLB An toàn Thông tin',
    semester: 'HK1',
    eventDateRange: '1/1/2026',
    location: 'A',
    stats: { participants: 1, volunteers: 1, organizers: 1, total: 3 },
    summaryAndResults: 'ok',
    strengthsAndLessons: 'ok',
    reporterName: 'A',
    reporterRole: 'B',
  };

  test('user text is escaped everywhere (no raw tags / attribute breakout)', () => {
    const payload = '"><img src=x onerror=alert(1)><script>alert(2)</script>';
    const html = buildFinalReportDocumentHtml({
      ...base,
      eventName: payload,
      summaryAndResults: payload,
      strengthsAndLessons: payload,
      budgetSummary: payload,
      recommendations: payload,
      reporterName: payload,
      reporterRole: payload,
      location: payload,
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toMatch(/onerror=alert\(1\)>(?!&)/);
  });

  test('javascript:/data: links are never rendered as hrefs; https links are', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html;base64,AAAA', 'JaVaScRiPt:alert(1)', ' javascript:alert(1)']) {
      expect(buildFinalReportDocumentHtml({ ...base, mediaFolderUrl: bad })).not.toMatch(/href=/i);
    }
    expect(
      buildFinalReportDocumentHtml({ ...base, mediaFolderUrl: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn' })
    ).toContain('href="https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn"');
  });

  test('CRLF in subject cannot inject extra mail headers (e.g. Bcc)', () => {
    const raw = buildRawMimeMessage({
      fromName: 'Đoàn',
      fromEmail: 'doanthanhnien@ptithcm.edu.vn',
      to: ['a@x.vn'],
      subject: 'Hello\r\nBcc: attacker@evil.example',
      text: 'body',
    });
    const headerBlock = raw.split('\r\n\r\n')[0];
    expect(headerBlock.split('\r\n').some((l) => /^bcc:/i.test(l))).toBe(false);
  });

  test('recipients containing CRLF / extra addresses are dropped, so nothing is sent', async () => {
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'cid';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'cs';
    process.env.GOOGLE_MAIL_REFRESH_TOKEN = 'rt';
    const fetchSpy = jest.fn();
    const original = global.fetch;
    global.fetch = fetchSpy as any;
    const res = await sendSystemEmail({
      to: ['victim@x.vn\r\nBcc: attacker@evil.example', 'a@x.vn, b@y.vn', 'c@x.vn;d@y.vn'],
      subject: 's',
      text: 't',
    });
    global.fetch = original;
    delete process.env.GOOGLE_MAIL_REFRESH_TOKEN;
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('Drive root folder link & DOCX export security', () => {
  const origRoot = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
  beforeEach(() => {
    process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = 'SECRETROOTFOLDER12345';
    (globalThis as any).__hddAdminPendingCounts = undefined;
  });
  afterEach(() => {
    if (origRoot === undefined) delete process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
    else process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = origRoot;
  });

  test('root Drive folder URL is never exposed to units or anonymous users', async () => {
    mockedAuth.mockResolvedValue(null);
    expect((await getDriveBackfill()).status).toBe(401);
    expect((await getFinalReports(req('/api/events/final-reports'))).status).toBe(401);

    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin', isEventAdmin: true });
    mockedAdminClient.mockResolvedValue(fakeSupabase({ events: [], event_proposals: [], event_roles: [] }));
    expect((await getDriveBackfill()).status).toBe(403);
    const unitRes = await getFinalReports(req('/api/events/final-reports'));
    const unitJson = await unitRes.json();
    expect(unitJson.data.driveRootFolderUrl).toBeNull();
    expect(JSON.stringify(unitJson)).not.toContain('SECRETROOTFOLDER12345');

    mockedAuth.mockResolvedValue({ email: 'doanthanhnien@ptithcm.edu.vn', tier: 'youth_union' });
    const adminRes = await getFinalReports(req('/api/events/final-reports'));
    const adminJson = await adminRes.json();
    expect(adminJson.data.driveRootFolderUrl).toBe('https://drive.google.com/drive/folders/SECRETROOTFOLDER12345');
  });

  test('pending-counts masks school-wide pending_final_reports for ordinary event_admin', async () => {
    const sb = {
      from: () => {
        const api: any = {
          select: () => api,
          eq: () => Promise.resolve({ count: 7, error: null }),
        };
        return api;
      },
    };
    mockedAdminClient.mockResolvedValue(sb);
    mockedAuth.mockResolvedValue({ email: 'lcdcntt@student.ptithcm.edu.vn', tier: 'event_admin', isEventAdmin: true });
    const unitJson = await (await getPendingCounts()).json();
    expect(unitJson.data.pending_final_reports).toBe(0);

    mockedAuth.mockResolvedValue({ email: 'doanthanhnien@ptithcm.edu.vn', tier: 'youth_union' });
    const adminJson = await (await getPendingCounts()).json();
    expect(adminJson.data.pending_final_reports).toBe(7);
  });

  test('DOCX builder only creates valid OOXML for https links and rejects javascript:/data:', async () => {
    const base = {
      eventName: 'Họp <script>alert(1)</script>',
      organizationUnit: 'CLB Bóng Đá',
      semester: 'HK1',
      eventDateRange: '1/1/2026',
      location: 'Sân trường',
      stats: { participants: 1, volunteers: 0, organizers: 1, total: 2 },
      summaryAndResults: 'ok',
      strengths: 'tốt',
      weaknesses: '',
      lessons: 'rút kinh nghiệm',
      reporterName: 'A',
      reporterRole: 'B',
    };
    const badBuf = await buildFinalReportDocxBuffer({ ...base, mediaFolderUrl: 'javascript:alert(1)' });
    expect(badBuf.subarray(0, 2).toString()).toBe('PK');
    expect(badBuf.toString('latin1')).not.toContain('javascript:alert');

    const goodBuf = await buildFinalReportDocxBuffer({
      ...base,
      mediaFolderUrl: 'https://drive.google.com/drive/folders/1AbCdEfGhIjKlMn',
    });
    expect(goodBuf.subarray(0, 2).toString()).toBe('PK');
    expect(goodBuf.length).toBeGreaterThan(badBuf.length);
  });
});
