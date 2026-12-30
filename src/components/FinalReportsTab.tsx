'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { parseGoogleDriveUrl } from '@/lib/google-drive/url-parser';
import { AlertTriangleIcon, CheckCircleIcon, CheckIcon, ExternalLinkIcon } from '@/components/icons';
import PaginationBar from '@/components/PaginationBar';
import type { FinalReportStatus } from '@/lib/types';

interface FinalReportRow {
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
  final_report_note: string | null;
  drive_folder_url: string | null;
  media_folder_url: string | null;
  media_archived_url: string | null;
  media_archive_status: string;
  media_archived_count: number;
  days_since_end: number;
  is_overdue: boolean;
}

interface FinalReportsApiData {
  isPrivileged: boolean;
  graceDays: number;
  driveRootFolderUrl?: string | null;
  isLockedForNewProposal: boolean;
  summary: {
    total: number;
    submitted: number;
    pending: number;
    overdue: number;
    approved: number;
  };
  overdueEvents: FinalReportRow[];
  items: FinalReportRow[];
}

export default function FinalReportsTab({
  onBadgeCountChange,
}: {
  onBadgeCountChange?: (count: number) => void;
}) {
  const [data, setData] = useState<FinalReportsApiData | null>(null);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<'actionable' | 'overdue' | 'submitted' | 'approved' | 'all'>('actionable');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(15);
  const [templateUrl, setTemplateUrl] = useState('');
  const [templateDraft, setTemplateDraft] = useState('');
  const [editingTemplate, setEditingTemplate] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);

  // Per-row quick submit / review state
  const [openSubmitId, setOpenSubmitId] = useState<string | null>(null);
  const [reportDraft, setReportDraft] = useState('');
  const [mediaDraft, setMediaDraft] = useState('');
  const [noteDraft, setNoteDraft] = useState('');
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [repRes, tplRes] = await Promise.all([
        fetch('/api/events/final-reports', { cache: 'no-store' }),
        fetch('/api/settings/final-report-template', { cache: 'no-store' }),
      ]);
      const repJson = await repRes.json();
      const tplJson = await tplRes.json();
      if (repJson?.success && repJson.data) {
        setData(repJson.data);
        if (onBadgeCountChange) {
          const count = repJson.data.isPrivileged
            ? repJson.data.summary.submitted
            : repJson.data.summary.pending;
          onBadgeCountChange(count);
        }
      }
      if (tplJson?.success && typeof tplJson.data?.url === 'string') {
        setTemplateUrl(tplJson.data.url);
        setTemplateDraft(tplJson.data.url);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, [onBadgeCountChange]);

  useEffect(() => {
    void Promise.resolve().then(() => loadAll());
  }, [loadAll]);

  const filteredItems = useMemo(() => {
    if (!data) return [];
    const q = search.trim().toLowerCase();
    return data.items.filter((item) => {
      if (q) {
        const hay = `${item.event_name} ${item.organization_unit} ${item.semester}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filter === 'overdue') return item.is_overdue;
      if (filter === 'submitted') return item.final_report_status === 'submitted';
      if (filter === 'approved') return item.final_report_status === 'approved';
      if (filter === 'actionable') {
        return data.isPrivileged
          ? item.final_report_status === 'submitted' || item.is_overdue
          : item.final_report_status === 'pending' || item.final_report_status === 'rejected';
      }
      return true;
    });
  }, [data, filter, search]);

  const totalPages = Math.max(1, Math.ceil(filteredItems.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const paginatedItems = useMemo(() => {
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, safePage, pageSize]);

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingTemplate(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/settings/final-report-template', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: templateDraft.trim() }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'err', text: json?.error || 'Không thể lưu link mẫu' });
        return;
      }
      setTemplateUrl(json.data?.url || '');
      setEditingTemplate(false);
      setFeedback({ type: 'ok', text: json.message || 'Đã lưu link mẫu báo cáo tổng kết!' });
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleSubmitQuick = async (eventId: string) => {
    setFeedback(null);
    const parsed = parseGoogleDriveUrl(reportDraft);
    if (!parsed.valid) {
      setFeedback({ type: 'err', text: parsed.error });
      return;
    }
    if (!mediaDraft.trim()) {
      setFeedback({ type: 'err', text: 'Vui lòng dán Link Folder Ảnh / Video minh chứng (Google Drive).' });
      return;
    }
    const parsedM = parseGoogleDriveUrl(mediaDraft);
    if (!parsedM.valid) {
      setFeedback({ type: 'err', text: `Link Ảnh/Video: ${parsedM.error}` });
      return;
    }
    setBusyId(eventId);
    try {
      const res = await fetch(`/api/events/${eventId}/final-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          final_report_url: reportDraft.trim(),
          media_folder_url: mediaDraft.trim() || undefined,
          note: noteDraft.trim(),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'err', text: json?.error || 'Nộp báo cáo thất bại' });
        return;
      }
      setFeedback({ type: 'ok', text: json.message || 'Đã nộp báo cáo tổng kết!' });
      setOpenSubmitId(null);
      setReportDraft('');
      setMediaDraft('');
      setNoteDraft('');
      await loadAll();
    } finally {
      setBusyId(null);
    }
  };

  const handleReviewQuick = async (eventId: string, action: 'approve' | 'reject') => {
    setFeedback(null);
    if (action === 'reject' && !rejectReason.trim()) {
      setFeedback({ type: 'err', text: 'Vui lòng nhập lý do yêu cầu bổ sung.' });
      return;
    }
    setBusyId(eventId);
    try {
      const res = await fetch(`/api/events/${eventId}/final-report`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, note: action === 'reject' ? rejectReason.trim() : '' }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setFeedback({ type: 'err', text: json?.error || 'Không thể xử lý' });
        return;
      }
      setFeedback({ type: 'ok', text: json.message || 'Đã cập nhật trạng thái!' });
      setRejectId(null);
      setRejectReason('');
      await loadAll();
    } finally {
      setBusyId(null);
    }
  };

  if (loading) {
    return (
      <div
        style={{
          padding: '2rem',
          textAlign: 'center',
          background: 'var(--bg-surface)',
          borderRadius: 14,
          border: '1px solid var(--border-color)',
          color: 'var(--text-muted)',
        }}
      >
        Đang tải danh sách Báo cáo tổng kết...
      </div>
    );
  }

  if (!data) return null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {/* Header & Template bar */}
      <div
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-color)',
          borderRadius: 14,
          padding: '16px 18px',
          display: 'flex',
          flexWrap: 'wrap',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)' }}>
            {data.isPrivileged ? 'Kiểm tra & Duyệt Báo cáo tổng kết' : 'Nộp Báo cáo tổng kết chương trình'}
          </h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--text-muted)' }}>
            Hạn nộp: tối đa <strong>{data.graceDays} ngày</strong> sau khi kết thúc sự kiện. Quá hạn chưa nộp sẽ tự động tạm khóa chức năng trình kế hoạch mới.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {data.isPrivileged && data.driveRootFolderUrl && /^https:\/\//i.test(data.driveRootFolderUrl) && (
            <a
              href={data.driveRootFolderUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '8px 13px',
                borderRadius: 9,
                background: 'var(--tint-green-bg)',
                color: 'var(--status-green-text)',
                border: '1px solid var(--tint-green-border)',
                fontSize: 12.5,
                fontWeight: 700,
                textDecoration: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <span>Mở kho Drive gốc</span>
              <ExternalLinkIcon size={13} />
            </a>
          )}
          {templateUrl && /^https:\/\//i.test(templateUrl) && (
            <a
              href={templateUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '8px 13px',
                borderRadius: 9,
                background: 'var(--tint-blue-bg)',
                color: 'var(--text-brand)',
                border: '1px solid var(--tint-blue-border)',
                fontSize: 12.5,
                fontWeight: 700,
                textDecoration: 'none',
              }}
            >
              Mẫu Báo cáo tổng kết ↗
            </a>
          )}
          {data.isPrivileged && (
            <button
              type="button"
              onClick={() => setEditingTemplate((v) => !v)}
              style={{
                padding: '8px 12px',
                borderRadius: 9,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {editingTemplate ? 'Đóng' : templateUrl ? 'Sửa link mẫu' : '+ Gắn link mẫu BCTK'}
            </button>
          )}
        </div>
      </div>

      {data.isPrivileged && editingTemplate && (
        <form
          onSubmit={handleSaveTemplate}
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-color)',
            borderRadius: 12,
            padding: '12px 14px',
            display: 'flex',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <input
            type="url"
            value={templateDraft}
            onChange={(e) => setTemplateDraft(e.target.value)}
            placeholder="Dán link Google Docs / Drive mẫu Báo cáo tổng kết chuẩn..."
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
          <button
            type="submit"
            disabled={savingTemplate}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: 'var(--btn-dark-bg)',
              color: '#fff',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {savingTemplate ? 'Đang lưu...' : 'Lưu link mẫu'}
          </button>
        </form>
      )}

      {/* Overdue lock warning for unit */}
      {data.isLockedForNewProposal && (
        <div
          style={{
            padding: '12px 16px',
            borderRadius: 12,
            background: 'var(--tint-red-bg)',
            border: '1px solid var(--tint-red-border)',
            color: 'var(--status-red-text)',
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            alignItems: 'flex-start',
            gap: 10,
            lineHeight: 1.5,
          }}
        >
          <AlertTriangleIcon size={17} style={{ flexShrink: 0, marginTop: 2 }} />
          <span>
            Đơn vị hiện có <strong>{data.summary.overdue} chương trình</strong> đã kết thúc quá {data.graceDays} ngày chưa nộp Báo cáo tổng kết nên <strong>chức năng trình kế hoạch mới đang tạm khóa</strong>. Hãy nộp bù báo cáo ngay bên dưới để mở khóa tự động!
          </span>
        </div>
      )}

      {feedback && (
        <div
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: feedback.type === 'ok' ? 'var(--tint-green-bg)' : 'var(--tint-red-bg)',
            border: `1px solid ${feedback.type === 'ok' ? 'var(--tint-green-border)' : 'var(--tint-red-border)'}`,
            color: feedback.type === 'ok' ? 'var(--status-green-text)' : 'var(--status-red-text)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {feedback.text}
        </div>
      )}

      {/* Filter pills & search */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {(
            [
              {
                key: 'actionable',
                label: data.isPrivileged
                  ? `Cần xử lý (${data.summary.submitted + data.summary.overdue})`
                  : `Chưa nộp (${data.summary.pending})`,
              },
              { key: 'overdue', label: `Quá hạn >5 ngày (${data.summary.overdue})` },
              { key: 'submitted', label: `Chờ BCH duyệt (${data.summary.submitted})` },
              { key: 'approved', label: `Đã xác nhận (${data.summary.approved})` },
              { key: 'all', label: `Tất cả (${data.summary.total})` },
            ] as const
          ).map((tab) => {
            const active = filter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => {
                  setFilter(tab.key);
                  setPage(1);
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: 6,
                  border: `1px solid ${active ? 'var(--pill-active-border)' : 'var(--border-color)'}`,
                  background: active ? 'var(--pill-active-bg)' : 'var(--bg-surface)',
                  color: active ? 'var(--pill-active-fg)' : 'var(--text-body)',
                  fontSize: 12.5,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <input
          type="text"
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          placeholder="Tìm theo tên sự kiện, đơn vị..."
          style={{
            padding: '7px 12px',
            borderRadius: 9,
            border: '1px solid var(--border-strong)',
            background: 'var(--bg-surface)',
            color: 'var(--text-primary)',
            fontSize: 13,
            minWidth: 220,
          }}
        />
      </div>

      {/* Event list */}
      {filteredItems.length === 0 ? (
        <div
          style={{
            padding: '2rem',
            textAlign: 'center',
            background: 'var(--bg-surface)',
            border: '1px dashed var(--border-strong)',
            borderRadius: 14,
            color: 'var(--text-muted)',
            fontSize: 13.5,
          }}
        >
          Không có chương trình nào trong mục này.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {paginatedItems.map((item) => {
            const isSubmitted = item.final_report_status === 'submitted';
            const isApproved = item.final_report_status === 'approved';
            const isRejected = item.final_report_status === 'rejected';
            const viewReportUrl = item.final_report_archived_url || item.final_report_url;
            const viewMediaUrl = item.media_archived_url || item.media_folder_url;
            const isEditingThis = openSubmitId === item.event_id;

            return (
              <div
                key={item.event_id}
                style={{
                  background: 'var(--bg-surface)',
                  border: `1px solid ${
                    item.is_overdue
                      ? 'var(--tint-red-border)'
                      : isSubmitted
                      ? 'var(--tint-blue-border)'
                      : isApproved
                      ? 'var(--tint-green-border)'
                      : 'var(--border-color)'
                  }`,
                  borderRadius: 12,
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0, flex: '1 1 260px' }}>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                      <Link
                        href={`/admin/events/${item.event_id}`}
                        style={{
                          fontWeight: 800,
                          fontSize: 14.5,
                          color: 'var(--text-primary)',
                          textDecoration: 'none',
                        }}
                      >
                        {item.event_name}
                      </Link>

                      {isApproved ? (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-green-bg)', color: 'var(--status-green-text)', border: '1px solid var(--tint-green-border)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                          <CheckCircleIcon size={12} />
                          <span>Đã xác nhận</span>
                        </span>
                      ) : isSubmitted ? (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-blue-bg)', color: 'var(--text-brand)', border: '1px solid var(--tint-blue-border)' }}>
                          Chờ BCH duyệt
                        </span>
                      ) : item.is_overdue ? (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-red-bg)', color: 'var(--status-red-text)', border: '1px solid var(--tint-red-border)' }}>
                          Quá hạn {item.days_since_end - data.graceDays} ngày
                        </span>
                      ) : isRejected ? (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-red-bg)', color: 'var(--status-red-text)', border: '1px solid var(--tint-red-border)' }}>
                          Cần bổ sung
                        </span>
                      ) : (
                        <span style={{ fontSize: 11, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: 'var(--tint-amber-bg)', color: 'var(--status-amber-text)', border: '1px solid var(--tint-amber-border)' }}>
                          Chưa nộp BCTK
                        </span>
                      )}
                    </div>

                    <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 4 }}>
                      <strong>{item.organization_unit}</strong> • Kết thúc:{' '}
                      {item.end_date ? new Date(item.end_date).toLocaleDateString('vi-VN') : 'Chưa rõ'} • {item.semester}
                    </div>

                    {item.final_report_note && (
                      <div style={{ fontSize: 12, color: isRejected ? 'var(--status-red-text)' : 'var(--text-muted)', marginTop: 4 }}>
                        Ghi chú: {item.final_report_note}
                      </div>
                    )}
                  </div>

                  {/* Action buttons */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7, alignItems: 'center' }}>
                    {viewReportUrl && (
                      <a
                        href={viewReportUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          padding: '7px 11px',
                          borderRadius: 8,
                          background: 'var(--tint-blue-bg)',
                          color: 'var(--text-brand)',
                          border: '1px solid var(--tint-blue-border)',
                          fontSize: 12,
                          fontWeight: 700,
                          textDecoration: 'none',
                        }}
                      >
                        Xem BCTK ↗
                      </a>
                    )}
                    {viewMediaUrl && (
                      <a
                        href={viewMediaUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{
                          padding: '7px 11px',
                          borderRadius: 8,
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-primary)',
                          border: '1px solid var(--border-strong)',
                          fontSize: 12,
                          fontWeight: 600,
                          textDecoration: 'none',
                        }}
                      >
                        Kho ảnh {item.media_archive_status === 'synced' ? `(${item.media_archived_count})` : ''} ↗
                      </a>
                    )}

                    {!isApproved && (
                      <>
                        <Link
                          href={`/admin/events/${item.event_id}/report`}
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
                          Soạn BCTK (tạo Docs)
                        </Link>
                        <button
                          type="button"
                          onClick={() => {
                            if (isEditingThis) {
                              setOpenSubmitId(null);
                            } else {
                              setOpenSubmitId(item.event_id);
                              setReportDraft(item.final_report_url || '');
                              setMediaDraft(item.media_folder_url || '');
                              setNoteDraft('');
                            }
                          }}
                          style={{
                            padding: '7px 11px',
                            borderRadius: 8,
                            border: '1px solid var(--border-strong)',
                            background: 'var(--bg-subtle)',
                            color: 'var(--text-primary)',
                            fontSize: 12,
                            fontWeight: 600,
                            cursor: 'pointer',
                          }}
                        >
                          {isEditingThis ? 'Đóng' : 'Hoặc dán link Drive'}
                        </button>
                      </>
                    )}

                    {data.isPrivileged && isSubmitted && (
                      <>
                        <button
                          type="button"
                          disabled={busyId === item.event_id}
                          onClick={() => handleReviewQuick(item.event_id, 'approve')}
                          style={{
                            padding: '7px 12px',
                            borderRadius: 8,
                            border: 'none',
                            background: '#16a34a',
                            color: '#fff',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: 'pointer',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 5,
                          }}
                        >
                          {busyId === item.event_id ? '...' : (
                            <>
                              <CheckIcon size={13} />
                              <span>Xác nhận &amp; Chốt</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === item.event_id}
                          onClick={() => setRejectId(rejectId === item.event_id ? null : item.event_id)}
                          style={{
                            padding: '7px 10px',
                            borderRadius: 8,
                            border: '1px solid var(--tint-red-border)',
                            background: 'var(--tint-red-bg)',
                            color: 'var(--status-red-text)',
                            fontSize: 12,
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          Trả về
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* Inline quick submit form */}
                {isEditingThis && (
                  <div
                    style={{
                      paddingTop: 10,
                      borderTop: '1px dashed var(--border-color)',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <input
                      type="url"
                      value={reportDraft}
                      onChange={(e) => setReportDraft(e.target.value)}
                      placeholder="Link Google Drive Báo cáo tổng kết (bắt buộc mở quyền Xem)..."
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
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                      <input
                        type="url"
                        required
                        value={mediaDraft}
                        onChange={(e) => setMediaDraft(e.target.value)}
                        placeholder="Link Folder Ảnh / Video minh chứng (bắt buộc mở quyền Xem)..."
                        style={{
                          flex: '1 1 260px',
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
                        value={noteDraft}
                        onChange={(e) => setNoteDraft(e.target.value)}
                        placeholder="Ghi chú (tùy chọn)"
                        style={{
                          flex: '0 1 180px',
                          padding: '8px 11px',
                          borderRadius: 8,
                          border: '1px solid var(--border-strong)',
                          background: 'var(--bg-subtle)',
                          color: 'var(--text-primary)',
                          fontSize: 13,
                        }}
                      />
                      <button
                        type="button"
                        disabled={busyId === item.event_id}
                        onClick={() => handleSubmitQuick(item.event_id)}
                        style={{
                          padding: '8px 14px',
                          borderRadius: 8,
                          border: 'none',
                          background: 'var(--ptit-red, #c8102e)',
                          color: '#fff',
                          fontSize: 12.5,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        {busyId === item.event_id ? 'Đang kiểm tra...' : 'Gửi báo cáo'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Inline reject box for BCH */}
                {data.isPrivileged && rejectId === item.event_id && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, paddingTop: 8, borderTop: '1px dashed var(--border-color)' }}>
                    <input
                      type="text"
                      value={rejectReason}
                      onChange={(e) => setRejectReason(e.target.value)}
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
                      disabled={busyId === item.event_id}
                      onClick={() => handleReviewQuick(item.event_id, 'reject')}
                      style={{
                        padding: '8px 14px',
                        borderRadius: 8,
                        border: 'none',
                        background: '#dc2626',
                        color: '#fff',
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
            );
          })}
          <PaginationBar
            currentPage={safePage}
            totalItems={filteredItems.length}
            pageSize={pageSize}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="chương trình"
          />
        </div>
      )}
    </div>
  );
}
