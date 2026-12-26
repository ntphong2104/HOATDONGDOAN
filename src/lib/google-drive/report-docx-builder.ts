// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/report-docx-builder.ts
// Generates a true OOXML (.docx) Final Report (Báo cáo tổng kết) matching
// Vietnamese administrative document format (NĐ 30/2020/NĐ-CP & Youth Union conventions).
// Uploaded to Google Drive with mimeType `application/vnd.google-apps.document` so
// Google Docs preserves exact A4 page size, margins, borderless tables, Times New Roman,
// real horizontal rules, clickable hyperlinks, and keepNext heading rules.
// ═══════════════════════════════════════════════════════════════

import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  LineRuleType,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  VerticalAlign,
  WidthType,
} from 'docx';
import {
  formalizeUnitName,
  resolveUnitDisplayName,
  type FinalReportFormData,
} from '@/lib/google-drive/report-doc-builder';

const FONT = 'Times New Roman';

// A4 dimensions & NĐ 30/2020/NĐ-CP margins (in twips: 1 cm ≈ 567 twips)
const A4_WIDTH = 11906; // 21.0 cm
const A4_HEIGHT = 16838; // 29.7 cm
const MARGIN_TOP = 1134; // 2.0 cm
const MARGIN_BOTTOM = 1134; // 2.0 cm
const MARGIN_LEFT = 1701; // 3.0 cm
const MARGIN_RIGHT = 851; // 1.5 cm
const CONTENT_WIDTH = A4_WIDTH - MARGIN_LEFT - MARGIN_RIGHT; // 9354 twips (16.5 cm)

const FIRST_LINE_INDENT = 567; // 1.0 cm
const BODY_SIZE = 26; // 13pt (half-points)
const SMALL_SIZE = 22; // 11pt
const HEADER_AGENCY_SIZE = 20; // 10pt
const LINE_SPACING = 265; // ~1.1x (tight, crisp Vietnamese administrative layout)

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' } as const;
const NO_TABLE_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
  insideHorizontal: NO_BORDER,
  insideVertical: NO_BORDER,
};
const NO_CELL_BORDERS = {
  top: NO_BORDER,
  bottom: NO_BORDER,
  left: NO_BORDER,
  right: NO_BORDER,
};

function shortRule(charCount: number, spaceAfter = 55, spaceBefore = 0): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.CENTER,
    keepNext: true,
    spacing: { before: spaceBefore, after: spaceAfter, line: 140, lineRule: LineRuleType.AUTO },
    children: [
      new TextRun({
        text: '─'.repeat(charCount),
        font: FONT,
        size: 14, // 7pt thin crisp rule in both Google Docs and Word
        color: '000000',
      }),
    ],
  });
}

function bodyParagraph(runs: Array<TextRun | ExternalHyperlink>, opts?: { align?: (typeof AlignmentType)[keyof typeof AlignmentType]; keepNext?: boolean; spaceAfter?: number; spaceBefore?: number; firstLine?: number }): Paragraph {
  return new Paragraph({
    alignment: opts?.align ?? AlignmentType.JUSTIFIED,
    keepNext: opts?.keepNext,
    indent: opts?.firstLine === 0 ? undefined : { firstLine: opts?.firstLine ?? FIRST_LINE_INDENT },
    spacing: {
      before: opts?.spaceBefore ?? 0,
      after: opts?.spaceAfter ?? 65,
      line: LINE_SPACING,
      lineRule: LineRuleType.AUTO,
    },
    children: runs,
  });
}

function textLinesToParagraphs(raw: string | null | undefined, emptyPlaceholder: string): Paragraph[] {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    return [
      bodyParagraph([
        new TextRun({ text: emptyPlaceholder, font: FONT, size: BODY_SIZE, italics: true }),
      ]),
    ];
  }
  const lines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return [
      bodyParagraph([
        new TextRun({ text: emptyPlaceholder, font: FONT, size: BODY_SIZE, italics: true }),
      ]),
    ];
  }
  return lines.map((line) =>
    bodyParagraph([new TextRun({ text: line, font: FONT, size: BODY_SIZE })])
  );
}

function sectionHeading(text: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.LEFT,
    keepNext: true,
    spacing: { before: 160, after: 70, line: LINE_SPACING, lineRule: LineRuleType.AUTO },
    children: [
      new TextRun({
        text,
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
    ],
  });
}

