// ═══════════════════════════════════════════════════════════════
// src/lib/utils/final-report-reminders.ts
// Automatically e-mails units whose Final Report is OVERDUE (> 5 days after the event
// ended) — i.e. units that are currently LOCKED from submitting new proposals.
// - One e-mail per unit listing all newly overdue programs.
// - Sends EXACTLY ONCE per overdue event_id (never repeats every few days / no spam).
// - Stops automatically once notified; if a brand-new event later becomes overdue,
//   the unit receives one e-mail for that new event.
// ═══════════════════════════════════════════════════════════════

import {
  listEventsWithFinalReportStatus,
  FINAL_REPORT_GRACE_DAYS,
  type EventFinalReportSummaryItem,
} from '@/lib/utils/final-report-lock';
import { sendSystemEmail, normalizeRecipients } from '@/lib/utils/system-mailer';
import { notifyUsersByEmail } from '@/lib/utils/web-push';
import { OFFICIAL_UNITS } from '@/lib/constants/units';
import { resolveUnitDisplayName, formalizeUnitName } from '@/lib/google-drive/report-doc-builder';

const LOG_KEY = 'final_report_reminder_log';
const MAX_UNITS_PER_RUN = 30;

export interface UnitReminderLogEntry {
  lastSentAt: string;
  sentEventIds: string[];
}

export type ReminderLogMap = Record<string, string | UnitReminderLogEntry>;

/**
 * Returns only the overdue events whose `event_id` has NOT yet been emailed for this unit.
 */
export function getUnnotifiedOverdueItems<T extends { event_id: string }>(
  items: T[],
  entry: string | UnitReminderLogEntry | null | undefined
): T[] {
  const sentIds = new Set(
    entry && typeof entry === 'object' && Array.isArray(entry.sentEventIds)
      ? entry.sentEventIds.map(String)
      : []
  );
  return items.filter((item) => item?.event_id && !sentIds.has(String(item.event_id)));
}

function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function buildOverdueReminderEmail(params: {
  unitName: string;
  items: Array<Pick<EventFinalReportSummaryItem, 'event_name' | 'end_date' | 'days_since_end'>>;
  totalOverdueCount?: number;
  siteUrl: string;
}): { subject: string; text: string; html: string } {
  const unit = formalizeUnitName(resolveUnitDisplayName(params.unitName));
  const link = `${params.siteUrl.replace(/\/+$/, '')}/admin?tab=reports`;
  const totalOverdue = Math.max(params.totalOverdueCount ?? params.items.length, params.items.length);
  const lines = params.items.slice(0, 15).map((it) => {
    const late = Math.max(1, it.days_since_end - FINAL_REPORT_GRACE_DAYS);
    const end = it.end_date ? new Date(it.end_date).toLocaleDateString('vi-VN') : 'chưa rõ';
    return { name: it.event_name, end, late };
  });
  const extra = params.items.length - lines.length;

  const subject = `[Hoạt động Đoàn] ${unit} đã quá hạn nộp Báo cáo tổng kết — chức năng trình kế hoạch mới đang bị khóa`;

  const text =
    `Kính gửi ${unit},\n\n` +
    `Hệ thống ghi nhận ${totalOverdue} chương trình đã kết thúc quá ${FINAL_REPORT_GRACE_DAYS} ngày nhưng chưa nộp Báo cáo tổng kết. ` +
    `Do đó chức năng trình kế hoạch mới của đơn vị đang tạm khóa.\n\n` +
    (totalOverdue > params.items.length ? `Chương trình mới quá hạn:\n` : '') +
    lines.map((l) => `- ${l.name} (kết thúc ${l.end}, trễ ${l.late} ngày)`).join('\n') +
    (extra > 0 ? `\n- … và ${extra} chương trình khác` : '') +
    `\n\nVui lòng nộp báo cáo tại: ${link}\n` +
    `Sau khi nộp đủ, chức năng sẽ tự động mở khóa.\n\n` +
    `Đây là email thông báo tự động (gửi 1 lần duy nhất cho mỗi chương trình quá hạn), vui lòng không trả lời trực tiếp.`;

  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#0f172a;line-height:1.55;max-width:600px;">` +
    `<p>Kính gửi <strong>${escapeHtml(unit)}</strong>,</p>` +
    `<p>Hệ thống ghi nhận <strong>${totalOverdue} chương trình</strong> đã kết thúc quá ${FINAL_REPORT_GRACE_DAYS} ngày nhưng chưa nộp Báo cáo tổng kết. ` +
    `Do đó <strong>chức năng trình kế hoạch mới của đơn vị đang tạm khóa</strong>.</p>` +
    (totalOverdue > params.items.length ? `<p style="margin-bottom:4px;"><strong>Chương trình mới quá hạn:</strong></p>` : '') +
    `<ul>` +
    lines
      .map(
        (l) =>
          `<li>${escapeHtml(l.name)} <span style="color:#64748b;">(kết thúc ${escapeHtml(l.end)}, trễ ${l.late} ngày)</span></li>`
      )
      .join('') +
    (extra > 0 ? `<li>… và ${extra} chương trình khác</li>` : '') +
    `</ul>` +
    `<p><a href="${escapeHtml(link)}" style="display:inline-block;padding:10px 18px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:8px;font-weight:700;">Nộp Báo cáo tổng kết ngay</a></p>` +
    `<p style="color:#64748b;font-size:12px;">Sau khi nộp đủ, chức năng sẽ tự động mở khóa. Đây là email thông báo tự động (gửi 1 lần duy nhất cho mỗi chương trình quá hạn), vui lòng không trả lời trực tiếp.</p>` +
    `</div>`;

  return { subject, text, html };
}

