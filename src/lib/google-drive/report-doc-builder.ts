// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/report-doc-builder.ts
// Pure HTML builder for the standardized Final Report (Báo cáo tổng kết) following
// Vietnamese administrative document format (NĐ 30/2020/NĐ-CP & Youth Union conventions).
// Used both for the live A4 browser preview AND for HTML -> Google Docs conversion.
// ═══════════════════════════════════════════════════════════════

import { OFFICIAL_UNITS, EMAIL_TO_UNIT } from '@/lib/constants/units';

/**
 * Converts raw unit identifiers (e.g. account emails such as `lcdcntt@student.ptithcm.edu.vn`)
 * into human-readable unit names (`LCĐ Khoa Công nghệ Thông tin`).
 */
export function resolveUnitDisplayName(raw: string | null | undefined): string {
  const value = String(raw || '').trim();
  if (!value) return 'Đơn vị tổ chức';
  if (!value.includes('@')) return value;
  const lower = value.toLowerCase();
  const fromMap = (EMAIL_TO_UNIT as Record<string, string>)[lower];
  if (fromMap) return fromMap;
  const fromOfficial = OFFICIAL_UNITS.find((u) => u.email.toLowerCase() === lower);
  if (fromOfficial) return fromOfficial.name;
  return 'Đơn vị tổ chức';
}

/**
 * Expands abbreviations into the formal wording used on official Youth Union documents,
 * e.g. `LCĐ Khoa Công nghệ Thông tin` → `Liên Chi đoàn Khoa Công nghệ Thông tin`.
 */
export function formalizeUnitName(name: string): string {
  return String(name || '')
    .trim()
    .replace(/^LCĐ\s+/i, 'Liên Chi đoàn ')
    .replace(/^CLB\s+/i, 'Câu lạc bộ ');
}

export interface FinalReportFormData {
  eventName: string;
  organizationUnit: string;
  semester: string;
  eventDateRange: string;
  location: string;
  stats: {
    participants: number;
    volunteers: number;
    organizers: number;
    total: number;
  };
  summaryAndResults: string;
  strengthsAndLessons?: string;
  strengths?: string;
  weaknesses?: string;
  lessons?: string;
  budgetSummary?: string;
  recommendations?: string;
  reporterName: string;
  reporterRole: string;
  mediaFolderUrl?: string;
  reportDateVn?: string;
}

function escapeHtml(raw: string | null | undefined): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const BODY_PARAGRAPH_STYLE =
  'margin:0 0 6pt 0;text-align:justify;text-indent:28pt;line-height:1.4;';

function paragraphs(raw: string | null | undefined, emptyPlaceholder = 'Không có.'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return `<p style="${BODY_PARAGRAPH_STYLE}font-style:italic;">${escapeHtml(emptyPlaceholder)}</p>`;
  }
  return trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => `<p style="${BODY_PARAGRAPH_STYLE}">${escapeHtml(line)}</p>`)
    .join('\n');
}

function sectionHeading(text: string): string {
  return `<p style="margin:10pt 0 4pt 0;font-weight:700;text-align:left;line-height:1.4;">${escapeHtml(text)}</p>`;
}

export function buildFinalReportDocumentHtml(rawInput: FinalReportFormData): string {
  const input: FinalReportFormData = {
    ...rawInput,
    organizationUnit: formalizeUnitName(resolveUnitDisplayName(rawInput.organizationUnit)),
  };
  const now = new Date();
  const vnDateParts = input.reportDateVn
    ? input.reportDateVn.split('/')
    : [
        String(now.getDate()).padStart(2, '0'),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getFullYear()),
      ];
  const [dd, mm, yyyy] = vnDateParts;
  const unitUpper = escapeHtml(input.organizationUnit).toUpperCase();
  const semesterText = String(input.semester || '').trim();
  const showSemester = Boolean(semesterText) && !/chưa|hiện tại/i.test(semesterText);

  const mediaLine = input.mediaFolderUrl && /^https:\/\//i.test(input.mediaFolderUrl.trim())
    ? `
  <p style="margin:0 0 6pt 0;text-align:left;text-indent:28pt;line-height:1.35;"><strong>5. Kho ảnh / video minh chứng:</strong> <a href="${escapeHtml(input.mediaFolderUrl)}" style="color:#1155cc;word-break:break-all;">${escapeHtml(input.mediaFolderUrl)}</a></p>`
    : '';

  const hasStructuredSection3 = Boolean(
    input.strengths?.trim() || input.weaknesses?.trim() || input.lessons?.trim()
  );
  const section3Html = hasStructuredSection3
    ? `
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>1. Ưu điểm:</strong></p>
  ${paragraphs(input.strengths, 'Chưa nhập ưu điểm.')}
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>2. Hạn chế, khó khăn:</strong></p>
  ${paragraphs(input.weaknesses, 'Không có.')}
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>3. Bài học kinh nghiệm:</strong></p>
  ${paragraphs(input.lessons, 'Chưa nhập bài học kinh nghiệm.')}`
    : paragraphs(input.strengthsAndLessons, 'Chưa nhập đánh giá ưu điểm, hạn chế và bài học kinh nghiệm.');

  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8" />
  <title>Báo cáo tổng kết - ${escapeHtml(input.eventName)}</title>
