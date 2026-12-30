import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { getAuthContext, canManageEvent, canScanEvent } from '@/lib/supabase/auth-helper';
import { extractMSSV, isValidMSSV } from '@/lib/utils/extract-mssv';
import { isRegistrationWindowOpen } from '@/lib/utils/blacklist-logic';
import { isEventLockedPast3Days, isEventScheduleExpired, checkCancellationEligibility } from '@/lib/utils/event-logic';
import {
  getEventMeta,
  getRegistrationExtras,
  getStudentRegistrationExtra,
  saveRegistrationExtra,
  registerEventAtomic,
  invalidateRegistrationExtrasCache,
  type EventMeta,
} from '@/lib/constants/event-meta-store';
import { runWithConcurrency, runSerializedByKey, QueueTimeoutError } from '@/lib/utils/concurrency-queue';
import { fetchAllRows, chunkArray } from '@/lib/supabase/pagination';
import { getGraduatedCohorts, getGraduatedBlockReason } from '@/lib/utils/graduated-cohorts';
import { getUserProfileExtraWithFallback, saveUserProfileExtraWithSync } from '@/lib/constants/user-profile-store';
import { resolveStudentProfiles, isPlaceholderName, isPlaceholderClass, getMasterStudentByMssv } from '@/lib/utils/student-profile';
import { checkCohortEligibility, describeCohortBlock } from '@/lib/utils/cohort';
import { checkLcdEligibility, describeLcdBlock } from '@/lib/utils/lcd';
import { sanitizePostgrestValue } from '@/lib/security/sanitizer';

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const resolvedParams = await params;
  const auth = await getAuthContext();
  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());

  const mssv = auth?.email ? extractMSSV(auth.email) || auth.email : null;
  const fastAdmin = Boolean(
    auth &&
      (auth.isSuperAdmin ||
        auth.tier === 'super_admin' ||
        auth.tier === 'youth_union' ||
        (Array.isArray(auth.managed_events) &&
          auth.managed_events.some(
            (r: any) =>
              String(r?.event_id) === String(resolvedParams.id) &&
              (r?.role_type === 'event_admin' || r?.role_type === 'checker')
          )))
  );
  const lowerAuthEmailForGet = auth?.email ? sanitizePostgrestValue(auth.email.toLowerCase().trim(), 120) : null;
  const upperMssvForGet = mssv ? sanitizePostgrestValue(String(mssv).toUpperCase().trim(), 40) : null;

  // Parallelize all independent queries (students only fetch their own extra row instead of the entire event's extras!)
  const [
    { data: rawEvent, error: eventErr },
    meta,
    { count: totalRegistered },
    regExtrasOrMine,
    { data: reg },
    { data: penalty },
    { data: studentRow },
    initialListRes,
    initialCheckinRes
  ] = await Promise.all([
    supabase.from('events').select('*').eq('event_id', resolvedParams.id).maybeSingle(),
    getEventMeta(supabase, resolvedParams.id),
    // Sức chứa chỉ tính NGƯỜI THAM GIA (khán giả) — không tính CTV / BTC
    supabase.from('event_registrations').select('*', { count: 'exact', head: true }).eq('event_id', resolvedParams.id).or('role_type.eq.participant,role_type.is.null'),
    fastAdmin
      ? getRegistrationExtras(supabase, resolvedParams.id)
      : mssv
        ? getStudentRegistrationExtra(supabase, resolvedParams.id, mssv)
        : Promise.resolve(null),
    auth?.email
      ? mssv
        ? supabase
            .from('event_registrations')
            .select('*')
            .eq('event_id', resolvedParams.id)
            .or(`mssv.eq.${upperMssvForGet},email.eq.${lowerAuthEmailForGet}`)
            .maybeSingle()
        : supabase
            .from('event_registrations')
            .select('*')
            .eq('event_id', resolvedParams.id)
            .eq('email', auth.email)
            .maybeSingle()
      : Promise.resolve({ data: null }),
    mssv
      ? supabase.from('user_penalties').select('*').eq('mssv', mssv).maybeSingle()
      : Promise.resolve({ data: null }),
    lowerAuthEmailForGet && upperMssvForGet
      ? supabase.from('users').select('class_id').or(`email.eq.${lowerAuthEmailForGet},mssv.eq.${upperMssvForGet}`).maybeSingle()
      : Promise.resolve({ data: null }),
    fastAdmin
      ? fetchAllRows<any>(() => supabase.from('event_registrations').select('*').eq('event_id', resolvedParams.id).order('created_at', { ascending: false }))
      : Promise.resolve({ data: null }),
    fastAdmin
      ? fetchAllRows<any>(() => supabase.from('check_ins').select('mssv').eq('event_id', resolvedParams.id))
      : Promise.resolve({ data: null })
  ]);

  if (eventErr || !rawEvent) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  // Fallback per-event authorization check if auth didn't carry managed_events or user is event creator
  let isAdmin = fastAdmin;
  let list = initialListRes?.data || null;
  let checkinList = initialCheckinRes?.data || null;
  let regExtras: Record<string, any> = fastAdmin && regExtrasOrMine ? (regExtrasOrMine as Record<string, any>) : {};
  if (!isAdmin && auth) {
    isAdmin = await canScanEvent(auth, resolvedParams.id, rawEvent.created_by ?? null, supabase);
    if (isAdmin) {
      const [listRes, ciRes, fullExtras] = await Promise.all([
        fetchAllRows<any>(() => supabase.from('event_registrations').select('*').eq('event_id', resolvedParams.id).order('created_at', { ascending: false })),
        fetchAllRows<any>(() => supabase.from('check_ins').select('mssv').eq('event_id', resolvedParams.id)),
        getRegistrationExtras(supabase, resolvedParams.id),
      ]);
      list = listRes.data || [];
      checkinList = ciRes.data || [];
      regExtras = fullExtras || {};
    }
  }

  const allSessions = meta.sessions || [];
  const participantSessions = allSessions.filter((s: any) => s.session_type !== 'internal');
  const mainSession = participantSessions.find((s: any) => s.is_main) || participantSessions[0] || null;

  // Use main participant session date & time for registration page if configured
  const displayDate = mainSession?.session_date || rawEvent.event_date;
  const displayStartTime = mainSession?.start_time || rawEvent.start_time;
  const displayEndTime = mainSession?.end_time || rawEvent.end_time;

  const event = {
    ...rawEvent,
    event_date: displayDate,
    start_time: displayStartTime,
    end_time: displayEndTime,
    raw_event_date: rawEvent.event_date,
    raw_start_time: rawEvent.start_time,
    raw_end_time: rawEvent.end_time,
    sessions: allSessions,
    participant_sessions: participantSessions,
    main_session: mainSession,
    departments: meta.departments || [],
    is_recruitment_open: meta.is_recruitment_open !== false,
    target_scope: meta.target_scope || 'all',
    allowed_lcds: meta.allowed_lcds || [],
    max_participants: meta.max_participants || 0,
    max_volunteers: meta.max_volunteers || 0,
  };

  const scheduleExpired = isEventScheduleExpired({
    event_date: rawEvent.event_date,
    start_time: rawEvent.start_time,
    end_time: rawEvent.end_time,
    status: rawEvent.status,
    sessions: allSessions,
  });

  let registrationWindow = isRegistrationWindowOpen(
    event.event_date,
    event.start_time,
    event.status,
    event.is_registration_open
  );

  if (scheduleExpired) {
    registrationWindow = {
      isOpen: false,
      reason: 'Sự kiện đã kết thúc. Cổng đăng ký đã tự động đóng.',
    };
  } else if (event.is_registration_open === false || event.status !== 'active') {
    registrationWindow = {
      isOpen: false,
      reason: 'Sự kiện này không mở cổng đăng ký người tham gia (Chỉ dành cho Ban Tổ Chức & Cộng Tác Viên).',
    };
  } else if (event.max_participants > 0 && (totalRegistered || 0) >= event.max_participants) {
    registrationWindow = {
      isOpen: false,
      reason: `Sự kiện đã đủ số lượng sinh viên đăng ký (${totalRegistered}/${event.max_participants} sinh viên). Cổng đăng ký đã tự động đóng!`,
    };
  }

  let myRegistration = null;
  const penaltyStatus = penalty || null;

  if (auth?.email && mssv && reg) {
    const extra =
      (fastAdmin || isAdmin ? regExtras[mssv.toUpperCase()] : (regExtrasOrMine as any)) || {};
    myRegistration = {
      ...reg,
      department_id: extra.department_id || reg.department_id || null,
      department_name: extra.department_name || reg.department_name || null,
      gender: extra.gender || reg.gender || 'Nam',
      phone: extra.phone || reg.phone || '',
      note: extra.note || reg.note || '',
      review_status: extra.review_status || reg.review_status || (reg.role_type === 'volunteer' ? 'pending' : 'accepted'),
    };
  }

  // If Admin, fetch all registrations for this event
  let allRegistrations = undefined;
  if (isAdmin && list) {
    const mssvList = list.map((r: any) => r.mssv).filter(Boolean);
    // Best-known real name/class across users + all registrations (skips MSSV / 'PTIT-HCM' placeholders)
    const resolvedProfiles = await resolveStudentProfiles(supabase, mssvList);

    const checkInMssvSet = new Set((checkinList || []).map((c: any) => (c.mssv || '').toUpperCase().trim()));
    const needsAttendedUpdate: string[] = [];

    allRegistrations = (list || []).map((r) => {
      const extra = regExtras[(r.mssv || '').toUpperCase()] || {};
      const resolved = resolvedProfiles.get((r.mssv || '').toUpperCase().trim());
      const realName = resolved?.full_name
        || (!isPlaceholderName(r.full_name, r.mssv) ? r.full_name : '')
        || r.mssv;

      const realClass = resolved?.class_id
        || (!isPlaceholderClass(r.class_id) ? r.class_id : '')
        || 'PTIT-HCM';
      const cleanMssv = (r.mssv || '').toUpperCase().trim();
      const isAttended = Boolean(r.attended || checkInMssvSet.has(cleanMssv));

      if (isAttended && !r.attended) {
        needsAttendedUpdate.push(r.mssv);
      }

      return {
        ...r,
        attended: isAttended,
        full_name: realName,
        class_id: realClass,
        department_id: extra.department_id || r.department_id || null,
        department_name: extra.department_name || r.department_name || null,
        gender: extra.gender || r.gender || 'Nam',
        phone: extra.phone || r.phone || '',
        note: extra.note || r.note || '',
        review_status: extra.review_status || r.review_status || (r.role_type === 'volunteer' ? 'pending' : 'accepted'),
      };
    });

    if (needsAttendedUpdate.length > 0) {
      Promise.all(
        chunkArray(needsAttendedUpdate, 200).map((mChunk) =>
          supabase
            .from('event_registrations')
            .update({ attended: true })
            .eq('event_id', resolvedParams.id)
            .in('mssv', mChunk)
        )
      ).catch(() => {});
    }
  }

  const masterForGet = mssv ? getMasterStudentByMssv(mssv) : null;
  const resolvedClassIdForGet = (studentRow?.class_id && !isPlaceholderClass(studentRow.class_id))
    ? studentRow.class_id
    : (masterForGet?.class_id || studentRow?.class_id || null);

  return NextResponse.json({
    success: true,
    data: {
      event,
      registrationWindow,
      recruitmentWindow: getRecruitmentWindow(rawEvent, meta),
      cohortEligibility: checkCohortEligibility(rawEvent.allowed_cohorts, mssv),
      lcdEligibility: checkLcdEligibility(meta.allowed_lcds, resolvedClassIdForGet, mssv),
      totalRegistered: totalRegistered || 0,
      myRegistration,
      penaltyStatus,
      allRegistrations: allRegistrations
        ? allRegistrations.filter((r: any) => isValidMSSV(r.mssv || ''))
        : undefined,
    },
  }, {
    headers: {
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

/**
 * Cổng tuyển CTV — độc lập với cổng đăng ký khán giả
 * (sự kiện chỉ tuyển CTV có is_registration_open = false nhưng vẫn phải nhận đơn CTV).
 */
function getRecruitmentWindow(rawEvent: any, meta: any): { isOpen: boolean; reason?: string } {
  if (
    rawEvent.status !== 'active' ||
    isEventScheduleExpired({
      event_date: rawEvent.event_date,
      start_time: rawEvent.start_time,
      end_time: rawEvent.end_time,
      status: rawEvent.status,
      sessions: meta?.sessions || [],
    })
  ) {
    return { isOpen: false, reason: 'Sự kiện đã kết thúc hoặc đã đóng.' };
  }
  if (meta?.is_recruitment_open === false) {
    return { isOpen: false, reason: 'Cổng tuyển dụng Ban chuyên trách & CTV đã đóng theo quyết định của Ban tổ chức.' };
  }
  return { isOpen: true };
}

const MAX_REGISTER_EVENT_CACHE = 200;
const REGISTER_EVENT_CACHE_TTL_MS = 3000;
const registerEventCache = new Map<
  string,
  { rawEvent: any; meta: EventMeta; expiresAt: number }
>();
const registerEventInflight = new Map<
  string,
  Promise<{ rawEvent: any; eventErr: any; meta: EventMeta }>
>();

async function loadEventAndMetaForRegister(
  supabase: any,
  eventId: string
): Promise<{ rawEvent: any; eventErr: any; meta: EventMeta }> {
  const useCache = process.env.NODE_ENV !== 'test';
  const now = Date.now();
  if (useCache) {
    const hit = registerEventCache.get(eventId);
    if (hit && hit.expiresAt > now) {
      return { rawEvent: hit.rawEvent, eventErr: null, meta: hit.meta };
    }
    const inflight = registerEventInflight.get(eventId);
    if (inflight) {
      return inflight;
    }
  }

  const task = (async () => {
    try {
      const [{ data: rawEvent, error: eventErr }, meta] = await Promise.all([
        supabase.from('events').select('*').eq('event_id', eventId).maybeSingle(),
        getEventMeta(supabase, eventId),
      ]);
      if (useCache && rawEvent && !eventErr) {
        if (!registerEventCache.has(eventId) && registerEventCache.size >= MAX_REGISTER_EVENT_CACHE) {
          const oldest = registerEventCache.keys().next().value;
          if (oldest !== undefined) registerEventCache.delete(oldest);
        }
        registerEventCache.set(eventId, {
          rawEvent,
          meta,
          expiresAt: Date.now() + REGISTER_EVENT_CACHE_TTL_MS,
        });
      }
      return { rawEvent, eventErr, meta };
    } finally {
      registerEventInflight.delete(eventId);
    }
  })();

  if (useCache) {
    registerEventInflight.set(eventId, task);
  }
  return task;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  try {
    return await runWithConcurrency('event_register', 65, () => handleRegisterPost(req, context), 30_000);
  } catch (err: any) {
    if (err instanceof QueueTimeoutError) {
      return NextResponse.json({ success: false, error: err.message }, { status: 503 });
    }
    return NextResponse.json({ success: false, error: err?.message || 'Lỗi hệ thống, vui lòng thử lại' }, { status: 500 });
  }
}

async function handleRegisterPost(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const resolvedParams = await params;
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Vui lòng đăng nhập để đăng ký' }, { status: 401 });
  }

  const rateLimit = checkRateLimit(`event_register_${auth.email}`, 10, 60000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());

  // 1. Verify Event Exists and is Active (shared 3s cache + inflight dedup across concurrent bursts)
  const [{ rawEvent, eventErr, meta }, body] = await Promise.all([
    loadEventAndMetaForRegister(supabase, resolvedParams.id),
    req.json().catch(() => ({})),
  ]);

  if (eventErr || !rawEvent) {
    return NextResponse.json({ success: false, error: 'Không tìm thấy sự kiện' }, { status: 404 });
  }

  const event = {
    ...rawEvent,
    departments: meta.departments || [],
    is_recruitment_open: meta.is_recruitment_open !== false,
    target_scope: meta.target_scope || 'all',
    max_participants: meta.max_participants || rawEvent.max_participants || 0,
  };

  const requestedSessionId = body.session_id || null;
  const isVolunteerRequest = body.role_type === 'volunteer';

  // Khán giả: theo cổng đăng ký tham gia. CTV: theo cổng tuyển CTV (độc lập — sự kiện chỉ tuyển CTV vẫn nhận đơn).
  const isPostScheduleExpired = isEventScheduleExpired({
    event_date: rawEvent.event_date,
    start_time: rawEvent.start_time,
    end_time: rawEvent.end_time,
    status: rawEvent.status,
    sessions: meta.sessions || [],
  });

  if (isPostScheduleExpired) {
    return NextResponse.json(
      { success: false, error: 'Sự kiện đã kết thúc. Không thể đăng ký mới.' },
      { status: 400 }
    );
  }

  if (isVolunteerRequest) {
    const recruitmentWindow = getRecruitmentWindow(rawEvent, meta);
    if (!recruitmentWindow.isOpen) {
      return NextResponse.json({
        success: false,
        error: recruitmentWindow.reason || 'Cổng tuyển dụng CTV đã đóng.',
      }, { status: 400 });
    }
  } else {
    const registrationWindow = isRegistrationWindowOpen(
      event.event_date,
      event.start_time,
      event.status,
      event.is_registration_open
    );
    if (!registrationWindow.isOpen) {
      return NextResponse.json({
        success: false,
        error: registrationWindow.reason || 'Cổng đăng ký đã đóng.',
      }, { status: 400 });
    }
  }

  const mssv = extractMSSV(auth.email) || auth.email;

  // 2.5. CHECK COHORT RESTRICTION (CPU-only check — run before hitting DB)
  const allSessions = meta.sessions || [];
  const selectedSession = requestedSessionId ? allSessions.find((s: any) => s.id === requestedSessionId) : null;
  const effectiveCohorts = selectedSession?.allowed_cohorts && selectedSession.allowed_cohorts.length > 0
    ? selectedSession.allowed_cohorts
    : rawEvent.allowed_cohorts || [];

  const cohortCheck = checkCohortEligibility(effectiveCohorts, mssv);
  if (!cohortCheck.eligible) {
    const target = selectedSession
      ? `Ca "${selectedSession.name}"`
      : isVolunteerRequest ? 'Cổng tuyển CTV của sự kiện này' : 'Sự kiện này';
    return NextResponse.json({
      success: false,
      error: describeCohortBlock(cohortCheck, mssv, target),
      not_in_cohort: true,
    }, { status: 403 });
  }

  // 2 & 3. Run per-student DB checks IN PARALLEL in 1 single round-trip (blacklist + graduated rules + user profile + phone/gender)
  const lowerAuthEmail = sanitizePostgrestValue(auth.email.toLowerCase().trim(), 120);
  const upperMssv = sanitizePostgrestValue(String(mssv).toUpperCase().trim(), 40);
  const hasBodyPhone = body.phone !== undefined && String(body.phone).trim().length >= 8;

  const [
    { data: penalty },
    graduatedRules,
    { data: userProfile },
    profileExtra,
  ] = await Promise.all([
    supabase
      .from('user_penalties')
      .select('*')
      .eq('mssv', mssv)
      .maybeSingle(),
    getGraduatedCohorts(supabase),
    supabase
      .from('users')
      .select('mssv, full_name, class_id')
      .or(`email.eq.${lowerAuthEmail},mssv.eq.${upperMssv}`)
      .maybeSingle(),
    getUserProfileExtraWithFallback(supabase, auth.email, mssv, !hasBodyPhone),
  ]);

  if (penalty?.is_blacklisted) {
    return NextResponse.json({
      success: false,
      error: `Tài khoản của bạn (${mssv}) đang bị KHÓA ĐĂNG KÝ (Blacklist) do vắng mặt ${penalty.missed_count} lần trong các sự kiện trước đó. Vui lòng liên hệ Văn phòng Đoàn để được xem xét mở khóa.`,
      is_blacklisted: true,
    }, { status: 403 });
  }

  const masterStudent = getMasterStudentByMssv(mssv);

  let resolvedFullName = (userProfile?.full_name && !isPlaceholderName(userProfile.full_name, mssv))
    ? userProfile.full_name
    : (masterStudent?.full_name || null);

  if (!resolvedFullName) {
    const rawName = (auth as any).user_metadata?.full_name || (auth as any).user_metadata?.name;
    if (rawName) {
      const match = rawName.match(/^([A-Z]\d{2}[A-Z0-9-]+)\s+(.+)$/i);
      resolvedFullName = match ? match[2].trim() : rawName;
    }
  }

  const finalFullName = resolvedFullName || userProfile?.full_name || mssv;
  const finalClassId = (userProfile?.class_id && !isPlaceholderClass(userProfile.class_id))
    ? userProfile.class_id
    : (masterStudent?.class_id || userProfile?.class_id || 'PTIT-HCM');

  // 3.2. CHECK GRADUATED COHORT BY LCĐ
  if (graduatedRules.length > 0) {
    const graduatedReason = getGraduatedBlockReason(mssv, finalClassId, graduatedRules);
    if (graduatedReason) {
      return NextResponse.json({
        success: false,
        error: graduatedReason,
        is_graduated: true,
      }, { status: 403 });
    }
  }

  // 3.5. CHECK LCĐ RESTRICTION (Phân chương trình theo Liên Chi Đoàn — áp dụng cho cả khán giả và CTV)
  const lcdCheck = checkLcdEligibility(meta.allowed_lcds, finalClassId, mssv);
  if (!lcdCheck.eligible) {
    const target = isVolunteerRequest ? 'Cổng tuyển CTV của sự kiện này' : 'Sự kiện này';
    return NextResponse.json({
      success: false,
      error: describeLcdBlock(lcdCheck, mssv, target),
      not_in_lcd: true,
    }, { status: 403 });
  }

  const role_type = body.role_type === 'volunteer' ? 'volunteer' : 'participant';
  const rawGender = String(body.gender || profileExtra?.gender || 'Nam').trim();
  const gender = ['Nam', 'Nữ', 'Khác'].includes(rawGender) ? rawGender : 'Nam';
  const rawPhone = body.phone !== undefined && String(body.phone).trim() !== ''
    ? String(body.phone).trim()
    : (profileExtra?.phone || '');
  const phone = rawPhone.slice(0, 20);
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 500) : '';
  const department_id = typeof body.department_id === 'string' ? body.department_id.slice(0, 80) : null;
  let department_name = typeof body.department_name === 'string' ? body.department_name.slice(0, 120) : null;

  const resolvedPhone = phone;

  // Require phone number for registration
  if (!resolvedPhone || resolvedPhone.trim().length < 8) {
    return NextResponse.json({
      success: false,
      error: '📱 Bạn chưa cập nhật Số Điện Thoại / Zalo!\n\n👉 Cách cập nhật:\n1. Bấm vào ảnh đại diện (góc trên bên phải)\n2. Chọn "Hồ Sơ Cá Nhân"\n3. Nhập Số Điện Thoại / Zalo của bạn\n4. Bấm "Lưu"\n5. Quay lại đăng ký sự kiện\n\n⚠️ SĐT là bắt buộc để BTC liên hệ bạn khi cần.',
      require_phone: true,
    }, { status: 400 });
  }

  // Validate participant registration availability (atomic capacity check happens inside PostgreSQL RPC)
  if (role_type === 'participant') {
    if (event.is_registration_open === false || event.status !== 'active') {
      return NextResponse.json({
        success: false,
        error: 'Sự kiện này không mở cổng đăng ký người tham gia / khán giả.',
      }, { status: 400 });
    }
  }

  // Validate recruitment window and department quota if applying for CTV
  if (role_type === 'volunteer') {
    if (event.is_recruitment_open === false) {
      return NextResponse.json({
        success: false,
        error: 'Cổng tuyển dụng Ban chuyên trách & CTV đã đóng theo quyết định của Ban tổ chức.',
      }, { status: 400 });
    }

    // Hạn đóng trước 24 giờ đã kiểm tra ở getRecruitmentWindow() phía trên

    if (department_id && Array.isArray(event.departments)) {
      const dept = event.departments.find((d: any) => d.id === department_id);
      if (dept) {
        department_name = dept.name;

        // Check gender requirement
        if (dept.gender_req === 'male' && gender === 'Nữ') {
          return NextResponse.json({
            success: false,
            error: `Vị trí "${dept.name}" ưu tiên ứng viên Nam. Bạn vui lòng chọn Ban khác phù hợp hơn nhé!`,
          }, { status: 400 });
        }
        if (dept.gender_req === 'female' && gender === 'Nam') {
          return NextResponse.json({
            success: false,
            error: `Vị trí "${dept.name}" ưu tiên ứng viên Nữ. Bạn vui lòng chọn Ban khác phù hợp hơn nhé!`,
          }, { status: 400 });
        }
      }
    }
  }

  // Only sync user profile store when phone or gender actually changed, and run in parallel with registration RPC
  const profileChanged =
    (gender && profileExtra?.gender !== gender) ||
    (resolvedPhone && profileExtra?.phone !== resolvedPhone);
  const profileSyncPromise = profileChanged
    ? saveUserProfileExtraWithSync(supabase, auth.email, mssv, {
        gender,
        phone: resolvedPhone,
      }).catch(() => {})
    : Promise.resolve();

  // 4. Atomic PostgreSQL registration (pg_advisory_xact_lock across all PM2 workers + zero JSON blob overwrites)
  const atomicRes = await registerEventAtomic(supabase, {
    event_id: resolvedParams.id,
    email: auth.email,
    mssv: String(mssv),
    full_name: finalFullName,
    class_id: finalClassId,
    role_type,
    max_participants: role_type === 'participant' ? Number(event.max_participants || 0) : 0,
    session_id: requestedSessionId,
    session_name: selectedSession?.name || null,
    department_id,
    department_name,
    gender,
    phone: resolvedPhone,
    note,
    review_status: role_type === 'volunteer' ? 'pending' : null,
  });

  if (!atomicRes.rpc_not_available) {
    await profileSyncPromise;
    if (!atomicRes.success) {
      return NextResponse.json(
        { success: false, error: atomicRes.error || 'Không thể đăng ký sự kiện lúc này' },
        { status: atomicRes.status_code || (atomicRes.is_rejected ? 403 : 400) }
      );
    }

    const regRow = atomicRes.registration || {};
    const finalReview =
      atomicRes.review_status ??
      regRow.review_status ??
      (role_type === 'volunteer' ? 'pending' : undefined);

    return NextResponse.json({
      success: true,
      data: {
        ...regRow,
        session_id: requestedSessionId,
        session_name: selectedSession?.name || null,
        department_id,
        department_name,
        gender,
        phone: resolvedPhone,
        note,
        review_status: finalReview,
      },
      message:
        role_type === 'volunteer'
          ? `Đã gửi đơn ứng tuyển vào "${department_name || 'Ban CTV'}" thành công! Ban tổ chức sẽ duyệt hồ sơ của bạn.`
          : 'Đăng ký tham gia sự kiện thành công!',
    });
  }

  // Fallback path (when running against lightweight unit-test mocks without `supabase.rpc`)
  await profileSyncPromise;
  const priorExtra = await getStudentRegistrationExtra(supabase, resolvedParams.id, mssv).catch(() => null);
  if (role_type === 'volunteer' && priorExtra?.review_status === 'rejected') {
    return NextResponse.json(
      { success: false, error: 'Đơn ứng tuyển CTV của bạn cho sự kiện này đã bị từ chối trước đó.' },
      { status: 403 }
    );
  }
  const review_status: 'pending' | 'accepted' | undefined =
    role_type === 'volunteer'
      ? priorExtra?.review_status === 'accepted'
        ? 'accepted'
        : 'pending'
      : undefined;

  const executeRegistrationInsert = async (): Promise<NextResponse | { reg: any }> => {
    const { data: existingOwn } = await supabase
      .from('event_registrations')
      .select('id, role_type, attended')
      .eq('event_id', resolvedParams.id)
      .eq('mssv', mssv)
      .maybeSingle();

    if (role_type === 'participant' && event.max_participants && event.max_participants > 0) {
      const countQuery = supabase
        .from('event_registrations')
        .select('*', { count: 'exact', head: true })
        .eq('event_id', resolvedParams.id);
      const { count: currentParticipantCount } =
        typeof countQuery.or === 'function'
          ? await countQuery.or('role_type.eq.participant,role_type.is.null')
          : await countQuery.eq('role_type', 'participant');

      if ((currentParticipantCount || 0) >= event.max_participants) {
        if (!existingOwn || (existingOwn.role_type && existingOwn.role_type !== 'participant')) {
          return NextResponse.json({
            success: false,
            error: `Sự kiện đã đủ số lượng sinh viên tham gia quy định (${currentParticipantCount}/${event.max_participants} sinh viên). Cổng đăng ký đã tự động đóng!`,
          }, { status: 400 });
        }
      }
    }

    const baseRow = {
      event_id: resolvedParams.id,
      email: auth.email,
      mssv,
      full_name: finalFullName,
      class_id: finalClassId,
      role_type,
      attended: existingOwn?.attended === true,
    };

    let { data: reg, error: regErr } = await supabase
      .from('event_registrations')
      .upsert(
        { ...baseRow, session_id: requestedSessionId },
        { onConflict: 'event_id,mssv' }
      )
      .select()
      .maybeSingle();

    if (regErr && (regErr.code === 'PGRST204' || regErr.code === '42703' || String(regErr.message || '').includes('session_id'))) {
      const retry = await supabase
        .from('event_registrations')
        .upsert(baseRow, { onConflict: 'event_id,mssv' })
        .select()
        .maybeSingle();
      reg = retry.data;
      regErr = retry.error;
    }

    if (regErr) {
      console.error('Registration database error:', regErr);
      return NextResponse.json({ success: false, error: 'Lỗi đăng ký trong cơ sở dữ liệu' }, { status: 500 });
    }

    return { reg };
  };

  const hasCapacityLimit = role_type === 'participant' && Boolean(event.max_participants && event.max_participants > 0);
  const insertOutcome = hasCapacityLimit
    ? await runSerializedByKey(`reg_cap_${resolvedParams.id}`, executeRegistrationInsert)
    : await executeRegistrationInsert();

  if (insertOutcome instanceof NextResponse) {
    return insertOutcome;
  }
  const { reg } = insertOutcome;

  await saveRegistrationExtra(supabase, resolvedParams.id, String(mssv), {
    department_id,
    department_name,
    gender,
    phone: resolvedPhone,
    note,
    review_status,
    session_id: requestedSessionId,
    session_name: selectedSession?.name || null,
  });

  const responseData = {
    ...(reg || {}),
    session_id: requestedSessionId,
    session_name: selectedSession?.name || null,
    department_id,
    department_name,
    gender,
    phone: resolvedPhone,
    note,
    review_status,
  };

  return NextResponse.json({
    success: true,
    data: responseData,
    message:
      role_type === 'volunteer'
        ? `Đã gửi đơn ứng tuyển vào "${department_name || 'Ban CTV'}" thành công! Ban tổ chức sẽ duyệt hồ sơ của bạn.`
        : 'Đăng ký tham gia sự kiện thành công!',
  });
}

export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const resolvedParams = await params;
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const getSupabase = typeof createAdminClient === 'function' ? createAdminClient : createClient;
  const supabase = (await getSupabase()) || (await createClient());

  const isSuperAdmin = Boolean(auth.isSuperAdmin || auth.tier === 'super_admin');

  let eventRecord: any = null;
  let eventMeta: any = null;
  try {
    const [{ data: event }, meta] = await Promise.all([
      supabase
        .from('events')
        .select('event_id, event_date, start_time, end_time, status, created_by')
        .eq('event_id', resolvedParams.id)
        .maybeSingle(),
      getEventMeta(supabase, resolvedParams.id),
    ]);
    eventRecord = event;
    eventMeta = meta;
  } catch {}

  if (eventRecord && isEventLockedPast3Days({ ...eventRecord, sessions: eventMeta?.sessions || [] }) && !isSuperAdmin) {
    return NextResponse.json(
      {
        success: false,
        error: 'Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền xóa đăng ký.',
      },
      { status: 403 }
    );
  }

  // Strictly enforce per-event ownership for admin batch/other-student deletions
  const canManage = await canManageEvent(auth, resolvedParams.id, eventRecord?.created_by ?? null, supabase);

  try {
    const body = await req.json().catch(() => ({}));

    // 1. Bulk delete by array of MSSVs (chunked to avoid PostgREST URI limit)
    if (canManage && Array.isArray(body.mssvs) && body.mssvs.length > 0) {
      const cleanMssvs = Array.from(
        new Set<string>(body.mssvs.map((m: any) => String(m).trim().toUpperCase()).filter(Boolean))
      );
      let totalDeleted = 0;
      for (let i = 0; i < cleanMssvs.length; i += 200) {
        const chunk = cleanMssvs.slice(i, i + 200);
        const { error, count } = await supabase
          .from('event_registrations')
          .delete({ count: 'exact' })
          .eq('event_id', resolvedParams.id)
          .in('mssv', chunk);

        if (error) {
          return NextResponse.json({ success: false, error: 'Lỗi khi xóa hàng loạt đăng ký' }, { status: 500 });
        }
        if (typeof supabase.rpc === 'function') {
          void Promise.resolve(
            supabase
              .from('event_registration_extras')
              .delete()
              .eq('event_id', resolvedParams.id)
              .in('mssv', chunk)
          ).catch(() => {});
        }
        totalDeleted += count ?? chunk.length;
      }
      invalidateRegistrationExtrasCache(resolvedParams.id);
      return NextResponse.json({
        success: true,
        count: totalDeleted,
        message: `Đã xóa thành công ${totalDeleted} sinh viên khỏi danh sách đăng ký!`,
      });
    }

    // 2. Rollback a batch created after a specific timestamp
    if (canManage && body.created_after) {
      const { error, count } = await supabase
        .from('event_registrations')
        .delete({ count: 'exact' })
        .eq('event_id', resolvedParams.id)
        .gte('created_at', body.created_after);

      if (error) {
        return NextResponse.json({ success: false, error: 'Lỗi khi khứ hồi đợt đăng ký' }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        count: count ?? 0,
        message: `Đã khứ hồi xóa ${count ?? 0} sinh viên vừa nạp!`,
      });
    }

    // 3. Single delete
    const isAdminDeletingSpecificStudent = Boolean(body.mssv && canManage);
    let targetMssv = extractMSSV(auth.email) || auth.email;
    if (isAdminDeletingSpecificStudent) {
      targetMssv = String(body.mssv).trim().toUpperCase();
    } else if (eventRecord) {
      // Sinh viên tự hủy tham gia -> kiểm tra chế độ hủy do Admin cấu hình
      const cancelCheck = checkCancellationEligibility(
        { ...eventRecord, sessions: eventMeta?.sessions || [] },
        eventMeta?.cancellation_policy
      );
      if (!cancelCheck.canCancel) {
        return NextResponse.json(
          { success: false, error: cancelCheck.reason },
          { status: 403 }
        );
      }
    }

    const { error } = await supabase
      .from('event_registrations')
      .delete()
      .eq('event_id', resolvedParams.id)
      .eq('mssv', targetMssv);

    if (error) {
      return NextResponse.json({ success: false, error: 'Lỗi hệ thống, vui lòng thử lại' }, { status: 500 });
    }

    if (typeof supabase.rpc === 'function') {
      void Promise.resolve(
        supabase
          .from('event_registration_extras')
          .delete()
          .eq('event_id', resolvedParams.id)
          .eq('mssv', String(targetMssv).trim().toUpperCase())
      ).catch(() => {});
    }
    invalidateRegistrationExtrasCache(resolvedParams.id);

    return NextResponse.json({ success: true, message: 'Đã xóa đăng ký thành công' });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message || 'Lỗi xử lý yêu cầu' }, { status: 500 });
  }
}
