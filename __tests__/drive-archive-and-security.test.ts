import { parseGoogleDriveUrl, isValidGoogleDriveUrl } from '@/lib/google-drive/url-parser';
import {
  verifyDriveLinkForSubmission,
  archiveDriveUrlToProjectFolder,
  archiveMediaFolderLowPriority,
  sanitizeDriveSegment,
} from '@/lib/google-drive/archive';

describe('Google Drive URL Parser & Security Validation', () => {
  test('accepts all valid Google Drive & Docs URL formats', () => {
    const validCases = [
      {
        url: 'https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing',
        id: '1AbCdEfGhIjKlMnOpQrStUvWxYz',
        kind: 'file',
      },
      {
        url: 'https://drive.google.com/drive/folders/16LNhIxdgKBUcsrwJs7WjSxi_qonrnyuI',
        id: '16LNhIxdgKBUcsrwJs7WjSxi_qonrnyuI',
        kind: 'folder',
      },
      {
        url: 'https://drive.google.com/drive/u/0/folders/16LNhIxdgKBUcsrwJs7WjSxi_qonrnyuI?usp=drive_link',
        id: '16LNhIxdgKBUcsrwJs7WjSxi_qonrnyuI',
        kind: 'folder',
      },
      {
        url: 'https://drive.google.com/open?id=1AbCdEfGhIjKlMnOpQrSt',
        id: '1AbCdEfGhIjKlMnOpQrSt',
        kind: 'file',
      },
      {
        url: 'https://docs.google.com/document/d/1DocIdExample123456789/edit',
        id: '1DocIdExample123456789',
        kind: 'document',
      },
      {
        url: 'https://docs.google.com/spreadsheets/d/1SheetIdExample123456/edit#gid=0',
        id: '1SheetIdExample123456',
        kind: 'spreadsheet',
      },
      {
        url: 'https://docs.google.com/presentation/d/1SlideIdExample123456/edit',
        id: '1SlideIdExample123456',
        kind: 'presentation',
      },
    ];

    for (const c of validCases) {
      const res = parseGoogleDriveUrl(c.url);
      expect(res.valid).toBe(true);
      if (res.valid) {
        expect(res.id).toBe(c.id);
        expect(res.kind).toBe(c.kind);
      }
      expect(isValidGoogleDriveUrl(c.url)).toBe(true);
    }
  });

  test('strictly blocks non-Google-Drive links, SSRF, protocol tricks, and query injection', () => {
    const blockedUrls = [
      '',
      '   ',
      'https://www.canva.com/design/DAF123456789/view',
      'https://notion.so/plan-123456789012',
      'https://1drv.ms/b/s!AkExample',
      'http://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view', // non-HTTPS
      'https://drive.google.com.evil.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view', // subdomain spoof
      'https://evil.com/?next=https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrSt/view',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'http://127.0.0.1:3000/api/admin/stats',
      'https://drive.google.com/file/d/short/view', // ID too short
      "https://drive.google.com/open?id=1234567890' or trashed=false", // Drive query injection
      'https://drive.google.com/drive/my-drive', // no ID
    ];

    for (const bad of blockedUrls) {
      const res = parseGoogleDriveUrl(bad);
      expect(res.valid).toBe(false);
      expect(isValidGoogleDriveUrl(bad)).toBe(false);
    }
  });

  test('sanitizes folder/file name segments safely', () => {
    expect(sanitizeDriveSegment('LCĐ / CNTT: "Hội thảo" <2026>?', 'Fallback')).toBe(
      'LCĐ CNTT Hội thảo 2026'
    );
    expect(sanitizeDriveSegment('   ', 'Fallback')).toBe('Fallback');
  });
});

