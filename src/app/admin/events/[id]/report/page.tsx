'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import Header from '@/components/Header';
import { buildFinalReportDocumentHtml } from '@/lib/google-drive/report-doc-builder';
import { parseGoogleDriveUrl } from '@/lib/google-drive/url-parser';
import { CheckCircleIcon } from '@/components/icons';


const A4_WIDTH_PX = 794;
const A4_MIN_HEIGHT_PX = 1123;

/** Renders the document at its real A4 width and scales it down to fit the panel (WYSIWYG). */
function A4Preview({ html }: { html: string }) {
  const outerRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [innerHeight, setInnerHeight] = useState(A4_MIN_HEIGHT_PX);

  useEffect(() => {
    const outer = outerRef.current;
    const inner = innerRef.current;
    if (!outer || !inner || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      setScale(Math.min(1, outer.clientWidth / A4_WIDTH_PX));
      setInnerHeight(inner.offsetHeight);
    };
    const ro = new ResizeObserver(update);
    ro.observe(outer);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  return (
    <div ref={outerRef} style={{ width: '100%', height: innerHeight * scale, overflow: 'hidden' }}>
      <div
        ref={innerRef}
        style={{
          width: A4_WIDTH_PX,
          minHeight: A4_MIN_HEIGHT_PX,
          boxSizing: 'border-box',
          padding: '76px 57px 76px 113px',
          background: '#ffffff',
          color: '#000000',
          borderRadius: 4,
          boxShadow: '0 6px 28px rgba(0,0,0,0.28)',
          transformOrigin: 'top left',
          transform: `scale(${scale})`,
          fontFamily: "'Times New Roman', Times, serif",
          wordBreak: 'break-word',
        }}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

export default function EventReportComposerPage() {
  const params = useParams();
  const eventId =
    (typeof params?.id === 'string' ? params.id : Array.isArray(params?.id) ? params.id[0] : '') || '';

  const [loading, setLoading] = useState(true);
  const [eventInfo, setEventInfo] = useState<any>(null);
  const [stats, setStats] = useState({ participants: 0, volunteers: 0, organizers: 0, total: 0 });

  // Form fields
  const [summaryAndResults, setSummaryAndResults] = useState('');
  const [strengths, setStrengths] = useState('');
  const [weaknesses, setWeaknesses] = useState('');
  const [lessons, setLessons] = useState('');
  const [budgetSummary, setBudgetSummary] = useState('');
  const [recommendations, setRecommendations] = useState('');
  const [reporterName, setReporterName] = useState('');
  const [reporterRole, setReporterRole] = useState('Bí thư / Trưởng Ban Tổ chức');
  const [mediaFolderUrl, setMediaFolderUrl] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdDocUrl, setCreatedDocUrl] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!eventId) return;
    let cancelled = false;
    void (async () => {
      try {
        const [evRes, ciRes] = await Promise.all([
          fetch(`/api/events/${eventId}`, { cache: 'no-store' }),
          fetch(`/api/events/${eventId}/checkins`, { cache: 'no-store' }),
        ]);
        const evJson = await evRes.json().catch(() => ({}));
        const ciJson = await ciRes.json().catch(() => ({}));
        if (cancelled) return;
        if (evJson?.success && evJson.data) {
          setEventInfo(evJson.data);
          if (evJson.data.media_folder_url) {
            setMediaFolderUrl(evJson.data.media_folder_url);
          }
        }
        const rows = Array.isArray(ciJson?.data) ? ciJson.data : [];
        let participants = 0;
        let volunteers = 0;
        let organizers = 0;
        for (const r of rows) {
          const role = String(r?.participate_role || '').toLowerCase();
          if (role.includes('ban tổ chức') || role === 'organizer') organizers += 1;
          else if (role.includes('cộng tác viên') || role === 'volunteer') volunteers += 1;
          else participants += 1;
        }
        setStats({
          participants,
          volunteers,
          organizers,
          total: participants + volunteers + organizers,
        });
      } catch {
        // ignore
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [eventId]);

  const dateRange = useMemo(() => {
    if (!eventInfo) return '';
    const startVn = eventInfo.event_date
      ? new Date(eventInfo.event_date).toLocaleDateString('vi-VN')
      : '';
    const endRaw = eventInfo.end_date || eventInfo.event_date;
    const endVn = endRaw ? new Date(endRaw).toLocaleDateString('vi-VN') : '';
    return startVn && endVn && startVn !== endVn ? `${startVn} → ${endVn}` : startVn || 'Theo kế hoạch';
  }, [eventInfo]);

  const previewHtml = useMemo(() => {
    return buildFinalReportDocumentHtml({
      eventName: eventInfo?.event_name || 'Tên chương trình',
      organizationUnit: eventInfo?.organization_unit || eventInfo?.created_by || 'Đơn vị tổ chức',
      semester: eventInfo?.semester || 'Năm học hiện tại',
      eventDateRange: dateRange,
      location: eventInfo?.location || eventInfo?.room_name || 'Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh',
      stats,
      summaryAndResults,
      strengths,
      weaknesses,
      lessons,
      budgetSummary,
      recommendations,
      reporterName,
      reporterRole,
      mediaFolderUrl: mediaFolderUrl.trim() || undefined,
    });
  }, [
    eventInfo,
    dateRange,
    stats,
    summaryAndResults,
    strengths,
    weaknesses,
    lessons,
    budgetSummary,
    recommendations,
    reporterName,
    reporterRole,
    mediaFolderUrl,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!summaryAndResults.trim()) {
      setErrorMsg('Vui lòng nhập Mục II (Diễn biến & Kết quả đạt được).');
      return;
    }
    if (!strengths.trim() || !lessons.trim()) {
      setErrorMsg('Vui lòng nhập đầy đủ Mục III (1. Ưu điểm và 3. Bài học kinh nghiệm).');
      return;
    }
    if (!reporterName.trim()) {
      setErrorMsg('Vui lòng nhập Họ tên người lập báo cáo.');
      return;
    }
    if (!mediaFolderUrl.trim()) {
      setErrorMsg('Vui lòng dán Link Folder Ảnh / Video minh chứng (Google Drive).');
      return;
    }
    const parsedMedia = parseGoogleDriveUrl(mediaFolderUrl);
    if (!parsedMedia.valid) {
      setErrorMsg(`Link Ảnh/Video: ${parsedMedia.error}`);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(`/api/events/${eventId}/final-report`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'form',
          media_folder_url: mediaFolderUrl.trim() || undefined,
          report_form: {
            summaryAndResults: summaryAndResults.trim(),
            strengths: strengths.trim(),
            weaknesses: weaknesses.trim(),
            lessons: lessons.trim(),
            budgetSummary: budgetSummary.trim(),
            recommendations: recommendations.trim(),
            reporterName: reporterName.trim(),
            reporterRole: reporterRole.trim(),
          },
        }),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        setErrorMsg(json?.error || 'Không thể tạo file Google Docs báo cáo tổng kết.');
        return;
      }
      setSuccessMsg(json.message || 'Đã tạo file Google Docs và nộp Báo cáo tổng kết thành công!');
      if (json.data?.generated_doc_url || json.data?.final_report_url) {
        setCreatedDocUrl(json.data.generated_doc_url || json.data.final_report_url);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Lỗi kết nối');
    } finally {
      setSubmitting(false);
    }
  };

  const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '9px 12px',
    borderRadius: 9,
    border: '1px solid var(--border-strong)',
    background: 'var(--bg-subtle)',
    color: 'var(--text-primary)',
    fontSize: 13.5,
    fontFamily: 'inherit',
  };

  return (
    <div style={{ minHeight: '100vh', background: 'var(--bg-primary)', color: 'var(--text-primary)' }}>
      <Header backHref={`/admin?tab=reports`} title="Soạn Báo cáo tổng kết" />

      <main style={{ maxWidth: 1380, margin: '0 auto', padding: '1.25rem 1rem 3rem' }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: '1.25rem' }}>
          <div>
            <Link
              href="/admin?tab=reports"
              style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-brand)', textDecoration: 'none' }}
            >
              ← Quay lại mục Báo cáo tổng kết
            </Link>
            <h1 style={{ margin: '6px 0 4px', fontSize: '1.4rem', fontWeight: 800 }}>
              Soạn Báo cáo tổng kết (Tự động xuất Google Docs chuẩn mẫu)
            </h1>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>
              Thông tin chương trình và số liệu điểm danh đã được tự động điền. Bạn chỉ cần gõ nội dung bên trái — xem trước bản A4 bên phải rồi bấm Tạo &amp; Nộp.
            </p>
          </div>

          <Link
            href={`/admin/events/${eventId}`}
            style={{
              padding: '8px 13px',
              borderRadius: 9,
              border: '1px solid var(--border-strong)',
              background: 'var(--bg-surface)',
              color: 'var(--text-primary)',
              fontSize: 13,
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            Xem chi tiết sự kiện ↗
          </Link>
        </div>

        {loading ? (
          <div style={{ padding: '2rem', textAlign: 'center', color: 'var(--text-muted)' }}>
            Đang tải thông tin sự kiện &amp; số liệu điểm danh...
          </div>
        ) : (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))',
              gap: '1.25rem',
              alignItems: 'start',
            }}
          >
            {/* Left column: Editor form */}
            <form
              onSubmit={handleSubmit}
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-color)',
                borderRadius: 16,
                padding: '1.25rem',
                display: 'flex',
                flexDirection: 'column',
                gap: '1rem',
              }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 10,
                  background: 'var(--tint-blue-bg)',
                  border: '1px solid var(--tint-blue-border)',
                  fontSize: 12.5,
                  color: 'var(--text-brand)',
                }}
              >
                <strong>Tự động điền từ hệ thống:</strong> {eventInfo?.event_name} • {dateRange} •{' '}
                <strong>{stats.total}</strong> lượt điểm danh ({stats.participants} SV, {stats.volunteers} CTV, {stats.organizers} BTC).
              </div>

              {errorMsg && (
                <div
                  style={{
                    padding: '10px 12px',
                    borderRadius: 10,
                    background: 'var(--tint-red-bg)',
                    border: '1px solid var(--tint-red-border)',
                    color: 'var(--status-red-text)',
                    fontSize: 13,
                    fontWeight: 600,
                  }}
                >
                  {errorMsg}
                </div>
              )}

              {successMsg && (
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 10,
                    background: 'var(--tint-green-bg)',
                    border: '1px solid var(--tint-green-border)',
                    color: 'var(--status-green-text)',
                    fontSize: 13,
                    fontWeight: 600,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7 }}>
                    <CheckCircleIcon size={16} style={{ flexShrink: 0 }} />
                    <span>{successMsg}</span>
                  </span>
                  {createdDocUrl && (
                    <a
                      href={createdDocUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      style={{
                        display: 'inline-flex',
                        alignSelf: 'flex-start',
                        padding: '7px 12px',
                        borderRadius: 8,
                        background: '#16a34a',
                        color: '#ffffff',
                        textDecoration: 'none',
                        fontSize: 12.5,
                        fontWeight: 700,
                      }}
                    >
                      Mở file Google Docs vừa tạo trên Drive ↗
                    </a>
                  )}
                </div>
              )}

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  II. Diễn biến &amp; Kết quả đạt được <span style={{ color: 'var(--status-red-text)' }}>*</span>
                </label>
                <textarea
                  rows={5}
                  required
                  value={summaryAndResults}
                  onChange={(e) => setSummaryAndResults(e.target.value)}
                  placeholder="Mô tả ngắn gọn các hoạt động chính đã diễn ra, mức độ hoàn thành mục tiêu, các điểm nhấn nổi bật..."
                  style={inputStyle}
                />
              </div>

              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  padding: '12px',
                  borderRadius: 12,
                  background: 'var(--bg-subtle)',
                  border: '1px solid var(--border-color)',
                }}
              >
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-primary)' }}>
                  III. Ưu điểm, Hạn chế &amp; Bài học kinh nghiệm
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 5, color: 'var(--text-body)' }}>
                    1. Ưu điểm <span style={{ color: 'var(--status-red-text)' }}>*</span>
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={strengths}
                    onChange={(e) => setStrengths(e.target.value)}
                    placeholder="Những điểm làm tốt: công tác chuẩn bị, truyền thông, phối hợp nhân sự, sự hưởng ứng của sinh viên..."
                    style={{ ...inputStyle, background: 'var(--bg-surface)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 5, color: 'var(--text-body)' }}>
                    2. Hạn chế / Khó khăn <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-muted)' }}>(tùy chọn — bỏ trống tự ghi &ldquo;Không có.&rdquo;)</span>
                  </label>
                  <textarea
                    rows={2}
                    value={weaknesses}
                    onChange={(e) => setWeaknesses(e.target.value)}
                    placeholder="Các vấn đề phát sinh, thiếu sót về thời gian, thiết bị, nhân sự..."
                    style={{ ...inputStyle, background: 'var(--bg-surface)' }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: 12.5, fontWeight: 700, marginBottom: 5, color: 'var(--text-body)' }}>
                    3. Bài học kinh nghiệm <span style={{ color: 'var(--status-red-text)' }}>*</span>
                  </label>
                  <textarea
                    rows={2}
                    required
                    value={lessons}
                    onChange={(e) => setLessons(e.target.value)}
                    placeholder="Rút kinh nghiệm cụ thể cho các lần tổ chức chương trình tiếp theo..."
                    style={{ ...inputStyle, background: 'var(--bg-surface)' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  IV. Kinh phí thực hiện (tùy chọn)
                </label>
                <textarea
                  rows={2}
                  value={budgetSummary}
                  onChange={(e) => setBudgetSummary(e.target.value)}
                  placeholder="Ví dụ: Tổng kinh phí thực chi 1.500.000đ (nguồn quỹ LCĐ / tài trợ)..."
                  style={inputStyle}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  V. Kiến nghị, đề xuất với Đoàn Học viện (tùy chọn)
                </label>
                <textarea
                  rows={2}
                  value={recommendations}
                  onChange={(e) => setRecommendations(e.target.value)}
                  placeholder="Đề xuất hỗ trợ cơ sở vật chất, truyền thông, cơ chế phối hợp..."
                  style={inputStyle}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                    Họ tên người lập báo cáo <span style={{ color: 'var(--status-red-text)' }}>*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={reporterName}
                    onChange={(e) => setReporterName(e.target.value)}
                    placeholder="Nguyễn Văn A"
                    style={inputStyle}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                    Chức vụ / Vai trò
                  </label>
                  <input
                    type="text"
                    value={reporterRole}
                    onChange={(e) => setReporterRole(e.target.value)}
                    placeholder="Bí thư LCĐ / Trưởng BTC"
                    style={inputStyle}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 700, marginBottom: 6 }}>
                  Link Folder Ảnh / Video minh chứng (Google Drive) <span style={{ color: 'var(--status-red-text)' }}>*</span>
                </label>
                <input
                  type="url"
                  required
                  value={mediaFolderUrl}
                  onChange={(e) => setMediaFolderUrl(e.target.value)}
                  placeholder="https://drive.google.com/drive/folders/..."
                  style={inputStyle}
                />
              </div>

              <button
                type="submit"
                disabled={submitting}
                style={{
                  padding: '11px 18px',
                  borderRadius: 10,
                  border: 'none',
                  background: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
                  color: '#ffffff',
                  fontSize: 14,
                  fontWeight: 800,
                  cursor: submitting ? 'wait' : 'pointer',
                }}
              >
                {submitting
                  ? 'Đang tạo file Google Docs vào kho Drive Đoàn Trường...'
                  : 'Tạo file Google Docs & Nộp Báo cáo tổng kết'}
              </button>
            </form>

            {/* Right column: Live A4 Document Preview */}
            <div
              style={{
                background: 'var(--bg-surface)',
                border: '1px solid var(--border-color)',
                borderRadius: 16,
                padding: '1rem',
              }}
            >
              <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 10, display: 'flex', justifyContent: 'space-between' }}>
                <span>Xem trước văn bản Google Docs (Khổ A4 — Times New Roman)</span>
                <span style={{ color: 'var(--status-green-text)' }}>Cập nhật trực tiếp</span>
              </div>
              <A4Preview html={previewHtml} />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
