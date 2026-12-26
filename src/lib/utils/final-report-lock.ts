// ═══════════════════════════════════════════════════════════════
// src/lib/utils/final-report-lock.ts
// Enforces the 5-day post-event Final Report deadline for units:
// - Applies to ALL non-ĐTN unit events (including past events for catch-up).
// - If an event ended more than 5 calendar days ago (VN time) and still has
//   no submitted/approved Final Report (status is 'pending' or 'rejected'),
//   the unit is locked from submitting new proposals until they submit.
// - ĐTN / Youth Union / Super Admin are always exempt.
// ═══════════════════════════════════════════════════════════════

import { getVietnamDateString } from '@/lib/utils/vn-date';
import { getEffectiveEndDate } from '@/lib/utils/event-logic';
import {
  shouldRequireFinalReport,
  resolveEventAttendancePolicy,
} from '@/lib/utils/official-attendance';
import { getEventMetaBatch } from '@/lib/constants/event-meta-store';
import { getStoredOfficerRoles } from '@/lib/constants/officers-store';
import { buildSchoolYouthUnionEmailSet } from '@/lib/utils/ranking-scope';
import { OFFICIAL_UNITS, EMAIL_TO_UNIT } from '@/lib/constants/units';
import { fetchAllRows } from '@/lib/supabase/pagination';
import type { FinalReportStatus } from '@/lib/types';

export const FINAL_REPORT_GRACE_DAYS = 5;

/** Returns the unit name only when `email` is an exact official unit account; otherwise ''. */
export function resolveExactUnitName(email: string | null | undefined): string {
  const lower = String(email || '').trim().toLowerCase();
  if (!lower) return '';
  const mapped = (EMAIL_TO_UNIT as Record<string, string>)[lower];
  if (mapped) return mapped;
  return OFFICIAL_UNITS.find((u) => u.email.toLowerCase() === lower)?.name || '';
}

export interface EventFinalReportSummaryItem {
  event_id: string;
  event_name: string;
  event_date: string | null;
  end_date: string | null;
  semester: string;
  created_by: string;
  organization_unit: string;
  requires_final_report: boolean;
  final_report_status: FinalReportStatus;
  attendance_finalized: boolean;
  final_report_url: string | null;
  final_report_archived_url: string | null;
  final_report_submitted_at: string | null;
  final_report_submitted_by: string | null;
  final_report_reviewed_at: string | null;
  final_report_reviewed_by: string | null;
  final_report_note: string | null;
  drive_folder_url: string | null;
  media_folder_url: string | null;
  media_archived_url: string | null;
  media_archive_status: string;
  media_archived_count: number;
  media_archive_error: string | null;
  days_since_end: number;
  is_overdue: boolean;
}

