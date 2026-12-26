// ═══════════════════════════════════════════════════════════════
// src/lib/utils/official-attendance.ts
// Single source of truth for the Post-Event Final Report Attendance Gate:
// - Events organized by ĐTN / Youth Union (rankingScope === 'school') are
//   EXEMPT from the final report requirement -> attendance is official immediately.
// - Events organized by other units (LCĐ, CLB/Đội/Nhóm, Khoa, etc.) require
//   submitting a Final Report (Google Drive link) AND Youth Union confirmation
//   before their attendance is officially counted in rankings/history/stats.
// - Legacy events created before migration 017 (where attendance_finalized is
//   undefined/null in both SQL and meta) are automatically grandfathered as official.
// ═══════════════════════════════════════════════════════════════

import {
  classifyEventForRanking,
  buildSchoolYouthUnionEmailSet,
} from '@/lib/utils/ranking-scope';
import type { OfficerRoleItem } from '@/lib/constants/officers-store';
import { getEventMetaBatch, type EventMeta } from '@/lib/constants/event-meta-store';
import type { FinalReportStatus, MediaArchiveStatus } from '@/lib/types';

export interface ResolvedEventAttendancePolicy {
  requires_final_report: boolean;
  final_report_status: FinalReportStatus;
  attendance_finalized: boolean;
  attendance_finalized_at: string | null;
  final_report_url: string | null;
  final_report_archived_url: string | null;
  final_report_archived_file_id: string | null;
  final_report_submitted_at: string | null;
  final_report_submitted_by: string | null;
  final_report_reviewed_at: string | null;
  final_report_reviewed_by: string | null;
  final_report_note: string | null;
  drive_folder_id: string | null;
  drive_folder_url: string | null;
  media_folder_url: string | null;
  media_archived_url: string | null;
  media_archived_folder_id: string | null;
  media_archive_status: MediaArchiveStatus;
  media_archived_count: number;
  media_archive_error: string | null;
  media_archived_at: string | null;
}

/**
 * Determines whether a NEWLY CREATED event requires a Final Report before
 * its attendance becomes official.
 * Returns `false` for ĐTN / Đoàn Trường / VPĐ / Sự kiện Hỗ trợ (`rankingScope === 'school'`).
 * Returns `true` for all other units (LCĐ, CLB/Đội/Nhóm, Khoa, etc.).
 */
export function shouldRequireFinalReport(params: {
  proposalUnit?: string | null;
  metaUnit?: string | null;
  creatorEmail?: string | null;
  isSupportEvent?: boolean;
  officers?: OfficerRoleItem[] | null;
  schoolOfficerEmails?: ReadonlySet<string>;
}): boolean {
  const schoolEmails =
    params.schoolOfficerEmails || buildSchoolYouthUnionEmailSet(params.officers);
  const origin = classifyEventForRanking({
    proposalUnit: params.proposalUnit,
    metaUnit: params.metaUnit,
    creatorEmail: params.creatorEmail,
    isSupportEvent: params.isSupportEvent,
    schoolOfficerEmails: schoolEmails,
  });
  return origin.rankingScope !== 'school';
}

/**
 * Builds the initial final-report & official-attendance fields when creating a new event.
 */
export function buildInitialAttendancePolicy(params: {
  proposalUnit?: string | null;
  metaUnit?: string | null;
  creatorEmail?: string | null;
  isSupportEvent?: boolean;
  officers?: OfficerRoleItem[] | null;
  schoolOfficerEmails?: ReadonlySet<string>;
}): {
  requires_final_report: boolean;
  final_report_status: FinalReportStatus;
  attendance_finalized: boolean;
  attendance_finalized_at: string | null;
} {
  const requires = shouldRequireFinalReport(params);
  if (!requires) {
    return {
      requires_final_report: false,
      final_report_status: 'not_required',
      attendance_finalized: true,
      attendance_finalized_at: new Date().toISOString(),
    };
  }
  return {
    requires_final_report: true,
    final_report_status: 'pending',
    attendance_finalized: false,
    attendance_finalized_at: null,
  };
}

/**
 * Resolves the effective official-attendance state by merging SQL columns and `event_meta`.
 * Prefers `event_meta` when SQL columns are absent (e.g. before migration 017 is run),
 * and defaults to `attendance_finalized = true` for legacy events that have neither set.
 */
