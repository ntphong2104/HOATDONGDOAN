import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { fetchAllRows, chunkArray } from '@/lib/supabase/pagination';
import { saveProposalMeta, saveEventMeta } from '@/lib/constants/event-meta-store';
import {
  archiveDriveUrlToProjectFolder,
} from '@/lib/google-drive/archive';
import {
  isDriveArchiveConfigured,
  getDriveAuthMode,
  getDriveArchiveOwnerEmail,
  getDriveRootFolderId,
} from '@/lib/google-drive/client';
import { parseGoogleDriveUrl } from '@/lib/google-drive/url-parser';
import type { DriveArchiveStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

function canRunDriveBackfill(auth: NonNullable<Awaited<ReturnType<typeof getAuthContext>>>): boolean {
  return Boolean(auth.isSuperAdmin || auth.tier === 'super_admin' || auth.tier === 'youth_union');
}

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  if (!canRunDriveBackfill(auth)) {
    return NextResponse.json({ success: false, error: 'Chỉ Đoàn Trường / Super Admin được quyền xem trạng thái đồng bộ Drive' }, { status: 403 });
  }

  const supabase = (await createAdminClient()) || (await createClient());
  const { data: proposals } = await fetchAllRows<any>(() =>
    supabase
      .from('event_proposals')
      .select('*')
      .neq('status', 'deleted')
      .order('created_at', { ascending: false })
  );

  // Batch-fetch all proposal_meta_* in parallel chunks instead of N+1 queries
  const propMetaMap: Record<string, any> = {};
  const propIds = (proposals || []).map((p: any) => p.id).filter(Boolean);
  if (propIds.length > 0) {
    try {
      await Promise.all(
        chunkArray(propIds.map((id: string) => `proposal_meta_${id}`), 100).map(async (keys) => {
          const { data: metaRows } = await supabase
            .from('system_settings')
            .select('key, value')
            .in('key', keys);
          for (const row of metaRows || []) {
            const pid = String(row.key || '').replace('proposal_meta_', '');
            try {
              propMetaMap[pid] = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
            } catch {}
          }
        })
      );
    } catch {}
  }

  let totalWithPlan = 0;
  let synced = 0;
  let pending = 0;
  let failed = 0;
  let external = 0;
  const failedItems: Array<{
    id: string;
    title: string;
    organization_unit: string;
    plan_url: string;
    status: string;
    error: string | null;
  }> = [];

  for (const prop of proposals || []) {
    const meta = propMetaMap[prop.id] || {};
    const planUrl = String(prop.plan_url || meta?.plan_url || '').trim();
    if (!planUrl) continue;
    totalWithPlan += 1;

    const archivedUrl = prop.archived_plan_url || meta?.archived_plan_url || null;
    const rawStatus: DriveArchiveStatus =
      archivedUrl
        ? 'synced'
        : (prop.drive_archive_status as DriveArchiveStatus) ||
          (meta?.drive_archive_status as DriveArchiveStatus) ||
          (parseGoogleDriveUrl(planUrl).valid ? 'pending' : 'external');

    if (rawStatus === 'synced') synced += 1;
    else if (rawStatus === 'failed') {
      failed += 1;
      failedItems.push({
        id: prop.id,
        title: prop.title,
        organization_unit: prop.organization_unit || '',
        plan_url: planUrl,
        status: rawStatus,
        error: prop.drive_archive_error || meta?.drive_archive_error || null,
      });
    } else if (rawStatus === 'external') {
      external += 1;
      failedItems.push({
        id: prop.id,
        title: prop.title,
        organization_unit: prop.organization_unit || '',
        plan_url: planUrl,
        status: rawStatus,
        error: 'Link cũ không phải Google Drive',
      });
    } else {
      pending += 1;
    }
  }

  const rootFolderId = getDriveRootFolderId();
  return NextResponse.json({
    success: true,
    data: {
      configured: isDriveArchiveConfigured(),
      authMode: getDriveAuthMode(),
      archiveOwnerEmail: getDriveArchiveOwnerEmail(),
      rootFolderUrl: rootFolderId ? `https://drive.google.com/drive/folders/${rootFolderId}` : null,
      summary: {
        totalWithPlan,
        synced,
        pending,
        failed,
        external,
      },
      failedItems: failedItems.slice(0, 50),
    },
  });
}

