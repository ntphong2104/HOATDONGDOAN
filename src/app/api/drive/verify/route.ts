import { NextResponse } from 'next/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';
import { checkRateLimit } from '@/lib/security/rate-limiter';
import { verifyDriveLinkForSubmission } from '@/lib/google-drive/archive';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const rateLimit = checkRateLimit(`drive_verify_${auth.email}`, 20, 60_000);
  if (!rateLimit.allowed) {
    return NextResponse.json(
      { success: false, error: `Thao tác quá nhanh, thử lại sau ${rateLimit.resetInSeconds} giây` },
      { status: 429, headers: { 'Retry-After': String(rateLimit.resetInSeconds) } }
    );
  }

  try {
    const body = await req.json().catch(() => ({}));
    const url = typeof body?.url === 'string' ? body.url.trim() : '';

    const result = await verifyDriveLinkForSubmission(url);
    if (!result.ok) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          data: {
            driveConfigured: result.driveConfigured,
            archiveOwnerEmail: result.archiveOwnerEmail,
          },
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      success: true,
      data: {
        driveConfigured: result.driveConfigured,
        normalizedUrl: result.parsed?.normalizedUrl,
        resourceId: result.parsed?.id,
        kind: result.parsed?.kind,
        fileName: result.fileName || null,
        isFolder: Boolean(result.isFolder),
        warning: result.warning || null,
        archiveOwnerEmail: result.archiveOwnerEmail,
      },
    });
  } catch (err) {
    console.error('Error in POST /api/drive/verify:', err);
    return NextResponse.json(
      { success: false, error: 'Không thể kiểm tra link Google Drive lúc này' },
      { status: 500 }
    );
  }
}