function subHeading(label: string): Paragraph {
  return new Paragraph({
    alignment: AlignmentType.LEFT,
    keepNext: true,
    indent: { firstLine: FIRST_LINE_INDENT },
    spacing: { before: 50, after: 50, line: LINE_SPACING, lineRule: LineRuleType.AUTO },
    children: [
      new TextRun({
        text: label,
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
    ],
  });
}

export async function buildFinalReportDocxBuffer(rawInput: FinalReportFormData): Promise<Buffer> {
  const unitDisplay = formalizeUnitName(resolveUnitDisplayName(rawInput.organizationUnit));
  const unitUpper = unitDisplay.toUpperCase();
  const eventName = String(rawInput.eventName || 'Chương trình').trim();
  const semesterText = String(rawInput.semester || '').trim();
  const showSemester = Boolean(semesterText) && !/chưa|hiện tại/i.test(semesterText);

  const now = new Date();
  const vnDateParts = rawInput.reportDateVn
    ? rawInput.reportDateVn.split('/')
    : [
        String(now.getDate()).padStart(2, '0'),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getFullYear()),
      ];
  const [dd, mm, yyyy] = vnDateParts;

  const headerLeftWidth = Math.round(CONTENT_WIDTH * 0.58); // 5425 twips
  const headerRightWidth = CONTENT_WIDTH - headerLeftWidth; // 3929 twips

  const headerTable = new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    borders: NO_TABLE_BORDERS,
    columnWidths: [headerLeftWidth, headerRightWidth],
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: { size: headerLeftWidth, type: WidthType.DXA },
            borders: NO_CELL_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 80 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'ĐOÀN HỌC VIỆN CÔNG NGHỆ BƯU CHÍNH',
                    font: FONT,
                    size: HEADER_AGENCY_SIZE,
                  }),
                  new TextRun({
                    break: 1,
                    text: 'VIỄN THÔNG CƠ SỞ TẠI THÀNH PHỐ HỒ CHÍ MINH',
                    font: FONT,
                    size: HEADER_AGENCY_SIZE,
                  }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 40, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: unitUpper,
                    font: FONT,
                    size: SMALL_SIZE,
                    bold: true,
                  }),
                ],
              }),
              shortRule(15, 50, 0),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 20, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'Số: ........../BC-BTC',
                    font: FONT,
                    size: SMALL_SIZE,
                  }),
                ],
              }),
            ],
          }),
          new TableCell({
            width: { size: headerRightWidth, type: WidthType.DXA },
            borders: NO_CELL_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 80, right: 0 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'ĐOÀN TNCS HỒ CHÍ MINH',
                    font: FONT,
                    size: SMALL_SIZE,
                    bold: true,
                  }),
                ],
              }),
              shortRule(26, 60, 0),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 20, after: 0, line: 250, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'Thành phố Hồ Chí Minh,',
                    font: FONT,
                    size: SMALL_SIZE,
                    italics: true,
                  }),
                  new TextRun({
                    break: 1,
                    text: `ngày ${dd} tháng ${mm} năm ${yyyy}`,
                    font: FONT,
                    size: SMALL_SIZE,
                    italics: true,
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  const mediaUrl = String(rawInput.mediaFolderUrl || '').trim();
  const safeMediaUrl = /^https:\/\//i.test(mediaUrl) ? mediaUrl : '';

  const infoItems: Paragraph[] = [
    bodyParagraph([
      new TextRun({ text: '1. Đơn vị tổ chức: ', font: FONT, size: BODY_SIZE, bold: true }),
      new TextRun({ text: unitDisplay, font: FONT, size: BODY_SIZE }),
    ]),
    bodyParagraph([
      new TextRun({ text: '2. Thời gian tổ chức: ', font: FONT, size: BODY_SIZE, bold: true }),
      new TextRun({ text: rawInput.eventDateRange || 'Theo kế hoạch', font: FONT, size: BODY_SIZE }),
    ]),
    bodyParagraph([
      new TextRun({ text: '3. Địa điểm: ', font: FONT, size: BODY_SIZE, bold: true }),
      new TextRun({
        text:
          rawInput.location ||
          'Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh',
        font: FONT,
        size: BODY_SIZE,
      }),
    ]),
    bodyParagraph([
      new TextRun({
        text: '4. Số lượng tham gia (theo điểm danh hệ thống): ',
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
      new TextRun({ text: 'tổng cộng ', font: FONT, size: BODY_SIZE }),
      new TextRun({ text: String(rawInput.stats.total), font: FONT, size: BODY_SIZE, bold: true }),
      new TextRun({ text: ' lượt, trong đó sinh viên tham gia ', font: FONT, size: BODY_SIZE }),
      new TextRun({
        text: String(rawInput.stats.participants),
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
      new TextRun({ text: ', cộng tác viên ', font: FONT, size: BODY_SIZE }),
      new TextRun({
        text: String(rawInput.stats.volunteers),
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
      new TextRun({ text: ', ban tổ chức ', font: FONT, size: BODY_SIZE }),
      new TextRun({
        text: String(rawInput.stats.organizers),
        font: FONT,
        size: BODY_SIZE,
        bold: true,
      }),
      new TextRun({ text: '.', font: FONT, size: BODY_SIZE }),
    ]),
  ];

  if (safeMediaUrl) {
    infoItems.push(
      bodyParagraph(
        [
          new TextRun({
            text: '5. Kho ảnh / video minh chứng: ',
            font: FONT,
            size: BODY_SIZE,
            bold: true,
          }),
          new ExternalHyperlink({
            link: safeMediaUrl,
            children: [
              new TextRun({
                text: safeMediaUrl,
                font: FONT,
                size: 24, // 12pt so Drive URL fits neatly
                color: '1155CC',
                underline: {},
              }),
            ],
          }),
        ],
        { align: AlignmentType.LEFT }
      )
    );
  }

  const hasStructuredSection3 = Boolean(
    rawInput.strengths?.trim() || rawInput.weaknesses?.trim() || rawInput.lessons?.trim()
  );

  const section3Children: Paragraph[] = hasStructuredSection3
    ? [
        subHeading('1. Ưu điểm:'),
        ...textLinesToParagraphs(rawInput.strengths, 'Chưa nhập ưu điểm.'),
        subHeading('2. Hạn chế, khó khăn:'),
        ...textLinesToParagraphs(rawInput.weaknesses, 'Không có.'),
        subHeading('3. Bài học kinh nghiệm:'),
        ...textLinesToParagraphs(rawInput.lessons, 'Chưa nhập bài học kinh nghiệm.'),
      ]
    : textLinesToParagraphs(
        rawInput.strengthsAndLessons,
        'Chưa nhập đánh giá ưu điểm, hạn chế và bài học kinh nghiệm.'
      );

  const sigLeftWidth = Math.round(CONTENT_WIDTH * 0.46); // 4303 twips
  const sigRightWidth = CONTENT_WIDTH - sigLeftWidth; // 5051 twips

  const signatureTable = new Table({
    width: { size: CONTENT_WIDTH, type: WidthType.DXA },
    layout: TableLayoutType.FIXED,
    borders: NO_TABLE_BORDERS,
    columnWidths: [sigLeftWidth, sigRightWidth],
    rows: [
      new TableRow({
        cantSplit: true,
        children: [
          new TableCell({
            width: { size: sigLeftWidth, type: WidthType.DXA },
            borders: NO_CELL_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 0, right: 80 },
            children: [
              new Paragraph({
                spacing: { before: 0, after: 20, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'Nơi nhận:',
                    font: FONT,
                    size: 24,
                    bold: true,
                    italics: true,
                  }),
                ],
              }),
              new Paragraph({
                spacing: { before: 0, after: 20, line: 240, lineRule: LineRuleType.AUTO },
                children: [new TextRun({ text: '- Như trên;', font: FONT, size: SMALL_SIZE })],
              }),
              new Paragraph({
                spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: `- Lưu: VT, ${unitDisplay}.`,
                    font: FONT,
                    size: SMALL_SIZE,
                  }),
                ],
              }),
            ],
          }),
          new TableCell({
            width: { size: sigRightWidth, type: WidthType.DXA },
            borders: NO_CELL_BORDERS,
            verticalAlign: VerticalAlign.TOP,
            margins: { top: 0, bottom: 0, left: 80, right: 0 },
            children: [
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 20, line: 250, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: 'TM. BAN TỔ CHỨC',
                    font: FONT,
                    size: BODY_SIZE,
                    bold: true,
                  }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 20, line: 250, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: String(rawInput.reporterRole || 'NGƯỜI LẬP BÁO CÁO').toUpperCase(),
                    font: FONT,
                    size: BODY_SIZE,
                    bold: true,
                  }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 0, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: '(Ký, ghi rõ họ tên)',
                    font: FONT,
                    size: SMALL_SIZE,
                    italics: true,
                  }),
                ],
              }),
              new Paragraph({
                alignment: AlignmentType.CENTER,
                spacing: { before: 900, after: 0, line: 240, lineRule: LineRuleType.AUTO },
                children: [
                  new TextRun({
                    text: String(rawInput.reporterName || '').trim(),
                    font: FONT,
                    size: BODY_SIZE,
                    bold: true,
                  }),
                ],
              }),
            ],
          }),
        ],
      }),
    ],
  });

  const children: Array<Paragraph | Table> = [
    headerTable,
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { before: 280, after: 40, line: 260, lineRule: LineRuleType.AUTO },
      children: [
        new TextRun({
          text: 'BÁO CÁO',
          font: FONT,
          size: 28, // 14pt
          bold: true,
        }),
      ],
    }),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      keepNext: true,
      spacing: { before: 0, after: 40, line: 270, lineRule: LineRuleType.AUTO },
      children: [
        new TextRun({
          text: `Tổng kết chương trình “${eventName}”`,
          font: FONT,
          size: 27, // 13.5pt
          bold: true,
        }),
      ],
    }),
    ...(showSemester
      ? [
          new Paragraph({
            alignment: AlignmentType.CENTER,
            keepNext: true,
            spacing: { before: 0, after: 40, line: 250, lineRule: LineRuleType.AUTO },
            children: [
              new TextRun({
                text: `(${semesterText})`,
                font: FONT,
                size: 25,
                italics: true,
              }),
            ],
          }),
        ]
      : []),
    shortRule(18, 90, 0),
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 40, after: 140, line: 270, lineRule: LineRuleType.AUTO },
      children: [
        new TextRun({ text: 'Kính gửi: ', font: FONT, size: BODY_SIZE, bold: true }),
        new TextRun({
          text: 'Ban Thường vụ Đoàn Học viện Công nghệ Bưu chính',
          font: FONT,
          size: BODY_SIZE,
        }),
        new TextRun({
          break: 1,
          text: 'Viễn thông Cơ sở tại Thành phố Hồ Chí Minh',
          font: FONT,
          size: BODY_SIZE,
        }),
      ],
    }),
    bodyParagraph([
      new TextRun({
        text: `${unitDisplay} báo cáo tổng kết chương trình “${eventName}” với các nội dung chính như sau:`,
        font: FONT,
        size: BODY_SIZE,
      }),
    ]),
    sectionHeading('I. THÔNG TIN CHUNG VÀ SỐ LIỆU THAM GIA THỰC TẾ'),
    ...infoItems,
    sectionHeading('II. DIỄN BIẾN VÀ KẾT QUẢ ĐẠT ĐƯỢC'),
    ...textLinesToParagraphs(rawInput.summaryAndResults, 'Chưa nhập nội dung diễn biến và kết quả.'),
    sectionHeading('III. ƯU ĐIỂM, HẠN CHẾ VÀ BÀI HỌC KINH NGHIỆM'),
    ...section3Children,
    sectionHeading('IV. KINH PHÍ THỰC HIỆN'),
    ...textLinesToParagraphs(
      rawInput.budgetSummary,
      'Không phát sinh kinh phí / thực hiện theo kế hoạch đã duyệt.'
    ),
    sectionHeading('V. KIẾN NGHỊ, ĐỀ XUẤT'),
    ...textLinesToParagraphs(rawInput.recommendations, 'Không có kiến nghị, đề xuất bổ sung.'),
    bodyParagraph(
      [
        new TextRun({
          text: `Trên đây là báo cáo tổng kết chương trình “${eventName}” của ${unitDisplay}, kính báo cáo Ban Thường vụ Đoàn Học viện Công nghệ Bưu chính Viễn thông Cơ sở tại Thành phố Hồ Chí Minh./.`,
          font: FONT,
          size: BODY_SIZE,
        }),
      ],
      { spaceBefore: 100, spaceAfter: 240 }
    ),
    signatureTable,
  ];

  const doc = new Document({
    styles: {
      default: {
        document: {
          run: {
            font: FONT,
            size: BODY_SIZE,
            color: '000000',
          },
          paragraph: {
            spacing: { line: LINE_SPACING, lineRule: LineRuleType.AUTO },
          },
        },
      },
    },
    sections: [
      {
        properties: {
          page: {
            size: {
              width: A4_WIDTH,
              height: A4_HEIGHT,
            },
            margin: {
              top: MARGIN_TOP,
              right: MARGIN_RIGHT,
              bottom: MARGIN_BOTTOM,
              left: MARGIN_LEFT,
              header: 0,
              footer: 0,
            },
          },
        },
        children,
      },
    ],
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
