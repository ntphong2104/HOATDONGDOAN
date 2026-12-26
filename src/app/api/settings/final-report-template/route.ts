import { NextResponse } from 'next/server';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';

export const dynamic = 'force-dynamic';

const SETTING_KEY = 'final_report_template_url';

function isValidHttpsUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export async function GET() {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const supabase = (await createAdminClient()) || (await createClient());
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', SETTING_KEY)
      .maybeSingle();

    let url = '';
    if (data?.value) {
      try {
        const parsed = typeof data.value === 'string' ? JSON.parse(data.value) : data.value;
        url = typeof parsed === 'string' ? parsed : String(parsed?.url || '');
      } catch {
        url = String(data.value || '');
      }
    }

    return NextResponse.json({
      success: true,
      data: { url: url.trim() || process.env.NEXT_PUBLIC_FINAL_REPORT_TEMPLATE_URL?.trim() || '' },
    });
  } catch {
    return NextResponse.json({
      success: true,
      data: { url: process.env.NEXT_PUBLIC_FINAL_REPORT_TEMPLATE_URL?.trim() || '' },
    });
  }
}

export async function PUT(req: Request) {
  const auth = await getAuthContext();
  if (!auth) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }
  if (!auth.isSuperAdmin && auth.tier !== 'super_admin' && auth.tier !== 'youth_union') {
    return NextResponse.json(
      { success: false, error: 'Chỉ Đoàn TN / Super Admin được cập nhật link mẫu báo cáo tổng kết' },
      { status: 403 }
    );
  }

  const body = await req.json().catch(() => ({}));
  const url = typeof body?.url === 'string' ? body.url.trim() : '';

  if (url && !isValidHttpsUrl(url)) {
    return NextResponse.json(
      { success: false, error: 'Link mẫu báo cáo phải là đường dẫn HTTPS hợp lệ (ví dụ link Google Drive / Docs).' },
      { status: 400 }
    );
  }

  const supabase = (await createAdminClient()) || (await createClient());
  const { error } = await supabase.from('system_settings').upsert({
    key: SETTING_KEY,
    value: JSON.stringify({ url, updated_by: auth.email }),
    updated_at: new Date().toISOString(),
  });

  if (error) {
    return NextResponse.json({ success: false, error: 'Không thể lưu link mẫu báo cáo' }, { status: 500 });
  }

  return NextResponse.json({
    success: true,
    data: { url },
    message: url ? 'Đã cập nhật link Mẫu Báo cáo tổng kết!' : 'Đã gỡ link Mẫu Báo cáo tổng kết.',
  });
}
