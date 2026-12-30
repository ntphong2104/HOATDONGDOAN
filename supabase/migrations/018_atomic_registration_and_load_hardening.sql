-- ═══════════════════════════════════════════════════════════════════════════
-- MIGRATION 018: Atomic Event Registration, Per-Student Registration Extras
--                & Multi-Process High-Concurrency Hardening
--
-- Giải quyết triệt để các nút thắt chịu tải khi 1.000+ sinh viên thao tác đồng thời
-- trên môi trường đa tiến trình (PM2 cluster / Serverless):
--   1. Tách dữ liệu phụ đăng ký khỏi cục JSON đơn `system_settings.event_regs_*`
--      sang bảng chuẩn hóa theo từng sinh viên `public.event_registration_extras`
--      + bổ sung cột trực tiếp trên `public.event_registrations` (chống lost-update).
--   2. Backfill toàn bộ dữ liệu cũ từ `system_settings` (`event_regs_*`) sang
--      bảng và cột mới (idempotent, không mất dữ liệu lịch sử).
--   3. Tạo RPC nguyên tử `public.register_event_atomic(...)` sử dụng khóa giao dịch
--      `pg_advisory_xact_lock` trên PostgreSQL để kiểm tra sức chứa + ghi đăng ký
--      trong 1 giao dịch duy nhất xuyên suốt mọi tiến trình PM2.
--   4. Nâng cấp RPC `public.checkin_atomic(...)` (cố định `search_path = ''`,
--      hỗ trợ cả sự kiện đơn buổi & đa buổi, khóa sức chứa vãng lai bằng
--      `pg_advisory_xact_lock` ngay trong PostgreSQL).
--   5. Bổ sung partial/composite indexes tối ưu đếm sức chứa và tra cứu cá nhân.
-- ═══════════════════════════════════════════════════════════════════════════

-- ─── 1. MỞ RỘNG CỘT TRỰC TIẾP TRÊN public.event_registrations ───

ALTER TABLE public.event_registrations
  ADD COLUMN IF NOT EXISTS session_id TEXT,
  ADD COLUMN IF NOT EXISTS session_name TEXT,
  ADD COLUMN IF NOT EXISTS department_id TEXT,
  ADD COLUMN IF NOT EXISTS department_name TEXT,
  ADD COLUMN IF NOT EXISTS gender VARCHAR(20),
  ADD COLUMN IF NOT EXISTS phone VARCHAR(30),
  ADD COLUMN IF NOT EXISTS note TEXT,
  ADD COLUMN IF NOT EXISTS review_status VARCHAR(20),
  ADD COLUMN IF NOT EXISTS imported_by TEXT,
  ADD COLUMN IF NOT EXISTS imported_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT now();

CREATE UNIQUE INDEX IF NOT EXISTS idx_event_registrations_event_mssv
  ON public.event_registrations (event_id, mssv);

-- ─── 2. BẢNG CHUẨN HÓA THEO TỪNG SINH VIÊN: public.event_registration_extras ───
-- Lưu trữ độc lập từng dòng (event_id, mssv) cho cả sinh viên đăng ký lẫn sinh viên
-- được nạp/bổ sung điểm danh trực tiếp mà không bao giờ ghi đè chéo giữa các worker.

CREATE TABLE IF NOT EXISTS public.event_registration_extras (
  event_id          UUID        NOT NULL REFERENCES public.events(event_id) ON DELETE CASCADE,
  mssv              TEXT        NOT NULL,
  department_id     TEXT,
  department_name   TEXT,
  session_id        TEXT,
  session_name      TEXT,
  gender            VARCHAR(20),
  phone             VARCHAR(30),
  note              TEXT,
  review_status     VARCHAR(20),
  imported_by       TEXT,
  imported_at       TIMESTAMPTZ,
  manual_supplement BOOLEAN     NOT NULL DEFAULT FALSE,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, mssv)
);

CREATE INDEX IF NOT EXISTS idx_event_reg_extras_mssv
  ON public.event_registration_extras (mssv);

CREATE INDEX IF NOT EXISTS idx_event_reg_extras_upper_mssv
  ON public.event_registration_extras (UPPER(mssv));

