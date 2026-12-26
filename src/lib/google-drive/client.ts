// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/client.ts
// Lightweight Google Drive API v3 client (zero external packages)
// Supports BOTH:
//   Mode 1: OAuth2 Refresh Token (Gmail / Google One / @ptithcm.edu.vn My Drive)
//   Mode 2: Service Account JWT  (Google Workspace Shared Drive)
// ═══════════════════════════════════════════════════════════════

import crypto from 'crypto';

const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';
const FOLDER_MIME_TYPE = 'application/vnd.google-apps.folder';

export interface DriveFileMetadata {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  trashed?: boolean;
  capabilities?: {
    canCopy?: boolean;
    canDownload?: boolean;
  };
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
}

const g = globalThis as unknown as {
  __hddDriveTokenCache?: CachedToken | null;
};

export function getDriveRootFolderId(): string | null {
  const id = (process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '').trim();
  return id || null;
}

export function getDriveArchiveOwnerEmail(): string {
  return (
    process.env.NEXT_PUBLIC_GOOGLE_DRIVE_ARCHIVE_EMAIL?.trim() ||
    'doanthanhnien@ptithcm.edu.vn'
  );
}

function hasOAuthConfig(): boolean {
  return Boolean(
    process.env.GOOGLE_DRIVE_CLIENT_ID?.trim() &&
      process.env.GOOGLE_DRIVE_CLIENT_SECRET?.trim() &&
      process.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim()
  );
}

