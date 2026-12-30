import fs from 'fs';
import path from 'path';
import { POST as RegisterPOST } from '@/app/api/events/[id]/register/route';
import { GET as MyRegistrationsGET } from '@/app/api/me/registrations/route';
import { GET as DiscoverGET } from '@/app/api/events/discover/route';
import { POST as CameraCheckinPOST } from '@/app/api/checkin/route';
import {
  saveRegistrationExtra,
  getStudentRegistrationExtra,
} from '@/lib/constants/event-meta-store';
import { createAdminClient, createClient } from '@/lib/supabase/server';
import { getAuthContext } from '@/lib/supabase/auth-helper';

jest.mock('@/lib/supabase/server', () => ({
  createClient: jest.fn(),
  createAdminClient: jest.fn(),
}));

jest.mock('@/lib/supabase/auth-helper', () => ({
  ...jest.requireActual('@/lib/supabase/auth-helper'),
  getAuthContext: jest.fn(),
}));

jest.mock('@/lib/security/rate-limiter', () => ({
  checkRateLimit: jest.fn().mockReturnValue({ allowed: true }),
}));

describe('1,000-student concurrency & load audit fixes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (globalThis as any).__hddDiscoverCache = { data: null, expiresAt: 0, inflight: null };
  });

  it('1) Atomic registration RPC enforces capacity & writes 1,000 concurrent requests without 503 timeout or JSON clobbering', async () => {
    const capacity = 500;
    const registered = new Map<string, any>();
    const extrasSaved = new Map<string, any>();
    const systemSettingsWrites: string[] = [];

    const mockSupabase: any = {
      rpc: jest.fn(async (fnName: string, args: any) => {
        if (fnName === 'register_event_atomic') {
          const mssv = args.p_mssv;
          if (!registered.has(mssv) && args.p_max_participants > 0 && registered.size >= args.p_max_participants) {
            return {
              data: {
                success: false,
                status_code: 400,
                is_full: true,
                current_count: registered.size,
                error: `Sự kiện đã đủ số lượng sinh viên tham gia quy định (${registered.size}/${args.p_max_participants} sinh viên). Cổng đăng ký đã tự động đóng!`,
              },
              error: null,
            };
          }
          const row = {
            id: `reg-${mssv}`,
            event_id: args.p_event_id,
            email: args.p_email,
            mssv,
            full_name: args.p_full_name,
            class_id: args.p_class_id,
            role_type: args.p_role_type,
            phone: args.p_phone,
            gender: args.p_gender,
          };
          registered.set(mssv, row);
          extrasSaved.set(mssv, { mssv, phone: args.p_phone, gender: args.p_gender });
          return {
            data: { success: true, registration: row, review_status: null },
            error: null,
          };
        }
        return { data: null, error: { code: '42883', message: 'function not found' } };
      }),
      from: jest.fn((table: string) => {
        const builder: any = {
          select: jest.fn().mockReturnThis(),
          eq: jest.fn().mockReturnThis(),
          or: jest.fn().mockReturnThis(),
          in: jest.fn().mockReturnThis(),
          upsert: jest.fn(async (payload: any) => {
            if (table === 'system_settings' && String(payload?.key || '').startsWith('event_regs_')) {
              systemSettingsWrites.push(payload.key);
            }
            return { data: payload, error: null };
          }),
          maybeSingle: jest.fn(async () => {
            if (table === 'events') {
              return {
                data: {
                  event_id: 'ev-burst-1000',
                  event_name: 'Hội thảo AI 2026',
                  event_date: '2099-12-20',
                  start_time: '08:00:00',
                  end_time: '11:30:00',
                  status: 'active',
                  is_registration_open: true,
                },
                error: null,
              };
            }
            if (table === 'system_settings') {
              return {
                data: { value: JSON.stringify({ max_participants: capacity }) },
                error: null,
              };
            }
            return { data: null, error: null };
          }),
        };
        return builder;
      }),
    };

    (createAdminClient as jest.Mock).mockResolvedValue(mockSupabase);
    (createClient as jest.Mock).mockResolvedValue(mockSupabase);

    let studentSeq = 0;
    (getAuthContext as jest.Mock).mockImplementation(async () => {
      studentSeq += 1;
      const mssv = `N22DCCN${String(studentSeq).padStart(3, '0')}`;
      return { email: `${mssv.toLowerCase()}@student.ptithcm.edu.vn`, tier: 'user' };
    });

    // Fire 1,000 simultaneous registration requests
    const responses = await Promise.all(
      Array.from({ length: 1000 }, (_, i) => {
        const req = new Request('http://localhost:3000/api/events/ev-burst-1000/register', {
          method: 'POST',
          body: JSON.stringify({ phone: `090000${String(i).padStart(4, '0')}`, gender: 'Nam' }),
        });
        return RegisterPOST(req, { params: Promise.resolve({ id: 'ev-burst-1000' }) });
      })
    );

    const statusCounts = responses.reduce<Record<number, number>>((acc, r) => {
      acc[r.status] = (acc[r.status] || 0) + 1;
      return acc;
    }, {});

    // Zero 503 queue timeouts, exact capacity of 500 accepted, 500 cleanly rejected with 400 Full, zero event_regs_* JSON overwrites
    expect(statusCounts[503] || 0).toBe(0);
    expect(statusCounts[200]).toBe(capacity);
    expect(statusCounts[400]).toBe(1000 - capacity);
    expect(registered.size).toBe(capacity);
    expect(extrasSaved.size).toBe(capacity);
    expect(systemSettingsWrites).toHaveLength(0);
  });

  it('2) Per-student saveRegistrationExtra writes to event_registration_extras table instead of system_settings JSON blob', async () => {
    const upsertedRows: any[] = [];
    const systemSettingsUpserts: any[] = [];

    const mockSupabase: any = {
      rpc: jest.fn(),
      from: jest.fn((table: string) => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
        update: jest.fn().mockReturnThis(),
        upsert: jest.fn(async (payload: any) => {
          if (table === 'event_registration_extras') upsertedRows.push(payload);
          if (table === 'system_settings') systemSettingsUpserts.push(payload);
          return { data: payload, error: null };
        }),
      })),
    };

    await saveRegistrationExtra(mockSupabase, 'ev-extra-1', 'n22dccn158', {
      department_id: 'media',
      department_name: 'Ban Truyền Thông',
      phone: '0912345678',
      review_status: 'accepted',
    });

    expect(upsertedRows).toHaveLength(1);
    expect(upsertedRows[0]).toMatchObject({
      event_id: 'ev-extra-1',
      mssv: 'N22DCCN158',
      department_id: 'media',
      department_name: 'Ban Truyền Thông',
      review_status: 'accepted',
    });
    expect(systemSettingsUpserts).toHaveLength(0);

    const singleReadMock: any = {
      rpc: jest.fn(),
      from: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        maybeSingle: jest.fn().mockResolvedValue({ data: upsertedRows[0], error: null }),
      })),
    };
    const single = await getStudentRegistrationExtra(singleReadMock, 'ev-extra-1', 'N22DCCN158');
    expect(single?.department_name).toBe('Ban Truyền Thông');
  });

  it('3) Walk-in check-in passes max_participants into checkin_atomic RPC for atomic capacity enforcement', async () => {
    let capturedRpcArgs: any = null;
    const mockSupabase: any = {
      rpc: jest.fn(async (fnName: string, args: any) => {
        if (fnName === 'checkin_atomic') {
          capturedRpcArgs = args;
          return {
            data: {
              success: false,
              is_duplicate: false,
              is_full: true,
              current_count: 100,
              error: '🚫 Sự kiện đã ĐẦY (100/100 người tham gia).',
            },
            error: null,
          };
        }
        return { data: null, error: null };
      }),
      from: jest.fn((table: string) => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        ilike: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({ data: [], error: null }),
        maybeSingle: jest.fn(async () => {
          if (table === 'users') {
            return {
              data: { mssv: 'N22DCCN099', full_name: 'Trần Văn B', class_id: 'D22CQCN01-N', phone: '0987654321' },
              error: null,
            };
          }
          if (table === 'events') {
            return {
              data: {
                event_id: 'ev-walkin-cap',
                event_name: 'Talkshow Mở',
                status: 'active',
                event_date: '2026-12-30',
                start_time: '00:00:00',
                end_time: '23:59:00',
              },
              error: null,
            };
          }
          if (table === 'system_settings') {
            return {
              data: {
                value: JSON.stringify({ require_registration: false, max_participants: 100 }),
              },
              error: null,
            };
          }
          return { data: null, error: null };
        }),
      })),
    };

    (getAuthContext as jest.Mock).mockResolvedValue({
      email: 'checker@ptithcm.edu.vn',
      tier: 'checker',
      isChecker: true,
      managed_events: [{ event_id: 'ev-walkin-cap', role_type: 'checker' }],
    });
    (createAdminClient as jest.Mock).mockResolvedValue(mockSupabase);
    (createClient as jest.Mock).mockResolvedValue(mockSupabase);

    const req = new Request('http://localhost:3000/api/checkin', {
      method: 'POST',
      body: JSON.stringify({ event_id: 'ev-walkin-cap', mssv: 'N22DCCN099', participate_role: 'participant' }),
    });
    const res = await CameraCheckinPOST(req);
    const json = await res.json();

    expect(res.status).toBe(400);
    expect(capturedRpcArgs).toMatchObject({
      p_event_id: 'ev-walkin-cap',
      p_max_participants: 100,
      p_role: 'participant',
    });
    expect(json.message).toContain('100/100');
  });

  it('4) GET /api/me/registrations scopes session_checkins and extras strictly to the current MSSV', async () => {
    const queriedFilters: Array<{ table: string; op: string; col: string; val: any }> = [];

    const makeBuilder = (table: string) => {
      const builder: any = {
        select: jest.fn().mockReturnThis(),
        eq: jest.fn((col: string, val: any) => {
          queriedFilters.push({ table, op: 'eq', col, val });
          return builder;
        }),
        ilike: jest.fn((col: string, val: any) => {
          queriedFilters.push({ table, op: 'ilike', col, val });
          return builder;
        }),
        or: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        then: (resolve: any) => {
          if (table === 'event_registrations') {
            return Promise.resolve(
              resolve({
                data: [
                  {
                    id: 'r1',
                    event_id: 'ev-1',
                    mssv: 'N22DCCN158',
                    role_type: 'volunteer',
                    attended: true,
                    department_name: 'Ban Hậu Cần',
                    review_status: 'accepted',
                    created_at: '2026-12-01T00:00:00Z',
                    events: { event_id: 'ev-1', event_name: 'Sự kiện A', status: 'active' },
                  },
                ],
                error: null,
              })
            );
          }
          if (table === 'session_checkins') {
            return Promise.resolve(
              resolve({
                data: [{ event_id: 'ev-1', session_id: 's1', session_name: 'Ca Sáng', mssv: 'N22DCCN158' }],
                error: null,
              })
            );
          }
          return Promise.resolve(resolve({ data: [], error: null }));
        },
      };
      return builder;
    };

    const mockSupabase: any = {
      rpc: jest.fn(),
      from: jest.fn((table: string) => makeBuilder(table)),
    };

    (getAuthContext as jest.Mock).mockResolvedValue({ email: 'n22dccn158@student.ptithcm.edu.vn', tier: 'user' });
    (createAdminClient as jest.Mock).mockResolvedValue(mockSupabase);
    (createClient as jest.Mock).mockResolvedValue(mockSupabase);

    const res = await MyRegistrationsGET();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.success).toBe(true);
    expect(json.data[0].department_name).toBe('Ban Hậu Cần');
    expect(json.data[0].session_names).toEqual(['Ca Sáng']);

    // Must filter session_checkins and event_registration_extras by MSSV (never scanning whole events)
    expect(
      queriedFilters.some((f) => f.table === 'session_checkins' && f.col === 'mssv' && f.val === 'N22DCCN158')
    ).toBe(true);
    expect(
      queriedFilters.some((f) => f.table === 'event_registration_extras' && f.col === 'mssv' && f.val === 'N22DCCN158')
    ).toBe(true);
  });

  it('5) GET /api/events/discover returns HTTP 500 when database fails instead of a fake 200 empty list', async () => {
    const failingSupabase: any = {
      from: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        or: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        range: jest.fn().mockResolvedValue({ data: null, error: { message: 'connection refused' } }),
        maybeSingle: jest.fn().mockResolvedValue({ data: null, error: null }),
      })),
    };

    (getAuthContext as jest.Mock).mockResolvedValue({ email: 'n22dccn158@student.ptithcm.edu.vn', tier: 'user' });
    (createAdminClient as jest.Mock).mockResolvedValue(failingSupabase);
    (createClient as jest.Mock).mockResolvedValue(failingSupabase);

    const res = await DiscoverGET();
    const json = await res.json();

    expect(res.status).toBe(500);
    expect(json.success).toBe(false);
  });

  it('6) Migration 001 defines all core tables before 007/008/009 run on a fresh database', () => {
    const mig001 = fs.readFileSync(
      path.join(process.cwd(), 'supabase/migrations/001_create_tables.sql'),
      'utf-8'
    );
    for (const table of [
      'public.users',
      'public.events',
      'public.event_roles',
      'public.check_ins',
      'public.super_admins',
      'public.system_settings',
      'public.rooms',
      'public.event_proposals',
      'public.proposal_logs',
      'public.event_registrations',
      'public.user_penalties',
      'public.unit_ratings',
      'public.class_delegates',
      'public.session_checkins',
    ]) {
      expect(mig001).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });
});