ALTER TABLE public.event_registration_extras ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_registration_extras FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "reg_extras_select" ON public.event_registration_extras;
CREATE POLICY "reg_extras_select" ON public.event_registration_extras
FOR SELECT TO authenticated
USING (
  UPPER(mssv) = (
    SELECT UPPER(u.mssv)
    FROM public.users u
    WHERE LOWER(u.email) = (SELECT public.current_user_email())
    LIMIT 1
  )
  OR (SELECT public.is_super_admin())
  OR (SELECT public.has_event_role(event_id, ARRAY['event_admin', 'checker']))
);

DROP POLICY IF EXISTS "reg_extras_write_admin" ON public.event_registration_extras;
DROP POLICY IF EXISTS "reg_extras_insert_admin" ON public.event_registration_extras;
DROP POLICY IF EXISTS "reg_extras_update_admin" ON public.event_registration_extras;
DROP POLICY IF EXISTS "reg_extras_delete_admin" ON public.event_registration_extras;

CREATE POLICY "reg_extras_insert_admin" ON public.event_registration_extras
FOR INSERT TO authenticated
WITH CHECK (
  (SELECT public.is_super_admin())
  OR (SELECT public.has_event_role(event_id, ARRAY['event_admin']))
);

CREATE POLICY "reg_extras_update_admin" ON public.event_registration_extras
FOR UPDATE TO authenticated
USING (
  (SELECT public.is_super_admin())
  OR (SELECT public.has_event_role(event_id, ARRAY['event_admin']))
)
WITH CHECK (
  (SELECT public.is_super_admin())
  OR (SELECT public.has_event_role(event_id, ARRAY['event_admin']))
);

CREATE POLICY "reg_extras_delete_admin" ON public.event_registration_extras
FOR DELETE TO authenticated
USING (
  (SELECT public.is_super_admin())
  OR (SELECT public.has_event_role(event_id, ARRAY['event_admin']))
);

-- ─── 3. INDEX TỐI ƯU ĐẾM SỨC CHỨA & TRA CỨU ĐIỂM DANH CÁ NHÂN ───

CREATE INDEX IF NOT EXISTS idx_event_registrations_participant_cap
  ON public.event_registrations (event_id)
  WHERE role_type = 'participant' OR role_type IS NULL;

CREATE INDEX IF NOT EXISTS idx_checkins_event_participant_cap
  ON public.check_ins (event_id)
  WHERE participate_role = 'participant';

CREATE INDEX IF NOT EXISTS idx_session_checkins_event_upper_mssv
  ON public.session_checkins (event_id, UPPER(mssv));

-- ─── 4. BACKFILL DỮ LIỆU CŨ TỪ system_settings (event_regs_*) ───

DO $$
DECLARE
  rec           RECORD;
  v_event_text  TEXT;
  v_event_id    UUID;
  v_json        JSONB;
  v_entry_key   TEXT;
  v_entry       JSONB;
  v_mssv        TEXT;
  v_imported_at TIMESTAMPTZ;