function diffDaysYmd(earlierYmd: string, laterYmd: string): number {
  const a = Date.parse(`${earlierYmd.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${laterYmd.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.floor((b - a) / 86_400_000);
}

/**
 * Resolves the effective Final Report status for ANY event (including legacy past events
 * so units can/must submit catch-up reports for all non-ĐTN events).
 */
export function resolveCatchupFinalReportState(params: {
  event: Record<string, any>;
  meta?: Record<string, any> | null;
  proposalUnit?: string | null;
  schoolOfficerEmails?: ReadonlySet<string>;
  todayVn?: string;
}): {
  requires_final_report: boolean;
  final_report_status: FinalReportStatus;
  attendance_finalized: boolean;
  end_date: string | null;
  days_since_end: number;
  is_overdue: boolean;
} {
  const { event, meta, proposalUnit, schoolOfficerEmails } = params;
  const todayVn = params.todayVn || getVietnamDateString(0);
  const policy = resolveEventAttendancePolicy(event, meta);

  const requires = shouldRequireFinalReport({
    proposalUnit,
    metaUnit: meta?.organization_unit,
    creatorEmail: event?.created_by,
    isSupportEvent: Boolean(meta?.is_support_event),
    schoolOfficerEmails,
  });

  const effectiveEnd = getEffectiveEndDate({
    event_date: event?.event_date,
    end_date: meta?.end_date || event?.end_date || null,
    end_time: event?.end_time,
    sessions: meta?.sessions || [],
  });
  const endDate = effectiveEnd?.date || event?.event_date || null;
  const daysSinceEnd = endDate ? diffDaysYmd(endDate, todayVn) : 0;

  if (!requires) {
    return {
      requires_final_report: false,
      final_report_status: 'not_required',
      attendance_finalized: true,
      end_date: endDate,
      days_since_end: daysSinceEnd,
      is_overdue: false,
    };
  }

  // For ALL non-ĐTN events (including legacy events grandfathered as not_required in migration 017),
  // if they haven't actually submitted or had a report approved, treat report status as 'pending'
  // while preserving legacy attendance_finalized!
  let effectiveStatus: FinalReportStatus = policy.final_report_status;
  if (effectiveStatus === 'not_required') {
    effectiveStatus = policy.final_report_url ? 'submitted' : 'pending';
  }

  const isUnsubmitted = effectiveStatus === 'pending' || effectiveStatus === 'rejected';
  const isOverdue = Boolean(endDate && isUnsubmitted && daysSinceEnd > FINAL_REPORT_GRACE_DAYS);

  return {
    requires_final_report: true,
    final_report_status: effectiveStatus,
    attendance_finalized: policy.attendance_finalized,
    end_date: endDate,
    days_since_end: daysSinceEnd,
    is_overdue: isOverdue,
  };
}

/**
 * Loads all events with their Final Report status & 5-day overdue flag.
 * When `onlyForEmail` / `onlyForUnit` is passed, filters to that unit's events.
 */
export async function listEventsWithFinalReportStatus(
  supabase: any,
  options?: {
    onlyForEmail?: string | null;
    includeExemptDtn?: boolean;
  }
): Promise<EventFinalReportSummaryItem[]> {
  const [officers, { data: events }, { data: proposals }] = await Promise.all([
    getStoredOfficerRoles(supabase).catch(() => []),
    fetchAllRows<any>(() =>
      supabase
        .from('events')
        .select('*')
        .neq('status', 'rejected')
        .neq('status', 'pending')
        .order('event_date', { ascending: false })
    ),
    fetchAllRows<any>(() =>
      supabase
        .from('event_proposals')
        .select('created_event_id, organization_unit, end_date')
    ),
  ]);

  const schoolEmails = buildSchoolYouthUnionEmailSet(officers);
  const proposalByEventId = new Map<string, { organization_unit?: string; end_date?: string }>();
  for (const p of proposals || []) {
    if (p?.created_event_id && !proposalByEventId.has(p.created_event_id)) {
      proposalByEventId.set(p.created_event_id, p);
    }
  }

  let allowedEventIds: Set<string> | null = null;
  const emailLower = (options?.onlyForEmail || '').trim().toLowerCase();
  // SECURITY: only an EXACT official unit account maps to a unit. Never trust fuzzy/default unit
  // resolution here — it falls back to "LCĐ Khoa CNTT" for ordinary users and would leak that unit's reports.
  const unitLower = resolveExactUnitName(emailLower).toLowerCase();

  if (emailLower) {
    allowedEventIds = new Set<string>();
    const { data: roleRows } = await supabase
      .from('event_roles')
      .select('event_id')
      .ilike('email', emailLower)
      .eq('role_type', 'event_admin');
    for (const r of roleRows || []) {
      if (r?.event_id) allowedEventIds.add(String(r.event_id));
    }
    // Also match official unit email if unitName was provided
    const matchedUnit = OFFICIAL_UNITS.find(
      (u) => u.email.toLowerCase() === emailLower || (unitLower && u.name.toLowerCase() === unitLower)
    );
    for (const ev of events || []) {
      const evCreator = String(ev.created_by || '').trim().toLowerCase();
      const propUnit = String(proposalByEventId.get(ev.event_id)?.organization_unit || '').trim().toLowerCase();
      if (
        evCreator === emailLower ||
        (matchedUnit && evCreator === matchedUnit.email.toLowerCase()) ||
        (unitLower && propUnit && propUnit === unitLower)
      ) {
        allowedEventIds.add(String(ev.event_id));
      }
    }
  }

  const candidateEvents = (events || []).filter((ev: any) => {
    if (!ev?.event_id) return false;
    if (allowedEventIds && !allowedEventIds.has(String(ev.event_id))) return false;
    return true;
  });

  const eventIds = candidateEvents.map((e: any) => String(e.event_id));
  const metaMap: Record<string, any> =
    eventIds.length > 0 ? await getEventMetaBatch(supabase, eventIds).catch(() => ({})) : {};

  const todayVn = getVietnamDateString(0);
  const results: EventFinalReportSummaryItem[] = [];

  for (const ev of candidateEvents) {
    const evId = String(ev.event_id);
    const meta = metaMap[evId] || {};
    const prop = proposalByEventId.get(evId);
    const policy = resolveEventAttendancePolicy(ev, meta);
    const state = resolveCatchupFinalReportState({
      event: { ...ev, end_date: meta.end_date || prop?.end_date || ev.end_date || null },
      meta,
      proposalUnit: prop?.organization_unit || null,
      schoolOfficerEmails: schoolEmails,
      todayVn,
    });

    if (!state.requires_final_report && !options?.includeExemptDtn) {
      continue;
    }

    const orgUnit =
      prop?.organization_unit ||
      meta?.organization_unit ||
      OFFICIAL_UNITS.find((u) => u.email.toLowerCase() === String(ev.created_by || '').toLowerCase())?.name ||
      ev.created_by ||
      'Đơn vị tổ chức';

    results.push({
      event_id: evId,
      event_name: ev.event_name || 'Sự kiện',
      event_date: ev.event_date || null,
      end_date: state.end_date,
      semester: ev.semester || 'Chưa xếp kỳ',
      created_by: ev.created_by || '',
      organization_unit: orgUnit,
      requires_final_report: state.requires_final_report,
      final_report_status: state.final_report_status,
      attendance_finalized: state.attendance_finalized,
      final_report_url: policy.final_report_url,
      final_report_archived_url: policy.final_report_archived_url,
      final_report_submitted_at: policy.final_report_submitted_at,
      final_report_submitted_by: policy.final_report_submitted_by,
      final_report_reviewed_at: policy.final_report_reviewed_at,
      final_report_reviewed_by: policy.final_report_reviewed_by,
      final_report_note: policy.final_report_note,
      drive_folder_url: policy.drive_folder_url,
      media_folder_url: policy.media_folder_url,
      media_archived_url: policy.media_archived_url,
      media_archive_status: policy.media_archive_status,
      media_archived_count: policy.media_archived_count,
      media_archive_error: policy.media_archive_error,
      days_since_end: state.days_since_end,
      is_overdue: state.is_overdue,
    });
  }

  return results;
}

/**
 * Checks whether a non-privileged unit is blocked from submitting new proposals
 * due to having any unit event ended > 5 days ago without a submitted/approved Final Report.
 */
export async function getOverdueFinalReportsForUnit(
  supabase: any,
  params: {
    email: string;
    organizationUnit?: string | null;
    isPrivileged: boolean;
  }
): Promise<EventFinalReportSummaryItem[]> {
  if (params.isPrivileged) return [];
  const items = await listEventsWithFinalReportStatus(supabase, {
    onlyForEmail: params.email,
    includeExemptDtn: false,
  });
  return items.filter((item) => item.is_overdue);
}
