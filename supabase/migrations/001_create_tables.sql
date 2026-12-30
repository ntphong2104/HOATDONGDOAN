-- ════════════════════════════════════════════
-- MIGRATION 001: Create All Tables
-- Nền Tảng Minh Chứng & Check-in Sự Kiện
-- ════════════════════════════════════════════

-- Bảng 1: Users (Danh bạ toàn trường)
CREATE TABLE IF NOT EXISTS public.users (
    mssv        TEXT            PRIMARY KEY,
    email       TEXT            NOT NULL,
    full_name   TEXT            NOT NULL,
    class_id    TEXT            NOT NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT now(),
    CONSTRAINT uq_users_email UNIQUE (email)
);

-- Bảng 2: Events (Sự kiện)
CREATE TABLE IF NOT EXISTS public.events (
    event_id              UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    event_name            VARCHAR(255)    NOT NULL,
    semester              VARCHAR(50)     DEFAULT 'Chưa xếp kỳ',
    is_active             BOOLEAN         NOT NULL DEFAULT TRUE,
    event_date            DATE            DEFAULT CURRENT_DATE,
    start_time            TIME            DEFAULT '07:00:00',
    end_time              TIME            DEFAULT '22:00:00',
    status                VARCHAR(20)     DEFAULT 'active',
    is_registration_open  BOOLEAN         DEFAULT TRUE,
    allowed_cohorts       TEXT[],
    created_by            VARCHAR(255),
    created_at            TIMESTAMPTZ     NOT NULL DEFAULT now(),
    CONSTRAINT chk_events_status CHECK (status IN ('pending', 'active', 'closed'))
);

CREATE INDEX IF NOT EXISTS idx_events_status ON public.events (status) WHERE status = 'active';

-- Bảng 3: Event_Roles (Phân quyền theo sự kiện)
CREATE TABLE IF NOT EXISTS public.event_roles (
    id          BIGINT          GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    event_id    UUID            NOT NULL REFERENCES public.events(event_id) ON DELETE CASCADE,
    email       VARCHAR(100)    NOT NULL,
    role_type   VARCHAR(20)     NOT NULL,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT now(),
    CONSTRAINT uq_event_roles_event_email UNIQUE (event_id, email),
    CONSTRAINT chk_event_roles_type CHECK (role_type IN ('event_admin', 'checker'))
);

CREATE INDEX IF NOT EXISTS idx_event_roles_email ON public.event_roles (email);

-- Bảng 4: Check_ins (Minh chứng lõi)
CREATE TABLE IF NOT EXISTS public.check_ins (
    id                  UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    mssv                TEXT            REFERENCES public.users(mssv),
    event_id            UUID            REFERENCES public.events(event_id) ON DELETE CASCADE,
    participate_role    VARCHAR(20)     NOT NULL,
    checked_by          VARCHAR(255)    NOT NULL,
    created_at          TIMESTAMPTZ     NOT NULL DEFAULT now(),
    CONSTRAINT uq_checkin_once UNIQUE (mssv, event_id),
    CONSTRAINT chk_checkin_role CHECK (participate_role IN ('participant', 'volunteer', 'organizer'))
);

CREATE INDEX IF NOT EXISTS idx_checkins_mssv ON public.check_ins(mssv);
CREATE INDEX IF NOT EXISTS idx_checkins_event_id ON public.check_ins(event_id);

-- Bảng 5: Super Admins
CREATE TABLE IF NOT EXISTS public.super_admins (
    email       VARCHAR(100)    PRIMARY KEY,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT now()
);

-- Bảng 6: System Settings
CREATE TABLE IF NOT EXISTS public.system_settings (
    key         TEXT            PRIMARY KEY,
    value       JSONB           NOT NULL DEFAULT '{}'::jsonb,
    updated_at  TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_by  VARCHAR(100)
);

-- Bảng 7: Rooms (Danh mục hội trường / phòng học / sân bãi)
CREATE TABLE IF NOT EXISTS public.rooms (
    id            UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    room_name     VARCHAR(100)    NOT NULL UNIQUE,
    capacity      INTEGER         DEFAULT 100,
    location      VARCHAR(255),
    is_available  BOOLEAN         DEFAULT TRUE,
    created_at    TIMESTAMPTZ     DEFAULT now()
);

-- Bảng 8: Event Proposals (Hồ sơ trình kế hoạch sự kiện 3 cấp)
CREATE TABLE IF NOT EXISTS public.event_proposals (
    id                          UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    title                       VARCHAR(255)    NOT NULL,
    created_by                  VARCHAR(255)    NOT NULL,
    organization_unit           VARCHAR(255)    DEFAULT 'Liên Chi Đoàn',
    start_date                  DATE            NOT NULL,
    start_time                  TIME            NOT NULL,
    end_date                    DATE            NOT NULL,
    end_time                    TIME            NOT NULL,
    start_datetime              TIMESTAMPTZ     NOT NULL,
    end_datetime                TIMESTAMPTZ     NOT NULL,
    participant_count           INTEGER         DEFAULT 0,
    volunteer_count             INTEGER         DEFAULT 0,
    organizer_count             INTEGER         DEFAULT 0,
    total_count                 INTEGER         DEFAULT 0,
    room_id                     UUID            REFERENCES public.rooms(id) ON DELETE SET NULL,
    room_name                   VARCHAR(100)    DEFAULT 'Không mượn',
    requires_ctsv_approval      BOOLEAN         DEFAULT FALSE,
    requires_facility_approval  BOOLEAN         DEFAULT FALSE,
    current_stage               VARCHAR(50)     DEFAULT 'youth_union',
    status                      VARCHAR(50)     DEFAULT 'pending',
    rejection_reason            TEXT,
    created_event_id            VARCHAR(50),
    description                 TEXT,
    plan_url                    TEXT,
    created_at                  TIMESTAMPTZ     DEFAULT now(),
    updated_at                  TIMESTAMPTZ     DEFAULT now()
);

