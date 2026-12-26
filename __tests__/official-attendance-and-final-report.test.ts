import {
  shouldRequireFinalReport,
  buildInitialAttendancePolicy,
  resolveEventAttendancePolicy,
  isEventAttendanceOfficial,
} from '@/lib/utils/official-attendance';
import { resolveCatchupFinalReportState } from '@/lib/utils/final-report-lock';
import { buildFinalReportDocumentHtml } from '@/lib/google-drive/report-doc-builder';
import { POST as submitFinalReport, PATCH as reviewFinalReport } from '@/app/api/events/[id]/final-report/route';
import { GET as getBackfill, POST as postBackfill } from '@/app/api/admin/drive-backfill/route';
import { POST as verifyDrive } from '@/app/api/drive/verify/route';

jest.mock('@/lib/supabase/auth-helper', () => ({
  getAuthContext: jest.fn(),
}));

jest.mock('@/lib/supabase/server', () => ({
  createAdminClient: jest.fn(),
  createClient: jest.fn(),
}));

jest.mock('@/lib/constants/event-meta-store', () => ({
  getEventMeta: jest.fn(),
  saveEventMeta: jest.fn(),
  invalidateEventCache: jest.fn(),
  getEventMetaBatch: jest.fn(async () => ({})),
  getProposalMeta: jest.fn(async () => ({})),
  saveProposalMeta: jest.fn(async () => ({})),
}));

import { getAuthContext } from '@/lib/supabase/auth-helper';
import { createAdminClient } from '@/lib/supabase/server';
import { getEventMeta, saveEventMeta } from '@/lib/constants/event-meta-store';

