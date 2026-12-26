// ═══════════════════════════════════════════════════════════════
// src/lib/google-drive/archive.ts
// Verifies unit-submitted Drive links & clones them into Youth Union Drive
// ═══════════════════════════════════════════════════════════════

import {
  parseGoogleDriveUrl,
  type ParsedDriveUrl,
} from '@/lib/google-drive/url-parser';
import {
  isDriveArchiveConfigured,
  getDriveRootFolderId,
  getDriveArchiveOwnerEmail,
  getDriveFileMetadata,
  findOrCreateFolder,
  copyDriveFile,
  listFolderChildren,
  createGoogleDocFromHtml,
  createGoogleDocFromDocx,
  DRIVE_FOLDER_MIME_TYPE,
} from '@/lib/google-drive/client';
import type { DriveArchiveStatus } from '@/lib/types';

export interface VerifyDriveLinkResult {
  ok: boolean;
  driveConfigured: boolean;
  parsed?: ParsedDriveUrl;
  fileName?: string;
  isFolder?: boolean;
  error?: string;
  warning?: string;
  archiveOwnerEmail: string;
}

export interface ArchiveDriveParams {
  rawUrl: string;
  semester?: string | null;
  unitName?: string | null;
  projectTitle: string;
  projectDate?: string | null;
  category: 'plan' | 'final_report';
  existingProjectFolderId?: string | null;
}

export interface ArchiveDriveResult {
  status: DriveArchiveStatus;
  folderId?: string;
  folderUrl?: string;
  archivedFileId?: string;
  archivedUrl?: string;
  copiedCount?: number;
  error?: string;
}

const MAX_RECURSIVE_DEPTH = 3;
const MAX_FOLDER_FILES = 40;

export function sanitizeDriveSegment(input: string | null | undefined, fallback: string): string {
  const cleaned = String(input || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 90);
  return cleaned || fallback;
}

/**
 * Validates that the submitted URL is a valid Google Drive link AND
 * (when Drive API credentials are configured) verifies that the Youth Union
 * archive account can actually read & copy it.
 */
export async function verifyDriveLinkForSubmission(
  rawUrl: string | null | undefined
): Promise<VerifyDriveLinkResult> {
  const archiveOwnerEmail = getDriveArchiveOwnerEmail();
  const parsed = parseGoogleDriveUrl(rawUrl);

  if (!parsed.valid) {
    return {
      ok: false,
      driveConfigured: isDriveArchiveConfigured(),
      error: parsed.error,
      archiveOwnerEmail,
    };
  }

  if (!isDriveArchiveConfigured()) {
    return {
      ok: true,
      driveConfigured: false,
      parsed,
      isFolder: parsed.kind === 'folder',
      warning:
        'Hệ thống chưa cấu hình khóa Google Drive API trong .env; link hợp lệ về định dạng và sẽ được đồng bộ khi bật kho Drive.',
      archiveOwnerEmail,
    };
  }

  try {
    const meta = await getDriveFileMetadata(parsed.id);
    if (meta.trashed) {
      return {
        ok: false,
        driveConfigured: true,
        parsed,
        error: 'Tệp/thư mục Google Drive này đã bị xóa vào Thùng rác. Vui lòng chọn link khác.',
        archiveOwnerEmail,
      };
    }

    const isFolder = meta.mimeType === DRIVE_FOLDER_MIME_TYPE;
    if (!isFolder && meta.capabilities?.canCopy === false) {
      return {
        ok: false,
        driveConfigured: true,
        parsed,
        fileName: meta.name,
        isFolder: false,
        error:
          'Tệp Google Drive đang bật chế độ chặn tải xuống/sao chép. Vui lòng tắt tùy chọn "Vô hiệu hóa tùy chọn tải xuống, in và sao chép" trong phần Cài đặt chia sẻ của tệp.',
        archiveOwnerEmail,
      };
    }

    return {
      ok: true,
      driveConfigured: true,
      parsed,
      fileName: meta.name,
      isFolder,
      archiveOwnerEmail,
    };
  } catch (err: any) {
    const status = err?.status;
    if (status === 403 || status === 404) {
      return {
        ok: false,
        driveConfigured: true,
        parsed,
        error: `Kho Drive Đoàn Trường không truy cập được link này. Vui lòng bật quyền "Bất kỳ ai có đường liên kết đều có thể xem" HOẶC chia sẻ trực tiếp quyền Xem cho email ${archiveOwnerEmail}.`,
        archiveOwnerEmail,
      };
    }
    return {
      ok: false,
      driveConfigured: true,
      parsed,
      error: `Không thể kiểm tra link Google Drive lúc này (${err?.message || 'Lỗi kết nối'}). Vui lòng thử lại.`,
      archiveOwnerEmail,
    };
  }
}

