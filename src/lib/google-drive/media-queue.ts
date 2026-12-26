// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/media-queue.ts
// Low-priority nightly queue processor for event photo/video folders.
// Invoked by /api/cron/reconcile at 02:00 AM VN (off-peak hours).
// ═══════════════════════════════════════════════════════════════

import { saveEventMeta, invalidateEventCache, type EventMeta } from '@/lib/constants/event-meta-store';
import { isDriveArchiveConfigured } from '@/lib/google-drive/client';
import { archiveMediaFolderLowPriority } from '@/lib/google-drive/archive';
import { notifyUsersByEmail } from '@/lib/utils/web-push';
import { OFFICIAL_UNITS } from '@/lib/constants/units';

export interface MediaQueueRunSummary {
  skippedReason?: string;
  eventsProcessed: number;
  syncedEvents: number;
  partialEvents: number;
  failedEvents: number;
  totalFilesCopied: number;
}

export async function processQueuedEventMediaArchives(
  supabase: any,
  options?: {
    maxEventsPerRun?: number;
    maxFilesPerEvent?: number;
    maxTotalDurationMs?: number;
    throttleMs?: number;
    onlyEventId?: string;
  }
): Promise<MediaQueueRunSummary> {
  if (!isDriveArchiveConfigured()) {
    return {
      skippedReason: 'Google Drive API not configured',
      eventsProcessed: 0,
      syncedEvents: 0,
      partialEvents: 0,
      failedEvents: 0,
      totalFilesCopied: 0,
    };
  }

  const maxEventsPerRun = options?.maxEventsPerRun ?? 3;
  const maxFilesPerEvent = options?.maxFilesPerEvent ?? 100;
  const maxTotalDurationMs = options?.maxTotalDurationMs ?? 35_000;
  const throttleMs = options?.throttleMs ?? 200;
  const startedAt = Date.now();

  let query = supabase
    .from('system_settings')
    .select('key, value')
    .like('key', 'event_meta_%');

  if (options?.onlyEventId) {
    query = supabase
      .from('system_settings')
      .select('key, value')
      .eq('key', `event_meta_${options.onlyEventId}`);
  }

  const { data: metaRows } = await query;
  const queuedItems: Array<{ eventId: string; meta: EventMeta }> = [];

  for (const row of metaRows || []) {
    const eventId = String(row.key || '').replace('event_meta_', '');
    if (!eventId) continue;
    let meta: EventMeta | null = null;
    try {
      meta = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
    } catch {
      continue;
    }
    if (!meta?.media_folder_url) continue;
    const status = meta.media_archive_status || 'queued';
    if (options?.onlyEventId || status === 'queued' || status === 'partial') {
      queuedItems.push({ eventId, meta });
    }
  }

  const summary: MediaQueueRunSummary = {
    eventsProcessed: 0,
    syncedEvents: 0,
    partialEvents: 0,
    failedEvents: 0,
    totalFilesCopied: 0,
  };

  for (const { eventId, meta } of queuedItems) {
    if (summary.eventsProcessed >= maxEventsPerRun) break;
    const remainingMs = maxTotalDurationMs - (Date.now() - startedAt);
    if (remainingMs < 5_000) break;

    const { data: eventRow } = await supabase
      .from('events')
      .select('event_id, event_name, event_date, semester, created_by, drive_folder_id')
      .eq('event_id', eventId)
      .maybeSingle();

    const res = await archiveMediaFolderLowPriority({
      rawUrl: meta.media_folder_url!,
      semester: eventRow?.semester || 'Chưa xếp kỳ',
      unitName: meta.organization_unit || eventRow?.created_by || 'Đơn vị',
      projectTitle: eventRow?.event_name || eventId,
      projectDate: eventRow?.event_date || undefined,
      existingProjectFolderId: eventRow?.drive_folder_id || meta.drive_folder_id || null,
      maxFilesPerRun: maxFilesPerEvent,
      maxDurationMs: Math.min(25_000, remainingMs),
      throttleMs,
    });

    const nowIso = new Date().toISOString();
    await saveEventMeta(supabase, eventId, {
      drive_folder_id: res.folderId || meta.drive_folder_id || null,
      drive_folder_url: res.folderUrl || meta.drive_folder_url || null,
      media_archived_folder_id: res.mediaFolderId || meta.media_archived_folder_id || null,
      media_archived_url: res.mediaFolderUrl || meta.media_archived_url || null,
      media_archive_status: res.status === 'none' ? 'none' : res.status,
      media_archived_count: res.totalArchivedCount || meta.media_archived_count || 0,
      media_archive_error: res.error || null,
      media_archived_at: res.status === 'synced' ? nowIso : meta.media_archived_at || null,
    });
    invalidateEventCache(eventId);

    summary.eventsProcessed += 1;
    summary.totalFilesCopied += res.copiedThisRun;
    if (res.status === 'synced') summary.syncedEvents += 1;
    else if (res.status === 'partial') summary.partialEvents += 1;
    else if (res.status === 'failed') {
      summary.failedEvents += 1;
      // Notify the unit (in-app + Web Push, plus optional Resend email if configured)
      const recipientSet = new Set<string>();
      if (eventRow?.created_by) recipientSet.add(String(eventRow.created_by).trim().toLowerCase());
      if (meta.final_report_submitted_by) {
        recipientSet.add(String(meta.final_report_submitted_by).trim().toLowerCase());
      }
      if (meta.organization_unit) {
        const matched = OFFICIAL_UNITS.find((u) => u.name === meta.organization_unit);
        if (matched?.email) recipientSet.add(matched.email.toLowerCase());
      }
      const recipients = Array.from(recipientSet).filter(Boolean);
      if (recipients.length > 0) {
        const evName = eventRow?.event_name || eventId;
        const errText = res.error || 'Không thể truy cập thư mục Ảnh/Video trên Google Drive.';
        void notifyUsersByEmail(supabase, recipients, {
          title: '⚠️ Lỗi sao lưu Kho Ảnh/Video minh chứng',
          body: `Sự kiện "${evName}" không sao lưu được kho ảnh lúc 02:00 đêm: ${errText} Vui lòng kiểm tra lại quyền chia sẻ Google Drive.`,
          url: `/admin/events/${eventId}`,
          tag: `media-archive-failed-${eventId}`,
        }).catch(() => {});

        const resendKey = process.env.RESEND_API_KEY?.trim();
        const emailFrom =
          process.env.EMAIL_FROM?.trim() || 'Đoàn TN PTIT HCM <no-reply@ptithcm.com>';
        if (resendKey) {
          void fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${resendKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              from: emailFrom,
              to: recipients,
              subject: `[HOATDONGDOAN] Lỗi sao lưu kho ảnh sự kiện "${evName}"`,
              text: `Chào đơn vị,\n\nHệ thống sao lưu tự động lúc 02:00 đêm không thể truy cập thư mục Ảnh/Video minh chứng của sự kiện "${evName}".\n\nLý do: ${errText}\n\nVui lòng mở quyền "Bất kỳ ai có đường liên kết đều có thể xem" hoặc chia sẻ quyền Xem cho email doanthanhnien@ptithcm.edu.vn, sau đó cập nhật lại link tại trang quản lý sự kiện.\n\nTrân trọng,\nĐoàn TNCS Học Viện Cơ Sở TP.HCM`,
            }),
          }).catch(() => {});
        }
      }
    }
  }

  return summary;
}
