'use client';

import React from 'react';

interface PaginationBarProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
  pageSizeOptions?: number[];
  itemLabel?: string;
}

export default function PaginationBar({
  currentPage,
  totalItems,
  pageSize,
  onPageChange,
  onPageSizeChange,
  pageSizeOptions = [15, 30, 50],
  itemLabel = 'mục',
}: PaginationBarProps) {
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const start = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(safePage * pageSize, totalItems);

  if (totalItems === 0) return null;

  const btnBase: React.CSSProperties = {
    padding: '6px 11px',
    borderRadius: 8,
    border: '1px solid var(--border-strong)',
    background: 'var(--bg-surface)',
    color: 'var(--text-primary)',
    fontSize: 12.5,
    fontWeight: 700,
    cursor: 'pointer',
    minWidth: 34,
  };

  // Compact page window: first, last, and current ± 1
  const pages: Array<number | 'ellipsis'> = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || (p >= safePage - 1 && p <= safePage + 1)) {
      pages.push(p);
    } else if (pages[pages.length - 1] !== 'ellipsis') {
      pages.push('ellipsis');
    }
  }

  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        padding: '10px 14px',
        marginTop: 10,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-color)',
        borderRadius: 12,
        fontSize: 12.5,
        color: 'var(--text-muted)',
      }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
        <span>
          Hiển thị <strong style={{ color: 'var(--text-primary)' }}>{start}–{end}</strong> / Tổng{' '}
          <strong style={{ color: 'var(--text-primary)' }}>{totalItems}</strong> {itemLabel}
        </span>

        {onPageSizeChange && (
          <select
            aria-label="Số mục mỗi trang"
            value={pageSize}
            onChange={(e) => {
              onPageSizeChange(Number(e.target.value));
              onPageChange(1);
            }}
            style={{
              padding: '4px 8px',
              borderRadius: 7,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-subtle)',
              color: 'var(--text-primary)',
              fontSize: 12,
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            {pageSizeOptions.map((opt) => (
              <option key={opt} value={opt}>
                {opt} / trang
              </option>
            ))}
          </select>
        )}
      </div>

      {totalPages > 1 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 5 }}>
          <button
            type="button"
            disabled={safePage <= 1}
            onClick={() => onPageChange(safePage - 1)}
            style={{
              ...btnBase,
              opacity: safePage <= 1 ? 0.45 : 1,
              cursor: safePage <= 1 ? 'not-allowed' : 'pointer',
            }}
          >
            ← Trước
          </button>

          {pages.map((p, idx) =>
            p === 'ellipsis' ? (
              <span key={`e-${idx}`} style={{ padding: '0 4px', color: 'var(--text-subtle)' }}>
                …
              </span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                aria-current={p === safePage ? 'page' : undefined}
                style={{
                  ...btnBase,
                  background: p === safePage ? 'var(--pill-active-bg)' : 'var(--bg-surface)',
                  color: p === safePage ? 'var(--pill-active-fg)' : 'var(--text-primary)',
                  borderColor: p === safePage ? 'var(--pill-active-border)' : 'var(--border-strong)',
                }}
              >
                {p}
              </button>
            )
          )}

          <button
            type="button"
            disabled={safePage >= totalPages}
            onClick={() => onPageChange(safePage + 1)}
            style={{
              ...btnBase,
              opacity: safePage >= totalPages ? 0.45 : 1,
              cursor: safePage >= totalPages ? 'not-allowed' : 'pointer',
            }}
          >
            Sau →
          </button>
        </div>
      )}
    </div>
  );
}