describe('Official Attendance Gate Policy (ĐTN Exemption & Final Report Requirement)', () => {
  test('ĐTN / Đoàn Trường / VPĐ / Sự kiện Hỗ trợ are EXEMPT from final report -> official immediately', () => {
    expect(
      shouldRequireFinalReport({
        proposalUnit: 'Đoàn TNCS Học Viện Cơ Sở TP.HCM',
        creatorEmail: 'doanthanhnien@ptithcm.edu.vn',
      })
    ).toBe(false);

    expect(
      shouldRequireFinalReport({
        proposalUnit: 'Văn phòng Đoàn Học Viện',
        creatorEmail: 'vpdoan@ptithcm.edu.vn',
      })
    ).toBe(false);

    expect(
      shouldRequireFinalReport({
        proposalUnit: 'Liên Chi Đoàn Công nghệ Thông tin',
        creatorEmail: 'lcdcntt@ptithcm.edu.vn',
        isSupportEvent: true,
      })
    ).toBe(false);

    const policy = buildInitialAttendancePolicy({
      proposalUnit: 'Đoàn TNCS Học Viện Cơ Sở TP.HCM',
      creatorEmail: 'doanthanhnien@ptithcm.edu.vn',
    });
    expect(policy.requires_final_report).toBe(false);
    expect(policy.final_report_status).toBe('not_required');
    expect(policy.attendance_finalized).toBe(true);
  });

  test('LCĐ, CLB/Đội/Nhóm, and Khoa events REQUIRE final report -> attendance NOT official until confirmed', () => {
    const unitCases = [
      { proposalUnit: 'Liên Chi Đoàn Công nghệ Thông tin', creatorEmail: 'lcdcntt@ptithcm.edu.vn' },
      { proposalUnit: 'CLB An toàn Thông tin', creatorEmail: 'clbatt@ptithcm.edu.vn' },
      { proposalUnit: 'Đội Công tác Xã hội', creatorEmail: 'doictxh@ptithcm.edu.vn' },
      { proposalUnit: 'Khoa Kỹ thuật Điện tử', creatorEmail: 'khoaktdt@ptithcm.edu.vn' },
    ];

    for (const c of unitCases) {
      expect(shouldRequireFinalReport(c)).toBe(true);
      const policy = buildInitialAttendancePolicy(c);
      expect(policy.requires_final_report).toBe(true);
      expect(policy.final_report_status).toBe('pending');
      expect(policy.attendance_finalized).toBe(false);
    }
  });

  test('Grandfathers legacy events (no attendance_finalized set in SQL or meta) as official', () => {
    const legacyEvent = { event_id: 'old-ev-1', event_name: 'Sự kiện cũ' };
    expect(isEventAttendanceOfficial(legacyEvent, {})).toBe(true);
    const resolved = resolveEventAttendancePolicy(legacyEvent, {});
    expect(resolved.attendance_finalized).toBe(true);
    expect(resolved.final_report_status).toBe('not_required');
  });

  test('Unit event stays unfinalized while pending/submitted/rejected, and becomes official only when approved', () => {
    const ev = { event_id: 'new-ev-1' };
    expect(
      isEventAttendanceOfficial(ev, {
        requires_final_report: true,
        final_report_status: 'pending',
        attendance_finalized: false,
      })
    ).toBe(false);

    expect(
      isEventAttendanceOfficial(ev, {
        requires_final_report: true,
        final_report_status: 'submitted',
        attendance_finalized: false,
      })
    ).toBe(false);

    expect(
      isEventAttendanceOfficial(ev, {
        requires_final_report: true,
        final_report_status: 'rejected',
        attendance_finalized: false,
      })
    ).toBe(false);

    expect(
      isEventAttendanceOfficial(ev, {
        requires_final_report: true,
        final_report_status: 'approved',
        attendance_finalized: true,
      })
    ).toBe(true);
  });

  test('5-day overdue Final Report lock: flags >5 days unsubmitted unit events, allows submitted/ĐTN, enables catch-up on past unit events', () => {
    // Legacy past unit event (ended 10 days ago, grandfathered attendance_finalized=true, not_required)
    // -> must now require catch-up report AND be overdue (> 5 days), while keeping attendance_finalized=true!
    const pastUnit = resolveCatchupFinalReportState({
      event: {
        event_id: 'old-lcd-1',
        event_date: '2026-12-10',
        created_by: 'lcdcntt@ptithcm.edu.vn',
        final_report_status: 'not_required',
        attendance_finalized: true,
      },
      todayVn: '2026-12-26',
    });
    expect(pastUnit.requires_final_report).toBe(true);
    expect(pastUnit.final_report_status).toBe('pending');
    expect(pastUnit.is_overdue).toBe(true);
    expect(pastUnit.attendance_finalized).toBe(true);

    // Within 5-day grace window (ended 3 days ago) -> NOT overdue yet
    const recentUnit = resolveCatchupFinalReportState({
      event: {
        event_id: 'recent-lcd-1',
        event_date: '2026-12-23',
        created_by: 'lcdcntt@ptithcm.edu.vn',
        final_report_status: 'pending',
        attendance_finalized: false,
      },
      todayVn: '2026-12-26',
    });
    expect(recentUnit.is_overdue).toBe(false);

    // Already submitted (awaiting BCH review) -> NOT overdue / NOT locked
    const submittedUnit = resolveCatchupFinalReportState({
      event: {
        event_id: 'sub-lcd-1',
        event_date: '2026-12-10',
        created_by: 'lcdcntt@ptithcm.edu.vn',
        final_report_status: 'submitted',
        final_report_url: 'https://drive.google.com/file/d/1Valid123456789/view',
        attendance_finalized: false,
      },
      todayVn: '2026-12-26',
    });
    expect(submittedUnit.is_overdue).toBe(false);

    // ĐTN event -> always exempt
    const dtnEvent = resolveCatchupFinalReportState({
      event: {
        event_id: 'dtn-1',
        event_date: '2026-12-01',
        created_by: 'doanthanhnien@ptithcm.edu.vn',
      },
      todayVn: '2026-12-26',
    });
    expect(dtnEvent.requires_final_report).toBe(false);
    expect(dtnEvent.is_overdue).toBe(false);
  });
});