BEGIN
  IF to_regclass('public.system_settings') IS NULL THEN
    RETURN;
  END IF;

  FOR rec IN
    SELECT key, value
    FROM public.system_settings
    WHERE key LIKE 'event\_regs\_%' ESCAPE '\'
  LOOP
    v_event_text := SUBSTRING(rec.key FROM LENGTH('event_regs_') + 1);
    BEGIN
      v_event_id := v_event_text::UUID;
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF NOT EXISTS (SELECT 1 FROM public.events e WHERE e.event_id = v_event_id) THEN
      CONTINUE;
    END IF;

    BEGIN
      v_json := rec.value::JSONB;
      IF jsonb_typeof(v_json) = 'string' THEN
        v_json := (v_json #>> '{}')::JSONB;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      CONTINUE;
    END;

    IF v_json IS NULL OR jsonb_typeof(v_json) <> 'object' THEN
      CONTINUE;
    END IF;

    FOR v_entry_key, v_entry IN SELECT * FROM jsonb_each(v_json)
    LOOP
      IF v_entry IS NULL OR jsonb_typeof(v_entry) <> 'object' THEN
        CONTINUE;
      END IF;

      v_mssv := UPPER(TRIM(COALESCE(NULLIF(v_entry->>'mssv', ''), v_entry_key)));
      IF v_mssv = '' THEN
        CONTINUE;
      END IF;

      v_imported_at := NULL;
      IF NULLIF(TRIM(COALESCE(v_entry->>'imported_at', '')), '') IS NOT NULL THEN
        BEGIN
          v_imported_at := (v_entry->>'imported_at')::TIMESTAMPTZ;
        EXCEPTION WHEN OTHERS THEN
          v_imported_at := NULL;
        END;
      END IF;

      INSERT INTO public.event_registration_extras (
        event_id,
        mssv,
        department_id,
        department_name,
        session_id,
        session_name,
        gender,
        phone,
        note,
        review_status,
        imported_by,
        imported_at,
        manual_supplement,
        updated_at
      )
      VALUES (
        v_event_id,
        v_mssv,
        NULLIF(v_entry->>'department_id', ''),
        NULLIF(v_entry->>'department_name', ''),
        NULLIF(v_entry->>'session_id', ''),
        NULLIF(v_entry->>'session_name', ''),
        LEFT(NULLIF(v_entry->>'gender', ''), 20),
        LEFT(NULLIF(v_entry->>'phone', ''), 30),
        NULLIF(v_entry->>'note', ''),
        LEFT(NULLIF(v_entry->>'review_status', ''), 20),
        NULLIF(v_entry->>'imported_by', ''),
        v_imported_at,
        COALESCE((v_entry->>'manual_supplement')::BOOLEAN, FALSE),
        now()
      )
      ON CONFLICT (event_id, mssv) DO UPDATE SET
        department_id     = COALESCE(public.event_registration_extras.department_id, EXCLUDED.department_id),
        department_name   = COALESCE(public.event_registration_extras.department_name, EXCLUDED.department_name),
        session_id        = COALESCE(public.event_registration_extras.session_id, EXCLUDED.session_id),
        session_name      = COALESCE(public.event_registration_extras.session_name, EXCLUDED.session_name),
        gender            = COALESCE(public.event_registration_extras.gender, EXCLUDED.gender),
        phone             = COALESCE(public.event_registration_extras.phone, EXCLUDED.phone),
        note              = COALESCE(public.event_registration_extras.note, EXCLUDED.note),
        review_status     = COALESCE(public.event_registration_extras.review_status, EXCLUDED.review_status),
        imported_by       = COALESCE(public.event_registration_extras.imported_by, EXCLUDED.imported_by),
        imported_at       = COALESCE(public.event_registration_extras.imported_at, EXCLUDED.imported_at),
        manual_supplement = public.event_registration_extras.manual_supplement OR EXCLUDED.manual_supplement;

      UPDATE public.event_registrations r
      SET
        session_id      = COALESCE(r.session_id, NULLIF(v_entry->>'session_id', '')),
        session_name    = COALESCE(r.session_name, NULLIF(v_entry->>'session_name', '')),
        department_id   = COALESCE(r.department_id, NULLIF(v_entry->>'department_id', '')),
        department_name = COALESCE(r.department_name, NULLIF(v_entry->>'department_name', '')),
        gender          = COALESCE(r.gender, LEFT(NULLIF(v_entry->>'gender', ''), 20)),
        phone           = COALESCE(r.phone, LEFT(NULLIF(v_entry->>'phone', ''), 30)),
        note            = COALESCE(r.note, NULLIF(v_entry->>'note', '')),
        review_status   = COALESCE(r.review_status, LEFT(NULLIF(v_entry->>'review_status', ''), 20)),
        imported_by     = COALESCE(r.imported_by, NULLIF(v_entry->>'imported_by', '')),
        imported_at     = COALESCE(r.imported_at, v_imported_at)
      WHERE r.event_id = v_event_id
        AND UPPER(r.mssv) = v_mssv;
    END LOOP;
  END LOOP;
END;
$$;

-- ─── 5. RPC GIAO DỊCH NGUYÊN TỬ: public.register_event_atomic ───

CREATE OR REPLACE FUNCTION public.register_event_atomic(
  p_event_id UUID,
  p_email TEXT,
  p_mssv TEXT,
  p_full_name TEXT,
  p_class_id TEXT,
  p_role_type TEXT DEFAULT 'participant',
  p_max_participants INT DEFAULT 0,
  p_session_id TEXT DEFAULT NULL,
  p_session_name TEXT DEFAULT NULL,
  p_department_id TEXT DEFAULT NULL,
  p_department_name TEXT DEFAULT NULL,
  p_gender TEXT DEFAULT 'Nam',
  p_phone TEXT DEFAULT '',
  p_note TEXT DEFAULT '',
  p_review_status TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_mssv          TEXT := UPPER(TRIM(COALESCE(p_mssv, '')));
  v_email         TEXT := LOWER(TRIM(COALESCE(p_email, '')));
  v_role          TEXT := CASE WHEN p_role_type = 'volunteer' THEN 'volunteer' ELSE 'participant' END;
  v_existing      public.event_registrations%ROWTYPE;
  v_has_existing  BOOLEAN := FALSE;
  v_extra_review  TEXT := NULL;
  v_prior_review  TEXT := NULL;
  v_final_review  TEXT := NULL;
  v_current_count INT := 0;
  v_attended      BOOLEAN := FALSE;
  v_saved         public.event_registrations%ROWTYPE;
BEGIN
  IF p_event_id IS NULL OR v_mssv = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'status_code', 400,
      'error', 'Thiếu thông tin sự kiện hoặc MSSV'
    );
  END IF;

  -- Khóa giao dịch cấp PostgreSQL (dùng chung cho mọi tiến trình PM2 / Serverless):
  --   - Nếu đăng ký khán giả có giới hạn chỉ tiêu: khóa theo sự kiện để đếm + ghi nguyên tử.
  --   - Ngược lại: khóa theo cặp (event_id, mssv) để chống double-click đồng thời của cùng 1 SV.
  IF v_role = 'participant' AND COALESCE(p_max_participants, 0) > 0 THEN
    PERFORM pg_advisory_xact_lock(hashtext('reg_cap:' || p_event_id::text));
  ELSE
    PERFORM pg_advisory_xact_lock(hashtext('reg_row:' || p_event_id::text || ':' || v_mssv));
  END IF;

  SELECT *
  INTO v_existing
  FROM public.event_registrations
  WHERE event_id = p_event_id
    AND UPPER(mssv) = v_mssv
  LIMIT 1
  FOR UPDATE;

  v_has_existing := FOUND;

  SELECT ex.review_status
  INTO v_extra_review
  FROM public.event_registration_extras ex
  WHERE ex.event_id = p_event_id
    AND ex.mssv = v_mssv
  LIMIT 1;

  v_prior_review := COALESCE(
    CASE WHEN v_has_existing THEN v_existing.review_status ELSE NULL END,
    v_extra_review
  );

  IF v_role = 'volunteer' AND v_prior_review = 'rejected' THEN
    RETURN jsonb_build_object(
      'success', false,
      'status_code', 403,
      'is_rejected', true,
      'error', 'Đơn ứng tuyển CTV của bạn cho sự kiện này đã bị từ chối trước đó.'
    );
  END IF;

  IF v_role = 'participant' AND COALESCE(p_max_participants, 0) > 0 THEN
    IF NOT v_has_existing OR (v_existing.role_type IS NOT NULL AND v_existing.role_type <> 'participant') THEN
      SELECT COUNT(*)
      INTO v_current_count
      FROM public.event_registrations
      WHERE event_id = p_event_id
        AND (role_type = 'participant' OR role_type IS NULL);

      IF v_current_count >= p_max_participants THEN
        RETURN jsonb_build_object(
          'success', false,
          'status_code', 400,
          'is_full', true,
          'current_count', v_current_count,
          'error', format(
            'Sự kiện đã đủ số lượng sinh viên tham gia quy định (%s/%s sinh viên). Cổng đăng ký đã tự động đóng!',
            v_current_count,
            p_max_participants
          )
        );
      END IF;
    END IF;
  END IF;

  IF v_role = 'volunteer' THEN
    v_final_review := CASE
      WHEN v_prior_review = 'accepted' THEN 'accepted'
      ELSE COALESCE(NULLIF(TRIM(COALESCE(p_review_status, '')), ''), 'pending')
    END;
  ELSE
    v_final_review := NULL;
  END IF;

  v_attended := CASE WHEN v_has_existing THEN COALESCE(v_existing.attended, FALSE) ELSE FALSE END;

  INSERT INTO public.event_registrations (
    event_id,
    email,
    mssv,
    full_name,
    class_id,
    role_type,
    attended,
    session_id,
    session_name,
    department_id,
    department_name,
    gender,
    phone,
    note,
    review_status,
    updated_at
  )
  VALUES (
    p_event_id,
    v_email,
    v_mssv,
    COALESCE(NULLIF(TRIM(COALESCE(p_full_name, '')), ''), v_mssv),
    COALESCE(NULLIF(TRIM(COALESCE(p_class_id, '')), ''), 'PTIT-HCM'),
    v_role,
    v_attended,
    p_session_id,
    p_session_name,
    p_department_id,
    p_department_name,
    LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_gender, '')), ''), 'Nam'), 20),
    LEFT(COALESCE(TRIM(COALESCE(p_phone, '')), ''), 30),
    COALESCE(p_note, ''),
    LEFT(v_final_review, 20),
    now()
  )
  ON CONFLICT (event_id, mssv) DO UPDATE SET
    email           = EXCLUDED.email,
    full_name       = EXCLUDED.full_name,
    class_id        = EXCLUDED.class_id,
    role_type       = EXCLUDED.role_type,
    attended        = COALESCE(public.event_registrations.attended, FALSE) OR EXCLUDED.attended,
    session_id      = EXCLUDED.session_id,
    session_name    = EXCLUDED.session_name,
    department_id   = EXCLUDED.department_id,
    department_name = EXCLUDED.department_name,
    gender          = EXCLUDED.gender,
    phone           = EXCLUDED.phone,
    note            = EXCLUDED.note,
    review_status   = EXCLUDED.review_status,
    updated_at      = now()
  RETURNING * INTO v_saved;

  INSERT INTO public.event_registration_extras (
    event_id,
    mssv,
    department_id,
    department_name,
    session_id,
    session_name,
    gender,
    phone,
    note,
    review_status,
    updated_at
  )
  VALUES (
    p_event_id,
    v_mssv,
    p_department_id,
    p_department_name,
    p_session_id,
    p_session_name,
    LEFT(COALESCE(NULLIF(TRIM(COALESCE(p_gender, '')), ''), 'Nam'), 20),
    LEFT(COALESCE(TRIM(COALESCE(p_phone, '')), ''), 30),
    COALESCE(p_note, ''),
    LEFT(v_final_review, 20),
    now()
  )
  ON CONFLICT (event_id, mssv) DO UPDATE SET
    department_id   = EXCLUDED.department_id,
    department_name = EXCLUDED.department_name,
    session_id      = EXCLUDED.session_id,
    session_name    = EXCLUDED.session_name,
    gender          = EXCLUDED.gender,
    phone           = EXCLUDED.phone,
    note            = EXCLUDED.note,
    review_status   = EXCLUDED.review_status,
    updated_at      = now();

  RETURN jsonb_build_object(
    'success', true,
    'registration', to_jsonb(v_saved),
    'review_status', v_final_review
  );
