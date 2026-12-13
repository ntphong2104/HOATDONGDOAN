// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/url-parser.ts
// Strict Google Drive / Google Docs URL validator & ID extractor
// Safe to import in both Client Components and Server Routes
// ═══════════════════════════════════════════════════════════════

export type DriveResourceKind =
  | 'file'
  | 'folder'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'form';

export interface ParsedDriveUrl {
  valid: true;
  id: string;
  kind: DriveResourceKind;
  normalizedUrl: string;
}

export interface InvalidDriveUrl {
  valid: false;
  error: string;
}

export type ParseDriveUrlResult = ParsedDriveUrl | InvalidDriveUrl;

const ALLOWED_DRIVE_HOSTS = new Set(['drive.google.com', 'docs.google.com']);
const DRIVE_ID_REGEX = /^[a-zA-Z0-9_-]{10,120}$/;

function buildCanonicalUrl(id: string, kind: DriveResourceKind): string {
  switch (kind) {
    case 'folder':
      return `https://drive.google.com/drive/folders/${id}`;
    case 'document':
      return `https://docs.google.com/document/d/${id}/view`;
    case 'spreadsheet':
      return `https://docs.google.com/spreadsheets/d/${id}/view`;
    case 'presentation':
      return `https://docs.google.com/presentation/d/${id}/view`;
    case 'form':
      return `https://docs.google.com/forms/d/${id}/viewform`;
    default:
      return `https://drive.google.com/file/d/${id}/view`;
  }
}

/**
 * Strictly validates that a URL points to a Google Drive / Google Docs resource
 * and extracts its resource ID. Rejects non-Google hosts, non-HTTPS protocols,
 * and malformed IDs to prevent SSRF or Drive API query injection.
 */
export function parseGoogleDriveUrl(rawInput: string | null | undefined): ParseDriveUrlResult {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      error: 'Vui lòng nhập đường dẫn Google Drive.',
    };
  }

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    // Allow users who omit https:// for drive.google.com / docs.google.com
    if (/^(drive|docs)\.google\.com\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return {
        valid: false,
        error: 'Chỉ chấp nhận đường dẫn Google Drive (drive.google.com hoặc docs.google.com).',
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return {
      valid: false,
      error: 'Đường dẫn không hợp lệ. Vui lòng dán đúng link Google Drive.',
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      error: 'Link Google Drive phải sử dụng giao thức HTTPS.',
    };
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_DRIVE_HOSTS.has(host)) {
    return {
      valid: false,
      error:
        'Chỉ chấp nhận link Google Drive (drive.google.com / docs.google.com). Không chấp nhận link ngoài (Canva, Notion, OneDrive, v.v.).',
    };
  }

  const pathname = parsed.pathname;

  // 1. Folder URLs: /drive/folders/<ID> or /drive/u/0/folders/<ID> or /folderview?id=<ID>
  const folderMatch = pathname.match(/\/drive(?:\/u\/\d+)?\/folders\/([a-zA-Z0-9_-]+)/);
  if (folderMatch && DRIVE_ID_REGEX.test(folderMatch[1])) {
    const id = folderMatch[1];
    return { valid: true, id, kind: 'folder', normalizedUrl: buildCanonicalUrl(id, 'folder') };
  }

  // 2. Drive file URLs: /file/d/<ID>/...
  const fileMatch = pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (fileMatch && DRIVE_ID_REGEX.test(fileMatch[1])) {
    const id = fileMatch[1];
    return { valid: true, id, kind: 'file', normalizedUrl: buildCanonicalUrl(id, 'file') };
  }

  // 3. Google Docs / Sheets / Slides / Forms: /document/d/<ID>, /spreadsheets/d/<ID>, etc.
  const docsMatch = pathname.match(
    /\/(document|spreadsheets|presentation|forms)(?:\/u\/\d+)?\/d\/([a-zA-Z0-9_-]+)/
  );
  if (docsMatch && DRIVE_ID_REGEX.test(docsMatch[2])) {
    const typeMap: Record<string, DriveResourceKind> = {
      document: 'document',
      spreadsheets: 'spreadsheet',
      presentation: 'presentation',
      forms: 'form',
    };
    const kind = typeMap[docsMatch[1]] || 'file';
    const id = docsMatch[2];
    return { valid: true, id, kind, normalizedUrl: buildCanonicalUrl(id, kind) };
  }

  // 4. Query-param style: /open?id=<ID>, /uc?id=<ID>, /folderview?id=<ID>
  const queryId = parsed.searchParams.get('id');
  if (queryId && DRIVE_ID_REGEX.test(queryId)) {
    const kind: DriveResourceKind = pathname.includes('folderview') ? 'folder' : 'file';
    return { valid: true, id: queryId, kind, normalizedUrl: buildCanonicalUrl(queryId, kind) };
  }

  return {
    valid: false,
    error:
      'Không tìm thấy mã tệp/thư mục trong đường dẫn Google Drive. Vui lòng dùng nút "Sao chép đường liên kết" trực tiếp từ Google Drive.',
  };
}

export function isValidGoogleDriveUrl(rawInput: string | null | undefined): boolean {
  return parseGoogleDriveUrl(rawInput).valid;
}