async function readLog(supabase: any): Promise<ReminderLogMap> {
  try {
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', LOG_KEY)
      .maybeSingle();
    if (!data?.value) return {};
    const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeLog(supabase: any, log: ReminderLogMap): Promise<void> {
  try {
    await supabase.from('system_settings').upsert({
      key: LOG_KEY,
      value: JSON.stringify(log),
      updated_at: new Date().toISOString(),
    });
  } catch {
    // best effort
  }
}

export interface OverdueReminderRunSummary {
  skippedReason?: string;
  unitsOverdue: number;
  emailsSent: number;
  emailsFailed: number;
  unitsThrottled: number;
  failures: Array<{ unit: string; error: string }>;
}

export async function sendOverdueFinalReportReminders(
  supabase: any,
  options?: { siteUrl?: string; nowMs?: number }
): Promise<OverdueReminderRunSummary> {
  const nowMs = options?.nowMs ?? Date.now();
  const siteUrl =
    options?.siteUrl ||
    process.env.NEXT_PUBLIC_SITE_URL?.trim() ||
    process.env.NEXT_PUBLIC_APP_URL?.trim() ||
    'https://ptithcm.com';

  const summary: OverdueReminderRunSummary = {
    unitsOverdue: 0,
    emailsSent: 0,
    emailsFailed: 0,
    unitsThrottled: 0,
    failures: [],
  };

  const items = await listEventsWithFinalReportStatus(supabase, { includeExemptDtn: false });
  const overdue = items.filter((i) => i.is_overdue);

  const byUnit = new Map<string, EventFinalReportSummaryItem[]>();
  for (const it of overdue) {
    const unitKey = (it.organization_unit || it.created_by || '').trim();
    if (!unitKey) continue;
    const list = byUnit.get(unitKey) || [];
    list.push(it);
    byUnit.set(unitKey, list);
  }

  summary.unitsOverdue = byUnit.size;
  if (byUnit.size === 0) return summary;

  const log = await readLog(supabase);
  let logChanged = false;
  let processed = 0;

  for (const [unitKey, unitItems] of byUnit) {
    if (processed >= MAX_UNITS_PER_RUN) break;
    const logKey = unitKey.toLowerCase();
    const existingEntry = log[logKey];
    const unnotifiedItems = getUnnotifiedOverdueItems(unitItems, existingEntry);
    if (unnotifiedItems.length === 0) {
      summary.unitsThrottled += 1;
      continue;
    }

    const official = OFFICIAL_UNITS.find((u) => u.name === unitKey);
    const recipients = normalizeRecipients([
      official?.email,
      ...unnotifiedItems.map((i) => i.created_by),
      ...unnotifiedItems.map((i) => i.final_report_submitted_by),
    ]);
    if (recipients.length === 0) continue;

    processed += 1;
    const mail = buildOverdueReminderEmail({
      unitName: unitKey,
      items: unnotifiedItems,
      totalOverdueCount: unitItems.length,
      siteUrl,
    });
    const result = await sendSystemEmail({
      to: recipients,
      subject: mail.subject,
      text: mail.text,
      html: mail.html,
    });

    // In-app + Web Push alongside the email (best effort)
    void notifyUsersByEmail(supabase, recipients, {
      title: '🔒 Quá hạn nộp Báo cáo tổng kết',
      body: `${unitItems.length} chương trình đã quá ${FINAL_REPORT_GRACE_DAYS} ngày chưa nộp báo cáo — chức năng trình kế hoạch mới đang bị khóa.`,
      url: '/admin?tab=reports',
      tag: `final-report-overdue-${logKey}`,
    }).catch(() => {});

    if (result.ok) {
      summary.emailsSent += 1;
      const prevIds =
        existingEntry && typeof existingEntry === 'object' && Array.isArray(existingEntry.sentEventIds)
          ? existingEntry.sentEventIds.map(String)
          : [];
      const mergedIds = Array.from(
        new Set([...prevIds, ...unnotifiedItems.map((i) => String(i.event_id))])
      );
      log[logKey] = {
        lastSentAt: new Date(nowMs).toISOString(),
        sentEventIds: mergedIds,
      };
      logChanged = true;
    } else if (result.notConfigured) {
      summary.skippedReason = result.error;
      break;
    } else {
      summary.emailsFailed += 1;
      summary.failures.push({ unit: unitKey, error: result.error || 'unknown' });
    }
  }

  if (logChanged) await writeLog(supabase, log);
  return summary;
}