END;
$$;

REVOKE ALL ON FUNCTION public.register_event_atomic(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.register_event_atomic(
  UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

-- ─── 6. NÂNG CẤP RPC ĐIỂM DANH NGUYÊN TỬ: public.checkin_atomic ───
-- Bổ sung khóa sức chứa vãng lai bằng pg_advisory_xact_lock, hỗ trợ cả sự kiện đơn buổi
-- (p_session_id = '__single__' hoặc rỗng) lẫn đa buổi, và cố định search_path = ''.

CREATE OR REPLACE FUNCTION public.checkin_atomic(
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
AS $$
DECLARE
  v_mssv          TEXT := UPPER(TRIM(COALESCE(p_mssv, '')));
  v_is_single     BOOLEAN := (p_session_id IS NULL OR TRIM(p_session_id) = '' OR p_session_id = '__single__');
  v_current_count INT := 0;
  v_existing_at   TIMESTAMPTZ := NULL;
BEGIN
  IF p_event_id IS NULL OR v_mssv = '' THEN
    RETURN jsonb_build_object(
      'success', false,
      'is_duplicate', false,
      'error', 'Thiếu thông tin sự kiện hoặc MSSV'
    );
  END IF;

  -- 1. Kiểm tra trùng lặp nhanh qua unique index
  IF v_is_single THEN
    SELECT c.created_at
    INTO v_existing_at
    FROM public.check_ins c
    WHERE c.event_id = p_event_id
      AND UPPER(c.mssv) = v_mssv
    LIMIT 1;

    IF FOUND THEN
      RETURN jsonb_build_object(
        'success', false,
        'is_duplicate', true,
        'checked_at', v_existing_at,
        'error', 'Đã điểm danh sự kiện này rồi'
      );
    END IF;
  ELSE
    IF EXISTS (
      SELECT 1
      FROM public.session_checkins sc
      WHERE sc.event_id = p_event_id
        AND sc.session_id = p_session_id
        AND UPPER(sc.mssv) = v_mssv
    ) THEN
      RETURN jsonb_build_object(
        'success', false,
        'is_duplicate', true,
        'error', 'Đã điểm danh buổi này rồi'
      );
    END IF;
  END IF;

  -- 2. Kiểm tra sức chứa nguyên tử cho khách tham gia vãng lai (nếu p_max_participants > 0)
  IF COALESCE(p_max_participants, 0) > 0 AND p_role = 'participant' THEN
    PERFORM pg_advisory_xact_lock(hashtext('checkin_cap:' || p_event_id::text));

    -- Người đã có lượt check-in ở buổi trước hoặc đã đăng ký giữ chỗ thì không chiếm thêm suất mới
    IF NOT EXISTS (
      SELECT 1
      FROM public.check_ins c
      WHERE c.event_id = p_event_id
        AND UPPER(c.mssv) = v_mssv
    ) AND NOT EXISTS (
      SELECT 1
      FROM public.event_registrations r
      WHERE r.event_id = p_event_id
        AND UPPER(r.mssv) = v_mssv
        AND (r.role_type = 'participant' OR r.role_type IS NULL)
    ) THEN
      SELECT COUNT(*)
      INTO v_current_count
      FROM public.check_ins c
      WHERE c.event_id = p_event_id
        AND c.participate_role = 'participant';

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

  -- 3. Ghi nhận điểm danh (concurrent-safe qua UNIQUE constraint)
  IF NOT v_is_single THEN
    BEGIN
      INSERT INTO public.session_checkins (
        event_id,
        session_id,
        session_name,
        mssv,
        participate_role,
        checked_by
      )
      VALUES (
        p_event_id,
        p_session_id,
        COALESCE(NULLIF(p_session_name, ''), 'Buổi chính'),
        v_mssv,
        p_role,
        p_checked_by
      );
    EXCEPTION WHEN unique_violation THEN
      RETURN jsonb_build_object(
        'success', false,
        'is_duplicate', true,
        'error', 'Đã điểm danh buổi này rồi (concurrent)'
      );
    END;

    INSERT INTO public.check_ins (event_id, mssv, participate_role, checked_by)
    VALUES (p_event_id, v_mssv, p_role, p_checked_by)
    ON CONFLICT (event_id, mssv) DO NOTHING;
  ELSE
    BEGIN
      INSERT INTO public.check_ins (event_id, mssv, participate_role, checked_by)
      VALUES (p_event_id, v_mssv, p_role, p_checked_by);
    EXCEPTION WHEN unique_violation THEN
      SELECT c.created_at
      INTO v_existing_at
      FROM public.check_ins c
      WHERE c.event_id = p_event_id
        AND UPPER(c.mssv) = v_mssv
      LIMIT 1;

      RETURN jsonb_build_object(
        'success', false,
        'is_duplicate', true,
        'checked_at', v_existing_at,
        'error', 'Đã điểm danh sự kiện này rồi (concurrent)'
      );
    END;
  END IF;

  -- 4. Đồng bộ trạng thái attended = true trên bảng đăng ký
  UPDATE public.event_registrations
  SET attended = TRUE
  WHERE event_id = p_event_id
    AND UPPER(mssv) = v_mssv;

  RETURN jsonb_build_object(
    'success', true,
    'is_duplicate', false,
    'session_id', COALESCE(NULLIF(p_session_id, ''), 'main'),
    'mssv', v_mssv
  );
END;
$$;

REVOKE ALL ON FUNCTION public.checkin_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT)
  FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.checkin_atomic(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INT)
  TO service_role;

NOTIFY pgrst, 'reload schema';