export function resolveEventAttendancePolicy(
  event: Record<string, any> | null | undefined,
  meta?: Partial<EventMeta> | null
): ResolvedEventAttendancePolicy {
  const hasSqlFinalized = typeof event?.attendance_finalized === 'boolean';
  const hasMetaFinalized = typeof meta?.attendance_finalized === 'boolean';

  // If either side explicitly has a status/flag, honor the authoritative state:
  // If either is approved/not_required, finalized is true.
  const rawStatus: FinalReportStatus | undefined =
    (event?.final_report_status as FinalReportStatus | undefined) ??
    (meta?.final_report_status as FinalReportStatus | undefined);

  let attendanceFinalized: boolean;
  if (rawStatus === 'approved' || rawStatus === 'not_required') {
    attendanceFinalized = true;
  } else if (hasSqlFinalized) {
    attendanceFinalized = Boolean(event!.attendance_finalized);
  } else if (hasMetaFinalized) {
    attendanceFinalized = Boolean(meta!.attendance_finalized);
  } else {
    // Legacy event created before this policy existed -> grandfathered as official
    attendanceFinalized = true;
  }

  const requiresFinalReport: boolean =
    typeof event?.requires_final_report === 'boolean'
      ? event.requires_final_report
      : typeof meta?.requires_final_report === 'boolean'
      ? meta.requires_final_report
      : !attendanceFinalized;

  const finalReportStatus: FinalReportStatus =
    rawStatus || (requiresFinalReport ? (attendanceFinalized ? 'approved' : 'pending') : 'not_required');

  return {
    requires_final_report: requiresFinalReport,
    final_report_status: finalReportStatus,
    attendance_finalized: attendanceFinalized,
    attendance_finalized_at:
      event?.attendance_finalized_at ?? meta?.attendance_finalized_at ?? null,
    final_report_url: event?.final_report_url ?? meta?.final_report_url ?? null,
    final_report_archived_url:
      event?.final_report_archived_url ?? meta?.final_report_archived_url ?? null,
    final_report_archived_file_id:
      event?.final_report_archived_file_id ?? meta?.final_report_archived_file_id ?? null,
    final_report_submitted_at:
      event?.final_report_submitted_at ?? meta?.final_report_submitted_at ?? null,
    final_report_submitted_by:
      event?.final_report_submitted_by ?? meta?.final_report_submitted_by ?? null,
    final_report_reviewed_at:
      event?.final_report_reviewed_at ?? meta?.final_report_reviewed_at ?? null,
    final_report_reviewed_by:
      event?.final_report_reviewed_by ?? meta?.final_report_reviewed_by ?? null,
    final_report_note: event?.final_report_note ?? meta?.final_report_note ?? null,
    drive_folder_id: event?.drive_folder_id ?? meta?.drive_folder_id ?? null,
    drive_folder_url: event?.drive_folder_url ?? meta?.drive_folder_url ?? null,
    media_folder_url: event?.media_folder_url ?? meta?.media_folder_url ?? null,
    media_archived_url: event?.media_archived_url ?? meta?.media_archived_url ?? null,
    media_archived_folder_id:
      event?.media_archived_folder_id ?? meta?.media_archived_folder_id ?? null,
    media_archive_status:
      (event?.media_archive_status as MediaArchiveStatus | undefined) ??
      (meta?.media_archive_status as MediaArchiveStatus | undefined) ??
      ((event?.media_folder_url ?? meta?.media_folder_url) ? 'queued' : 'none'),
    media_archived_count: Number(event?.media_archived_count ?? meta?.media_archived_count ?? 0),
    media_archive_error: event?.media_archive_error ?? meta?.media_archive_error ?? null,
    media_archived_at: event?.media_archived_at ?? meta?.media_archived_at ?? null,
  };
}

/**
 * Returns `true` if check-ins for this event should be officially counted
 * in student history totals, rankings, class lookups, LCĐ stats, and official exports.
 */
export function isEventAttendanceOfficial(
  event: Record<string, any> | null | undefined,
  meta?: Partial<EventMeta> | null
): boolean {
  return resolveEventAttendancePolicy(event, meta).attendance_finalized;
}

export function getFinalReportStatusLabel(status: FinalReportStatus): string {
  switch (status) {
    case 'not_required':
      return 'ĐTN — Tính chính thức ngay';
    case 'approved':
      return 'Đã xác nhận BCTK (Chính thức)';
    case 'submitted':
      return 'Đã nộp BCTK (Chờ ĐTN xác nhận)';
    case 'rejected':
      return 'Cần bổ sung BCTK';
    case 'pending':
    default:
      return 'Chờ nộp báo cáo tổng kết';
  }
}

/**
 * Batch-resolves the official attendance policy for a set of event IDs,
 * merging `events` rows (when provided) with `event_meta` from `system_settings`.
 */
export async function resolveEventPolicyMap(
  supabase: any,
  eventIds: string[],
  eventsById?: Map<string, Record<string, any>> | Record<string, Record<string, any>>
): Promise<Map<string, ResolvedEventAttendancePolicy>> {
  const uniqueIds = Array.from(new Set(eventIds.filter(Boolean).map(String)));
  const result = new Map<string, ResolvedEventAttendancePolicy>();
  if (uniqueIds.length === 0) return result;

  const metaMap: Record<string, Partial<EventMeta>> =
    supabase && typeof getEventMetaBatch === 'function'
      ? await getEventMetaBatch(supabase, uniqueIds).catch(() => ({}))
      : {};

  for (const id of uniqueIds) {
    const evRow =
      eventsById instanceof Map
        ? eventsById.get(id)
        : eventsById
        ? eventsById[id]
        : undefined;
    result.set(id, resolveEventAttendancePolicy(evRow, metaMap[id]));
  }
  return result;
}


/**
 * Fields that expose internal report links, reviewer/submitter identities or archive locations.
 * They must only be returned to people who can manage the event.
 */
export const EVENT_REPORT_PRIVATE_FIELDS = [
  'final_report_url',
  'final_report_archived_url',
  'final_report_archived_file_id',
  'final_report_submitted_at',
  'final_report_submitted_by',
  'final_report_reviewed_at',
  'final_report_reviewed_by',
  'final_report_note',
  'drive_folder_id',
  'drive_folder_url',
  'media_folder_url',
  'media_archived_url',
  'media_archived_folder_id',
  'media_archive_error',
] as const;

export function redactEventReportFields<T extends Record<string, any>>(event: T): T {
  const copy: Record<string, any> = { ...event };
  for (const key of EVENT_REPORT_PRIVATE_FIELDS) {
    if (key in copy) copy[key] = null;
  }
  return copy as T;
}