async function copyFolderContentsRecursive(
  sourceFolderId: string,
  targetFolderId: string,
  depth: number,
  counter: { copied: number }
): Promise<void> {
  if (depth > MAX_RECURSIVE_DEPTH || counter.copied >= MAX_FOLDER_FILES) return;

  const children = await listFolderChildren(sourceFolderId, MAX_FOLDER_FILES - counter.copied);
  for (const item of children) {
    if (counter.copied >= MAX_FOLDER_FILES) break;
    if (item.trashed) continue;

    if (item.mimeType === DRIVE_FOLDER_MIME_TYPE) {
      if (depth < MAX_RECURSIVE_DEPTH) {
        const subFolder = await findOrCreateFolder(
          sanitizeDriveSegment(item.name, 'Thu_Muc_Con'),
          targetFolderId
        );
        await copyFolderContentsRecursive(item.id, subFolder.id, depth + 1, counter);
      }
    } else if (item.capabilities?.canCopy !== false) {
      await copyDriveFile(item.id, item.name, targetFolderId);
      counter.copied += 1;
    }
  }
}

/**
 * Clones a unit's Google Drive file or folder directly into the Youth Union's
 * organized Google Drive archive:
 *   Root -> <Semester> -> <Unit> -> <Date>_<ProjectTitle> -> <01_KeHoach | 02_BaoCaoTongKet>
 */
export async function archiveDriveUrlToProjectFolder(
  params: ArchiveDriveParams
): Promise<ArchiveDriveResult> {
  const rawUrl = String(params.rawUrl || '').trim();
  if (!rawUrl) {
    return { status: 'none' };
  }

  const parsed = parseGoogleDriveUrl(rawUrl);
  if (!parsed.valid) {
    return {
      status: 'external',
      error: parsed.error,
    };
  }

  const rootFolderId = getDriveRootFolderId();
  if (!isDriveArchiveConfigured() || !rootFolderId) {
    return {
      status: 'pending',
      error: 'Chưa cấu hình Google Drive API trên server',
    };
  }

  try {
    const meta = await getDriveFileMetadata(parsed.id);
    if (meta.trashed) {
      return {
        status: 'failed',
        error: 'Tệp/thư mục gốc đã nằm trong Thùng rác.',
      };
    }

    // Resolve or create project folder hierarchy
    let projectFolderId = params.existingProjectFolderId || '';
    let projectFolderUrl = projectFolderId
      ? `https://drive.google.com/drive/folders/${projectFolderId}`
      : '';

    if (!projectFolderId) {
      const semesterFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.semester, 'Chua_Xep_Ky'),
        rootFolderId
      );
      const unitFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.unitName, 'Don_Vi_Khac'),
        semesterFolder.id
      );
      const datePrefix = (params.projectDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const projectFolderName = `${datePrefix}_${sanitizeDriveSegment(params.projectTitle, 'Du_An')}`;
      const projectFolder = await findOrCreateFolder(projectFolderName, unitFolder.id);
      projectFolderId = projectFolder.id;
      projectFolderUrl = projectFolder.webViewLink;
    }

    const categoryFolderName =
      params.category === 'final_report' ? '02_BaoCaoTongKet' : '01_KeHoach';
    const categoryFolder = await findOrCreateFolder(categoryFolderName, projectFolderId);

    const isFolder = meta.mimeType === DRIVE_FOLDER_MIME_TYPE;
    if (isFolder) {
      const counter = { copied: 0 };
      const targetSubFolder = await findOrCreateFolder(
        sanitizeDriveSegment(meta.name, categoryFolderName),
        categoryFolder.id
      );
      await copyFolderContentsRecursive(meta.id, targetSubFolder.id, 1, counter);
      return {
        status: 'synced',
        folderId: projectFolderId,
        folderUrl: projectFolderUrl,
        archivedFileId: targetSubFolder.id,
        archivedUrl: targetSubFolder.webViewLink,
        copiedCount: counter.copied,
      };
    }

    if (meta.capabilities?.canCopy === false) {
      return {
        status: 'failed',
        folderId: projectFolderId,
        folderUrl: projectFolderUrl,
        error: 'Tệp gốc chặn quyền sao chép/tải xuống.',
      };
    }

    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const unitTag = sanitizeDriveSegment(params.unitName, 'DonVi').slice(0, 30);
    const catTag = params.category === 'final_report' ? 'BCTK' : 'KH';
    const standardizedName = `[${unitTag}]_[${catTag}]_${stamp}_${meta.name}`;

    const copied = await copyDriveFile(meta.id, standardizedName, categoryFolder.id);
    return {
      status: 'synced',
      folderId: projectFolderId,
      folderUrl: projectFolderUrl,
      archivedFileId: copied.id,
      archivedUrl: copied.webViewLink,
      copiedCount: 1,
    };
  } catch (err: any) {
    const status = err?.status;
    const ownerEmail = getDriveArchiveOwnerEmail();
    const message =
      status === 403 || status === 404
        ? `Không có quyền truy cập file gốc (cần mở "Bất kỳ ai có liên kết đều xem được" hoặc share cho ${ownerEmail}).`
        : err?.message || 'Lỗi không xác định khi sao lưu Google Drive.';
    return {
      status: 'failed',
      error: message,
    };
  }
}

