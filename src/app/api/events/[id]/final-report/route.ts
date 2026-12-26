import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { sanitizeInput } from '@/lib/security/sanitizer';
import { getEventMeta, saveEventMeta, invalidateEventCache } from '@/lib/constants/event-meta-store';
import {
  verifyDriveLinkForSubmission,
  archiveDriveUrlToProjectFolder,
  createFinalReportDocInProjectFolder,
} from '@/lib/google-drive/archive';
import { resolveUnitDisplayName } from '@/lib/google-drive/report-doc-builder';
import { buildFinalReportDocxBuffer } from '@/lib/google-drive/report-docx-builder';
import { processQueuedEventMediaArchives } from '@/lib/google-drive/media-queue';
import { OFFICIAL_UNITS } from '@/lib/constants/units';
import { fetchAllRows } from '@/lib/supabase/pagination';
import {
  resolveEventAttendancePolicy,
  shouldRequireFinalReport,
} from '@/lib/utils/official-attendance';
import { getStoredOfficerRoles, ROOT_SUPER_ADMIN } from '@/lib/constants/officers-store';
import { notifyUsersByEmail } from '@/lib/utils/web-push';

export const dynamic = 'force-dynamic';

async function canSubmitFinalReport(
  supabase: any,
  auth: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>,
  event: any
): Promise<boolean> {
  if (auth.isSuperAdmin || auth.tier === 'super_admin' || auth.tier === 'youth_union') {
    return true;
  }
  const emailLower = auth.email.toLowerCase();
  if (event?.created_by && String(event.created_by).toLowerCase() === emailLower) {
    return true;
  }
  const { data: roleRow } = await supabase
    .from('event_roles')
    .select('id')
    .eq('event_id', event.event_id)
    .ilike('email', auth.email)
    .eq('role_type', 'event_admin')
    .maybeSingle();
  return Boolean(roleRow);
}

function canReviewFinalReport(
  auth: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>
): boolean {
  return Boolean(auth.isSuperAdmin || auth.tier === 'super_admin' || auth.tier === 'youth_union');
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: eventId } = await params;
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const supabase = (await createAdminClient()) || (await createClient());
  const { data: event, error } = await supabase
    .from('events')
    .select('*')
    .eq('event_id', eventId)
    .maybeSingle();

  if (error || !event) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const allowed = await canSubmitFinalReport(supabase, auth, event);
  if (!allowed) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }

  const meta = await getEventMeta(supabase, eventId);
  const policy = resolveEventAttendancePolicy(event, meta);

  return NextResponse.json({
    success: true,
    data: {
      event_id: eventId,
      event_name: event.event_name,
      ...policy,
    },
  });
}

