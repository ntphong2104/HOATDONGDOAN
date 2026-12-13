import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { sanitizeInput } from '@/lib/security/sanitizer';
import { getEventMeta, saveEventMeta, invalidateEventCache } from '@/lib/constants/event-meta-store';
import {
  verifyDriveLinkForSubmission,
  archiveDriveUrlToProjectFolder,
} from '@/lib/google-drive/archive';
import { resolveEventAttendancePolicy } from '@/lib/utils/official-attendance';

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
  const note = typeof body?.note === 'string' ? sanitizeInput(body.note.slice(0, 1000)) : '';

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
  const meta = await getEventMeta(supabase, eventId);
  const currentPolicy = resolveEventAttendancePolicy(event, meta);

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
  const nextStatus = currentPolicy.requires_final_report ? 'submitted' : 'not_required';
  const nextFinalized = !currentPolicy.requires_final_report;

  const metaUpdate = {
    requires_final_report: currentPolicy.requires_final_report,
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
    attendance_finalized_at: nextFinalized ? nowIso : null,
  };

  await saveEventMeta(supabase, eventId, metaUpdate);
  invalidateEventCache(eventId);

  // Best-effort update SQL columns on events table
  try {
    await supabase
      .from('events')
      .update(metaUpdate)
      .eq('event_id', eventId);
  } catch {}

  return NextResponse.json({
    success: true,
    data: {
      event_id: eventId,
      ...metaUpdate,
      drive_archive_status: archiveRes.status,
    },
    message: nextFinalized
      ? 'Đã lưu báo cáo tổng kết vào kho Drive Đoàn Trường.'
      : 'Đã nộp báo cáo tổng kết thành công! Chờ Đoàn TN xác nhận để chốt danh sách điểm danh chính thức.',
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

  if (action !== 'approve' && action !== 'reject') {
    return NextResponse.json(
      { success: false, error: 'Hành động không hợp lệ (chỉ chấp nhận approve hoặc reject)' },
      { status: 400 }
    );
  }

  const meta = await getEventMeta(supabase, eventId);
  const currentPolicy = resolveEventAttendancePolicy(event, meta);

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
