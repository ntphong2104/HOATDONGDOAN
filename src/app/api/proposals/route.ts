import { NextResponse } from 'next/server';
import { createClient, createAdminClient } from '@/lib/supabase/server';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { calculateProposalStages } from '@/lib/utils/proposal-logic';
import { sanitizeInput } from '@/lib/security/sanitizer';
import { resolveUnitForUser } from '@/lib/constants/units';
import { summarizeUnitRatings } from '@/lib/utils/rating-logic';
import { getStoredProposals, saveProposalToStore, addStoredProposalLog } from '@/lib/constants/proposals-store';
import { getHandoverRegistryFromDb } from '@/lib/constants/handover-store';
import { saveEventMeta, saveProposalMeta } from '@/lib/constants/event-meta-store';
import { deriveBookingSchedule, describeConflict, findInternalOverlaps, describeInternalOverlap } from '@/lib/utils/room-booking';
import { checkRoomConflicts } from '@/lib/utils/room-booking-server';
import { normalizeAllowedCohorts } from '@/lib/utils/cohort';
import { normalizeAllowedLcds } from '@/lib/utils/lcd';
import { vnWallClockToDate } from '@/lib/utils/vn-date';
import { fetchAllRows, chunkArray } from '@/lib/supabase/pagination';
import {
  verifyDriveLinkForSubmission,
  archiveDriveUrlToProjectFolder,
} from '@/lib/google-drive/archive';
import { getOverdueFinalReportsForUnit, FINAL_REPORT_GRACE_DAYS } from '@/lib/utils/final-report-lock';
import type { EventProposal } from '@/lib/types';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const { searchParams } = new URL(req.url);
  const stage = searchParams.get('stage');
  const status = searchParams.get('status');

  const isSuperAdmin = Boolean(auth.isSuperAdmin || auth.tier === 'super_admin');
  const isApprover =
    isSuperAdmin ||
    auth.tier === 'youth_union' ||
    auth.tier === 'ctsv' ||
    auth.tier === 'facility';
  const isSecurity = auth.tier === 'security';

  try {
    const supabase = (typeof createAdminClient === 'function' ? await createAdminClient() : await createClient()) || await createClient();

    const buildProposalsQuery = () => {
      let query = supabase
        .from('event_proposals')
        .select('*')
        .neq('status', 'deleted')
        .order('start_datetime', { ascending: true })
        .order('id', { ascending: true });

      if (!isApprover && !isSecurity) {
        query = query.eq('created_by', auth.email);
      } else if (isSecurity && !isApprover) {
        query = query.eq('status', 'approved');
      }

      if (stage) {
        query = query.eq('current_stage', stage);
      }

      if (status) {
        query = query.eq('status', status);
      }
      return query;
    };

    const [
      { data: proposals, error },
      handoverDbResult,
      { data: allRatings }
    ] = await Promise.all([
      fetchAllRows<any>(buildProposalsQuery),
      getHandoverRegistryFromDb(supabase).catch(() => ({})),
      fetchAllRows<any>(() => supabase.from('unit_ratings').select('*').order('id', { ascending: true }))
    ]);

    if (!error && proposals) {
      const handoverDb: any = handoverDbResult;

      // Auto-heal: Only for stale approved proposals (>2m old) missing a real event so GET never races with live approve POST
      const STALE_HEAL_THRESHOLD_MS = 120_000;
      const nowMs = Date.now();
      const needsHeal = proposals.filter((p) => {
        if (p.status !== 'approved' && p.current_stage !== 'approved') return false;
        if (p.created_event_id && !p.created_event_id.startsWith('ev-')) return false;
        const updatedAtMs = p.updated_at ? Date.parse(p.updated_at) : 0;
        return !updatedAtMs || nowMs - updatedAtMs > STALE_HEAL_THRESHOLD_MS;
      });

      if (needsHeal.length > 0) {
        await Promise.all(needsHeal.map(async (prop) => {
          try {
            const participantCount = Number(prop.participant_count) || 0;
            const volunteerCount = Number((prop as any).volunteer_count) || 0;
            const { data: newEv } = await supabase
              .from('events')
              .insert({
                event_name: prop.title,
                event_date: prop.start_date,
                start_time: prop.start_time,
                end_time: prop.end_time,
                status: 'active',
                is_active: true,
                created_by: prop.created_by,
                semester: prop.semester || 'Chưa xếp kỳ',
                is_registration_open: participantCount > 0,
              })
              .select()
              .maybeSingle();

            if (newEv?.event_id) {
              prop.created_event_id = newEv.event_id;
              await Promise.all([
                saveEventMeta(supabase, newEv.event_id, {
                  departments: (prop as any).departments || [],
                  target_scope: (prop as any).target_scope || 'all',
                  is_recruitment_open: volunteerCount > 0 || Boolean((prop as any).departments && (prop as any).departments.length > 0),
                  max_participants: participantCount,
                  max_volunteers: volunteerCount,
                }),
                supabase.from('event_roles').insert({
                  event_id: newEv.event_id,
                  email: prop.created_by,
                  role_type: 'event_admin',
                }),
                supabase.from('event_proposals').update({ created_event_id: newEv.event_id }).eq('id', prop.id),
              ]);
            }
          } catch (healErr) {
            console.error('Auto-heal proposal event error:', healErr);
          }
        }));
      }

      const stored = getStoredProposals();
      const storedMap = new Map(stored.map(s => [s.id, s]));

      // Batch-fetch proposal_meta from system_settings for Drive archive metadata
      const propMetaMap: Record<string, any> = {};
      const propIds = proposals.map((p: any) => p.id).filter(Boolean);
      if (propIds.length > 0) {
        try {
          await Promise.all(
            chunkArray(propIds.map((id: string) => `proposal_meta_${id}`), 100).map(async (keys) => {
              const { data: metaRows } = await supabase
                .from('system_settings')
                .select('key, value')
                .in('key', keys);
              for (const row of metaRows || []) {
                const pid = String(row.key || '').replace('proposal_meta_', '');
                try {
                  propMetaMap[pid] = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
                } catch {}
              }
            })
          );
        } catch {}
      }

      const proposalsWithRatings = proposals.map((prop) => {
        const local = storedMap.get(prop.id);
        const pMeta = propMetaMap[prop.id] || {};
        const dbHandover = handoverDb[prop.id];
        const rawSummary = summarizeUnitRatings(allRatings || [], prop.organization_unit || 'Đơn vị tổ chức');
        const summary = isSuperAdmin
          ? rawSummary
          : {
              ...rawSummary,
              recent_low_ratings: (rawSummary.recent_low_ratings || []).map((r: any) => ({
                ...r,
                rater_email: undefined,
              })),
            };
        return {
          ...prop,
          plan_url: prop.plan_url || pMeta.plan_url || local?.plan_url || null,
          drive_folder_id: prop.drive_folder_id || pMeta.drive_folder_id || null,
          drive_folder_url: prop.drive_folder_url || pMeta.drive_folder_url || null,
          archived_plan_url: prop.archived_plan_url || pMeta.archived_plan_url || null,
          archived_plan_file_id: prop.archived_plan_file_id || pMeta.archived_plan_file_id || null,
          drive_archive_status: prop.drive_archive_status || pMeta.drive_archive_status || (prop.plan_url || pMeta.plan_url ? 'pending' : 'none'),
          drive_archive_error: prop.drive_archive_error || pMeta.drive_archive_error || null,
          drive_archived_at: prop.drive_archived_at || pMeta.drive_archived_at || null,
          key_status: dbHandover?.key_status || prop.key_status || local?.key_status || 'pending',
          key_handed_at: dbHandover?.key_handed_at || prop.key_handed_at || local?.key_handed_at || null,
          key_handed_by: dbHandover?.key_handed_by || prop.key_handed_by || local?.key_handed_by || null,
          key_returned_at: dbHandover?.key_returned_at || prop.key_returned_at || local?.key_returned_at || null,
          key_returned_by: dbHandover?.key_returned_by || prop.key_returned_by || local?.key_returned_by || null,
          ratingSummary: summary,
        };
      });
      return NextResponse.json({ success: true, data: proposalsWithRatings });
    }
  } catch {}

  // Fallback to local proposals store
  let stored = getStoredProposals().filter(p => p.status !== ('deleted' as any));
  if (!isApprover && !isSecurity) {
    stored = stored.filter(p => (p.created_by || '').toLowerCase() === auth.email.toLowerCase());
  } else if (isSecurity && !isApprover) {
    stored = stored.filter(p => p.status === 'approved');
  }
  if (stage) {
    stored = stored.filter(p => p.current_stage === stage);
  }
  if (status) {
    stored = stored.filter(p => p.status === status);
  }

  const mapped = stored.map((prop) => ({
    ...prop,
    ratingSummary: summarizeUnitRatings([], prop.organization_unit || 'Đơn vị tổ chức'),
  }));

  return NextResponse.json({ success: true, data: mapped });
}