export interface LowPriorityMediaArchiveParams {
  rawUrl: string;
  semester?: string | null;
  unitName?: string | null;
  projectTitle: string;
  projectDate?: string | null;
  existingProjectFolderId?: string | null;
  maxFilesPerRun?: number;
  maxDurationMs?: number;
  throttleMs?: number;
}

export interface LowPriorityMediaArchiveResult {
  status: 'synced' | 'partial' | 'failed' | 'none';
  folderId?: string;
  folderUrl?: string;
  mediaFolderId?: string;
  mediaFolderUrl?: string;
  copiedThisRun: number;
  totalArchivedCount: number;
  hasMore: boolean;
  error?: string;
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Low-priority, resumable media folder archiver designed for nightly cron runs (02:00 VN).
 * - Copies 1 file at a time with gentle throttling (`throttleMs`) to preserve CPU/RAM/quota.
 * - Deduplicates by filename in the destination folder so interrupted or large (>120 files)
 *   folders resume seamlessly across subsequent nightly runs without duplicating files.
 */
export async function archiveMediaFolderLowPriority(
  params: LowPriorityMediaArchiveParams
): Promise<LowPriorityMediaArchiveResult> {
  const rawUrl = String(params.rawUrl || '').trim();
  if (!rawUrl) {
    return { status: 'none', copiedThisRun: 0, totalArchivedCount: 0, hasMore: false };
  }

  const parsed = parseGoogleDriveUrl(rawUrl);
  if (!parsed.valid) {
    return {
      status: 'failed',
      copiedThisRun: 0,
      totalArchivedCount: 0,
      hasMore: false,
      error: parsed.error,
    };
  }

  const rootFolderId = getDriveRootFolderId();
  if (!isDriveArchiveConfigured() || !rootFolderId) {
    return {
      status: 'failed',
      copiedThisRun: 0,
      totalArchivedCount: 0,
      hasMore: false,
      error: 'Chưa cấu hình Google Drive API trên server.',
    };
  }

  const maxFilesPerRun = Math.max(1, params.maxFilesPerRun ?? 120);
  const maxDurationMs = Math.max(5_000, params.maxDurationMs ?? 35_000);
  const throttleMs = params.throttleMs ?? 200;
  const startedAt = Date.now();

  try {
    const meta = await getDriveFileMetadata(parsed.id);
    if (meta.trashed) {
      return {
        status: 'failed',
        copiedThisRun: 0,
        totalArchivedCount: 0,
        hasMore: false,
        error: 'Thư mục/tệp ảnh gốc đã bị xóa vào Thùng rác.',
      };
    }

    let projectFolderId = params.existingProjectFolderId || '';
    let projectFolderUrl = projectFolderId
      ? `https://drive.google.com/drive/folders/${projectFolderId}`
      : '';

    if (!projectFolderId) {
      const semesterFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.semester, 'Chua_Xep_Ky'),
        rootFolderId
      );
      const unitFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.unitName, 'Don_Vi_Khac'),
        semesterFolder.id
      );
      const datePrefix = (params.projectDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const projectFolderName = `${datePrefix}_${sanitizeDriveSegment(params.projectTitle, 'Du_An')}`;
      const projectFolder = await findOrCreateFolder(projectFolderName, unitFolder.id);
      projectFolderId = projectFolder.id;
      projectFolderUrl = projectFolder.webViewLink;
    }

    const mediaRootFolder = await findOrCreateFolder('03_AnhMinhChung', projectFolderId);

    const isFolder = meta.mimeType === DRIVE_FOLDER_MIME_TYPE;
    if (!isFolder) {
      if (meta.capabilities?.canCopy === false) {
        return {
          status: 'failed',
          folderId: projectFolderId,
          folderUrl: projectFolderUrl,
          mediaFolderId: mediaRootFolder.id,
          mediaFolderUrl: mediaRootFolder.webViewLink,
          copiedThisRun: 0,
          totalArchivedCount: 0,
          hasMore: false,
          error: 'Tệp ảnh/video gốc chặn quyền sao chép.',
        };
      }
      const existingDest = await listFolderChildren(mediaRootFolder.id, 100);
      const existingNames = new Set(existingDest.map((f) => f.name));
      if (!existingNames.has(meta.name)) {
        await copyDriveFile(meta.id, meta.name, mediaRootFolder.id);
      }
      return {
        status: 'synced',
        folderId: projectFolderId,
        folderUrl: projectFolderUrl,
        mediaFolderId: mediaRootFolder.id,
        mediaFolderUrl: mediaRootFolder.webViewLink,
        copiedThisRun: existingNames.has(meta.name) ? 0 : 1,
        totalArchivedCount: Math.max(1, existingNames.size + (existingNames.has(meta.name) ? 0 : 1)),
        hasMore: false,
      };
    }

    // Recursive low-priority copy with deduplication and time/count budget
    const state = { copiedThisRun: 0, totalSeenInDest: 0, hasMore: false };

    const syncDir = async (srcDirId: string, dstDirId: string, depth: number): Promise<void> => {
      if (depth > MAX_RECURSIVE_DEPTH) return;
      const [srcChildren, dstChildren] = await Promise.all([
        listFolderChildren(srcDirId, 100),
        listFolderChildren(dstDirId, 100),
      ]);
      const existingDestNames = new Set(
        dstChildren.filter((c) => c.mimeType !== DRIVE_FOLDER_MIME_TYPE).map((c) => c.name)
      );
      state.totalSeenInDest += existingDestNames.size;

      for (const item of srcChildren) {
        if (item.trashed) continue;
        if (
          state.copiedThisRun >= maxFilesPerRun ||
          Date.now() - startedAt >= maxDurationMs
        ) {
          state.hasMore = true;
          return;
        }

        if (item.mimeType === DRIVE_FOLDER_MIME_TYPE) {
          if (depth < MAX_RECURSIVE_DEPTH) {
            const subDst = await findOrCreateFolder(
              sanitizeDriveSegment(item.name, 'Album'),
              dstDirId
            );
            await syncDir(item.id, subDst.id, depth + 1);
            if (state.hasMore) return;
          }
          continue;
        }

        if (item.capabilities?.canCopy === false) continue;
        if (existingDestNames.has(item.name)) continue;

        await copyDriveFile(item.id, item.name, dstDirId);
        state.copiedThisRun += 1;
        state.totalSeenInDest += 1;
        existingDestNames.add(item.name);
        await sleepMs(throttleMs);
      }
    };

    await syncDir(meta.id, mediaRootFolder.id, 1);

    return {
      status: state.hasMore ? 'partial' : 'synced',
      folderId: projectFolderId,
      folderUrl: projectFolderUrl,
      mediaFolderId: mediaRootFolder.id,
      mediaFolderUrl: mediaRootFolder.webViewLink,
      copiedThisRun: state.copiedThisRun,
      totalArchivedCount: state.totalSeenInDest,
      hasMore: state.hasMore,
    };
  } catch (err: any) {
    const ownerEmail = getDriveArchiveOwnerEmail();
    const message =
      err?.status === 403 || err?.status === 404
        ? `Không truy cập được folder ảnh gốc (cần mở quyền Xem công khai hoặc share cho ${ownerEmail}).`
        : err?.message || 'Lỗi khi sao lưu folder ảnh minh chứng.';
    return {
      status: 'failed',
      copiedThisRun: 0,
      totalArchivedCount: 0,
      hasMore: false,
      error: message,
    };
  }
}