function parseServiceAccountJson(): { client_email: string; private_key: string } | null {
  const raw = (process.env.GOOGLE_DRIVE_SERVICE_ACCOUNT_JSON || '').trim();
  if (!raw) return null;
  try {
    const decoded = raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf-8');
    const obj = JSON.parse(decoded);
    if (obj?.client_email && obj?.private_key) {
      return {
        client_email: String(obj.client_email),
        private_key: String(obj.private_key).replace(/\\n/g, '\n'),
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function isDriveArchiveConfigured(): boolean {
  if (!getDriveRootFolderId()) return false;
  return hasOAuthConfig() || Boolean(parseServiceAccountJson());
}

export function getDriveAuthMode(): 'oauth2' | 'service_account' | 'unconfigured' {
  if (!getDriveRootFolderId()) return 'unconfigured';
  if (hasOAuthConfig()) return 'oauth2';
  if (parseServiceAccountJson()) return 'service_account';
  return 'unconfigured';
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

async function fetchAccessToken(): Promise<string> {
  const cached = g.__hddDriveTokenCache;
  if (cached && cached.expiresAtMs > Date.now() + 60_000) {
    return cached.accessToken;
  }

  // Prefer OAuth2 Refresh Token (works on both personal Gmail/Google One and Workspace My Drive)
  if (hasOAuthConfig()) {
    const body = new URLSearchParams({
      client_id: process.env.GOOGLE_DRIVE_CLIENT_ID!.trim(),
      client_secret: process.env.GOOGLE_DRIVE_CLIENT_SECRET!.trim(),
      refresh_token: process.env.GOOGLE_DRIVE_REFRESH_TOKEN!.trim(),
      grant_type: 'refresh_token',
    });

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      throw new Error(
        `Google Drive OAuth2 token error: ${data?.error_description || data?.error || res.status}`
      );
    }

    const expiresInSec = Number(data.expires_in) || 3500;
    g.__hddDriveTokenCache = {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return data.access_token;
  }

  // Fallback to Service Account JWT (for Shared Drives)
  const sa = parseServiceAccountJson();
  if (sa) {
    const nowSec = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64UrlEncode(
      JSON.stringify({
        iss: sa.client_email,
        scope: DRIVE_SCOPE,
        aud: GOOGLE_TOKEN_URL,
        iat: nowSec,
        exp: nowSec + 3600,
      })
    );
    const unsigned = `${header}.${payload}`;
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(unsigned);
    signer.end();
    const signature = base64UrlEncode(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${signature}`;

    const body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    });

    const res = await fetch(GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.access_token) {
      throw new Error(
        `Google Drive Service Account token error: ${data?.error_description || data?.error || res.status}`
      );
    }

    const expiresInSec = Number(data.expires_in) || 3500;
    g.__hddDriveTokenCache = {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return data.access_token;
  }

  throw new Error('Google Drive API chưa được cấu hình trong biến môi trường.');
}

async function driveFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const token = await fetchAccessToken();
  const res = await fetch(`${DRIVE_API_BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg =
      data?.error?.message ||
      (typeof data?.error === 'string' ? data.error : `Drive API HTTP ${res.status}`);
    const err: Error & { status?: number } = new Error(errMsg);
    err.status = res.status;
    throw err;
  }
  return data as T;
}

function escapeDriveQueryLiteral(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export async function getDriveFileMetadata(fileId: string): Promise<DriveFileMetadata> {
  const fields = encodeURIComponent(
    'id,name,mimeType,webViewLink,trashed,capabilities(canCopy,canDownload)'
  );
  return driveFetch<DriveFileMetadata>(
    `/files/${encodeURIComponent(fileId)}?fields=${fields}&supportsAllDrives=true`
  );
}

export async function findOrCreateFolder(
  folderName: string,
  parentId: string
): Promise<{ id: string; webViewLink: string }> {
  const safeName = folderName.trim().slice(0, 120) || 'Chua_Phan_Loai';
  const q = [
    `mimeType = '${FOLDER_MIME_TYPE}'`,
    `name = '${escapeDriveQueryLiteral(safeName)}'`,
    `'${escapeDriveQueryLiteral(parentId)}' in parents`,
    'trashed = false',
  ].join(' and ');

  const searchRes = await driveFetch<{ files?: Array<{ id: string; webViewLink?: string }> }>(
    `/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('files(id,webViewLink)')}&pageSize=1&supportsAllDrives=true&includeItemsFromAllDrives=true`
  );

  if (searchRes.files && searchRes.files.length > 0) {
    const existing = searchRes.files[0];
    return {
      id: existing.id,
      webViewLink: existing.webViewLink || `https://drive.google.com/drive/folders/${existing.id}`,
    };
  }

  const created = await driveFetch<{ id: string; webViewLink?: string }>(
    `/files?fields=${encodeURIComponent('id,webViewLink')}&supportsAllDrives=true`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: safeName,
        mimeType: FOLDER_MIME_TYPE,
        parents: [parentId],
      }),
    }
  );

  return {
    id: created.id,
    webViewLink: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

export async function copyDriveFile(
  sourceFileId: string,
  newName: string,
  targetParentId: string
): Promise<{ id: string; webViewLink: string }> {
  const copied = await driveFetch<{ id: string; webViewLink?: string }>(
    `/files/${encodeURIComponent(sourceFileId)}/copy?fields=${encodeURIComponent('id,webViewLink')}&supportsAllDrives=true`,
    {
      method: 'POST',
      body: JSON.stringify({
        name: newName.trim().slice(0, 180),
        parents: [targetParentId],
      }),
    }
  );

  return {
    id: copied.id,
    webViewLink: copied.webViewLink || `https://drive.google.com/file/d/${copied.id}/view`,
  };
}

export async function listFolderChildren(
  folderId: string,
  maxItems = 50
): Promise<DriveFileMetadata[]> {
  const q = `'${escapeDriveQueryLiteral(folderId)}' in parents and trashed = false`;
  const fields = encodeURIComponent(
    'files(id,name,mimeType,webViewLink,trashed,capabilities(canCopy,canDownload))'
  );
  const res = await driveFetch<{ files?: DriveFileMetadata[] }>(
    `/files?q=${encodeURIComponent(q)}&fields=${fields}&pageSize=${Math.min(maxItems, 100)}&supportsAllDrives=true&includeItemsFromAllDrives=true`
  );
  return res.files || [];
}

export const DRIVE_FOLDER_MIME_TYPE = FOLDER_MIME_TYPE;

/**
 * Creates a native Google Docs file directly in a target Drive folder by uploading
 * styled HTML via multipart upload (`mimeType: application/vnd.google-apps.document`).
 * Google Drive automatically converts the HTML into an editable Google Doc.
 */
export async function createGoogleDocFromHtml(params: {
  title: string;
  html: string;
  parentId: string;
}): Promise<{ id: string; webViewLink: string }> {
  const token = await fetchAccessToken();
  const boundary = `hdd_doc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const metadata = JSON.stringify({
    name: params.title.trim().slice(0, 180),
    mimeType: 'application/vnd.google-apps.document',
    parents: [params.parentId],
  });

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadata}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: text/html; charset=UTF-8\r\n\r\n` +
    `${params.html}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${encodeURIComponent(
      'id,webViewLink'
    )}&supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    const errMsg =
      data?.error?.message ||
      (typeof data?.error === 'string' ? data.error : `Drive upload HTTP ${res.status}`);
    const err: Error & { status?: number } = new Error(errMsg);
    err.status = res.status;
    throw err;
  }

  return {
    id: data.id,
    webViewLink: data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`,
  };
}

/**
 * Creates a native Google Docs file by uploading a real OOXML (.docx) binary buffer
 * via multipart upload (`mimeType: application/vnd.google-apps.document`).
 * Unlike HTML import, Google Docs preserves A4 page size, exact margins, borderless tables,
 * Times New Roman default font, real underlines/rules, and keepNext heading rules.
 */
export async function createGoogleDocFromDocx(params: {
  title: string;
  docxBuffer: Buffer;
  parentId: string;
}): Promise<{ id: string; webViewLink: string }> {
  const token = await fetchAccessToken();
  const boundary = `hdd_docx_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  const metadata = JSON.stringify({
    name: params.title.trim().slice(0, 180),
    mimeType: 'application/vnd.google-apps.document',
    parents: [params.parentId],
  });

  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
      `${metadata}\r\n` +
      `--${boundary}\r\n` +
      `Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document\r\n\r\n`,
    'utf-8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf-8');
  const multipartBody = Buffer.concat([head, params.docxBuffer, tail]);

  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=${encodeURIComponent(
      'id,webViewLink'
    )}&supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
        'Content-Length': String(multipartBody.length),
      },
      body: new Uint8Array(multipartBody),
    }
  );

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.id) {
    const errMsg =
      data?.error?.message ||
      (typeof data?.error === 'string' ? data.error : `Drive upload HTTP ${res.status}`);
    const err: Error & { status?: number } = new Error(errMsg);
    err.status = res.status;
    throw err;
  }

  return {
    id: data.id,
    webViewLink: data.webViewLink || `https://docs.google.com/document/d/${data.id}/edit`,
  };
}
