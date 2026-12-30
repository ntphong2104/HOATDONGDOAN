import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { extractMSSV } from '@/lib/utils/extract-mssv';
import { getEventMetaBatch, type RegistrationExtra } from '@/lib/constants/event-meta-store';
import { sanitizePostgrestValue } from '@/lib/security/sanitizer';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export async function GET() {
  try {
    const auth = await getAuthContext();
    if (!auth) {
      return NextResponse.json({ success: false, error: 'Unauthorized', message: 'Vui lòng đăng nhập' }, { status: 401 });
    }

    const lowerEmail = auth.email.toLowerCase().trim();
    const rawMssv = (extractMSSV(lowerEmail) || lowerEmail.split('@')[0]).toUpperCase();
    const safeEmail = sanitizePostgrestValue(lowerEmail, 120);
    const safeMssv = sanitizePostgrestValue(rawMssv, 40);
    const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
    const supabase = (await getSupabase()) || (await createClient());

    const { data: regs, error } = await supabase
      .from('event_registrations')
      .select(`
        id,
        event_id,
        mssv,
        role_type,
        attended,
        department_name,
        review_status,
        session_id,
        session_name,
        created_at,
        events (
          event_id,
          event_name,
          event_date,
          start_time,
          end_time,
          semester,
          status,
          is_active
        )
      `)
      .or(`email.eq.${safeEmail},mssv.eq.${safeMssv}`)
      .order('created_at', { ascending: false });

    if (error) {
      console.error('Fetch student registrations error:', error);
      return NextResponse.json({ success: false, error: 'Lỗi tải danh sách đăng ký' }, { status: 500 });
    }

    if (!regs || regs.length === 0) {
      return NextResponse.json({ success: true, data: [] });
    }

    // Batch fetch ONLY this student's own rows by indexed (mssv, event_id) instead of scanning all attendees of each event
    const uniqueEventIds = [...new Set(regs.map((r: any) => r.event_id).filter(Boolean))];

    const [metaMapObj, myExtrasRes, mySessionCheckinsRes, { data: allCheckIns }] = await Promise.all([
      getEventMetaBatch(supabase, uniqueEventIds),
      Promise.resolve(
        supabase
          .from('event_registration_extras')
          .select('event_id, mssv, department_name, review_status, session_id, session_name')
          .eq('mssv', rawMssv)
          .in('event_id', uniqueEventIds)
      ).catch(() => ({ data: null })),
      Promise.resolve(
        supabase
          .from('session_checkins')
          .select('event_id, session_id, session_name, mssv, checked_at')
          .ilike('mssv', safeMssv)
          .in('event_id', uniqueEventIds)
          .order('checked_at', { ascending: true })
      ).catch(() => ({ data: null })),
      // Single query: get ALL check_ins for this student across all events (uses B-tree index idx_checkins_mssv)
      supabase
        .from('check_ins')
        .select('event_id, checked_by, created_at')
        .in('event_id', uniqueEventIds)
        .eq('mssv', rawMssv),
    ]);

    // Build lookup maps scoped strictly to this student
    const extrasByEvent = new Map<string, Partial<RegistrationExtra>>();
    for (const ex of (myExtrasRes?.data || [])) {
      if (ex?.event_id) {
        extrasByEvent.set(ex.event_id, ex);
      }
    }

    const sessionCheckinsMap = new Map<string, any[]>();
    for (const sc of (mySessionCheckinsRes?.data || [])) {
      if (!sc?.event_id) continue;
      const list = sessionCheckinsMap.get(sc.event_id) || [];
      if (!list.some((x) => String(x.session_id) === String(sc.session_id))) {
        list.push(sc);
      }
      sessionCheckinsMap.set(sc.event_id, list);
    }

    const checkInsMap = new Map<string, any[]>();
    for (const ci of (allCheckIns || [])) {
      const list = checkInsMap.get(ci.event_id) || [];
      list.push(ci);
      checkInsMap.set(ci.event_id, list);
    }

    // Now enrich each registration using the pre-fetched maps (NO more DB queries)
    const enrichedList = (regs as any[]).map((r) => {
      const ev = r.events || {};
      const singleMeta = metaMapObj[r.event_id] || ({} as any);
      const mySessions = sessionCheckinsMap.get(r.event_id) || [];
      const checkInRecords = checkInsMap.get(r.event_id) || [];
      const extra = extrasByEvent.get(r.event_id) || {};

      const totalSessions = (singleMeta.sessions && singleMeta.sessions.length > 0) ? singleMeta.sessions.length : 1;

      let mySessionCount = mySessions.length;
      const mySessionNames: string[] = mySessions.map((s: any) => s.session_name || s.session_id);

      if (totalSessions > 1 && checkInRecords.length > 0) {
        try {
          for (const ci of checkInRecords) {
            const ciTime = new Date(ci.created_at);
            const vnTime = new Date(ciTime.getTime() + 7 * 60 * 60 * 1000);
            const ciHHMM = `${String(vnTime.getUTCHours()).padStart(2, '0')}:${String(vnTime.getUTCMinutes()).padStart(2, '0')}`;

            for (const sess of (singleMeta.sessions || [])) {
              const sStart = (sess.start_time || '00:00').substring(0, 5);
              const sEnd = (sess.end_time || '23:59').substring(0, 5);
              const endHour = parseInt(sEnd.split(':')[0], 10) + 1;
              const bufferedEnd = `${String(Math.min(endHour, 23)).padStart(2, '0')}:${sEnd.split(':')[1] || '00'}`;
              if (ciHHMM >= sStart && ciHHMM <= bufferedEnd) {
                if (!mySessionNames.includes(sess.name)) {
                  mySessionNames.push(sess.name);
                }
                break;
              }
            }
          }
          mySessionCount = Math.max(mySessionNames.length, mySessionCount, r.attended ? 1 : 0);
        } catch {}
      }

      const isEffectivelyAttended = Boolean(
        r.attended || checkInRecords.length > 0 || mySessionCount > 0
      );

      if (mySessionCount === 0 && isEffectivelyAttended) {
        mySessionCount = 1;
      }

      return {
        id: r.id,
        event_id: r.event_id,
        event_name: ev.event_name || 'Sự kiện Học Viện',
        event_date: ev.event_date || null,
        start_time: ev.start_time ? String(ev.start_time).slice(0, 5) : null,
        end_time: ev.end_time ? String(ev.end_time).slice(0, 5) : null,
        semester: ev.semester && ev.semester !== 'Chưa xếp kỳ' ? ev.semester : null,
        status: ev.status || 'active',
        role_type: r.role_type || 'participant',
        department_name: extra.department_name || r.department_name || null,
        review_status: extra.review_status || r.review_status || (r.role_type === 'volunteer' ? 'pending' : 'accepted'),
        attended: isEffectivelyAttended,
        registered_at: r.created_at,
        session_count: mySessionCount,
        total_sessions: totalSessions,
        session_ratio: totalSessions > 1 ? `${mySessionCount}/${totalSessions} ca` : null,
        session_names: mySessionNames,
        sessions: Array.isArray(singleMeta.sessions) ? singleMeta.sessions : [],
      };
    });

    return NextResponse.json({
      success: true,
      data: enrichedList,
    });
  } catch (err: any) {
    console.error('api/me/registrations error:', err);
    return NextResponse.json({ success: false, error: err.message }, { status: 500 });
  }
}