export async function POST(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  if (!canRunDriveBackfill(auth)) {
    return NextResponse.json({ success: false, error: 'Chỉ Đoàn Trường / Super Admin được chạy đồng bộ kho Drive' }, { status: 403 });
  }

  const rateLimit = checkRateLimit(`drive_backfill_${auth.email}`, 10, 60_000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  if (!isDriveArchiveConfigured()) {
    return NextResponse.json(
      {
        success: false,
        error:
          'Chưa cấu hình khóa Google Drive API (GOOGLE_DRIVE_ROOT_FOLDER_ID + OAuth2 hoặc Service Account) trong .env.',
      },
      { status: 400 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const limit = Math.max(1, Math.min(Number(body?.limit) || 5, 15));
  const retryFailed = Boolean(body?.retryFailed);
  const targetProposalId = typeof body?.proposalId === 'string' ? body.proposalId.trim() : '';

  const supabase = (await createAdminClient()) || (await createClient());
  const { data: proposals } = await fetchAllRows<any>(() => {
    let q = supabase
      .from('event_proposals')
      .select('*')
      .neq('status', 'deleted')
      .order('created_at', { ascending: true });
    if (targetProposalId) {
      q = q.eq('id', targetProposalId);
    }
    return q;
  });

  const postMetaMap: Record<string, any> = {};
  const postPropIds = (proposals || []).map((p: any) => p.id).filter(Boolean);
  if (postPropIds.length > 0) {
    try {
      await Promise.all(
        chunkArray(postPropIds.map((id: string) => `proposal_meta_${id}`), 100).map(async (keys) => {
          const { data: metaRows } = await supabase
            .from('system_settings')
            .select('key, value')
            .in('key', keys);
          for (const row of metaRows || []) {
            const pid = String(row.key || '').replace('proposal_meta_', '');
            try {
              postMetaMap[pid] = typeof row.value === 'string' ? JSON.parse(row.value) : row.value;
            } catch {}
          }
        })
      );
    } catch {}
  }

  const candidates: Array<{ prop: any; meta: any; planUrl: string }> = [];
  for (const prop of proposals || []) {
    const meta = postMetaMap[prop.id] || {};
    const planUrl = String(prop.plan_url || meta?.plan_url || '').trim();
    if (!planUrl) continue;

    const alreadyArchived = Boolean(prop.archived_plan_url || meta?.archived_plan_url);
    if (alreadyArchived && !targetProposalId) continue;

    const currentStatus =
      (prop.drive_archive_status as DriveArchiveStatus) ||
      (meta?.drive_archive_status as DriveArchiveStatus) ||
      'pending';

    if (!targetProposalId) {
      if (currentStatus === 'external') continue;
      if (currentStatus === 'failed' && !retryFailed) continue;
    }

    candidates.push({ prop, meta, planUrl });
    if (candidates.length >= limit) break;
  }

  const results: Array<{
    proposalId: string;
    title: string;
    organization_unit: string;
    status: DriveArchiveStatus;
    archivedUrl?: string;
    folderUrl?: string;
    error?: string;
  }> = [];

  for (const { prop, meta, planUrl } of candidates) {
    const archiveRes = await archiveDriveUrlToProjectFolder({
      rawUrl: planUrl,
      semester: prop.semester || 'Chưa xếp kỳ',
      unitName: prop.organization_unit || 'Đơn vị khác',
      projectTitle: prop.title || prop.id,
      projectDate: prop.start_date || prop.created_at?.slice(0, 10),
      category: 'plan',
      existingProjectFolderId: prop.drive_folder_id || meta?.drive_folder_id || null,
    });

    const archivedAt = archiveRes.status === 'synced' ? new Date().toISOString() : null;

    // Persist resiliently into proposal_meta (always works)
    await saveProposalMeta(supabase, prop.id, {
      drive_folder_id: archiveRes.folderId || meta?.drive_folder_id || null,
      drive_folder_url: archiveRes.folderUrl || meta?.drive_folder_url || null,
      archived_plan_url: archiveRes.archivedUrl || meta?.archived_plan_url || null,
      archived_plan_file_id: archiveRes.archivedFileId || meta?.archived_plan_file_id || null,
      drive_archive_status: archiveRes.status,
      drive_archive_error: archiveRes.error || null,
      drive_archived_at: archivedAt,
    });

    // Best-effort update SQL columns on event_proposals (gracefully ignored if migration 017 not yet run)
    try {
      await supabase
        .from('event_proposals')
        .update({
          drive_folder_id: archiveRes.folderId || prop.drive_folder_id || null,
          drive_folder_url: archiveRes.folderUrl || prop.drive_folder_url || null,
          archived_plan_url: archiveRes.archivedUrl || prop.archived_plan_url || null,
          archived_plan_file_id: archiveRes.archivedFileId || prop.archived_plan_file_id || null,
          drive_archive_status: archiveRes.status,
          drive_archive_error: archiveRes.error || null,
          drive_archived_at: archivedAt,
        })
        .eq('id', prop.id);
    } catch {}

    // If proposal already has a linked event, also propagate drive_folder_id/url to event_meta + events
    if (prop.created_event_id && archiveRes.folderId) {
      await saveEventMeta(supabase, prop.created_event_id, {
        drive_folder_id: archiveRes.folderId,
        drive_folder_url: archiveRes.folderUrl || null,
      }).catch(() => {});
      try {
        await supabase
          .from('events')
          .update({
            drive_folder_id: archiveRes.folderId,
            drive_folder_url: archiveRes.folderUrl || null,
          })
          .eq('event_id', prop.created_event_id);
      } catch {}
    }

    results.push({
      proposalId: prop.id,
      title: prop.title,
      organization_unit: prop.organization_unit || '',
      status: archiveRes.status,
      archivedUrl: archiveRes.archivedUrl,
      folderUrl: archiveRes.folderUrl,
      error: archiveRes.error,
    });
  }

  return NextResponse.json({
    success: true,
    data: {
      processedCount: results.length,
      syncedCount: results.filter((r) => r.status === 'synced').length,
      failedCount: results.filter((r) => r.status === 'failed').length,
      externalCount: results.filter((r) => r.status === 'external').length,
      results,
    },
  });
}