describe('Final Report document template', () => {
  const baseForm = {
    eventName: 'Họp BCH Khóa 2026',
    semester: 'HK1 2026-2027',
    eventDateRange: '23/09/2026',
    location: 'Hội trường 2A08',
    stats: { participants: 10, volunteers: 3, organizers: 2, total: 15 },
    summaryAndResults: 'Chương trình diễn ra thành công.',
    strengthsAndLessons: 'Ưu điểm: tổ chức tốt.',
    reporterName: 'Nguyễn Văn A',
    reporterRole: 'Bí thư',
  };

  test('shows a formal unit name instead of the account email', () => {
    const html = buildFinalReportDocumentHtml({
      ...baseForm,
      organizationUnit: 'lcdcntt@student.ptithcm.edu.vn',
    });
    expect(html).not.toContain('@student.ptithcm.edu.vn');
    expect(html).toContain('LIÊN CHI ĐOÀN KHOA CÔNG NGHỆ THÔNG TIN');
    expect(html).toContain('Liên Chi đoàn Khoa Công nghệ Thông tin');
  });

  test('expands CLB abbreviation and escapes HTML in user-typed content', () => {
    const html = buildFinalReportDocumentHtml({
      ...baseForm,
      organizationUnit: 'CLB An toàn Thông tin',
      summaryAndResults: '<script>alert(1)</script>',
    });
    expect(html).toContain('CÂU LẠC BỘ AN TOÀN THÔNG TIN');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});

describe('Security & RBAC Tests for Final Report, Drive Verify, and Drive Backfill APIs', () => {
  const mockSupabase = {
    from: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      eq: jest.fn().mockReturnThis(),
      ilike: jest.fn().mockReturnThis(),
      neq: jest.fn().mockReturnThis(),
      order: jest.fn().mockReturnThis(),
      maybeSingle: jest.fn(async () => ({
        data: {
          event_id: 'ev-100',
          event_name: 'Hội thảo LCĐ CNTT',
          created_by: 'lcdcntt@ptithcm.edu.vn',
          semester: 'HK1 2026-2027',
        },
        error: null,
      })),
    })),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    (createAdminClient as jest.Mock).mockResolvedValue(mockSupabase);
    // Disable real Drive API calls in unit test so URL validation is tested offline
    delete process.env.GOOGLE_DRIVE_CLIENT_ID;
    delete process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON;
  });

  test('unauthenticated requests are rejected with 401 across all new endpoints', async () => {
    (getAuthContext as jest.Mock).mockResolvedValue(null);

    const r1 = await verifyDrive(
      new Request('http://localhost/api/drive/verify', {
        method: 'POST',
        body: JSON.stringify({ url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMn/view' }),
      })
    );
    expect(r1.status).toBe(401);

    const r2 = await getBackfill();
    expect(r2.status).toBe(401);

    const r3 = await postBackfill(
      new Request('http://localhost/api/admin/drive-backfill', { method: 'POST', body: '{}' })
    );
    expect(r3.status).toBe(401);

    const r4 = await submitFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', { method: 'POST', body: '{}' }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(r4.status).toBe(401);

    const r5 = await reviewFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', { method: 'PATCH', body: '{}' }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(r5.status).toBe(401);
  });

  test('LCĐ/unit admin CANNOT self-approve their own final report (403 Forbidden) and CANNOT run drive-backfill (403)', async () => {
    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'lcdcntt@ptithcm.edu.vn',
      tier: 'event_admin',
      isSuperAdmin: false,
      isEventAdmin: true,
    });

    const patchRes = await reviewFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'approve' }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(patchRes.status).toBe(403);

    const backfillRes = await postBackfill(
      new Request('http://localhost/api/admin/drive-backfill', {
        method: 'POST',
        body: JSON.stringify({ limit: 5 }),
      })
    );
    expect(backfillRes.status).toBe(403);
  });

  test('Unit submitting non-Google-Drive link (Canva/Notion) for final report is blocked with 400', async () => {
    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'lcdcntt@ptithcm.edu.vn',
      tier: 'event_admin',
      isSuperAdmin: false,
      isEventAdmin: true,
    });
    (getEventMeta as jest.Mock).mockResolvedValue({
      requires_final_report: true,
      final_report_status: 'pending',
      attendance_finalized: false,
    });

    const res = await submitFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'POST',
        body: JSON.stringify({
          final_report_url: 'https://www.canva.com/design/DAF123/view',
          media_folder_url: 'https://drive.google.com/drive/folders/1MediaFolder123456',
        }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(saveEventMeta).not.toHaveBeenCalled();
  });

  test('Unit submitting final report without media_folder_url is blocked with 400', async () => {
    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'lcdcntt@ptithcm.edu.vn',
      tier: 'event_admin',
      isSuperAdmin: false,
      isEventAdmin: true,
    });
    (getEventMeta as jest.Mock).mockResolvedValue({
      requires_final_report: true,
      final_report_status: 'pending',
      attendance_finalized: false,
    });

    const res = await submitFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'POST',
        body: JSON.stringify({
          final_report_url: 'https://drive.google.com/file/d/1FinalReportFile123456/view',
        }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(res.status).toBe(400);
    const json = await res.json();
    expect(json.success).toBe(false);
    expect(json.error).toContain('Ảnh/Video minh chứng');
    expect(saveEventMeta).not.toHaveBeenCalled();
  });

  test('Full workflow: Unit submits valid Drive link -> stays unfinalized -> ĐTN approves -> finalized!', async () => {
    // 1. Unit submits valid Google Drive link + required media folder link
    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'lcdcntt@ptithcm.edu.vn',
      tier: 'event_admin',
      isSuperAdmin: false,
      isEventAdmin: true,
    });
    (getEventMeta as jest.Mock).mockResolvedValue({
      requires_final_report: true,
      final_report_status: 'pending',
      attendance_finalized: false,
    });

    const submitRes = await submitFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'POST',
        body: JSON.stringify({
          final_report_url: 'https://drive.google.com/file/d/1FinalReportFile123456/view',
          media_folder_url: 'https://drive.google.com/drive/folders/1MediaFolder123456',
        }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(submitRes.status).toBe(200);
    const submitJson = await submitRes.json();
    expect(submitJson.success).toBe(true);
    expect(submitJson.data.final_report_status).toBe('submitted');
    expect(submitJson.data.attendance_finalized).toBe(false); // Still NOT finalized until ĐTN confirms!

    // 2. ĐTN tries to reject without note -> 400
    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'doanthanhnien@ptithcm.edu.vn',
      tier: 'youth_union',
      isSuperAdmin: false,
      isEventAdmin: true,
    });
    (getEventMeta as jest.Mock).mockResolvedValue({
      requires_final_report: true,
      final_report_status: 'submitted',
      final_report_url: 'https://drive.google.com/file/d/1FinalReportFile123456/view',
      attendance_finalized: false,
    });

    const badReject = await reviewFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'reject', note: '' }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(badReject.status).toBe(400);

    // 3. ĐTN confirms (approve) -> attendance_finalized becomes true!
    const approveRes = await reviewFinalReport(
      new Request('http://localhost/api/events/ev-100/final-report', {
        method: 'PATCH',
        body: JSON.stringify({ action: 'approve', note: 'Báo cáo đầy đủ' }),
      }),
      { params: Promise.resolve({ id: 'ev-100' }) }
    );
    expect(approveRes.status).toBe(200);
    const approveJson = await approveRes.json();
    expect(approveJson.success).toBe(true);
    expect(approveJson.data.final_report_status).toBe('approved');
    expect(approveJson.data.attendance_finalized).toBe(true);
  });
});