/**
 * Generates a native Google Docs file from a true OOXML (.docx) buffer (or HTML fallback)
 * directly inside the project's `02_BaoCaoTongKet` folder on the Youth Union Google Drive.
 */
export async function createFinalReportDocInProjectFolder(params: {
  docxBuffer?: Buffer;
  html?: string;
  semester?: string | null;
  unitName?: string | null;
  projectTitle: string;
  projectDate?: string | null;
  existingProjectFolderId?: string | null;
}): Promise<{
  ok: boolean;
  folderId?: string;
  folderUrl?: string;
  docId?: string;
  docUrl?: string;
  error?: string;
}> {
  const rootFolderId = getDriveRootFolderId();
  if (!isDriveArchiveConfigured() || !rootFolderId) {
    return {
      ok: false,
      error: 'Hệ thống chưa cấu hình Google Drive API trên server nên chưa thể tạo file Google Docs tự động.',
    };
  }

  try {
    let projectFolderId = params.existingProjectFolderId || '';
    let projectFolderUrl = projectFolderId
      ? `https://drive.google.com/drive/folders/${projectFolderId}`
      : '';

    if (!projectFolderId) {
      const semesterFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.semester, 'Chua_Xep_Ky'),
        rootFolderId
      );
      const unitFolder = await findOrCreateFolder(
        sanitizeDriveSegment(params.unitName, 'Don_Vi_Khac'),
        semesterFolder.id
      );
      const datePrefix = (params.projectDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
      const projectFolderName = `${datePrefix}_${sanitizeDriveSegment(params.projectTitle, 'Du_An')}`;
      const projectFolder = await findOrCreateFolder(projectFolderName, unitFolder.id);
      projectFolderId = projectFolder.id;
      projectFolderUrl = projectFolder.webViewLink;
    }

    const reportFolder = await findOrCreateFolder('02_BaoCaoTongKet', projectFolderId);
    const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const unitTag = sanitizeDriveSegment(params.unitName, 'DonVi').slice(0, 30);
    const titleTag = sanitizeDriveSegment(params.projectTitle, 'SuKien').slice(0, 50);
    const docTitle = `[${unitTag}]_[BCTK]_${stamp}_${titleTag}`;

    const created = params.docxBuffer
      ? await createGoogleDocFromDocx({
          title: docTitle,
          docxBuffer: params.docxBuffer,
          parentId: reportFolder.id,
        })
      : await createGoogleDocFromHtml({
          title: docTitle,
          html: params.html || '',
          parentId: reportFolder.id,
        });

    return {
      ok: true,
      folderId: projectFolderId,
      folderUrl: projectFolderUrl,
      docId: created.id,
      docUrl: created.webViewLink,
    };
  } catch (err: any) {
    return {
      ok: false,
      error: err?.message || 'Không thể tạo file Google Docs báo cáo tổng kết lúc này.',
    };
  }
}
