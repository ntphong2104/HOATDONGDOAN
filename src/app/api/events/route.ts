import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import {
  isEventPastDeadline,
  getEffectiveEndDate,
  resolveEventDisplayLocation,
} from '@/lib/utils/event-logic';
import { getVietnamDateString } from '@/lib/utils/vn-date';
import { normalizeAllowedCohorts } from '@/lib/utils/cohort';
import { fetchAllRows, chunkArray } from '@/lib/supabase/pagination';
import { saveEventMeta } from '@/lib/constants/event-meta-store';
import {
  buildInitialAttendancePolicy,
  resolveEventAttendancePolicy,
} from '@/lib/utils/official-attendance';

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const isSuperAdmin = auth.isSuperAdmin || auth.tier === 'super_admin';
  const isYouthUnion = auth.tier === 'youth_union';

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());
  let allowedIds: string[] | null = null;

  if (!isSuperAdmin && !isYouthUnion) {
    const [
      { data: eventRoles },
      { data: createdEvents }
    ] = await Promise.all([
      supabase
        .from('event_roles')
        .select('event_id')
        .ilike('email', auth.email)
        .eq('role_type', 'event_admin'),
      supabase
        .from('events')
        .select('event_id')
        .ilike('created_by', auth.email)
    ]);

    const roleEventIds = (eventRoles || []).map((r) => r.event_id);
    const createdEventIds = (createdEvents || []).map((e) => e.event_id);
    const allAccessibleIds = [...new Set([...roleEventIds, ...createdEventIds])];

    if (allAccessibleIds.length === 0) {
      return NextResponse.json({ success: true, data: [] });
    }
    allowedIds = allAccessibleIds;
  }

  const buildQuery = () => {
    let q: any = supabase
      .from('events')
      .select('*, event_roles(id, email, role_type)')
      .order('created_at', { ascending: false });
    if (q && typeof q.order === 'function') {
      q = q.order('event_id', { ascending: false });
    }
    if (allowedIds !== null) {
      q = q.in('event_id', allowedIds);
    }
    return q;
  };

  const { data: events, error } = await fetchAllRows<any>(buildQuery);

  if (error) return NextResponse.json({ success: false, error: 'Lỗi hệ thống, vui lòng thử lại' }, { status: 500 });

  // Batch-fetch all event meta (sessions, location, end_date) & linked proposals in chunks
  const eventIds = (events || []).map((ev: any) => ev.event_id).filter(Boolean);
  const metaKeys = eventIds.map((id: string) => `event_meta_${id}`);

  const metaMap: Record<string, any> = {};
  const proposalByEventId: Record<string, { room_name?: string | null; end_date?: string | null; end_time?: string | null }> = {};

  if (metaKeys.length > 0) {
    try {
      await Promise.all(
        chunkArray(metaKeys, 100).map(async (chunk) => {
          const { data: metaRows } = await supabase
            .from('system_settings')
            .select('key, value')
            .in('key', chunk);
          for (const row of metaRows || []) {
            const eventId = row.key.replace('event_meta_', '');
            const parsed = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
            metaMap[eventId] = parsed;
          }
        })
      );
    } catch {}
  }

  if (eventIds.length > 0) {
    try {
      await Promise.all(
        chunkArray(eventIds, 100).map(async (idChunk) => {
          const { data: propRows } = await supabase
            .from('event_proposals')
            .select('created_event_id, room_name, end_date, end_time')
            .in('created_event_id', idChunk);
          for (const p of propRows || []) {
            if (p?.created_event_id && !proposalByEventId[p.created_event_id]) {
              proposalByEventId[p.created_event_id] = p;
            }
          }
        })
      );
    } catch {}
  }

  const processedEvents = (events || []).map((ev: any) => {
    const meta = metaMap[ev.event_id] || {};
    const sessions = meta.sessions || [];
    const prop = proposalByEventId[ev.event_id];
    const effectiveEnd = getEffectiveEndDate({
      ...ev,
      sessions,
      end_date: meta.end_date || prop?.end_date || null,
    });
    const endDate = effectiveEnd?.date || meta.end_date || prop?.end_date || ev.event_date || null;
    const resolvedLocation = resolveEventDisplayLocation({
      location: meta.location,
      room_name: prop?.room_name,
      sessions,
    });
    const isPast = isEventPastDeadline({ ...ev, sessions, end_date: endDate });
    const attendancePolicy = resolveEventAttendancePolicy(ev, meta);
    return {
      ...ev,
      ...attendancePolicy,
      organization_unit: meta.organization_unit || null,
      sessions,
      end_date: endDate,
      location: resolvedLocation,
      room_name: resolvedLocation,
      is_past_deadline: isPast,
    };
  });

  return NextResponse.json({ success: true, data: processedEvents });
}