-- Bảng 9: Proposal Logs (Lịch sử xét duyệt kế hoạch)
CREATE TABLE IF NOT EXISTS public.proposal_logs (
    id            UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    proposal_id   UUID            REFERENCES public.event_proposals(id) ON DELETE CASCADE,
    stage         VARCHAR(50)     NOT NULL,
    action        VARCHAR(20)     NOT NULL,
    actor_email   VARCHAR(255)    NOT NULL,
    actor_name    VARCHAR(255),
    notes         TEXT,
    created_at    TIMESTAMPTZ     DEFAULT now()
);

-- Bảng 10: Event Registrations (Danh sách sinh viên đăng ký sự kiện / CTV)
CREATE TABLE IF NOT EXISTS public.event_registrations (
    id                UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id          UUID            NOT NULL REFERENCES public.events(event_id) ON DELETE CASCADE,
    email             VARCHAR(255)    NOT NULL,
    mssv              TEXT            NOT NULL,
    full_name         VARCHAR(255),
    class_id          VARCHAR(100),
    role_type         VARCHAR(50)     DEFAULT 'participant',
    attended          BOOLEAN         DEFAULT FALSE,
    session_id        TEXT,
    created_at        TIMESTAMPTZ     DEFAULT now(),
    CONSTRAINT uq_event_registrations_event_mssv UNIQUE (event_id, mssv)
);

-- Bảng 11: User Penalties (Theo dõi vắng mặt & Blacklist 3-strike)
CREATE TABLE IF NOT EXISTS public.user_penalties (
    mssv            TEXT            PRIMARY KEY,
    email           VARCHAR(255)    NOT NULL,
    full_name       VARCHAR(255),
    class_id        VARCHAR(100),
    missed_count    INTEGER         DEFAULT 0,
    is_blacklisted  BOOLEAN         DEFAULT FALSE,
    blacklisted_at  TIMESTAMPTZ,
    unbanned_at     TIMESTAMPTZ,
    unbanned_by     VARCHAR(255),
    notes           TEXT,
    updated_at      TIMESTAMPTZ     DEFAULT now()
);

-- Bảng 12: Unit Ratings (Đánh giá chất lượng tổ chức sự kiện)
CREATE TABLE IF NOT EXISTS public.unit_ratings (
    id                UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id          UUID            REFERENCES public.events(event_id) ON DELETE CASCADE,
    proposal_id       UUID            REFERENCES public.event_proposals(id) ON DELETE SET NULL,
    organization_unit VARCHAR(255)    NOT NULL,
    rater_email       VARCHAR(255)    NOT NULL,
    rater_tier        VARCHAR(50)     NOT NULL,
    stars             INTEGER         NOT NULL CHECK (stars BETWEEN 1 AND 5),
    feedback          TEXT,
    created_at        TIMESTAMPTZ     DEFAULT now()
);

-- Bảng 13: Class Delegates (BCH Chi đoàn / Ban cán sự lớp theo nhiệm kỳ)
CREATE TABLE IF NOT EXISTS public.class_delegates (
    id          UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    email       TEXT            NOT NULL,
    full_name   TEXT            NOT NULL,
    mssv        TEXT            NOT NULL,
    class_id    TEXT            NOT NULL,
    granted_at  TIMESTAMPTZ     NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ     NOT NULL DEFAULT (now() + INTERVAL '30 days'),
    created_by  TEXT            NOT NULL DEFAULT 'Super Admin',
    is_active   BOOLEAN         NOT NULL DEFAULT TRUE,
    notes       TEXT,
    created_at  TIMESTAMPTZ     NOT NULL DEFAULT now()
);

-- Bảng 14: Session Check-ins (Điểm danh theo từng buổi / ca sự kiện)
CREATE TABLE IF NOT EXISTS public.session_checkins (
    id                UUID            PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id          UUID            NOT NULL,
    session_id        TEXT            NOT NULL DEFAULT 'main',
    session_name      TEXT            DEFAULT 'Buổi chính',
    mssv              TEXT            NOT NULL,
    participate_role  TEXT            DEFAULT 'participant',
    checked_at        TIMESTAMPTZ     DEFAULT now(),
    checked_by        TEXT            DEFAULT 'System',
    CONSTRAINT fk_session_checkins_event FOREIGN KEY (event_id) REFERENCES public.events(event_id) ON DELETE CASCADE,
    UNIQUE (event_id, session_id, mssv)
);

-- Seed default maintenance mode
INSERT INTO public.system_settings (key, value)
VALUES ('maintenance_mode', '{"enabled": false, "message": "Hệ thống đang chốt điểm rèn luyện. Vui lòng quay lại sau."}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Comments
COMMENT ON TABLE public.users IS 'Danh bạ sinh viên toàn trường. Nạp bằng Excel.';
COMMENT ON TABLE public.events IS 'Danh sách sự kiện. Super Admin tạo/đóng.';
COMMENT ON TABLE public.event_roles IS 'Phân quyền tạm thời theo sự kiện.';
COMMENT ON TABLE public.check_ins IS 'Minh chứng check-in. 1 row = 1 lượt hợp lệ.';
COMMENT ON TABLE public.super_admins IS 'Danh sách Super Admin cố định.';
COMMENT ON TABLE public.system_settings IS 'Cấu hình hệ thống (maintenance mode).';