describe('Google Drive Verification & Archiving (Mocked Drive API)', () => {
  const originalEnv = { ...process.env };
  const originalFetch = global.fetch;

  const mockJsonRes = (body: any, status = 200) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  });

  beforeEach(() => {
    (globalThis as any).__hddDriveTokenCache = null;
    process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = '16LNhIxdgKBUcsrwJs7WjSxi_qonrnyuI';
    process.env.GOOGLE_DRIVE_CLIENT_ID = 'test-client-id';
    process.env.GOOGLE_DRIVE_CLIENT_SECRET = 'test-client-secret';
    process.env.GOOGLE_DRIVE_REFRESH_TOKEN = 'test-refresh-token';
    process.env.NEXT_PUBLIC_GOOGLE_DRIVE_ARCHIVE_EMAIL = 'doanthanhnien@ptithcm.edu.vn';
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    global.fetch = originalFetch;
    (globalThis as any).__hddDriveTokenCache = null;
  });

  test('rejects inaccessible (403/404) Drive file with clear guidance mentioning archive email', async () => {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) {
        return mockJsonRes({ access_token: 'tok_123', expires_in: 3600 }, 200);
      }
      return mockJsonRes({ error: { message: 'File not found' } }, 404);
    }) as any;

    const res = await verifyDriveLinkForSubmission(
      'https://drive.google.com/file/d/1LockedFileId123456789/view'
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('doanthanhnien@ptithcm.edu.vn');
  });

  test('rejects Drive file with copy disabled (capabilities.canCopy === false)', async () => {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) {
        return mockJsonRes({ access_token: 'tok_123', expires_in: 3600 }, 200);
      }
      return mockJsonRes(
        {
          id: '1NoCopyFileId123456789',
          name: 'KeHoach.pdf',
          mimeType: 'application/pdf',
          trashed: false,
          capabilities: { canCopy: false },
        },
        200
      );
    }) as any;

    const res = await verifyDriveLinkForSubmission(
      'https://drive.google.com/file/d/1NoCopyFileId123456789/view'
    );
    expect(res.ok).toBe(false);
    expect(res.error).toContain('chặn tải xuống/sao chép');
  });

  test('clones single file into organized Semester -> Unit -> Project -> 01_KeHoach folder tree', async () => {
    let createdFolders = 0;
    global.fetch = jest.fn(async (url: any, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) {
        return mockJsonRes({ access_token: 'tok_123', expires_in: 3600 }, 200);
      }
      // File metadata lookup
      if (u.includes('/files/1ValidPlanFile123456?')) {
        return mockJsonRes(
          {
            id: '1ValidPlanFile123456',
            name: 'KeHoach_HoiThao.pdf',
            mimeType: 'application/pdf',
            trashed: false,
            capabilities: { canCopy: true },
          },
          200
        );
      }
      // Folder search (return empty so it creates)
      if (u.includes('/files?q=')) {
        return mockJsonRes({ files: [] }, 200);
      }
      // Folder create
      if (u.includes('/files?fields=') && init?.method === 'POST') {
        createdFolders += 1;
        return mockJsonRes(
          {
            id: `folder_${createdFolders}`,
            webViewLink: `https://drive.google.com/drive/folders/folder_${createdFolders}`,
          },
          200
        );
      }
      // File copy
      if (u.includes('/files/1ValidPlanFile123456/copy')) {
        return mockJsonRes(
          {
            id: 'copied_file_999',
            webViewLink: 'https://drive.google.com/file/d/copied_file_999/view',
          },
          200
        );
      }
      return mockJsonRes({ error: 'unexpected url ' + u }, 500);
    }) as any;

    const res = await archiveDriveUrlToProjectFolder({
      rawUrl: 'https://drive.google.com/file/d/1ValidPlanFile123456/view',
      semester: 'HK1 2026-2027',
      unitName: 'LCĐ Công nghệ Thông tin',
      projectTitle: 'Hội thảo AI',
      projectDate: '2026-10-15',
      category: 'plan',
    });

    expect(res.status).toBe('synced');
    expect(res.archivedFileId).toBe('copied_file_999');
    expect(res.archivedUrl).toBe('https://drive.google.com/file/d/copied_file_999/view');
    expect(res.folderId).toBe('folder_3'); // Semester (1) -> Unit (2) -> Project (3) -> 01_KeHoach (4)
    expect(createdFolders).toBe(4);
    expect(res.copiedCount).toBe(1);
  });

  test('archiveMediaFolderLowPriority skips existing files and returns partial when hitting maxFilesPerRun', async () => {
    const copiedNames: string[] = [];
    global.fetch = jest.fn(async (url: any, init?: RequestInit) => {
      const u = String(url);
      if (u.includes('oauth2.googleapis.com/token')) {
        return mockJsonRes({ access_token: 'tok_123', expires_in: 3600 }, 200);
      }
      if (u.includes('/files/1MediaFolder123456789?')) {
        return mockJsonRes(
          {
            id: '1MediaFolder123456789',
            name: 'AnhSuKien',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
          200
        );
      }
      // Folder search (03_AnhMinhChung)
      if (u.includes('application%2Fvnd.google-apps.folder') && u.includes('/files?q=')) {
        return mockJsonRes(
          { files: [{ id: 'dst_media_03', webViewLink: 'https://drive.google.com/drive/folders/dst_media_03' }] },
          200
        );
      }
      // List source folder children (3 photos)
      if (u.includes('1MediaFolder123456789') && u.includes('in%20parents')) {
        return mockJsonRes(
          {
            files: [
              { id: 'img1', name: 'IMG_01.jpg', mimeType: 'image/jpeg', capabilities: { canCopy: true } },
              { id: 'img2', name: 'IMG_02.jpg', mimeType: 'image/jpeg', capabilities: { canCopy: true } },
              { id: 'img3', name: 'IMG_03.jpg', mimeType: 'image/jpeg', capabilities: { canCopy: true } },
            ],
          },
          200
        );
      }
      // List destination folder children (IMG_01.jpg already archived from previous night)
      if (u.includes('dst_media_03') && u.includes('in%20parents')) {
        return mockJsonRes(
          {
            files: [{ id: 'old1', name: 'IMG_01.jpg', mimeType: 'image/jpeg' }],
          },
          200
        );
      }
      if (u.includes('/copy') && init?.method === 'POST') {
        const payload = JSON.parse(String(init.body || '{}'));
        copiedNames.push(payload.name);
        return mockJsonRes({ id: `cp_${copiedNames.length}`, webViewLink: 'https://drive.google.com/file/d/cp/view' }, 200);
      }
      return mockJsonRes({ files: [] }, 200);
    }) as any;

    const res = await archiveMediaFolderLowPriority({
      rawUrl: 'https://drive.google.com/drive/folders/1MediaFolder123456789',
      projectTitle: 'Hội thảo AI',
      existingProjectFolderId: 'existing_proj_1',
      maxFilesPerRun: 1,
      throttleMs: 0,
    });

    expect(res.status).toBe('partial');
    expect(res.hasMore).toBe(true);
    expect(res.copiedThisRun).toBe(1);
    expect(copiedNames).toEqual(['IMG_02.jpg']); // Skipped IMG_01.jpg, stopped at maxFilesPerRun=1
    expect(res.totalArchivedCount).toBe(2); // 1 existing + 1 newly copied
  });
});
