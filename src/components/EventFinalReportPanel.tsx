'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { parseGoogleDriveUrl } from '@/lib/google-drive/url-parser';
import { CheckIcon } from '@/components/icons';
import type { Event, FinalReportStatus } from '@/lib/types';

function getFinalReportStatusLabel(status: FinalReportStatus): string {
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

interface EventFinalReportPanelProps {
  event: Event;
  canReview: boolean;
  onUpdated?: (updatedFields: Partial<Event>) => void;
}

export default function EventFinalReportPanel({
  event,
  canReview,
  onUpdated,
}: EventFinalReportPanelProps) {
  const status: FinalReportStatus =
    event.final_report_status ||
    (event.requires_final_report === false || event.attendance_finalized === true
      ? 'not_required'
      : 'pending');
  const isOfficial = Boolean(event.attendance_finalized ?? status === 'not_required');
  const effectiveReportUrl = event.final_report_archived_url || event.final_report_url || '';
  const effectiveMediaUrl = event.media_archived_url || event.media_folder_url || '';
  const mediaStatus = event.media_archive_status || (event.media_folder_url ? 'queued' : 'none');

  const [reportUrl, setReportUrl] = useState(event.final_report_url || '');
  const [mediaUrl, setMediaUrl] = useState(event.media_folder_url || '');
  const [submitNote, setSubmitNote] = useState('');
  const [reviewNote, setReviewNote] = useState('');
  const [showRejectBox, setShowRejectBox] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submittingMedia, setSubmittingMedia] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [templateUrl, setTemplateUrl] = useState('');
  const [templateDraft, setTemplateDraft] = useState('');
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/settings/final-report-template', { cache: 'no-store' });
        const json = await res.json();
        if (!cancelled && json?.success && typeof json.data?.url === 'string') {
          setTemplateUrl(json.data.url);
          setTemplateDraft(json.data.url);
        }
      } catch {
        // ignore
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    setSavingTemplate(true);
    try {
      const res = await fetch('/api/settings/final-report-template', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: templateDraft.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMessage({ type: 'err', text: json?.error || 'Không thể lưu link mẫu báo cáo' });
        return;
      }
      setTemplateUrl(json.data?.url || '');
      setEditingTemplate(false);
      setMessage({ type: 'ok', text: json.message || 'Đã cập nhật link mẫu báo cáo!' });
    } catch (err: any) {
      setMessage({ type: 'err', text: err?.message || 'Lỗi kết nối' });
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);

    const parsed = parseGoogleDriveUrl(reportUrl);
    if (!parsed.valid) {
      setMessage({ type: 'err', text: parsed.error });
      return;
    }

    if (!mediaUrl.trim()) {
      setMessage({ type: 'err', text: 'Vui lòng dán Link Folder Ảnh / Video minh chứng (Google Drive).' });
      return;
    }
    const parsedMedia = parseGoogleDriveUrl(mediaUrl);
    if (!parsedMedia.valid) {
      setMessage({ type: 'err', text: `Link Ảnh/Video: ${parsedMedia.error}` });
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/events/${event.event_id}/final-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          final_report_url: reportUrl.trim(),
          media_folder_url: mediaUrl.trim() || undefined,
          note: submitNote.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMessage({ type: 'err', text: json?.error || 'Không thể nộp báo cáo tổng kết' });
        return;
      }
      setMessage({ type: 'ok', text: json.message || 'Đã nộp báo cáo tổng kết!' });
      if (onUpdated && json.data) {
        onUpdated(json.data);
      }
    } catch (err: any) {
      setMessage({ type: 'err', text: err?.message || 'Lỗi kết nối' });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitMediaOnly = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage(null);
    const parsedMedia = parseGoogleDriveUrl(mediaUrl);
    if (!parsedMedia.valid) {
      setMessage({ type: 'err', text: `Link Ảnh/Video: ${parsedMedia.error}` });
      return;
    }
    setSubmittingMedia(true);
    try {
      const res = await fetch(`/api/events/${event.event_id}/final-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          media_only: true,
          media_folder_url: mediaUrl.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMessage({ type: 'err', text: json?.error || 'Không thể lưu link thư mục ảnh' });
        return;
      }
      setMessage({ type: 'ok', text: json.message || 'Đã lưu link thư mục ảnh minh chứng!' });
      if (onUpdated && json.data) {
        onUpdated(json.data);
      }
    } catch (err: any) {
      setMessage({ type: 'err', text: err?.message || 'Lỗi kết nối' });
    } finally {
      setSubmittingMedia(false);
    }
  };

  const handleReview = async (action: 'approve' | 'reject' | 'sync_media_now') => {
    setMessage(null);
    if (action === 'reject' && !reviewNote.trim()) {
      setMessage({ type: 'err', text: 'Vui lòng nhập lý do yêu cầu đơn vị bổ sung.' });
      return;
    }

    setReviewing(true);
    try {
      const res = await fetch(`/api/events/${event.event_id}/final-report`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          note: reviewNote.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setMessage({ type: 'err', text: json?.error || 'Không thể xử lý xác nhận báo cáo' });
        return;
      }
      setMessage({ type: 'ok', text: json.message || 'Đã cập nhật trạng thái báo cáo!' });
      setShowRejectBox(false);
      setReviewNote('');
      if (onUpdated && json.data) {
        onUpdated(json.data);
      }
    } catch (err: any) {
      setMessage({ type: 'err', text: err?.message || 'Lỗi kết nối' });
    } finally {
      setReviewing(false);
    }
  };

  const badgeBg = isOfficial
    ? 'var(--tint-green-bg)'
    : status === 'submitted'
    ? 'var(--tint-blue-bg)'
    : status === 'rejected'
    ? 'var(--tint-red-bg)'
    : 'var(--tint-amber-bg)';
  const badgeColor = isOfficial
    ? 'var(--status-green-text)'
    : status === 'submitted'
    ? 'var(--text-brand)'
    : status === 'rejected'
    ? 'var(--status-red-text)'
    : 'var(--status-amber-text)';
  const badgeBorder = isOfficial
    ? 'var(--tint-green-border)'
    : status === 'submitted'
    ? 'var(--tint-blue-border)'
    : status === 'rejected'
    ? 'var(--tint-red-border)'
    : 'var(--tint-amber-border)';

  return (
    <div
      style={{
        border: `1px solid ${isOfficial ? 'var(--tint-green-border)' : 'var(--tint-amber-border)'}`,
        borderRadius: 14,
        padding: '14px 16px',
        marginBottom: 16,
        background: 'var(--bg-surface)',
        color: 'var(--text-primary)',
        boxShadow: 'var(--card-shadow)',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>Báo cáo tổng kết & Chốt điểm danh chính thức</span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: '2px 9px',
                borderRadius: 999,
                background: badgeBg,
                color: badgeColor,
                border: `1px solid ${badgeBorder}`,
              }}
            >
              {getFinalReportStatusLabel(status)}
            </span>
          </div>
          {!isOfficial && (
            <div style={{ fontSize: 12.5, color: 'var(--status-amber-text)', marginTop: 5 }}>
              Điểm danh tại sự kiện này đang ở trạng thái <strong>tạm tính</strong>. Toàn bộ sinh viên sẽ chỉ được
              tính chính thức vào lịch sử & BXH sau khi đơn vị nộp link Google Drive Báo cáo tổng kết và{' '}
              <strong>Đoàn TN bấm Xác nhận</strong>.
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {status !== 'not_required' && status !== 'approved' && (
            <Link
              href={`/admin/events/${event.event_id}/report`}
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                background: 'var(--ptit-red, #c8102e)',
                color: '#ffffff',
                fontSize: 12,
                fontWeight: 600,
                textDecoration: 'none',
              }}
            >
              Soạn BCTK (tạo Google Docs) →
            </Link>
          )}
          {templateUrl && (
            <a
              href={templateUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                background: 'var(--tint-blue-bg)',
                color: 'var(--text-brand)',
                border: '1px solid var(--tint-blue-border)',
                fontSize: 12,
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              Mẫu Báo cáo tổng kết ↗
            </a>
          )}
          {canReview && (
            <button
              type="button"
              onClick={() => setEditingTemplate((v) => !v)}
              style={{
                padding: '6px 10px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-muted)',
                fontSize: 11.5,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {editingTemplate ? 'Đóng' : templateUrl ? 'Sửa link mẫu' : '+ Gắn link mẫu BCTK'}
            </button>
          )}
          {effectiveReportUrl && (
            <a
              href={effectiveReportUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                background: 'var(--btn-dark-bg, #18181b)',
                color: 'var(--btn-dark-fg, #ffffff)',
                fontSize: 12,
                fontWeight: 600,
                textDecoration: 'none',
              }}
            >
              {event.final_report_archived_url ? 'Xem BCTK (Kho Drive ĐTN) ↗' : 'Xem BCTK ↗'}
            </a>
          )}
          {effectiveMediaUrl && (
            <a
              href={effectiveMediaUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                background:
                  mediaStatus === 'synced' ? 'var(--tint-green-bg)' : 'var(--tint-blue-bg)',
                color:
                  mediaStatus === 'synced' ? 'var(--status-green-text)' : 'var(--text-brand)',
                border: `1px solid ${
                  mediaStatus === 'synced' ? 'var(--tint-green-border)' : 'var(--tint-blue-border)'
                }`,
                fontSize: 12,
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              {mediaStatus === 'synced'
                ? `Kho ảnh Drive ĐTN (${event.media_archived_count || 0} tệp) ↗`
                : 'Folder Ảnh/Video gốc ↗'}
            </a>
          )}
          {event.drive_folder_url && (
            <a
              href={event.drive_folder_url}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '7px 12px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 600,
                textDecoration: 'none',
              }}
            >
              Thư mục dự án Drive ↗
            </a>
          )}
        </div>
      </div>

      {canReview && editingTemplate && (
        <form
          onSubmit={handleSaveTemplate}
          style={{
            marginTop: 10,
            padding: '10px 12px',
            borderRadius: 9,
            background: 'var(--bg-subtle)',
            border: '1px solid var(--border-color)',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
            alignItems: 'center',
          }}
        >
          <input
            type="url"
            value={templateDraft}
            onChange={(e) => setTemplateDraft(e.target.value)}
            placeholder="Dán link Google Docs / Drive Mẫu Báo cáo tổng kết chuẩn của Đoàn Trường..."
            style={{
              flex: '1 1 280px',
              padding: '7px 10px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              fontSize: 12.5,
            }}
          />
          <button
            type="submit"
            disabled={savingTemplate}
            style={{
              padding: '7px 12px',
              borderRadius: 8,
              border: 'none',
              background: 'var(--ptit-red, #c8102e)',
              color: '#ffffff',
              fontSize: 12,
              fontWeight: 600,
              cursor: savingTemplate ? 'wait' : 'pointer',
            }}
          >
            {savingTemplate ? 'Đang lưu...' : 'Lưu link mẫu'}
          </button>
        </form>
      )}

      {event.final_report_note && (
        <div
          style={{
            marginTop: 8,
            padding: '8px 10px',
            borderRadius: 8,
            background: status === 'rejected' ? 'var(--tint-red-bg)' : 'var(--bg-subtle)',
            color: status === 'rejected' ? 'var(--status-red-text)' : 'var(--text-body)',
            border: `1px solid ${status === 'rejected' ? 'var(--tint-red-border)' : 'var(--border-color)'}`,
            fontSize: 12,
          }}
        >
          <strong>Ghi chú:</strong> {event.final_report_note}
        </div>
      )}

      {/* Form nộp / cập nhật báo cáo tổng kết (hiện khi sự kiện cần BCTK và chưa được duyệt — kể cả nộp bù sự kiện cũ) */}
      {status !== 'not_required' && status !== 'approved' && (
        <form onSubmit={handleSubmitReport} style={{ marginTop: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <input
              type="url"
              value={reportUrl}
              onChange={(e) => setReportUrl(e.target.value)}
              placeholder="Dán link Google Drive Báo cáo tổng kết (bắt buộc mở quyền Xem)..."
              required
              style={{
                flex: '1 1 280px',
                padding: '8px 11px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 13,
              }}
            />
            <input
              type="text"
              value={submitNote}
              onChange={(e) => setSubmitNote(e.target.value)}
              placeholder="Ghi chú thêm (tùy chọn)"
              style={{
                flex: '0 1 200px',
                padding: '8px 11px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 13,
              }}
            />
            <button
              type="submit"
              disabled={submitting}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--ptit-red, #c8102e)',
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 600,
                cursor: submitting ? 'wait' : 'pointer',
              }}
            >
              {submitting
                ? 'Đang kiểm tra & lưu kho...'
                : status === 'submitted'
                ? 'Cập nhật link BCTK'
                : 'Nộp báo cáo tổng kết'}
            </button>
          </div>
          <input
            type="url"
            required
            value={mediaUrl}
            onChange={(e) => setMediaUrl(e.target.value)}
            placeholder="Link Folder Ảnh / Video minh chứng (Google Drive — bắt buộc mở quyền Xem)..."
            style={{
              width: '100%',
              padding: '8px 11px',
              borderRadius: 8,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-subtle)',
              color: 'var(--text-primary)',
              fontSize: 13,
            }}
          />
          <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
            Chỉ chấp nhận link Google Drive (drive.google.com / docs.google.com) đã bật quyền &quot;Bất kỳ ai có đường liên kết đều có thể xem&quot; hoặc chia sẻ quyền Xem cho kho Drive Đoàn TN.
          </div>
        </form>
      )}

      {/* Khối gắn / theo dõi Kho Ảnh & Video minh chứng (hiện cả khi sự kiện ĐTN hoặc đã chốt BCTK) */}
      <div
        style={{
          marginTop: 12,
          paddingTop: 10,
          borderTop: '1px dashed var(--border-color)',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>Kho Ảnh / Video minh chứng chương trình</span>
            {mediaStatus === 'queued' && (
              <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-blue-bg)', color: 'var(--text-brand)', border: '1px solid var(--tint-blue-border)' }}>
                Đã tiếp nhận — đang chờ sao lưu
              </span>
            )}
            {mediaStatus === 'partial' && (
              <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-amber-bg)', color: 'var(--status-amber-text)', border: '1px solid var(--tint-amber-border)' }}>
                Đang sao lưu ({event.media_archived_count || 0} tệp)
              </span>
            )}
            {mediaStatus === 'synced' && (
              <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-green-bg)', color: 'var(--status-green-text)', border: '1px solid var(--tint-green-border)' }}>
                Đã lưu kho Drive ĐTN ({event.media_archived_count || 0} tệp)
              </span>
            )}
            {mediaStatus === 'failed' && (
              <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-red-bg)', color: 'var(--status-red-text)', border: '1px solid var(--tint-red-border)' }}>
                Lỗi quyền sao lưu ảnh
              </span>
            )}
          </div>

          {canReview &&
            event.media_folder_url &&
            (mediaStatus === 'queued' || mediaStatus === 'partial' || mediaStatus === 'failed') && (
              <button
                type="button"
                disabled={reviewing}
                onClick={() => handleReview('sync_media_now')}
                style={{
                  padding: '5px 10px',
                  borderRadius: 7,
                  border: '1px solid var(--border-strong)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: 11.5,
                  fontWeight: 600,
                  cursor: reviewing ? 'wait' : 'pointer',
                }}
              >
                {reviewing ? 'Đang sao lưu...' : 'Sao lưu ảnh ngay'}
              </button>
            )}
        </div>

        {event.media_archive_error && (
          <div style={{ fontSize: 12, color: 'var(--status-red-text)' }}>
            {event.media_archive_error}
          </div>
        )}

        {(status === 'not_required' || isOfficial) && (
          <form onSubmit={handleSubmitMediaOnly} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            <input
              type="url"
              value={mediaUrl}
              onChange={(e) => setMediaUrl(e.target.value)}
              placeholder="Dán link Folder Google Drive Ảnh / Video chương trình..."
              style={{
                flex: '1 1 280px',
                padding: '7px 11px',
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12.5,
              }}
            />
            <button
              type="submit"
              disabled={submittingMedia}
              style={{
                padding: '7px 13px',
                borderRadius: 8,
                border: 'none',
                background: 'var(--btn-dark-bg, #18181b)',
                color: 'var(--btn-dark-fg, #ffffff)',
                fontSize: 12.5,
                fontWeight: 600,
                cursor: submittingMedia ? 'wait' : 'pointer',
              }}
            >
              {submittingMedia ? 'Đang lưu...' : event.media_folder_url ? 'Cập nhật link ảnh' : 'Gắn link kho ảnh'}
            </button>
          </form>
        )}
      </div>

      {/* Nút Xác nhận / Yêu cầu bổ sung dành riêng cho Đoàn TN / Super Admin */}
      {canReview && status === 'submitted' && (
        <div
          style={{
            marginTop: 12,
            paddingTop: 10,
            borderTop: '1px dashed var(--border-strong)',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <button
              type="button"
              disabled={reviewing}
              onClick={() => handleReview('approve')}
              style={{
                padding: '8px 14px',
                borderRadius: 8,
                border: 'none',
                background: '#16a34a',
                color: '#ffffff',
                fontSize: 13,
                fontWeight: 700,
                cursor: reviewing ? 'wait' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {reviewing ? 'Đang chốt...' : (
                <>
                  <CheckIcon size={14} />
                  <span>Xác nhận BCTK &amp; Chốt điểm danh chính thức</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={reviewing}
              onClick={() => setShowRejectBox((v) => !v)}
              style={{
                padding: '8px 12px',
                borderRadius: 8,
                border: '1px solid var(--tint-red-border)',
                background: 'var(--tint-red-bg)',
                color: 'var(--status-red-text)',
                fontSize: 12.5,
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              Yêu cầu bổ sung
            </button>
          </div>

          {showRejectBox && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                type="text"
                value={reviewNote}
                onChange={(e) => setReviewNote(e.target.value)}
                placeholder="Nhập lý do yêu cầu đơn vị bổ sung báo cáo..."
                style={{
                  flex: '1 1 260px',
                  padding: '8px 11px',
                  borderRadius: 8,
                  border: '1px solid var(--tint-red-border)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-primary)',
                  fontSize: 12.5,
                }}
              />
              <button
                type="button"
                disabled={reviewing}
                onClick={() => handleReview('reject')}
                style={{
                  padding: '8px 14px',
                  borderRadius: 8,
                  border: 'none',
                  background: '#dc2626',
                  color: '#ffffff',
                  fontSize: 12.5,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Gửi yêu cầu bổ sung
              </button>
            </div>
          )}
        </div>
      )}

      {message && (
        <div
          style={{
            marginTop: 8,
            fontSize: 12.5,
            fontWeight: 600,
            color: message.type === 'ok' ? 'var(--status-green-text)' : 'var(--status-red-text)',
          }}
        >
          {message.text}
        </div>
      )}
    </div>
  );
}