export async function POST(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Vui lòng đăng nhập' }, { status: 401 });
  }

  const canSubmitProposal =
    Boolean(auth.isSuperAdmin) ||
    auth.tier === 'super_admin' ||
    auth.tier === 'youth_union' ||
    Boolean(auth.isEventAdmin) ||
    auth.tier === 'event_admin';
  if (!canSubmitProposal) {
    return NextResponse.json(
      { success: false, error: 'Chỉ Cán bộ đơn vị (LCĐ/CLB/Khoa) hoặc Ban Tổ Chức mới có quyền nộp kế hoạch sự kiện.' },
      { status: 403 }
    );
  }

  const rateLimit = checkRateLimit(`proposal_create_${auth.email}`, 5, 60000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  try {
    const body = await req.json();
    const {
      title,
      organization_unit = 'Liên Chi Đoàn',
      description = '',
      plan_url = '',
      start_date,
      start_time,
      end_date,
      end_time,
      participant_count = 0,
      volunteer_count = 0,
      organizer_count = 0,
      room_id = null,
      room_name = 'Không mượn',
      sessions = [],
      allowed_cohorts = [],
      allowed_lcds = [],
    } = body;
    // Giới hạn khóa SV được đăng ký — rỗng = tất cả khóa (mặc định)
    const normalizedCohorts = normalizeAllowedCohorts(allowed_cohorts);
    // Giới hạn Liên Chi Đoàn được đăng ký — rỗng = Toàn Học viện (mặc định)
    const normalizedLcds = normalizeAllowedLcds(allowed_lcds);

    // Sanitize description and strictly validate plan_url (MUST be Google Drive when provided)
    const sanitizedDescription = description ? sanitizeInput(String(description).slice(0, 5000)) : null;
    let sanitizedPlanUrl: string | null = null;
    if (plan_url && typeof plan_url === 'string' && plan_url.trim()) {
      const driveCheck = await verifyDriveLinkForSubmission(plan_url.trim());
      if (!driveCheck.ok || !driveCheck.parsed) {
        return NextResponse.json(
          {
            success: false,
            error:
              driveCheck.error ||
              'Đường dẫn kế hoạch bắt buộc phải là link Google Drive hợp lệ và đã mở quyền Xem.',
          },
          { status: 400 }
        );
      }
      sanitizedPlanUrl = driveCheck.parsed.normalizedUrl;
    }

    // ── Server-side: enforce organization_unit for non-super-admin ──
    const isPrivileged =
      auth.isSuperAdmin ||
      auth.tier === 'youth_union';

    let finalOrganizationUnit = organization_unit;
    if (!isPrivileged) {
      const resolved = resolveUnitForUser(auth);
      finalOrganizationUnit = resolved.unitName;
    }

    const sanitizedTitle = sanitizeInput(title);
    if (!sanitizedTitle) {
      return NextResponse.json({ success: false, error: 'Tên chương trình không được để trống' }, { status: 400 });
    }

    // Block automated security scanner fuzzing / injection payloads
    const suspiciousPatterns = [
      /jndi:/i,
      /prbly/i,
      /file_get_contents/i,
      /sleep\(/i,
      /bindec\(/i,
      /eval\(/i,
      /<script/i,
      /global\.process/i,
      /require\(/i,
      /\ufffd/,
      /\$\{/,
    ];
    if (suspiciousPatterns.some((pattern) => pattern.test(title) || pattern.test(finalOrganizationUnit) || pattern.test(room_name))) {
      return NextResponse.json({ success: false, error: 'Phát hiện ký tự hoặc cú pháp không hợp lệ' }, { status: 400 });
    }

    if (!start_date || !start_time || !end_date || !end_time) {
      return NextResponse.json({ success: false, error: 'Vui lòng nhập đầy đủ thời gian bắt đầu và kết thúc' }, { status: 400 });
    }

    const startDatetime = vnWallClockToDate(start_date, start_time || '07:30');
    const endDatetime = vnWallClockToDate(end_date, end_time || '11:30');

    if (!startDatetime || !endDatetime || isNaN(startDatetime.getTime()) || isNaN(endDatetime.getTime())) {
      return NextResponse.json({ success: false, error: 'Định dạng ngày giờ không hợp lệ' }, { status: 400 });
    }

    // Reject past date events (allow 10 min buffer for server clock differences)
    const now = new Date();
    const tenMinutesAgo = new Date(now.getTime() - 10 * 60 * 1000);
    if (startDatetime < tenMinutesAgo) {
      return NextResponse.json({
        success: false,
        error: '🚫 Thời gian bắt đầu sự kiện không thể ở trong quá khứ! Vui lòng chọn ngày và giờ hiện tại hoặc tương lai.'
      }, { status: 400 });
    }

    if (endDatetime <= startDatetime) {
      return NextResponse.json({ success: false, error: '🚫 Thời gian kết thúc phải diễn ra sau thời gian bắt đầu' }, { status: 400 });
    }

    const participants = Math.max(0, parseInt(String(participant_count), 10) || 0);
    const volunteers = Math.max(0, parseInt(String(volunteer_count), 10) || 0);
    const organizers = Math.max(0, parseInt(String(organizer_count), 10) || 0);
    const totalCount = participants + volunteers + organizers;

    const supabase = await createAdminClient();

    // Normalize sessions (ca) — they define which room is booked at which time
    const normalizedSessions: any[] = [];
    if (Array.isArray(sessions) && sessions.length > 0) {
      for (const sess of sessions) {
        if (!sess.name || !sess.session_date) continue;
        const sessStart = sess.start_time || '08:00';
        const sessEnd = sess.end_time || '11:30';
        normalizedSessions.push({
          id: sess.id || `sess_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`,
          name: String(sess.name).trim(),
          session_date: sess.session_date,
          start_time: sessStart,
          end_time: sessEnd,
          room_id: sess.room_id || null,
          room_name: sess.room_name || 'Không mượn',
          participant_count: Number(sess.participant_count) || participants,
          purpose: sess.purpose || '',
          status: 'pending',
        });
      }
    }

    // Sự kiện kéo dài nhiều ngày → bắt buộc khai báo từng ca (tối thiểu 2 ca, nằm trong khoảng ngày)
    if (String(end_date) > String(start_date)) {
      if (normalizedSessions.length < 2) {
        return NextResponse.json({
          success: false,
          error: 'Sự kiện kéo dài nhiều ngày nên phải khai báo từng ca (tối thiểu 2 ca) ở mục "Lịch Trình Chi Tiết Các Ca".',
        }, { status: 400 });
      }
      const outOfRange = normalizedSessions.filter((s) => s.session_date < start_date || s.session_date > end_date);
      if (outOfRange.length > 0) {
        return NextResponse.json({
          success: false,
          error: `Ngày của ${outOfRange.length} ca nằm ngoài thời gian sự kiện: ${outOfRange.map((s) => `"${s.name}"`).join(', ')}.`,
        }, { status: 400 });
      }
    }

    // Server-side conflict check — per session (ca), against the real sessions of other proposals
    const requestedSchedule = deriveBookingSchedule(
      { start_date, start_time, end_date, end_time, room_id, room_name },
      normalizedSessions
    );
    if (requestedSchedule.slots.length > 0) {
      const internal = findInternalOverlaps(requestedSchedule.slots);
      if (internal.length > 0) {
        return NextResponse.json({
          success: false,
          error: internal.slice(0, 5).map(describeInternalOverlap).join('\n'),
          internal_overlaps: internal,
        }, { status: 409 });
      }
      const roomConflicts = await checkRoomConflicts(supabase, requestedSchedule.slots, null, auth.email);
      if (roomConflicts.length > 0) {
        const lines = roomConflicts.map(describeConflict);
        const shown = lines.slice(0, 5).join('\n');
        const more = lines.length > 5 ? `\n… và ${lines.length - 5} ca trùng khác.` : '';
        return NextResponse.json({
          success: false,
          error: `Có ${roomConflicts.length} ca bị trùng lịch phòng. Vui lòng đổi giờ/ngày hoặc chọn phòng khác cho các ca sau:\n${shown}${more}`,
          conflicts: roomConflicts,
        }, { status: 409 });
      }
    }

    // Calculate smart stages (Khoa pushes directly to Phòng. TC-HC-QT)
    const { requiresCtsv, requiresFacility, initialStage, isDirectFaculty } = calculateProposalStages(
      participants,
      room_id,
      room_name,
      finalOrganizationUnit,
      normalizedSessions
    );

    // Enforce 5-day post-event Final Report lock for non-privileged units (before inserting proposal)
    if (!isPrivileged) {
      let overdueReports: Awaited<ReturnType<typeof getOverdueFinalReportsForUnit>> = [];
      try {
        overdueReports = await getOverdueFinalReportsForUnit(supabase, {
          email: auth.email,
          organizationUnit: finalOrganizationUnit,
          isPrivileged: false,
        });
      } catch (lockErr) {
        console.error('Error checking overdue final reports for proposal lock:', lockErr);
      }
      if (overdueReports.length > 0) {
        const preview = overdueReports
          .slice(0, 3)
          .map((e) => `"${e.event_name}" (trễ ${e.days_since_end - FINAL_REPORT_GRACE_DAYS} ngày)`)
          .join(', ');
        return NextResponse.json(
          {
            success: false,
            error: `Đơn vị đang bị tạm khóa nộp kế hoạch mới do có ${overdueReports.length} chương trình đã kết thúc quá ${FINAL_REPORT_GRACE_DAYS} ngày nhưng chưa nộp Báo cáo tổng kết: ${preview}. Vui lòng vào mục "Báo cáo tổng kết" nộp đầy đủ để tự động mở khóa.`,
            code: 'OVERDUE_FINAL_REPORT_LOCK',
            overdueEvents: overdueReports.map((e) => ({
              event_id: e.event_id,
              event_name: e.event_name,
              end_date: e.end_date,
              days_since_end: e.days_since_end,
            })),
          },
          { status: 403 }
        );
      }
    }

    // Insert proposal
    const insertPayload: any = {
      title: sanitizedTitle,
      created_by: auth.email,
      organization_unit: sanitizeInput(finalOrganizationUnit) || 'Liên Chi Đoàn',
      description: sanitizedDescription,
      plan_url: sanitizedPlanUrl,
      start_date,
      start_time,
      end_date,
      end_time,
      start_datetime: startDatetime.toISOString(),
      end_datetime: endDatetime.toISOString(),
      participant_count: participants,
      volunteer_count: volunteers,
      organizer_count: organizers,
      total_count: totalCount,
      room_id: room_id || null,
      room_name: room_name || 'Không mượn',
      requires_ctsv_approval: requiresCtsv,
      requires_facility_approval: requiresFacility,
      current_stage: initialStage,
      status: 'pending',
    };

    let newProposal: any = null;

    try {
      let { data: createdProp, error: insertErr } = await supabase
        .from('event_proposals')
        .insert(insertPayload)
        .select()
        .single();

      if (insertErr && (insertErr.message?.includes('description') || insertErr.message?.includes('plan_url'))) {
        delete insertPayload.description;
        delete insertPayload.plan_url;
        const retry = await supabase
          .from('event_proposals')
          .insert(insertPayload)
          .select()
          .single();
        createdProp = retry.data;
        insertErr = retry.error;
      }

      if (!insertErr && createdProp) {
        // Auto-archive plan_url into Youth Union Google Drive when configured
        const archiveRes = sanitizedPlanUrl
          ? await archiveDriveUrlToProjectFolder({
              rawUrl: sanitizedPlanUrl,
              semester: 'Chưa xếp kỳ',
              unitName: sanitizeInput(finalOrganizationUnit) || 'Liên Chi Đoàn',
              projectTitle: sanitizedTitle,
              projectDate: start_date,
              category: 'plan',
            })
          : { status: 'none' as const };

        const archivedAt = archiveRes.status === 'synced' ? new Date().toISOString() : null;

        newProposal = {
          ...createdProp,
          sessions: normalizedSessions,
          description: sanitizedDescription,
          plan_url: sanitizedPlanUrl,
          drive_folder_id: archiveRes.folderId || null,
          drive_folder_url: archiveRes.folderUrl || null,
          archived_plan_url: archiveRes.archivedUrl || null,
          archived_plan_file_id: archiveRes.archivedFileId || null,
          drive_archive_status: archiveRes.status,
          drive_archive_error: archiveRes.error || null,
          drive_archived_at: archivedAt,
          allowed_cohorts: normalizedCohorts,
          allowed_lcds: normalizedLcds,
        };

        // Persist proposal sessions and metadata into Supabase system_settings
        await saveProposalMeta(supabase, createdProp.id, {
          sessions: normalizedSessions,
          description: sanitizedDescription ?? undefined,
          plan_url: sanitizedPlanUrl ?? undefined,
          drive_folder_id: archiveRes.folderId || null,
          drive_folder_url: archiveRes.folderUrl || null,
          archived_plan_url: archiveRes.archivedUrl || null,
          archived_plan_file_id: archiveRes.archivedFileId || null,
          drive_archive_status: archiveRes.status,
          drive_archive_error: archiveRes.error || null,
          drive_archived_at: archivedAt,
          allowed_cohorts: normalizedCohorts,
          allowed_lcds: normalizedLcds,
        });

        // Best-effort persist Drive archive columns to event_proposals table
        if (sanitizedPlanUrl) {
          try {
            await supabase
              .from('event_proposals')
              .update({
                drive_folder_id: archiveRes.folderId || null,
                drive_folder_url: archiveRes.folderUrl || null,
                archived_plan_url: archiveRes.archivedUrl || null,
                archived_plan_file_id: archiveRes.archivedFileId || null,
                drive_archive_status: archiveRes.status,
                drive_archive_error: archiveRes.error || null,
                drive_archived_at: archivedAt,
              })
              .eq('id', createdProp.id);
          } catch {}
        }

        saveProposalToStore(newProposal);

        try {
          await supabase.from('proposal_logs').insert({
            proposal_id: newProposal.id,
            stage: initialStage,
            action: 'comment',
            actor_email: auth.email,
            actor_name: auth.email,
            notes: isDirectFaculty
              ? `Đơn vị ${finalOrganizationUnit} nộp đơn mượn địa điểm "${sanitizedTitle}". Đã chuyển thẳng đến Phòng. TC-HC-QT phê duyệt cấp phòng: ${room_name}.`
              : `Đã nộp kế hoạch "${sanitizedTitle}". Dự kiến quy mô: ${totalCount} người (${participants} SV, ${volunteers} CTV, ${organizers} BTC). Địa điểm: ${room_name}.`,
          });
        } catch {}
      }
    } catch {}

    // In production, never silently fall back to worker-local JSON when DB insert fails
    if (!newProposal) {
      if (process.env.NODE_ENV === 'production' && process.env.ENABLE_DEMO_MODE !== 'true') {
        return NextResponse.json(
          { success: false, error: 'Không thể lưu kế hoạch vào cơ sở dữ liệu. Vui lòng thử lại sau.' },
          { status: 500 }
        );
      }
      const generatedId = `prop-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      newProposal = {
        ...insertPayload,
        id: generatedId,
        sessions: normalizedSessions,
        description: sanitizedDescription,
        plan_url: sanitizedPlanUrl,
        allowed_cohorts: normalizedCohorts,
        allowed_lcds: normalizedLcds,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await saveProposalMeta(supabase, generatedId, {
        sessions: normalizedSessions,
        description: sanitizedDescription ?? undefined,
        plan_url: sanitizedPlanUrl ?? undefined,
        allowed_cohorts: normalizedCohorts,
        allowed_lcds: normalizedLcds,
      });
      saveProposalToStore(newProposal);
      addStoredProposalLog({
        proposal_id: generatedId,
        stage: initialStage,
        action: 'comment',
        actor_email: auth.email,
        actor_name: auth.email,
        notes: isDirectFaculty
          ? `Đơn vị ${finalOrganizationUnit} nộp đơn mượn địa điểm "${sanitizedTitle}". Đã chuyển thẳng đến Phòng. TC-HC-QT phê duyệt cấp phòng: ${room_name}.`
          : `Đã nộp kế hoạch "${sanitizedTitle}". Dự kiến quy mô: ${totalCount} người (${participants} SV, ${volunteers} CTV, ${organizers} BTC). Địa điểm: ${room_name}.`,
      });
    }

    return NextResponse.json({
      success: true,
      data: newProposal,
      message: isDirectFaculty
        ? `Đã gửi đơn mượn phòng thành công! Hồ sơ đã được chuyển thẳng đến Phòng. TC-HC-QT để thẩm định và cấp phòng: ${room_name}.`
        : 'Đã gửi kế hoạch thành công! Đang chờ Đoàn TNCS Học Viện phê duyệt.',
    });
  } catch (err: any) {
    console.error('Error in POST /api/proposals:', err);
    return NextResponse.json({ success: false, error: err?.message || 'Lỗi hệ thống, vui lòng thử lại' }, { status: 500 });
  }
}
