import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getAuthContext, canManageEvent } from '@/lib/supabase/auth-helper';
import {
  isEventLockedPast3Days,
  normalizeCancellationPolicy,
  getEffectiveEndDate,
  resolveEventDisplayLocation,
} from '@/lib/utils/event-logic';
import { normalizeAllowedLcds } from '@/lib/utils/lcd';
import { normalizeAllowedCohorts } from '@/lib/utils/cohort';
import {
  getEventMeta,
  saveEventMeta,
  getCachedEventResponse,
  setCachedEventResponse,
  invalidateEventCache,
  type EventMeta,
} from '@/lib/constants/event-meta-store';
import { resolveEventAttendancePolicy, redactEventReportFields } from '@/lib/utils/official-attendance';
import { resolveCatchupFinalReportState } from '@/lib/utils/final-report-lock';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

const CACHE_TTL_MS = 5000; // 5 giây (trên server, tự xoá ngay khi có thay đổi)

/**
 * The event detail endpoint is reachable without login (public registration pages), so internal
 * report/archive fields are only included for users who can manage the event.
 */
async function respondWithViewerScope(
  eventId: string,
  enriched: Record<string, any>,
  cacheState: 'HIT' | 'MISS'
) {
  let canSeePrivate = false;
  try {
    const auth = await getAuthContext();
    if (auth) {
      const getSb = typeof createAdminClient === 'function' ? createAdminClient : createClient;
      const sb = (await getSb()) || (await createClient());
      canSeePrivate = await canManageEvent(auth, eventId, enriched.created_by, sb);
    }
  } catch {
    canSeePrivate = false;
  }
  const payload = canSeePrivate ? enriched : redactEventReportFields(enriched);
  return NextResponse.json({ success: true, data: payload }, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      'X-Cache': cacheState,
    },
  });
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = await params;
  const eventId = resolvedParams.id;

  // Check shared server cache first
  const cachedData = getCachedEventResponse(eventId, CACHE_TTL_MS);
  if (cachedData) {
    return respondWithViewerScope(eventId, cachedData, 'HIT');
  }

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());
  const [eventResult, meta] = await Promise.all([
    supabase.from('events').select('*').eq('event_id', eventId).maybeSingle(),
    getEventMeta(supabase, eventId)
  ]);
  const { data, error } = eventResult;
  
  if (error || !data) return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện'}, { status: 404 });

  // Ca cũ / ca tự sinh khi duyệt hoặc sự kiện chưa có meta có thể cần thông tin từ kế hoạch gốc
  let sessions: any[] = meta.sessions || [];
  let propData: { room_id?: string | null; room_name?: string | null; end_date?: string | null; end_time?: string | null } | null = null;
  if (sessions.length === 0 || sessions.some((s: any) => !s?.room_name) || !meta.location || !meta.end_date) {
    try {
      const { data: prop } = await supabase
        .from('event_proposals')
        .select('room_id, room_name, end_date, end_time')
        .eq('created_event_id', eventId)
        .limit(1)
        .maybeSingle();
      if (prop) {
        propData = prop;
        if (prop.room_name && prop.room_name !== 'Không mượn' && sessions.length > 0) {
          sessions = sessions.map((s: any) =>
            s?.room_name ? s : { ...s, room_id: s?.room_id || prop.room_id || null, room_name: prop.room_name }
          );
        }
      }
    } catch {
      // bỏ qua – chỉ là thông tin hiển thị
    }
  }

  const effectiveEnd = getEffectiveEndDate({
    ...data,
    sessions,
    end_date: meta.end_date || propData?.end_date || null,
  });
  const endDate = effectiveEnd?.date || meta.end_date || propData?.end_date || data.event_date || null;
  const resolvedLocation = resolveEventDisplayLocation({
    location: meta.location,
    room_name: propData?.room_name,
    sessions,
  });

  const attendancePolicy = resolveEventAttendancePolicy(data, meta);
  const catchupState = resolveCatchupFinalReportState({
    event: { ...data, end_date: endDate },
    meta,
  });
  const enriched = {
    ...data,
    ...attendancePolicy,
    requires_final_report: catchupState.requires_final_report,
    final_report_status: catchupState.final_report_status,
    attendance_finalized: catchupState.attendance_finalized,
    end_date: endDate,
    location: resolvedLocation,
    room_name: resolvedLocation,
    departments: meta.departments || [],
    sessions,
    is_recruitment_open: meta.is_recruitment_open !== false,
    require_registration: meta.require_registration !== false,
    target_scope: meta.target_scope || 'all',
    allowed_lcds: meta.allowed_lcds || [],
    max_participants: meta.max_participants || 0,
    max_volunteers: meta.max_volunteers || 0,
    cancellation_policy: normalizeCancellationPolicy(meta.cancellation_policy),
    is_locked_past_3_days: isEventLockedPast3Days({ ...data, sessions, end_date: endDate }),
  };

  setCachedEventResponse(eventId, enriched);

  return respondWithViewerScope(eventId, enriched, 'MISS');
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = await params;
  invalidateEventCache(resolvedParams.id); // Invalidate cache khi admin cập nhật
  const auth = await getAuthContext();

  if (!auth) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  if (!auth.isSuperAdmin && !auth.isEventAdmin) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());
  const { data: currentEvent, error: fetchError } = await supabase
    .from('events')
    .select('*')
    .eq('event_id', resolvedParams.id)
    .maybeSingle();

  if (fetchError || !currentEvent) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const isSuperAdmin = Boolean(auth.isSuperAdmin || auth.tier === 'super_admin');

  const meta = await getEventMeta(supabase, resolvedParams.id);

  // Khóa toàn bộ quyền chỉnh sửa khi sự kiện đã kết thúc quá 3 ngày (trừ Super Admin)
  if (isEventLockedPast3Days({ ...currentEvent, sessions: meta.sessions || [] }) && !isSuperAdmin) {
    return NextResponse.json(
      {
        success: false,
        error: 'Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền điều chỉnh.',
      },
      { status: 403 }
    );
  }

  const isPrivileged =
    auth.isSuperAdmin ||
    auth.tier === 'youth_union';

  const body = await req.json().catch(() => ({}));
  const {
    status,
    event_name,
    event_date,
    end_date,
    start_time,
    end_time,
    location,
    semester,
    departments,
    target_scope,
    is_recruitment_open,
    require_registration,
    max_participants,
    max_volunteers,
    allowed_cohorts,
    allowed_lcds,
    cancellation_policy,
  } = body;


  // Cán bộ đơn vị trực thuộc chỉ được sửa sự kiện mình phụ trách
  if (!isPrivileged) {
    const allowed = await canManageEvent(auth, resolvedParams.id, currentEvent.created_by ?? null, supabase);
    if (!allowed) {
      return NextResponse.json(
        { success: false, error: 'Bạn không có quyền chỉnh sửa sự kiện này' },
        { status: 403 }
      );
    }
  }

  // Chỉ Super Admin mới có quyền điều chỉnh sức chứa sự kiện
  if ((max_participants !== undefined || max_volunteers !== undefined) && !isSuperAdmin) {
    return NextResponse.json(
      { success: false, error: 'Chỉ Super Admin mới có quyền điều chỉnh sức chứa sự kiện' },
      { status: 403 }
    );
  }

  // Chặn event_admin tự phê duyệt sự kiện đang chờ duyệt ('pending' -> 'active')
  if (status !== undefined) {
    const ALLOWED_STATUSES = new Set(['active', 'closed', 'pending']);
    if (!ALLOWED_STATUSES.has(String(status))) {
      return NextResponse.json({ success: false, error: 'Trạng thái sự kiện không hợp lệ' }, { status: 400 });
    }
    if (currentEvent.status === 'pending' && status !== 'pending' && !isPrivileged) {
      return NextResponse.json(
        { success: false, error: 'Chỉ Super Admin hoặc Đoàn Học viện mới có quyền phê duyệt sự kiện đang chờ duyệt' },
        { status: 403 }
      );
    }
  }

  const normalizedEndDateInput = end_date !== undefined ? String(end_date || '').trim() : undefined;
  const effectiveStartDate =
    event_date !== undefined
      ? String(event_date || '').trim()
      : String(currentEvent.event_date || '').trim();
  if (normalizedEndDateInput && effectiveStartDate && normalizedEndDateInput < effectiveStartDate) {
    return NextResponse.json(
      { success: false, error: 'Ngày kết thúc không được nhỏ hơn ngày bắt đầu' },
      { status: 400 }
    );
  }

  // Save departments, max_participants, location, end_date & recruitment custom metadata safely
  const metaUpdates: Partial<EventMeta> = {};
  if (departments !== undefined) metaUpdates.departments = departments;
  if (target_scope !== undefined) metaUpdates.target_scope = target_scope;
  if (allowed_lcds !== undefined) metaUpdates.allowed_lcds = normalizeAllowedLcds(allowed_lcds);
  if (is_recruitment_open !== undefined) metaUpdates.is_recruitment_open = is_recruitment_open;
  if (require_registration !== undefined) metaUpdates.require_registration = require_registration;
  if (cancellation_policy !== undefined) metaUpdates.cancellation_policy = normalizeCancellationPolicy(cancellation_policy);
  if (location !== undefined) metaUpdates.location = String(location || '').trim();
  if (normalizedEndDateInput !== undefined) metaUpdates.end_date = normalizedEndDateInput;
  if (max_participants !== undefined && isSuperAdmin) metaUpdates.max_participants = Math.max(0, Number(max_participants));
  if (max_volunteers !== undefined && isSuperAdmin) metaUpdates.max_volunteers = Math.max(0, Number(max_volunteers));

  if (Object.keys(metaUpdates).length > 0) {
    await saveEventMeta(supabase, resolvedParams.id, metaUpdates);
  }

  const dbPayload: Record<string, any> = {};
  if (status !== undefined) {
    dbPayload.status = status;
    dbPayload.is_active = status === 'active';
  }

  if (event_name !== undefined) dbPayload.event_name = event_name;
  if (event_date !== undefined) dbPayload.event_date = event_date;
  if (start_time !== undefined) dbPayload.start_time = start_time;
  if (end_time !== undefined) dbPayload.end_time = end_time;
  if (semester !== undefined) dbPayload.semester = semester;
  if (allowed_cohorts !== undefined) {
    const normalizedCohorts = normalizeAllowedCohorts(allowed_cohorts);
    dbPayload.allowed_cohorts = normalizedCohorts.length > 0 ? normalizedCohorts : null;
  }

  let updatedEvent = currentEvent;
  if (Object.keys(dbPayload).length > 0) {
    const { data, error } = await supabase
      .from('events')
      .update(dbPayload)
      .eq('event_id', resolvedParams.id)
      .select()
      .maybeSingle();

    if (error) {
      console.error('Update event error:', error);
      return NextResponse.json({ success: false, error: 'Lỗi cập nhật thông tin sự kiện' }, { status: 500 });
    }
    if (data) updatedEvent = data;
  }

  const latestMeta = await getEventMeta(supabase, resolvedParams.id);
  const latestEffectiveEnd = getEffectiveEndDate({
    ...updatedEvent,
    sessions: latestMeta.sessions || [],
    end_date: latestMeta.end_date || null,
  });
  const latestLocation = resolveEventDisplayLocation({
    location: latestMeta.location,
    sessions: latestMeta.sessions || [],
  });
  const result = {
    ...updatedEvent,
    end_date: latestEffectiveEnd?.date || latestMeta.end_date || updatedEvent.event_date || null,
    location: latestLocation,
    room_name: latestLocation,
    sessions: latestMeta.sessions || [],
    departments: latestMeta.departments || [],
    is_recruitment_open: latestMeta.is_recruitment_open !== false,
    require_registration: latestMeta.require_registration !== false,
    target_scope: latestMeta.target_scope || 'all',
    allowed_lcds: latestMeta.allowed_lcds || [],
    max_participants: latestMeta.max_participants || 0,
    max_volunteers: latestMeta.max_volunteers || 0,
    cancellation_policy: normalizeCancellationPolicy(latestMeta.cancellation_policy),
  };

  invalidateEventCache(resolvedParams.id);
  (globalThis as unknown as { __hddAdminDashboardCache?: Map<string, unknown> }).__hddAdminDashboardCache?.clear?.();
  return NextResponse.json({ success: true, data: result });
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const resolvedParams = await params;
  invalidateEventCache(resolvedParams.id);
  const auth = await getAuthContext();

  if (!auth) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });

  if (!auth.isSuperAdmin && !auth.isEventAdmin) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());

  const isSuperAdmin = Boolean(auth.isSuperAdmin || auth.tier === 'super_admin');

  const { data: currentEvent } = await supabase
    .from('events')
    .select('event_id, event_date, end_time, status, created_by')
    .eq('event_id', resolvedParams.id)
    .maybeSingle();

  if (!currentEvent) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const meta = await getEventMeta(supabase, resolvedParams.id);

  // Khóa quyền xóa khi sự kiện đã kết thúc quá 3 ngày (trừ Super Admin)
  if (isEventLockedPast3Days({ ...currentEvent, sessions: meta.sessions || [] }) && !isSuperAdmin) {
    return NextResponse.json(
      {
        success: false,
        error: 'Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền xóa sự kiện này.',
      },
      { status: 403 }
    );
  }

  // If not super admin, check if this event admin is authorized for THIS specific event
  const allowedDelete = await canManageEvent(auth, resolvedParams.id, currentEvent.created_by ?? null, supabase);
  if (!allowedDelete) {
    return NextResponse.json({ success: false, error: 'Bạn không có quyền xóa sự kiện này' }, { status: 403 });
  }

  // Delete all dependent records in parallel
  await Promise.allSettled([
    supabase.from('check_ins').delete().eq('event_id', resolvedParams.id),
    supabase.from('session_checkins').delete().eq('event_id', resolvedParams.id),
    supabase.from('event_roles').delete().eq('event_id', resolvedParams.id),
    supabase.from('unit_ratings').delete().eq('event_id', resolvedParams.id),
    supabase.from('event_registrations').delete().eq('event_id', resolvedParams.id),
    supabase.from('event_proposals').delete().eq('created_event_id', resolvedParams.id),
    supabase.from('system_settings').delete().in('key', [
      `event_meta_${resolvedParams.id}`,
      `event_regs_${resolvedParams.id}`,
      `event_session_checkins_${resolvedParams.id}`,
    ]),
  ]);

  const { error } = await supabase.from('events').delete().eq('event_id', resolvedParams.id);

  if (error) {
    console.error('DELETE /api/events/[id] error:', error);
    return NextResponse.json({ success: false, error: error.message || 'Lỗi xóa sự kiện' }, { status: 500 });
  }

  (globalThis as unknown as { __hddAdminDashboardCache?: Map<string, unknown> }).__hddAdminDashboardCache?.clear?.();
  return NextResponse.json({ success: true, message: 'Đã xóa sự kiện thành công' });
}
