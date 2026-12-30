import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { sanitizeInput } from '@/lib/security/sanitizer';
import { isEventPastDeadline, isEventTooEarlyForCheckin, getEarliestCheckinTime, isApprovedVolunteer } from '@/lib/utils/event-logic';
import { getVietnamDateString, getVietnamHHMM } from '@/lib/utils/vn-date';
import { getAuthContext, invalidateAuthContextCache, canManageEvent, canScanEvent } from '@/lib/supabase/auth-helper';
import { getEventMeta, saveEventMeta, getSessionCheckIns, saveSessionCheckIn, checkinAtomic, getRegistrationExtras } from '@/lib/constants/event-meta-store';
import { resolveEventAttendancePolicy } from '@/lib/utils/official-attendance';
import { getUserProfileExtra, getUserProfileExtraWithFallback } from '@/lib/constants/user-profile-store';
import { verifyPersonalQRToken } from '@/lib/utils/personal-qr';
import { isValidMSSV } from '@/lib/utils/extract-mssv';
import { getMasterStudentByMssv, isPlaceholderName, isPlaceholderClass } from '@/lib/utils/student-profile';
import type { CheckInRequest } from '@/lib/types';

export const dynamic = 'force-dynamic';

// ═══ Cache event data — checker quét cùng 1 event liên tục, không cần query mỗi lần ═══
const checkinEventCache = new Map<string, { data: any; meta: any; ts: number }>();
const CHECKIN_CACHE_TTL = 10000; // 10 giây

// ═══ Cache dữ liệu dùng chung của sự kiện (danh sách CTV/BTC) — tránh tải lại blob đăng ký mỗi lượt quét ═══
const checkinExtrasCache = new Map<string, { data: Record<string, any>; ts: number }>();
const checkinStaffRoleCache = new Map<string, { isStaff: boolean; ts: number }>();
const CHECKIN_STAFF_CACHE_TTL = 8000; // 8 giây
const CHECKIN_CACHE_MAX_ENTRIES = 500;

function trimCache<T extends { ts: number }>(cache: Map<string, T>) {
  if (cache.size <= CHECKIN_CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [k, v] of cache) {
    if (now - v.ts > CHECKIN_STAFF_CACHE_TTL) cache.delete(k);
  }
  if (cache.size > CHECKIN_CACHE_MAX_ENTRIES) cache.clear();
}

async function getCachedRegistrationExtras(supabase: any, eventId: string): Promise<Record<string, any>> {
  const hit = checkinExtrasCache.get(eventId);
  if (hit && Date.now() - hit.ts < CHECKIN_STAFF_CACHE_TTL) return hit.data;
  try {
    const data = (await getRegistrationExtras(supabase, eventId)) || {};
    checkinExtrasCache.set(eventId, { data, ts: Date.now() });
    trimCache(checkinExtrasCache);
    return data;
  } catch {
    return hit?.data || {};
  }
}

async function getCachedStaffRole(supabase: any, eventId: string, email: string): Promise<boolean> {
  const key = `${eventId}:${email.toLowerCase()}`;
  const hit = checkinStaffRoleCache.get(key);
  if (hit && Date.now() - hit.ts < CHECKIN_STAFF_CACHE_TTL) return hit.isStaff;
  try {
    const lowerEmail = email.toLowerCase().trim();
    const q = supabase
      .from('event_roles')
      .select('role_type')
      .eq('event_id', eventId);
    const { data } =
      typeof q.ilike === 'function'
        ? await q.ilike('email', lowerEmail).maybeSingle()
        : await q.eq('email', lowerEmail).maybeSingle();
    const isStaff = Boolean(data);
    checkinStaffRoleCache.set(key, { isStaff, ts: Date.now() });
    trimCache(checkinStaffRoleCache);
    return isStaff;
  } catch {
    return hit?.isStaff || false;
  }
}