export async function POST(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const rateLimit = checkRateLimit(`event_create_${auth.email}`, 5, 60000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  if (!auth.isSuperAdmin && !auth.isEventAdmin) {
    return NextResponse.json({ success: false, error: 'Forbidden' }, { status: 403 });
  }

  const { event_name, event_date, start_time, end_time, semester, allowed_cohorts } = await req.json();

  if (!event_name || !event_name.trim()) {
    return NextResponse.json({ success: false, error: 'Tên sự kiện không được để trống' }, { status: 400 });
  }

  const todayStr = getVietnamDateString(0);
  if (event_date && event_date < todayStr) {
    return NextResponse.json({ success: false, error: '🚫 Ngày tổ chức sự kiện không thể ở trong quá khứ! Vui lòng chọn ngày hiện tại hoặc tương lai.' }, { status: 400 });
  }
  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());
  const isAutoApproved = auth.isSuperAdmin;
  const initialStatus = isAutoApproved ? 'active' : 'pending';
  const initialIsActive = isAutoApproved;
  const attendancePolicy = buildInitialAttendancePolicy({
    creatorEmail: auth.email,
  });

  const baseInsert: Record<string, any> = {
    event_name: event_name.trim(),
    event_date: event_date || todayStr,
    start_time: start_time || '07:00:00',
    end_time: end_time || '22:00:00',
    semester: semester || 'Chưa xếp kỳ',
    is_active: initialIsActive,
    status: initialStatus,
    created_by: auth.email,
    allowed_cohorts: (() => {
      const normalized = normalizeAllowedCohorts(allowed_cohorts);
      return normalized.length > 0 ? normalized : null;
    })(),
  };

  let { data, error } = await supabase
    .from('events')
    .insert({
      ...baseInsert,
      requires_final_report: attendancePolicy.requires_final_report,
      final_report_status: attendancePolicy.final_report_status,
      attendance_finalized: attendancePolicy.attendance_finalized,
      attendance_finalized_at: attendancePolicy.attendance_finalized_at,
    })
    .select()
    .single();

  if (
    error &&
    (error.message?.includes('final_report') || error.message?.includes('attendance_finalized'))
  ) {
    const retry = await supabase
      .from('events')
      .insert(baseInsert)
      .select()
      .single();
    data = retry.data;
    error = retry.error;
  }

  if (!error && data?.event_id) {
    await saveEventMeta(supabase, data.event_id, {
      requires_final_report: attendancePolicy.requires_final_report,
      final_report_status: attendancePolicy.final_report_status,
      attendance_finalized: attendancePolicy.attendance_finalized,
      attendance_finalized_at: attendancePolicy.attendance_finalized_at,
    }).catch(() => {});
  }

  if (error) {
    console.error('Supabase create event error:', error);
    return NextResponse.json({ success: false, error: 'Lỗi hệ thống, vui lòng thử lại' }, { status: 500 });
  }

  // If requested by Event Admin, automatically assign them to event_roles so they can track approval
  if (!auth.isSuperAdmin && auth.email && data?.event_id) {
    await supabase.from('event_roles').insert({
      event_id: data.event_id,
      email: auth.email,
      role_type: 'event_admin',
    });
  }

  return NextResponse.json({ success: true, data });
}
