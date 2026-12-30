-- ═══════════════════════════════════════════════════════════════════
-- Migration: Tạo bảng session_checkins + RPC atomic check-in
-- Chạy SQL này trong Supabase SQL Editor (Dashboard → SQL Editor)
-- ═══════════════════════════════════════════════════════════════════

-- 1. Tạo bảng session_checkins thay thế JSON trong system_settings
CREATE TABLE IF NOT EXISTS session_checkins (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  event_id UUID NOT NULL,
  session_id TEXT NOT NULL DEFAULT 'main',
  session_name TEXT DEFAULT 'Buổi chính',
  mssv TEXT NOT NULL,
  participate_role TEXT DEFAULT 'participant',
  checked_at TIMESTAMPTZ DEFAULT NOW(),
  checked_by TEXT DEFAULT 'System',
  UNIQUE(event_id, session_id, mssv)
);

-- Indexes cho truy vấn nhanh
CREATE INDEX IF NOT EXISTS idx_session_checkins_event
  ON session_checkins(event_id);
CREATE INDEX IF NOT EXISTS idx_session_checkins_event_session
  ON session_checkins(event_id, session_id);
CREATE INDEX IF NOT EXISTS idx_session_checkins_mssv
  ON session_checkins(mssv);

-- 2. RPC: Atomic check-in (chỉ khởi tạo nếu chưa được định nghĩa bởi migration 018)
DO $do$
BEGIN
  IF to_regprocedure('public.checkin_atomic(uuid,text,text,text,text,text,integer)') IS NULL THEN
    EXECUTE $fn$
      CREATE FUNCTION public.checkin_atomic(
        p_event_id UUID,
        p_session_id TEXT,
        p_session_name TEXT,
        p_mssv TEXT,
        p_role TEXT DEFAULT 'participant',
        p_checked_by TEXT DEFAULT 'System',
        p_max_participants INT DEFAULT 0
      )
      RETURNS JSONB
      LANGUAGE plpgsql
      SECURITY DEFINER
      SET search_path = ''
      AS $body$
      DECLARE
        v_mssv          TEXT := UPPER(TRIM(COALESCE(p_mssv, '')));
        v_is_single     BOOLEAN := (p_session_id IS NULL OR TRIM(p_session_id) = '' OR p_session_id = '__single__');
        v_current_count INT := 0;
      BEGIN
        IF v_is_single THEN
          IF EXISTS (SELECT 1 FROM public.check_ins WHERE event_id = p_event_id AND UPPER(mssv) = v_mssv) THEN
            RETURN jsonb_build_object('success', false, 'is_duplicate', true, 'error', 'Đã điểm danh sự kiện này rồi');
          END IF;
        ELSE
          IF EXISTS (
            SELECT 1 FROM public.session_checkins
            WHERE event_id = p_event_id AND session_id = p_session_id AND UPPER(mssv) = v_mssv
          ) THEN
            RETURN jsonb_build_object('success', false, 'is_duplicate', true, 'error', 'Đã điểm danh buổi này rồi');
          END IF;
        END IF;

        IF COALESCE(p_max_participants, 0) > 0 AND p_role = 'participant' THEN
          PERFORM pg_advisory_xact_lock(hashtext('checkin_cap:' || p_event_id::text));
          IF NOT EXISTS (SELECT 1 FROM public.check_ins WHERE event_id = p_event_id AND UPPER(mssv) = v_mssv)
             AND NOT EXISTS (
               SELECT 1 FROM public.event_registrations
               WHERE event_id = p_event_id AND UPPER(mssv) = v_mssv AND (role_type = 'participant' OR role_type IS NULL)
             ) THEN
            SELECT COUNT(*) INTO v_current_count
            FROM public.check_ins
            WHERE event_id = p_event_id AND participate_role = 'participant';
            IF v_current_count >= p_max_participants THEN
              RETURN jsonb_build_object(
                'success', false,
                'is_duplicate', false,
                'is_full', true,
                'current_count', v_current_count,
                'error', format('🚫 Sự kiện đã ĐẦY (%s/%s người tham gia). Không thể điểm danh thêm.', v_current_count, p_max_participants)
              );
            END IF;
          END IF;
        END IF;

        IF NOT v_is_single THEN
          BEGIN
            INSERT INTO public.session_checkins (event_id, session_id, session_name, mssv, participate_role, checked_by)
            VALUES (p_event_id, p_session_id, p_session_name, v_mssv, p_role, p_checked_by);
          EXCEPTION WHEN unique_violation THEN
            RETURN jsonb_build_object('success', false, 'is_duplicate', true, 'error', 'Đã điểm danh buổi này rồi (concurrent)');
          END;

          INSERT INTO public.check_ins (event_id, mssv, participate_role, checked_by)
          VALUES (p_event_id, v_mssv, p_role, p_checked_by)
          ON CONFLICT (event_id, mssv) DO NOTHING;
        ELSE
          BEGIN
            INSERT INTO public.check_ins (event_id, mssv, participate_role, checked_by)
            VALUES (p_event_id, v_mssv, p_role, p_checked_by);
          EXCEPTION WHEN unique_violation THEN
            RETURN jsonb_build_object('success', false, 'is_duplicate', true, 'error', 'Đã điểm danh sự kiện này rồi (concurrent)');
          END;
        END IF;

        UPDATE public.event_registrations
        SET attended = true
        WHERE event_id = p_event_id AND UPPER(mssv) = v_mssv;

        RETURN jsonb_build_object('success', true, 'is_duplicate', false, 'session_id', COALESCE(NULLIF(p_session_id, ''), 'main'), 'mssv', v_mssv);
      END;
      $body$;
    $fn$;
  END IF;
END;
$do$;

-- 3. Migrate dữ liệu cũ từ system_settings JSON sang bảng mới
-- (Chạy 1 lần rồi xóa)
DO $$
DECLARE
  rec RECORD;
  checkin_item JSONB;
BEGIN
  FOR rec IN
    SELECT key, value FROM system_settings
    WHERE key LIKE 'event_session_checkins_%'
  LOOP
    BEGIN
      FOR checkin_item IN SELECT jsonb_array_elements(rec.value::jsonb)
      LOOP
        INSERT INTO session_checkins (
          event_id, session_id, session_name, mssv,
          participate_role, checked_at, checked_by
        ) VALUES (
          (checkin_item->>'event_id')::UUID,
          COALESCE(checkin_item->>'session_id', 'main'),
          COALESCE(checkin_item->>'session_name', 'Buổi chính'),
          UPPER(COALESCE(checkin_item->>'mssv', '')),
          COALESCE(checkin_item->>'participate_role', 'participant'),
          COALESCE((checkin_item->>'checked_at')::TIMESTAMPTZ, NOW()),
          COALESCE(checkin_item->>'checked_by', 'Migrated')
        )
        ON CONFLICT (event_id, session_id, mssv) DO NOTHING;
      END LOOP;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Skipped key %: %', rec.key, SQLERRM;
    END;
  END LOOP;
END;
$$;

-- 4. Khóa quyền thực thi RPC chỉ cho service_role (API server xác thực QR động)
GRANT SELECT ON public.session_checkins TO authenticated;
REVOKE INSERT ON public.session_checkins FROM anon;
REVOKE ALL ON FUNCTION public.checkin_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT) TO service_role;