</head>
<body>
  <div style="font-family:'Times New Roman',Times,serif;font-size:14pt;color:#000000;line-height:1.4;margin:0;padding:0;">
  <!-- Phần đầu: Cơ quan ban hành (trái) | Tiêu ngữ Đoàn + địa danh, ngày tháng (phải) -->
  <table border="0" style="width:100%;table-layout:fixed;border:0 none;border-collapse:collapse;margin-bottom:6pt;">
    <tr>
      <td style="width:58%;border:0 none;vertical-align:top;text-align:center;padding:0 6pt 0 0;">
        <div style="font-size:10pt;line-height:1.25;">ĐOÀN HỌC VIỆN CÔNG NGHỆ BƯU CHÍNH<br/>VIỄN THÔNG CƠ SỞ TẠI THÀNH PHỐ HỒ CHÍ MINH</div>
        <div style="font-size:11pt;font-weight:700;line-height:1.25;margin-top:3pt;text-wrap:balance;">${unitUpper}</div>
        <div style="width:70pt;border-bottom:0.75pt solid #000000;margin:3pt auto 5pt auto;"></div>
        <div style="font-size:11pt;">Số: ........../BC-BTC</div>
      </td>
      <td style="width:42%;border:0 none;vertical-align:top;text-align:center;padding:0 0 0 6pt;">
        <div style="font-size:11pt;font-weight:700;line-height:1.25;">ĐOÀN TNCS HỒ CHÍ MINH</div>
        <div style="width:105pt;border-bottom:0.75pt solid #000000;margin:3pt auto 5pt auto;"></div>
        <div style="font-size:11pt;font-style:italic;line-height:1.25;">Thành phố Hồ Chí Minh,<br/>ngày ${escapeHtml(dd)} tháng ${escapeHtml(mm)} năm ${escapeHtml(yyyy)}</div>
      </td>
    </tr>
  </table>

  <!-- Tên loại văn bản + trích yếu -->
  <div style="text-align:center;margin:14pt 0 4pt 0;">
    <div style="font-size:14pt;font-weight:700;">BÁO CÁO</div>
    <div style="font-size:14pt;font-weight:700;margin-top:2pt;">Tổng kết chương trình “${escapeHtml(input.eventName)}”</div>${
      showSemester
        ? `
    <div style="font-size:13pt;font-style:italic;margin-top:2pt;">(${escapeHtml(semesterText)})</div>`
        : ''
    }
    <div style="width:80pt;border-bottom:0.75pt solid #000000;margin:5pt auto 0 auto;"></div>
  </div>

  <p style="margin:10pt 0 8pt 0;text-align:center;line-height:1.4;"><strong>Kính gửi:</strong> Ban Thường vụ Đoàn Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh</p>

  <p style="${BODY_PARAGRAPH_STYLE}">${escapeHtml(input.organizationUnit)} báo cáo tổng kết chương trình “${escapeHtml(input.eventName)}” với các nội dung chính như sau:</p>

  ${sectionHeading('I. THÔNG TIN CHUNG VÀ SỐ LIỆU THAM GIA THỰC TẾ')}
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>1. Đơn vị tổ chức:</strong> ${escapeHtml(input.organizationUnit)}</p>
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>2. Thời gian tổ chức:</strong> ${escapeHtml(input.eventDateRange || 'Theo kế hoạch')}</p>
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>3. Địa điểm:</strong> ${escapeHtml(input.location || 'Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh')}</p>
  <p style="${BODY_PARAGRAPH_STYLE}"><strong>4. Số lượng tham gia (theo điểm danh hệ thống):</strong> tổng cộng <strong>${input.stats.total}</strong> lượt, trong đó sinh viên tham gia <strong>${input.stats.participants}</strong>, cộng tác viên <strong>${input.stats.volunteers}</strong>, ban tổ chức <strong>${input.stats.organizers}</strong>.</p>${mediaLine}

  ${sectionHeading('II. DIỄN BIẾN VÀ KẾT QUẢ ĐẠT ĐƯỢC')}
  ${paragraphs(input.summaryAndResults, 'Chưa nhập nội dung diễn biến và kết quả.')}

  ${sectionHeading('III. ƯU ĐIỂM, HẠN CHẾ VÀ BÀI HỌC KINH NGHIỆM')}
  ${section3Html}

  ${sectionHeading('IV. KINH PHÍ THỰC HIỆN')}
  ${paragraphs(input.budgetSummary, 'Không phát sinh kinh phí / thực hiện theo kế hoạch đã duyệt.')}

  ${sectionHeading('V. KIẾN NGHỊ, ĐỀ XUẤT')}
  ${paragraphs(input.recommendations, 'Không có kiến nghị, đề xuất bổ sung.')}

  <p style="${BODY_PARAGRAPH_STYLE}">Trên đây là báo cáo tổng kết chương trình “${escapeHtml(input.eventName)}” của ${escapeHtml(input.organizationUnit)}, kính báo cáo Ban Thường vụ Đoàn Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh./.</p>

  <!-- Nơi nhận (trái) | Quyền hạn, chức vụ, chữ ký (phải) -->
  <table border="0" style="width:100%;table-layout:fixed;border:0 none;border-collapse:collapse;margin-top:12pt;">
    <tr>
      <td style="width:46%;border:0 none;vertical-align:top;font-size:12pt;">
        <div style="font-weight:700;font-style:italic;">Nơi nhận:</div>
        <div>- Như trên;</div>
        <div>- Lưu: VT, ${escapeHtml(input.organizationUnit)}.</div>
      </td>
      <td style="width:54%;border:0 none;vertical-align:top;text-align:center;">
        <div style="font-weight:700;">TM. BAN TỔ CHỨC</div>
        <div style="font-weight:700;margin-top:2pt;">${escapeHtml(input.reporterRole || 'NGƯỜI LẬP BÁO CÁO').toUpperCase()}</div>
        <div style="font-style:italic;font-size:12pt;margin-top:2pt;">(Ký, ghi rõ họ tên)</div>
        <div style="height:54pt;"></div>
        <div style="font-weight:700;">${escapeHtml(input.reporterName || '')}</div>
      </td>
    </tr>
  </table>
  </div>
</body>
</html>`;
}
