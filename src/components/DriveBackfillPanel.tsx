'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { ExternalLinkIcon } from '@/components/icons';

interface BackfillSummary {
  totalWithPlan: number;
  synced: number;
  pending: number;
  failed: number;
  external: number;
}

interface FailedItem {
  id: string;
  title: string;
  organization_unit: string;
  plan_url: string;
  status: string;
  error: string | null;
}

interface BackfillStatusResponse {
  configured: boolean;
  authMode: 'oauth2' | 'service_account' | 'unconfigured';
  archiveOwnerEmail: string;
  rootFolderUrl?: string | null;
  summary: BackfillSummary;
  failedItems: FailedItem[];
}

export default function DriveBackfillPanel({ onSynced }: { onSynced?: () => void }) {
  const [statusData, setStatusData] = useState<BackfillStatusResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/drive-backfill', { cache: 'no-store' });
      const json = await res.json();
      if (json?.success && json.data) {
        setStatusData(json.data);
      }
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/admin/drive-backfill', { cache: 'no-store' });
        const json = await res.json();
        if (!cancelled && json?.success && json.data) {
          setStatusData(json.data);
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const runBatchSync = async (retryFailed: boolean) => {
    setRunning(true);
    setErrorMsg(null);
    setProgressMsg('Đang quét và sao lưu hồ sơ cũ về kho Google Drive Đoàn Trường...');
    let totalProcessed = 0;
    let totalSynced = 0;
    let totalFailed = 0;

    try {
      // Process up to 10 batches per click to avoid long-running loops
      for (let round = 0; round < 10; round++) {
        const res = await fetch('/api/admin/drive-backfill', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit: 5, retryFailed }),
        });
        const json = await res.json();
        if (!res.ok || !json?.success) {
          setErrorMsg(json?.error || 'Không thể chạy đồng bộ kho Drive');
          break;
        }
        const batch = json.data;
        totalProcessed += batch.processedCount || 0;
        totalSynced += batch.syncedCount || 0;
        totalFailed += batch.failedCount || 0;
        setProgressMsg(
          `Đã xử lý ${totalProcessed} hồ sơ (${totalSynced} thành công, ${totalFailed} lỗi quyền)...`
        );
        if (!batch.processedCount || batch.processedCount < 5) {
          break;
        }
      }
      await loadStatus();
      if (onSynced) onSynced();
      setProgressMsg(
        totalProcessed > 0
          ? `Hoàn tất lượt đồng bộ: ${totalSynced}/${totalProcessed} hồ sơ đã lưu vào kho Drive Đoàn Trường.`
          : 'Không có hồ sơ nào cần đồng bộ thêm.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Lỗi kết nối khi đồng bộ Drive');
    } finally {
      setRunning(false);
    }
  };

  if (!statusData && loading) {
    return (
      <div
        style={{
          border: '1px solid var(--border-color)',
          borderRadius: 12,
          padding: '12px 16px',
          marginBottom: 16,
          background: 'var(--bg-surface)',
          fontSize: 13,
          color: 'var(--text-muted)',
        }}
      >
        Đang kiểm tra trạng thái Kho lưu trữ Google Drive Đoàn Trường...
      </div>
    );
  }
  if (!statusData) return null;

  const { summary, configured, archiveOwnerEmail, failedItems } = statusData;

  return (
    <div
      style={{
        border: '1px solid var(--border-color)',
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
          gap: 12,
        }}
      >
        <div>
          <div style={{ fontWeight: 700, fontSize: 14, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span>Kho lưu trữ Google Drive Đoàn Trường</span>
            <span
              style={{
                fontSize: 11,
                fontWeight: 700,
                padding: '2px 9px',
                borderRadius: 999,
                background: configured ? 'var(--tint-green-bg)' : 'var(--tint-amber-bg)',
                color: configured ? 'var(--status-green-text)' : 'var(--status-amber-text)',
                border: `1px solid ${configured ? 'var(--tint-green-border)' : 'var(--tint-amber-border)'}`,
              }}
            >
              {configured ? `Đã kết nối (${statusData.authMode})` : 'Chưa gắn token Drive API'}
            </span>
          </div>
          <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginTop: 5 }}>
            Đã lưu kho: <strong style={{ color: 'var(--text-primary)' }}>{summary.synced}</strong>/{summary.totalWithPlan} • Chờ đồng bộ:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{summary.pending}</strong> • Lỗi quyền:{' '}
            <strong style={{ color: summary.failed > 0 ? 'var(--status-amber-text)' : 'var(--text-primary)' }}>{summary.failed}</strong> • Link cũ ngoài Drive:{' '}
            <strong style={{ color: 'var(--text-primary)' }}>{summary.external}</strong>
          </div>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          {statusData.rootFolderUrl && /^https:\/\//i.test(statusData.rootFolderUrl) && (
            <a
              href={statusData.rootFolderUrl}
              target="_blank"
              rel="noopener noreferrer"
              style={{
                padding: '8px 12px',
                borderRadius: 9,
                border: '1px solid var(--tint-blue-border)',
                background: 'var(--tint-blue-bg)',
                color: 'var(--text-brand)',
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
          <button
            type="button"
            disabled={running || !configured || summary.pending === 0}
            onClick={() => runBatchSync(false)}
            style={{
              padding: '8px 14px',
              borderRadius: 8,
              border: 'none',
              background: configured && summary.pending > 0 ? 'var(--ptit-red, #c8102e)' : 'var(--bg-muted)',
              color: configured && summary.pending > 0 ? '#ffffff' : 'var(--text-muted)',
              fontSize: 12.5,
              fontWeight: 600,
              cursor: running || !configured || summary.pending === 0 ? 'not-allowed' : 'pointer',
            }}
          >
            {running ? 'Đang đồng bộ...' : `Đồng bộ hồ sơ cũ (${summary.pending})`}
          </button>

          {summary.failed > 0 && (
            <button
              type="button"
              disabled={running || !configured}
              onClick={() => runBatchSync(true)}
              style={{
                padding: '8px 12px',
                borderRadius: 9,
                border: '1px solid var(--tint-amber-border)',
                background: 'var(--tint-amber-bg)',
                color: 'var(--status-amber-text)',
                fontSize: 12.5,
                fontWeight: 700,
                cursor: running || !configured ? 'not-allowed' : 'pointer',
              }}
            >
              Thử lại mục lỗi ({summary.failed})
            </button>
          )}

          {failedItems.length > 0 && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              style={{
                padding: '8px 11px',
                borderRadius: 9,
                border: '1px solid var(--border-strong)',
                background: 'var(--bg-subtle)',
                color: 'var(--text-primary)',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
              }}
            >
              {expanded ? 'Ẩn danh sách lỗi' : `Xem mục cần rà soát (${failedItems.length})`}
            </button>
          )}
        </div>
      </div>

      {!configured && (
        <div style={{ marginTop: 8, fontSize: 12, color: 'var(--status-amber-text)' }}>
          Thư mục đích đã sẵn sàng; cần thêm <code>GOOGLE_DRIVE_CLIENT_ID</code>,{' '}
          <code>GOOGLE_DRIVE_CLIENT_SECRET</code>, <code>GOOGLE_DRIVE_REFRESH_TOKEN</code> (hoặc{' '}
          <code>GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON</code>) vào <code>.env.local</code> để bắt đầu tự động sao lưu về kho{' '}
          <strong>{archiveOwnerEmail}</strong>.
        </div>
      )}

      {progressMsg && (
        <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--text-brand)', fontWeight: 600 }}>
          {progressMsg}
        </div>
      )}
      {errorMsg && (
        <div style={{ marginTop: 8, fontSize: 12.5, color: 'var(--status-red-text)', fontWeight: 600 }}>
          {errorMsg}
        </div>
      )}

      {expanded && failedItems.length > 0 && (
        <div
          style={{
            marginTop: 12,
            borderTop: '1px solid var(--border-color)',
            paddingTop: 10,
            maxHeight: 220,
            overflowY: 'auto',
            fontSize: 12,
          }}
        >
          {failedItems.map((item) => (
            <div
              key={item.id}
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                gap: 8,
                padding: '6px 0',
                borderBottom: '1px dashed var(--border-color)',
              }}
            >
              <div>
                <strong style={{ color: 'var(--text-primary)' }}>{item.title}</strong>{' '}
                <span style={{ color: 'var(--text-muted)' }}>({item.organization_unit || 'Đơn vị'})</span>
                <div style={{ color: 'var(--status-amber-text)' }}>{item.error || 'Chưa sao lưu được'}</div>
              </div>
              <a
                href={/^https?:\/\//i.test(item.plan_url) ? item.plan_url : '#'}
                target="_blank"
                rel="noopener noreferrer"
                style={{ color: 'var(--text-brand)', whiteSpace: 'nowrap', fontWeight: 600 }}
              >
                Mở link gốc ↗
              </a>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
