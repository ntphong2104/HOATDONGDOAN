import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import {
  listEventsWithFinalReportStatus,
  FINAL_REPORT_GRACE_DAYS,
} from '@/lib/utils/final-report-lock';
import { getDriveRootFolderId } from '@/lib/google-drive/client';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const isPrivileged = Boolean(
    auth.isSuperAdmin || auth.tier === 'super_admin' || auth.tier === 'youth_union'
  );
  const { searchParams } = new URL(req.url);
  const mineOnly = searchParams.get('mine') === '1';

  const supabase = (await createAdminClient()) || (await createClient());

  const items = await listEventsWithFinalReportStatus(supabase, {
    onlyForEmail: !isPrivileged || mineOnly ? auth.email : null,
    includeExemptDtn: false,
  });

  const overdueItems = items.filter((i) => i.is_overdue);
  const submittedCount = items.filter((i) => i.final_report_status === 'submitted').length;
  const pendingCount = items.filter(
    (i) => i.final_report_status === 'pending' || i.final_report_status === 'rejected'
  ).length;
  const approvedCount = items.filter((i) => i.final_report_status === 'approved').length;

  const rootFolderId = isPrivileged ? getDriveRootFolderId() : null;

  return NextResponse.json({
    success: true,
    data: {
      isPrivileged,
      graceDays: FINAL_REPORT_GRACE_DAYS,
      driveRootFolderUrl: rootFolderId ? `https://drive.google.com/drive/folders/${rootFolderId}` : null,
      isLockedForNewProposal: !isPrivileged && overdueItems.length > 0,
      summary: {
        total: items.length,
        submitted: submittedCount,
        pending: pendingCount,
        overdue: overdueItems.length,
        approved: approvedCount,
      },
      overdueEvents: overdueItems,
      items,
    },
  });
}