/**
 * POST /api/events/[id]/final-report
 * Unit submits (or resubmits) a Google Drive link for the post-event Final Report.
 * Strictly requires a valid accessible Google Drive link; clones it into Youth Union Drive.
 * Does NOT set attendance_finalized = true yet — Youth Union must confirm via PATCH.
 */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: eventId } = await params;
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const rateLimit = checkRateLimit(`final_report_submit_${auth.email}`, 10, 60_000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  const supabase = (await createAdminClient()) || (await createClient());
  const { data: event, error } = await supabase
    .from('events')
    .select('*')
    .eq('event_id', eventId)
    .maybeSingle();

  if (error || !event) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const allowed = await canSubmitFinalReport(supabase, auth, event);
  if (!allowed) {
    return NextResponse.json(
      { success: false, error: 'Bạn không có quyền nộp báo cáo tổng kết cho sự kiện này' },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const rawUrl = typeof body?.final_report_url === 'string' ? body.final_report_url.trim() : '';
  const rawMediaUrl =
    typeof body?.media_folder_url === 'string' ? body.media_folder_url.trim() : '';
  const mediaOnly = Boolean(body?.media_only);
  const note = typeof body?.note === 'string' ? sanitizeInput(body.note.slice(0, 1000)) : '';

  const meta = await getEventMeta(supabase, eventId);
  const currentPolicy = resolveEventAttendancePolicy(event, meta);

  // Required media folder validation (strictly Google Drive, queued for low-priority copy)
  let normalizedMediaUrl: string | null = currentPolicy.media_folder_url;
  let mediaUpdateFields: Record<string, any> = {};
  if (rawMediaUrl) {
    const mediaVerify = await verifyDriveLinkForSubmission(rawMediaUrl);
    if (!mediaVerify.ok || !mediaVerify.parsed) {
      return NextResponse.json(
        {
          success: false,
          error:
            mediaVerify.error ||
            'Link thư mục Ảnh/Video minh chứng phải là link Google Drive hợp lệ và đã mở quyền Xem.',
        },
        { status: 400 }
      );
    }
    normalizedMediaUrl = mediaVerify.parsed.normalizedUrl;
    const urlChanged = normalizedMediaUrl !== currentPolicy.media_folder_url;
    mediaUpdateFields = {
      media_folder_url: normalizedMediaUrl,
      media_archive_status:
        urlChanged || currentPolicy.media_archive_status !== 'synced'
          ? ('queued' as const)
          : currentPolicy.media_archive_status,
      media_archive_error: null,
    };
  } else if (!normalizedMediaUrl) {
    return NextResponse.json(
      {
        success: false,
        error: 'Vui lòng dán link thư mục Google Drive Ảnh/Video minh chứng (bắt buộc).',
      },
      { status: 400 }
    );
  }

  // If unit/admin is only attaching/updating the media folder (e.g. ĐTN event or post-approval)
  if (mediaOnly) {
    await saveEventMeta(supabase, eventId, mediaUpdateFields);
    invalidateEventCache(eventId);
    return NextResponse.json({
      success: true,
      data: {
        event_id: eventId,
        ...currentPolicy,
        ...mediaUpdateFields,
      },
      message: 'Đã gắn link thư mục Ảnh/Video minh chứng! Hệ thống sẽ tự động sao lưu ngầm về kho Drive Đoàn Trường.',
    });
  }

  // Mode 'form': generate a standardized Google Docs file directly into Youth Union Drive
  if (body?.mode === 'form' && body?.report_form && typeof body.report_form === 'object') {
    const rf = body.report_form;
    const summaryAndResults = String(rf.summaryAndResults || '').trim();
    const strengths = String(rf.strengths || '').trim();
    const weaknesses = String(rf.weaknesses || '').trim();
    const lessons = String(rf.lessons || '').trim();
    const strengthsAndLessons = String(rf.strengthsAndLessons || '').trim();
    const hasStructuredS3 = Boolean(strengths || weaknesses || lessons);
    const budgetSummary = String(rf.budgetSummary || '').trim();
    const recommendations = String(rf.recommendations || '').trim();
    const reporterName = sanitizeInput(String(rf.reporterName || '').slice(0, 120));
    const reporterRole = sanitizeInput(String(rf.reporterRole || '').slice(0, 120));

    if (!summaryAndResults) {
      return NextResponse.json(
        {
          success: false,
          error: 'Vui lòng nhập Mục II (Diễn biến & Kết quả đạt được).',
        },
        { status: 400 }
      );
    }
    if (hasStructuredS3 ? !strengths || !lessons : !strengthsAndLessons) {
      return NextResponse.json(
        {
          success: false,
          error: 'Vui lòng nhập đầy đủ Mục III (Ưu điểm và Bài học kinh nghiệm).',
        },
        { status: 400 }
      );
    }
    if (!reporterName) {
      return NextResponse.json(
        { success: false, error: 'Vui lòng nhập Họ tên người lập báo cáo.' },
        { status: 400 }
      );
    }

    // Pull live check-in stats from DB
    const { data: checkinRows } = await fetchAllRows<any>(() =>
      supabase.from('check_ins').select('mssv, participate_role').eq('event_id', eventId)
    );
    let participants = 0;
    let volunteers = 0;
    let organizers = 0;
    for (const c of checkinRows || []) {
      const r = String(c?.participate_role || 'participant');
      if (r === 'organizer') organizers += 1;
      else if (r === 'volunteer') volunteers += 1;
      else participants += 1;
    }

    const orgUnit = resolveUnitDisplayName(
      meta?.organization_unit ||
        OFFICIAL_UNITS.find((u) => u.email.toLowerCase() === String(event.created_by || '').toLowerCase())?.name ||
        event.created_by ||
        'Đơn vị tổ chức'
    );

    const startVn = event.event_date ? new Date(event.event_date).toLocaleDateString('vi-VN') : '';
    const endRaw = meta?.end_date || event.end_date || event.event_date;
    const endVn = endRaw ? new Date(endRaw).toLocaleDateString('vi-VN') : '';
    const dateRange = startVn && endVn && startVn !== endVn ? `${startVn} → ${endVn}` : startVn || 'Theo kế hoạch';

    const docxBuffer = await buildFinalReportDocxBuffer({
      eventName: event.event_name || 'Chương trình',
      organizationUnit: orgUnit,
      semester: event.semester || 'Năm học hiện tại',
      eventDateRange: dateRange,
      location: meta?.location || event.location || 'Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh',
      stats: {
        participants,
        volunteers,
        organizers,
        total: participants + volunteers + organizers,
      },
      summaryAndResults,
      strengthsAndLessons,
      strengths,
      weaknesses,
      lessons,
      budgetSummary,
      recommendations,
      reporterName,
      reporterRole: reporterRole || 'Người lập báo cáo',
      mediaFolderUrl: normalizedMediaUrl || undefined,
    });

    const docRes = await createFinalReportDocInProjectFolder({
      docxBuffer,
      semester: event.semester || 'Chưa xếp kỳ',
      unitName: orgUnit,
      projectTitle: event.event_name || eventId,
      projectDate: event.event_date || undefined,
      existingProjectFolderId: currentPolicy.drive_folder_id || null,
    });

    if (!docRes.ok || !docRes.docUrl) {
      return NextResponse.json(
        { success: false, error: docRes.error || 'Không thể tạo file Google Docs lúc này.' },
        { status: 500 }
      );
    }

    const nowIso = new Date().toISOString();
    const unitRequiresReport = shouldRequireFinalReport({
      metaUnit: meta?.organization_unit,
      creatorEmail: event.created_by,
      isSupportEvent: Boolean(meta?.is_support_event),
    });
    const nextStatus = unitRequiresReport ? 'submitted' : 'not_required';
    const nextFinalized = unitRequiresReport ? Boolean(currentPolicy.attendance_finalized) : true;

    const metaUpdate = {
      requires_final_report: unitRequiresReport,
      final_report_status: nextStatus as 'submitted' | 'not_required',
      final_report_url: docRes.docUrl,
      final_report_archived_url: docRes.docUrl,
      final_report_archived_file_id: docRes.docId || null,
      drive_folder_id: docRes.folderId || currentPolicy.drive_folder_id || null,
      drive_folder_url: docRes.folderUrl || currentPolicy.drive_folder_url || null,
      final_report_submitted_at: nowIso,
      final_report_submitted_by: auth.email,
      final_report_note: note || null,
      attendance_finalized: nextFinalized,
      attendance_finalized_at: nextFinalized ? currentPolicy.attendance_finalized_at || nowIso : null,
      ...mediaUpdateFields,
    };

    await saveEventMeta(supabase, eventId, metaUpdate);
    invalidateEventCache(eventId);

    const sqlUpdate = { ...metaUpdate } as Record<string, any>;
    delete sqlUpdate.media_folder_url;
    delete sqlUpdate.media_archive_status;
    delete sqlUpdate.media_archive_error;
    try {
      await supabase.from('events').update(sqlUpdate).eq('event_id', eventId);
    } catch {}

    if (unitRequiresReport) {
      void (async () => {
        try {
          const [roles, { data: supers }] = await Promise.all([
            getStoredOfficerRoles(supabase).catch(() => []),
            supabase.from('super_admins').select('email'),
          ]);
          const reviewerEmails = [
            ROOT_SUPER_ADMIN,
            ...(supers || []).map((s: any) => s.email),
            ...(roles || [])
              .filter((r: any) => {
                const t = r.role_tier || r.tier;
                return t === 'super_admin' || t === 'youth_union';
              })
              .map((r: any) => r.email),
          ].filter(Boolean);
          await notifyUsersByEmail(supabase, reviewerEmails, {
            title: '📋 Báo cáo tổng kết mới cần BCH kiểm tra',
            body: `${orgUnit} vừa soạn & nộp Báo cáo tổng kết (Google Docs) cho "${event.event_name}".`,
            url: `/admin/events/${eventId}`,
            tag: `final-report-submitted-${eventId}`,
          });
        } catch {}
      })();
    }

    return NextResponse.json({
      success: true,
      data: {
        event_id: eventId,
        ...metaUpdate,
        generated_doc_url: docRes.docUrl,
      },
      message: 'Đã tự động tạo file Google Docs chuẩn mẫu trong kho Drive Đoàn Trường và gửi BCH kiểm tra!',
    });
  }

  // Strict validation: MUST be a valid, accessible Google Drive link
  const verification = await verifyDriveLinkForSubmission(rawUrl);
  if (!verification.ok || !verification.parsed) {
    return NextResponse.json(
      {
        success: false,
        error: verification.error || 'Đường dẫn báo cáo tổng kết phải là link Google Drive hợp lệ và mở quyền Xem.',
      },
      { status: 400 }
    );
  }

  const normalizedUrl = verification.parsed.normalizedUrl;

  // Clone final report into the project's Google Drive folder (02_BaoCaoTongKet)
  const archiveRes = await archiveDriveUrlToProjectFolder({
    rawUrl: normalizedUrl,
    semester: event.semester || 'Chưa xếp kỳ',
    unitName: meta?.organization_unit || event.created_by || 'Đơn vị',
    projectTitle: event.event_name || eventId,
    projectDate: event.event_date || undefined,
    category: 'final_report',
    existingProjectFolderId: currentPolicy.drive_folder_id || null,
  });

  if (archiveRes.status === 'failed') {
    return NextResponse.json(
      {
        success: false,
        error:
          archiveRes.error ||
          'Không thể sao lưu báo cáo tổng kết về kho Google Drive Đoàn Trường. Vui lòng kiểm tra lại quyền chia sẻ.',
      },
      { status: 400 }
    );
  }

  const nowIso = new Date().toISOString();
  const unitRequiresReport = shouldRequireFinalReport({
    metaUnit: meta?.organization_unit,
    creatorEmail: event.created_by,
    isSupportEvent: Boolean(meta?.is_support_event),
  });
  const nextStatus = unitRequiresReport ? 'submitted' : 'not_required';
  const nextFinalized = unitRequiresReport ? Boolean(currentPolicy.attendance_finalized) : true;

  const metaUpdate = {
    requires_final_report: unitRequiresReport,
    final_report_status: nextStatus as 'submitted' | 'not_required',
    final_report_url: normalizedUrl,
    final_report_archived_url: archiveRes.archivedUrl || currentPolicy.final_report_archived_url || null,
    final_report_archived_file_id:
      archiveRes.archivedFileId || currentPolicy.final_report_archived_file_id || null,
    drive_folder_id: archiveRes.folderId || currentPolicy.drive_folder_id || null,
    drive_folder_url: archiveRes.folderUrl || currentPolicy.drive_folder_url || null,
    final_report_submitted_at: nowIso,
    final_report_submitted_by: auth.email,
    final_report_note: note || null,
    attendance_finalized: nextFinalized,
    attendance_finalized_at: nextFinalized ? currentPolicy.attendance_finalized_at || nowIso : null,
    ...mediaUpdateFields,
  };

  await saveEventMeta(supabase, eventId, metaUpdate);
  invalidateEventCache(eventId);

  // Best-effort update SQL columns on events table (exclude media meta fields not in migration 017)
  const sqlUpdate = { ...metaUpdate } as Record<string, any>;
  delete sqlUpdate.media_folder_url;
  delete sqlUpdate.media_archive_status;
  delete sqlUpdate.media_archive_error;
  try {
    await supabase
      .from('events')
      .update(sqlUpdate)
      .eq('event_id', eventId);
  } catch {}

  // Notify Super Admin (your account) & Youth Union BCH so they can review the report
  if (unitRequiresReport) {
    void (async () => {
      try {
        const [roles, { data: supers }] = await Promise.all([
          getStoredOfficerRoles(supabase).catch(() => []),
          supabase.from('super_admins').select('email'),
        ]);
        const reviewerEmails = [
          ROOT_SUPER_ADMIN,
          ...(supers || []).map((s: any) => s.email),
          ...(roles || [])
            .filter((r: any) => {
              const t = r.role_tier || r.tier;
              return t === 'super_admin' || t === 'youth_union';
            })
            .map((r: any) => r.email),
        ].filter(Boolean);
        await notifyUsersByEmail(supabase, reviewerEmails, {
          title: '📋 Báo cáo tổng kết mới cần BCH kiểm tra',
          body: `${meta?.organization_unit || auth.email} vừa nộp Báo cáo tổng kết cho "${event.event_name}". Vào kiểm tra & xác nhận chốt điểm danh.`,
          url: `/admin/events/${eventId}`,
          tag: `final-report-submitted-${eventId}`,
        });
      } catch {}
    })();
  }

  const mediaQueuedSuffix = rawMediaUrl
    ? ' Thư mục Ảnh/Video đã được tiếp nhận để tự động sao lưu về kho Drive.'
    : '';

  return NextResponse.json({
    success: true,
    data: {
      event_id: eventId,
      ...metaUpdate,
      drive_archive_status: archiveRes.status,
    },
    message: nextFinalized
      ? `Đã lưu báo cáo tổng kết vào kho Drive Đoàn Trường.${mediaQueuedSuffix}`
      : `Đã nộp báo cáo tổng kết thành công! Chờ Đoàn TN xác nhận để chốt danh sách điểm danh chính thức.${mediaQueuedSuffix}`,
  });
}

/**
 * PATCH /api/events/[id]/final-report
 * Youth Union / Super Admin confirms ('approve') or requests revision ('reject')
 * for a unit's Final Report. Only upon 'approve' does attendance_finalized become true.
 */
export async function PATCH(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id: eventId } = await params;
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  if (!canReviewFinalReport(auth)) {
    return NextResponse.json(
      { success: false, error: 'Chỉ Đoàn TN / Super Admin mới có thẩm quyền xác nhận báo cáo tổng kết và chốt điểm danh chính thức' },
      { status: 403 }
    );
  }

  const supabase = (await createAdminClient()) || (await createClient());
  const { data: event, error } = await supabase
    .from('events')
    .select('*')
    .eq('event_id', eventId)
    .maybeSingle();

  if (error || !event) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const body = await req.json().catch(() => ({}));
  const action = body?.action;
  const note = typeof body?.note === 'string' ? sanitizeInput(body.note.slice(0, 1000)) : '';

  if (action !== 'approve' && action !== 'reject' && action !== 'sync_media_now') {
    return NextResponse.json(
      { success: false, error: 'Hành động không hợp lệ (chỉ chấp nhận approve, reject hoặc sync_media_now)' },
      { status: 400 }
    );
  }

  const meta = await getEventMeta(supabase, eventId);
  const currentPolicy = resolveEventAttendancePolicy(event, meta);

  if (action === 'sync_media_now') {
    if (!currentPolicy.media_folder_url) {
      return NextResponse.json(
        { success: false, error: 'Sự kiện chưa gắn link thư mục Ảnh/Video minh chứng.' },
        { status: 400 }
      );
    }
    const runRes = await processQueuedEventMediaArchives(supabase, {
      onlyEventId: eventId,
      maxEventsPerRun: 1,
      maxFilesPerEvent: 80,
      maxTotalDurationMs: 25_000,
      throttleMs: 120,
    });
    const refreshedMeta = await getEventMeta(supabase, eventId);
    const refreshedPolicy = resolveEventAttendancePolicy(event, refreshedMeta);
    return NextResponse.json({
      success: true,
      data: {
        event_id: eventId,
        ...refreshedPolicy,
        runSummary: runRes,
      },
      message:
        refreshedPolicy.media_archive_status === 'synced'
          ? `Đã sao lưu xong kho ảnh (${refreshedPolicy.media_archived_count} tệp) về Drive Đoàn Trường!`
          : refreshedPolicy.media_archive_status === 'partial'
          ? `Đã sao lưu thêm ${runRes.totalFilesCopied} tệp (tổng ${refreshedPolicy.media_archived_count} tệp) — phần còn lại sẽ tự chạy tiếp lúc 02:00 đêm.`
          : refreshedPolicy.media_archive_error || 'Không thể sao lưu kho ảnh lúc này.',
    });
  }

  if (action === 'approve' && !currentPolicy.final_report_url && currentPolicy.requires_final_report) {
    return NextResponse.json(
      {
        success: false,
        error: 'Đơn vị chưa nộp link Báo cáo tổng kết nên chưa thể xác nhận chốt danh sách điểm danh.',
      },
      { status: 400 }
    );
  }

  if (action === 'reject' && !note.trim()) {
    return NextResponse.json(
      { success: false, error: 'Vui lòng nhập lý do yêu cầu đơn vị bổ sung báo cáo tổng kết.' },
      { status: 400 }
    );
  }

  const nowIso = new Date().toISOString();
  const isApproved = action === 'approve';

  const metaUpdate = {
    requires_final_report: currentPolicy.requires_final_report,
    final_report_status: (isApproved ? 'approved' : 'rejected') as 'approved' | 'rejected',
    final_report_reviewed_at: nowIso,
    final_report_reviewed_by: auth.email,
    final_report_note: note || null,
    attendance_finalized: isApproved,
    attendance_finalized_at: isApproved ? nowIso : null,
  };

  await saveEventMeta(supabase, eventId, metaUpdate);
  invalidateEventCache(eventId);

  try {
    await supabase
      .from('events')
      .update(metaUpdate)
      .eq('event_id', eventId);
  } catch {}

  // Notify submitting unit about BCH review result
  const unitRecipients = [event.created_by, currentPolicy.final_report_submitted_by].filter(Boolean);
  if (unitRecipients.length > 0) {
    void notifyUsersByEmail(supabase, unitRecipients, {
      title: isApproved
        ? '✅ Báo cáo tổng kết đã được xác nhận'
        : '⚠️ Báo cáo tổng kết cần bổ sung',
      body: isApproved
        ? `BCH Đoàn Trường đã xác nhận BCTK và chốt chính thức danh sách điểm danh cho "${event.event_name}".`
        : `BCTK sự kiện "${event.event_name}" cần bổ sung: ${note}`,
      url: `/admin/events/${eventId}`,
      tag: `final-report-reviewed-${eventId}`,
    }).catch(() => {});
  }

  return NextResponse.json({
    success: true,
    data: {
      event_id: eventId,
      ...currentPolicy,
      ...metaUpdate,
    },
    message: isApproved
      ? 'Đã xác nhận báo cáo tổng kết và CHỐT chính thức toàn bộ danh sách điểm danh của sự kiện!'
      : 'Đã trả lại báo cáo tổng kết để đơn vị bổ sung. Điểm danh của sự kiện vẫn ở trạng thái tạm tính.',
  });
}