export async function POST(req: Request) {
  const auth = await getAuthContext();
  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());

  let userEmail = auth?.email;
  if (!userEmail && typeof supabase.auth?.getUser === 'function') {
    try {
      const { data: { user } } = await supabase.auth.getUser();
      if (user?.email) {
        userEmail = user.email;
      }
    } catch {}
  }
  if (!userEmail && process.env.NODE_ENV === 'test' && typeof supabase.auth?.getSession === 'function') {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user?.email) {
        userEmail = session.user.email;
      }
    } catch {}
  }

  if (!userEmail) {
    return NextResponse.json({ success: false, error: 'Unauthorized', message: 'Vui lòng đăng nhập để thực hiện điểm danh' }, { status: 401 });
  }

  // Security: Rate limiting 30 scans per 10 seconds per scanner account
  const rateLimit = checkRateLimit(`scanner_${userEmail}`, 30, 10000);
  if (!rateLimit.allowed) {
    return NextResponse.json({
      success: false,
      error: 'Too Many Requests',
      message: `Quét quá nhanh. Vui lòng chờ ${rateLimit.resetInSeconds} giây`,
    }, { status: 429 });
  }
  
  try {
    const body: CheckInRequest = await req.json();
    const { event_id, participate_role = 'participant', session_id } = body;
    const rawMssvInput = sanitizeInput(body.mssv || '').trim();
    let mssv = rawMssvInput.toUpperCase();

    // ── Detect and verify time-based personal QR token ──
    // Format: MSSV:window:signature (3 parts separated by colons — preserve signature casing!)
    const qrParts = rawMssvInput.split(':');
    if (qrParts.length === 3 && !isNaN(parseInt(qrParts[1], 10))) {
      // This is a dynamic personal QR token — must pass cryptographic verification (no fallback bypass)
      const verification = verifyPersonalQRToken(rawMssvInput);
      if (!verification.valid) {
        return NextResponse.json({
          success: false,
          error: 'QR Expired',
          message: verification.expired
            ? '⏳ Mã QR đã hết hạn (ảnh chụp cũ). Yêu cầu sinh viên mở lại trang Cổng Sinh Viên trên điện thoại để lấy mã mới.'
            : '❌ Mã QR không hợp lệ. Yêu cầu sinh viên mở Cổng Sinh Viên để lấy mã QR mới.',
        }, { status: 400 });
      }
      // Use verified MSSV from token
      mssv = verification.mssv.toUpperCase().trim();
    } else if (qrParts.length >= 5 && /^[0-9a-fA-F-]{36}$/.test(qrParts[0])) {
      // Dynamic EVENT QR token: EVENT_ID:TIME_WINDOW:ROLE:SESSION:HASH
      // qrParts[1] is the 10-second timestamp window (e.g. 179482749), NOT an MSSV!
      // Always reject when scanned by checker scanner so timestamp numbers never pollute users/check_ins.
      return NextResponse.json({
        success: false,
        error: 'Wrong QR Type',
        message: '❌ Đây là mã QR sự kiện (dành cho sinh viên tự quét). Vui lòng yêu cầu sinh viên mở Cổng Sinh Viên → hiện mã QR cá nhân để quét.',
      }, { status: 400 });
    }

    const validRoles = ['participant', 'volunteer', 'organizer'];
    if (!mssv || !event_id || !validRoles.includes(participate_role)) {
      return NextResponse.json({ success: false, error: 'Bad Request', message: 'Thông tin điểm danh hoặc MSSV không hợp lệ' }, { status: 400 });
    }

    if (!isValidMSSV(mssv)) {
      return NextResponse.json({
        success: false,
        error: 'Invalid MSSV',
        message: `❌ Mã "${mssv.slice(0, 30)}" không đúng định dạng MSSV PTIT (VD: N22DCCN158). Vui lòng quét đúng mã QR cá nhân của sinh viên.`,
      }, { status: 400 });
    }

    const isSuperAdmin = Boolean(
      auth?.isSuperAdmin ||
      auth?.tier === 'super_admin'
    );
    const isSuperOrYouthUnion = Boolean(isSuperAdmin || auth?.tier === 'youth_union');

    const hasEventAdminRole =
      Array.isArray(auth?.managed_events) &&
      auth.managed_events.some(
        (e: any) => String(e.event_id) === String(event_id) && e.role_type === 'event_admin'
      );

    const hasEventCheckerRole =
      Array.isArray(auth?.managed_events) &&
      auth.managed_events.some(
        (e: any) =>
          String(e.event_id) === String(event_id) &&
          (e.role_type === 'checker' || e.role_type === 'event_admin')
      );

    let isSuperOrEventAdmin = isSuperOrYouthUnion || hasEventAdminRole;
    let isChecker = isSuperOrEventAdmin || hasEventCheckerRole;

    if (!isChecker && userEmail) {
      try {
        const [roleRes, evCreatorRes] = await Promise.all([
          (() => {
            const roleQuery = supabase
              .from('event_roles')
              .select('role_type')
              .eq('event_id', event_id);
            return typeof roleQuery.ilike === 'function'
              ? roleQuery.ilike('email', userEmail.trim()).maybeSingle()
              : roleQuery.eq('email', userEmail.trim().toLowerCase()).maybeSingle();
          })(),
          supabase.from('events').select('created_by').eq('event_id', event_id).maybeSingle(),
        ]);
        const roleRow = roleRes?.data;
        const isCreator =
          evCreatorRes?.data?.created_by &&
          evCreatorRes.data.created_by.toLowerCase().trim() === userEmail.trim().toLowerCase();

        if (isCreator || roleRow?.role_type === 'event_admin') {
          isChecker = true;
          isSuperOrEventAdmin = true;
        } else if (roleRow?.role_type === 'checker') {
          isChecker = true;
        }
        if (isChecker && typeof invalidateAuthContextCache === 'function') {
          invalidateAuthContextCache(userEmail);
        }
      } catch {}
    }

    if (!isSuperOrEventAdmin && !isChecker) {
      return NextResponse.json({
        success: false,
        error: 'Forbidden',
        message: 'Bạn không có quyền điểm danh cho sự kiện này. Chỉ CTV quét mã, BTC sự kiện, hoặc Admin mới được sử dụng.'
      }, { status: 403 });
    }

    if (participate_role !== 'participant' && !isSuperOrEventAdmin) {
      return NextResponse.json({
        success: false,
        error: 'Forbidden',
        message: 'Tài khoản Checker chỉ có quyền điểm danh Người tham gia. Quyền điểm danh Ban tổ chức / Tình nguyện viên thuộc về Quản trị viên sự kiện.'
      }, { status: 403 });
    }

    // Check cache for event + meta (same event for every scan, rarely changes)
    const cachedEvent = checkinEventCache.get(event_id);
    let event: any, eventErr: any, meta: any;

    const [
      studentResult,
      regResult,
      registrationExtras,
      ...eventResults
    ] = await Promise.all([
      supabase
        .from('users')
        .select('mssv, full_name, class_id, email')
        .eq('mssv', mssv)
        .maybeSingle(),
      supabase
        .from('event_registrations')
        .select('id, role_type, attended')
        .eq('event_id', event_id)
        .eq('mssv', mssv)
        .maybeSingle(),
      getCachedRegistrationExtras(supabase, event_id),
      // Only fetch event + meta if cache expired
      ...(cachedEvent && Date.now() - cachedEvent.ts < CHECKIN_CACHE_TTL
        ? []
        : [
            supabase
              .from('events')
              .select('event_id, event_name, status, event_date, start_time, end_time')
              .eq('event_id', event_id)
              .maybeSingle(),
            getEventMeta(supabase, event_id),
          ]),
    ]);

    const { data: student } = studentResult;
    const { data: regData } = regResult;

    if (cachedEvent && Date.now() - cachedEvent.ts < CHECKIN_CACHE_TTL) {
      event = cachedEvent.data;
      meta = cachedEvent.meta;
    } else {
      const eventResult = eventResults[0] as any;
      event = eventResult?.data;
      eventErr = eventResult?.error;
      meta = eventResults[1] as any || {};
      // Save to cache (bounded)
      if (event) {
        checkinEventCache.set(event_id, { data: event, meta, ts: Date.now() });
        trimCache(checkinEventCache);
      }
    }




    if (!event) {
      return NextResponse.json({ success: false, error: 'Not Found', message: 'Sự kiện không tồn tại' }, { status: 404 });
    }

    const eventWithSessions = { ...event, sessions: meta?.sessions || [] };
    if (!isSuperOrEventAdmin && (event.status !== 'active' || isEventPastDeadline(eventWithSessions))) {
      return NextResponse.json({ success: false, error: 'Bad Request', message: 'Sự kiện đã đóng hoặc đã kết thúc điểm danh (quá 1 giờ sau khi kết thúc)' }, { status: 400 });
    }

    let finalStudent: any = student;
    const masterStudent = getMasterStudentByMssv(mssv);
    if (finalStudent && masterStudent) {
      if (isPlaceholderName(finalStudent.full_name, mssv) && masterStudent.full_name) {
        finalStudent.full_name = masterStudent.full_name;
      }
      if (isPlaceholderClass(finalStudent.class_id) && masterStudent.class_id) {
        finalStudent.class_id = masterStudent.class_id;
      }
    }
    if (!finalStudent) {
      if (isSuperOrEventAdmin || masterStudent) {
        finalStudent = {
          mssv,
          full_name: masterStudent?.full_name || '',
          class_id: masterStudent?.class_id || '',
          email: `${mssv.toLowerCase()}@student.ptithcm.edu.vn`,
        };
        try {
          await supabase.from('users').upsert(finalStudent, { onConflict: 'mssv', ignoreDuplicates: !masterStudent });
        } catch {}
      } else {
        return NextResponse.json({
          success: false,
          error: 'Not Found',
          message: `Không tìm thấy sinh viên có MSSV "${mssv}" trong hệ thống`,
        }, { status: 404 });
      }
    }

    // Check phone number requirement (fast path from local store, DB fallback only if missing)
    // Chạy song song với truy vấn vai trò BTC/Admin của sinh viên để giảm số vòng chờ DB.
    const studentEmailForLookup = finalStudent.email || `${mssv.toLowerCase()}@student.ptithcm.edu.vn`;
    const staffRolePromise = getCachedStaffRole(supabase, event_id, studentEmailForLookup);

    let studentPhone = (finalStudent.phone || '').trim();
    if (!studentPhone || studentPhone.length < 8) {
      const studentEmail = studentEmailForLookup;
      const localProfile = typeof getUserProfileExtra === 'function'
        ? getUserProfileExtra(studentEmail) || getUserProfileExtra(mssv)
        : null;
      const localPhone = (localProfile?.phone || '').trim();
      if (localPhone.length >= 8) {
        studentPhone = localPhone;
      } else {
        const profileExtra =
          (typeof getUserProfileExtraWithFallback === 'function'
            ? await getUserProfileExtraWithFallback(supabase, studentEmail, mssv)
            : null) || localProfile;
        studentPhone = (profileExtra?.phone || '').trim();
      }
    }

    if (!studentPhone || studentPhone.length < 8) {
      await staffRolePromise.catch(() => false);
      return NextResponse.json({
        success: false,
        error: `📱 Sinh viên ${finalStudent.full_name || mssv} (${mssv}) chưa cập nhật SĐT!\n\n👉 Hướng dẫn sinh viên:\n1. Mở trang web hệ thống trên điện thoại\n2. Bấm vào ảnh đại diện → "Hồ Sơ Cá Nhân"\n3. Nhập Số Điện Thoại / Zalo\n4. Bấm "Lưu" rồi quay lại quét mã để điểm danh`,
        require_phone: true,
      }, { status: 400 });
    }

    // ── Enforce Max Participants Capacity (atomic via RPC or fallback) ──
    const maxParticipants = meta.max_participants || 0;

    // ── Determine which session to check in for ──
    const sessions = meta.sessions || [];
    let targetSessionId = session_id || '';
    let matchedSessionName = 'Buổi chính';
    let activeSession: any = null;

    if (sessions.length > 0) {
      if (targetSessionId) {
        activeSession = sessions.find((s: any) => s.id === targetSessionId) || null;
        if (activeSession) matchedSessionName = activeSession.name;
      } else {
        const nowDateStr = getVietnamDateString(0);
        const nowHHMM = getVietnamHHMM();

        let bestSession: typeof sessions[0] | null = null;
        for (const s of sessions) {
          const sDate = s.session_date || '';
          const sStart = s.start_time || '00:00';
          const sEnd = s.end_time || '23:59';
          const endHour = parseInt(sEnd.split(':')[0], 10) + 1;
          const bufferedEnd = `${String(Math.min(endHour, 23)).padStart(2, '0')}:${sEnd.split(':')[1] || '00'}`;
          if (sDate === nowDateStr && nowHHMM >= sStart && nowHHMM <= bufferedEnd) {
            bestSession = s;
            break;
          }
        }
        if (!bestSession) bestSession = sessions.find((s: any) => s.session_date === nowDateStr) || null;
        if (!bestSession) bestSession = sessions[0];

        activeSession = bestSession;
        targetSessionId = bestSession.id;
        matchedSessionName = bestSession.name;
      }
    }

    const isInternalSession = activeSession?.session_type === 'internal';

    // Check early-checkin timing against the resolved activeSession (falling back to event schedule)
    const scheduleToCheck = activeSession?.session_date
      ? {
          ...event,
          event_date: activeSession.session_date,
          start_time: activeSession.start_time || event.start_time,
        }
      : event;
    if (
      !isSuperOrEventAdmin &&
      typeof isEventTooEarlyForCheckin === 'function' &&
      isEventTooEarlyForCheckin(scheduleToCheck, Date.now(), 15)
    ) {
      const earliestTime =
        (typeof getEarliestCheckinTime === 'function' ? getEarliestCheckinTime(scheduleToCheck, 15) : null) ||
        '15 phút trước giờ diễn ra';
      return NextResponse.json({
        success: false,
        error: 'Bad Request',
        message: `⏳ Chưa đến giờ điểm danh! Cổng điểm danh sẽ tự động mở lúc ${earliestTime} (trước giờ bắt đầu 15 phút).`,
      }, { status: 400 });
    }

    // ── Verify student's registered role & CTV / BTC status ──
    const registeredRole = regData?.role_type || null;

    // Check if student is an approved volunteer in registration extras (strictly excludes participants & pending/rejected CTV)
    let isAcceptedVolunteer = false;
    try {
      const studentExtra = (registrationExtras || {})[mssv.toUpperCase().trim()];
      isAcceptedVolunteer =
        typeof isApprovedVolunteer === 'function'
          ? isApprovedVolunteer(registeredRole, studentExtra)
          : Boolean(registeredRole === 'volunteer' && studentExtra?.review_status === 'accepted');
    } catch {}

    // Check if student is an organizer/admin in event_roles (đã chạy song song với kiểm tra SĐT)
    const isEventOrganizerStaff = await staffRolePromise.catch(() => false);

    const isVolunteer = isAcceptedVolunteer;
    const isOrganizer = registeredRole === 'organizer' || isEventOrganizerStaff;

    // Auto-resolve checkin role: prioritize actual volunteer/organizer qualification
    let resolvedCheckinRole = participate_role;
    if (isOrganizer) {
      resolvedCheckinRole = 'organizer';
    } else if (isVolunteer) {
      resolvedCheckinRole = 'volunteer';
    }

    // ── Enforce Internal Session: BTC & CTV ONLY! ──
    if (isInternalSession) {
      if (!isVolunteer && !isOrganizer) {
        return NextResponse.json({
          success: false,
          error: 'Internal Session Only',
          message: `🚫 Ca "${matchedSessionName}" là ca nội bộ chuẩn bị của Ban Tổ Chức & Cộng Tác Viên. Sinh viên ${finalStudent.full_name || mssv} (${mssv}) không có tên trong danh sách CTV / BTC của sự kiện.`,
        }, { status: 400 });
      }
      // Guaranteed volunteer or organizer role for internal session
      resolvedCheckinRole = isOrganizer ? 'organizer' : 'volunteer';
    } else {
      // Non-internal session (Public / Participant session)
      if (meta.require_registration !== false) {
        if (!regData && !isVolunteer && !isOrganizer) {
          return NextResponse.json({
            success: false,
            error: 'Not Registered',
            message: `🚫 Sinh viên ${finalStudent.full_name || mssv} (${mssv}) CHƯA ĐĂNG KÝ tham gia sự kiện này. Yêu cầu sinh viên đăng ký trước khi điểm danh.`,
            require_registration: true,
          }, { status: 400 });
        }

        // If registered strictly as a regular participant, block scanning as organizer/volunteer unless staff
        if (registeredRole === 'participant' && !isVolunteer && !isOrganizer) {
          if (!isSuperOrEventAdmin && participate_role !== 'participant') {
            const roleLabels: Record<string, string> = {
              participant: 'Người tham gia',
              volunteer: 'Cộng tác viên',
              organizer: 'Ban tổ chức',
            };
            return NextResponse.json({
              success: false,
              error: 'Role Mismatch',
              message: `⚠️ Sinh viên ${finalStudent.full_name || mssv} (${mssv}) đăng ký vai trò "Người tham gia", không thể điểm danh với vai trò "${roleLabels[participate_role] || participate_role}".`,
            }, { status: 400 });
          }
          resolvedCheckinRole = 'participant';
        }
      }
    }

    // ── Giới hạn số lượng chỉ áp dụng cho NGƯỜI THAM GIA vãng lai (không có đăng ký) ──
    // - Người đã đăng ký đã được giữ chỗ lúc đăng ký (cổng đăng ký đã chặn khi đủ).
    // - CTV / BTC có hạn mức riêng, không tính vào sức chứa của khán giả.
    // - Kiểm tra sức chứa nguyên tử ngay bên trong RPC `checkin_atomic` (pg_advisory_xact_lock).
    const capacityApplies =
      !isSuperAdmin && maxParticipants > 0 && resolvedCheckinRole === 'participant' && !regData;
    const verifiedCheckedBy = userEmail || 'Scanner';
    const hasMultiSessions = Boolean(targetSessionId && sessions.length > 0);

    // ── Atomic Check-in via PostgreSQL RPC (both multi-session and single-session events) ──
    const atomicResult = await checkinAtomic(supabase, {
      event_id: event_id,
      session_id: hasMultiSessions ? targetSessionId : '__single__',
      session_name: matchedSessionName,
      mssv,
      role: resolvedCheckinRole,
      checked_by: verifiedCheckedBy,
      max_participants: capacityApplies ? maxParticipants : 0,
    });

    if (atomicResult.error === 'RPC_NOT_AVAILABLE') {
      // Fallback when RPC is unavailable (e.g. unit-test mocks without supabase.rpc)
      if (capacityApplies) {
        const { count: participantCheckins } = await supabase
          .from('check_ins')
          .select('*', { count: 'exact', head: true })
          .eq('event_id', event_id)
          .eq('participate_role', 'participant');
        if ((participantCheckins || 0) >= maxParticipants) {
          return NextResponse.json({
            success: false, error: 'Capacity Full',
            message: `🚫 Sự kiện đã ĐẦY (${participantCheckins}/${maxParticipants} người tham gia). Chỉ Admin Tổng mới có quyền bổ sung thêm.`,
          }, { status: 400 });
        }
      }

      if (hasMultiSessions) {
        let hasCheckedInThisSession = false;

        const fallbackChecks = await Promise.all([
          Promise.resolve({ count: 0 }),
          Promise.resolve(
            supabase.from('session_checkins').select('id').eq('event_id', event_id)
              .eq('session_id', targetSessionId).eq('mssv', mssv).maybeSingle()
          ).catch(async () => {
            const all = await getSessionCheckIns(supabase, event_id);
            return { data: all.some(c => c.session_id === targetSessionId && c.mssv.toUpperCase() === mssv.toUpperCase()) ? { id: true } : null };
          }),
        ]);

        hasCheckedInThisSession = !!(fallbackChecks[1]?.data);

        if (hasCheckedInThisSession) {
          return NextResponse.json({
            success: false, error: 'Conflict',
            message: `Sinh viên ${mssv} đã được điểm danh "${matchedSessionName}" trước đó rồi!`,
            is_duplicate: true, session_name: matchedSessionName,
          }, { status: 409 });
        }

        await saveSessionCheckIn(supabase, {
          event_id, session_id: targetSessionId, session_name: matchedSessionName,
          mssv, participate_role: resolvedCheckinRole, checked_at: new Date().toISOString(),
          checked_by: verifiedCheckedBy,
        });

        try {
          await supabase.from('check_ins').upsert(
            { event_id, mssv, participate_role: resolvedCheckinRole, checked_by: verifiedCheckedBy },
            { onConflict: 'event_id,mssv' }
          );
        } catch {}
      } else {
        const { error: insertError } = await supabase
          .from('check_ins')
          .insert({
            mssv, event_id, participate_role: resolvedCheckinRole,
            checked_by: verifiedCheckedBy,
          });

        if (insertError) {
          if (insertError.code === '23505') {
            const { data: existing } = await supabase
              .from('check_ins')
              .select('created_at')
              .eq('mssv', mssv)
              .eq('event_id', event_id)
              .maybeSingle();

            return NextResponse.json({
              success: false, error: 'Conflict',
              message: `Sinh viên ${mssv} đã được điểm danh trước đó!`,
              checked_at: existing?.created_at,
            }, { status: 409 });
          }
          return NextResponse.json({
            success: false, error: 'Database Error',
            message: `Lỗi ghi nhận điểm danh: ${insertError.message}`,
          }, { status: 500 });
        }
      }
    } else if (!atomicResult.success) {
      const status = atomicResult.is_duplicate ? 409 : 400;
      return NextResponse.json({
        success: false,
        error: atomicResult.is_duplicate ? 'Conflict' : 'Capacity Full',
        message: atomicResult.is_duplicate
          ? hasMultiSessions
            ? `Sinh viên ${mssv} đã được điểm danh "${matchedSessionName}" trước đó rồi!`
            : `Sinh viên ${mssv} đã được điểm danh trước đó!`
          : atomicResult.is_full
            ? `🚫 Sự kiện đã ĐẦY (${atomicResult.current_count ?? maxParticipants}/${maxParticipants} người tham gia). Chỉ Admin Tổng mới có quyền bổ sung thêm.`
            : atomicResult.error || 'Lỗi điểm danh',
        is_duplicate: atomicResult.is_duplicate || false,
        ...(atomicResult.checked_at ? { checked_at: atomicResult.checked_at } : {}),
        ...(hasMultiSessions ? { session_name: matchedSessionName } : {}),
      }, { status });
    }

    // Synchronize event_registrations attended status asynchronously if needed
    if (regData) {
      if (!regData.attended) {
        Promise.resolve(
          supabase
            .from('event_registrations')
            .update({ attended: true })
            .eq('event_id', event_id)
            .eq('mssv', mssv)
        ).catch((syncErr: any) => {
          console.warn('Could not sync event_registrations in checkin:', syncErr);
        });
      }
    } else if (meta.require_registration === false) {
      Promise.resolve(
        supabase
          .from('event_registrations')
          .insert({
            event_id,
            email: finalStudent.email || `${mssv.toLowerCase()}@student.ptithcm.edu.vn`,
            mssv,
            full_name: finalStudent.full_name || mssv,
            class_id: finalStudent.class_id || 'PTIT-HCM',
            role_type: resolvedCheckinRole,
            attended: true,
          })
      ).catch((syncErr: any) => {
        console.warn('Could not insert event_registrations in checkin:', syncErr);
      });
    }

    const attendancePolicy = resolveEventAttendancePolicy(event, meta);
    const pendingSuffix = attendancePolicy.attendance_finalized
      ? ''
      : ' (Tạm tính — sẽ tính chính thức sau khi đơn vị nộp và ĐTN xác nhận Báo cáo tổng kết)';

    return NextResponse.json({
      success: true,
      data: {
        student: finalStudent,
        checkin_time: new Date().toISOString(),
        session_name: matchedSessionName,
        attendance_finalized: attendancePolicy.attendance_finalized,
        final_report_status: attendancePolicy.final_report_status,
      },
      message: sessions.length > 0
        ? `Đã điểm danh thành công "${matchedSessionName}" cho sinh viên ${finalStudent.full_name} (${mssv})!${pendingSuffix}`
        : `Đã điểm danh thành công cho sinh viên ${finalStudent.full_name} (${mssv})!${pendingSuffix}`,
    });

  } catch (err: any) {
    return NextResponse.json({ success: false, error: 'Internal Error', message: err?.message || 'Lỗi xử lý điểm danh' }, { status: 500 });
  }
}
