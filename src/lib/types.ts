// ═══════════════════════════════
// src/lib/types.ts — Shared Types
// ═══════════════════════════════

export interface EventDepartment {
  id: string;
  name: string;
  quota: number;
  gender_req: 'all' | 'male' | 'female';
  description?: string;
}

// ──── Database Entities ────
export interface User {
  mssv: string;
  email: string;
  full_name: string;
  class_id: string;
  gender?: string;
  phone?: string;
  created_at?: string;
}

export type DriveArchiveStatus = 'pending' | 'synced' | 'failed' | 'external' | 'none';
export type MediaArchiveStatus = 'none' | 'queued' | 'partial' | 'synced' | 'failed';
export type FinalReportStatus = 'not_required' | 'pending' | 'submitted' | 'approved' | 'rejected';

export interface Event {
  event_id: string;
  event_name: string;
  event_date?: string;
  end_date?: string | null;
  start_time?: string;
  end_time?: string;
  location?: string | null;
  room_name?: string | null;
  semester?: string;
  is_active?: boolean;
  is_registration_open?: boolean;
  is_recruitment_open?: boolean;
  recruitment_deadline?: string;
  status?: 'active' | 'closed' | 'pending' | 'rejected';
  created_by?: string;
  created_at?: string;
  max_participants?: number;
  departments?: any[];
  target_scope?: 'all' | 'unit_only';
  sessions?: EventSession[];
  allowed_cohorts?: string[] | null;
  allowed_lcds?: string[] | null;
  drive_folder_id?: string | null;
  drive_folder_url?: string | null;
  requires_final_report?: boolean;
  final_report_status?: FinalReportStatus;
  final_report_url?: string | null;
  final_report_archived_url?: string | null;
  final_report_archived_file_id?: string | null;
  final_report_submitted_at?: string | null;
  final_report_submitted_by?: string | null;
  final_report_reviewed_at?: string | null;
  final_report_reviewed_by?: string | null;
  final_report_note?: string | null;
  attendance_finalized?: boolean;
  attendance_finalized_at?: string | null;
  media_folder_url?: string | null;
  media_archived_url?: string | null;
  media_archived_folder_id?: string | null;
  media_archive_status?: MediaArchiveStatus;
  media_archived_count?: number;
  media_archive_error?: string | null;
  media_archived_at?: string | null;
}

export interface EventSession {
  id: string;
  name: string;
  session_date?: string;
  start_time?: string;
  end_time?: string;
  room_id?: string | null;
  room_name?: string | null;
  session_type?: 'participant' | 'internal';
  is_main?: boolean;
  allowed_cohorts?: string[] | null;
  created_at?: string;
}

export interface SessionCheckIn {
  event_id: string;
  session_id: string;
  session_name: string;
  mssv: string;
  participate_role: 'participant' | 'volunteer' | 'organizer';
  checked_at: string;
  checked_by: string;
}

export interface EventRole {
  id: number;
  event_id: string;
  email: string;
  role_type: 'event_admin' | 'checker';
  created_at: string;
}

export interface CheckIn {
  id: number;
  mssv: string;
  event_id: string;
  participate_role: ParticipateRole;
  checked_by: string;
  created_at: string;
  session_id?: string;
  session_name?: string;
}

export interface CheckinExportRow {
  stt?: number;
  mssv: string;
  full_name?: string;
  class_id?: string;
  participate_role?: string;
  checked_by?: string;
  checkin_time?: string;
  session_count?: number;
  total_sessions?: number;
  session_ratio?: string;
  session_names?: string;
  sessions?: any[];
  [key: string]: any;
}

export interface EventRegistration {
  id: string;
  event_id: string;
  email: string;
  mssv: string;
  full_name: string;
  class_id: string;
  role_type: 'participant' | 'volunteer' | 'organizer';
  department_id?: string;
  department_name?: string;
  gender?: string;
  phone?: string;
  note?: string;
  review_status?: 'pending' | 'accepted' | 'rejected';
  attended: boolean;
  created_at: string;
}

export interface UserPenalty {
  mssv: string;
  email: string;
  full_name: string;
  class_id: string;
  missed_count: number;
  is_blacklisted: boolean;
  blacklisted_at?: string;
  unbanned_at?: string;
  unbanned_by?: string;
  notes?: string;
  updated_at: string;
}

export interface UnitRating {
  id: string;
  event_id: string;
  proposal_id?: string;
  organization_unit: string;
  rater_email: string;
  rater_tier: 'youth_union' | 'ctsv' | 'facility' | 'super_admin';
  stars: number;
  feedback?: string;
  created_at: string;
}

export interface UnitRatingSummary {
  organization_unit: string;
  average_stars: number;
  total_reviews: number;
  has_low_rating_warning: boolean; // True if average <= 3 or recent review <= 3
  recent_low_ratings: UnitRating[];
}

// ──── Enums & Constants ────
export type ParticipateRole = 'participant' | 'volunteer' | 'organizer';

export const ROLE_LABELS: Record<ParticipateRole, string> = {
  participant: 'Người tham gia',
  volunteer: 'Cộng tác viên',
  organizer: 'Ban tổ chức',
};

export const ROLE_COLORS: Record<ParticipateRole, string> = {
  participant: 'var(--success-500)',
  volunteer: 'var(--warning-500)',
  organizer: 'var(--error-500)',
};

// ──── User Tier (Multi-Department RBAC) ────
export type UserTier =
  | 'user'
  | 'checker'
  | 'event_admin'
  | 'youth_union' // Đoàn Thanh Niên Học Viện
  | 'ctsv'        // Phòng Công Tác Sinh Viên
  | 'facility'    // Phòng. TC-HC-QT (Quản Trị CSVC & Phòng)
  | 'security'    // Tổ Bảo Vệ (Bàn Giao & Quản Lý Chìa Khóa Phòng)
  | 'office_admin' // Admin Văn phòng Đoàn (dưới Super Admin: trực VP & mượn dụng cụ)
  | 'super_admin';

export interface SessionUser {
  mssv: string;
  email: string;
  full_name: string;
  class_id: string;
  tier: UserTier;
  isSuperAdmin?: boolean;
  isEventAdmin?: boolean;
  isChecker?: boolean;
  isSecurity?: boolean;
  /** Admin Văn phòng Đoàn (hoặc Super Admin) — quản lý trực VP & mượn dụng cụ. */
  isOfficeAdmin?: boolean;
  /** CTV nằm trong danh sách trực văn phòng — được thấy menu "Trực văn phòng". */
  isDutyVolunteer?: boolean;
  /** Cán bộ lớp (BCH Chi Đoàn) được cấp quyền tra cứu minh chứng ĐRL lớp. */
  isClassDelegate?: boolean;
  delegate_class_id?: string;
  delegate_days_left?: number;
  avatar_url?: string;
  gender?: string;
  phone?: string;
  unit_name?: string;
  unit_code?: string;
  managed_events: ManagedEvent[];
  /** Student account whose real name/class is still unknown (placeholder MSSV / PTIT-HCM). */
  profile_incomplete?: boolean;
  /** Which fields the student still has to fill in. */
  profile_missing_fields?: ('full_name' | 'class_id')[];
}

export interface ManagedEvent {
  event_id: string;
  event_name: string;
  role_type: 'event_admin' | 'checker';
  status?: string;
  is_active?: boolean;
  event_date?: string;
  start_time?: string;
  end_time?: string;
}

// ──── API Response Types ────
export interface ApiSuccess<T = unknown> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: string;
  message: string;
  details?: unknown;
  checked_at?: string;
}

export type ApiResponse<T = unknown> = ApiSuccess<T> | ApiError;

// ──── Check-in Request/Response ────
export interface CheckInRequest {
  mssv: string;
  event_id: string;
  participate_role: ParticipateRole;
  session_id?: string;
  checked_by?: string;
}

export interface CheckInSuccessData {
  student: {
    mssv: string;
    full_name: string;
    class_id: string;
  };
  checkin_time: string;
}

// ──── History Item ────
export interface HistoryItem {
  event_id?: string;
  event_name: string;
  event_date?: string;
  semester?: string;
  participate_role: ParticipateRole;
  checkin_time: string;
  session_count?: number;
  total_sessions?: number;
  session_ratio?: string;
  session_names?: string;
  sessions?: Array<{ session_id: string; session_name: string; checked_at?: string }>;
  attendance_finalized?: boolean;
  requires_final_report?: boolean;
  final_report_status?: FinalReportStatus;
}

// ──── Event with count ────
export interface EventWithCount extends Event {
  checkin_count: number;
}

// ──── Room & Facility Management Entities ────
export interface Room {
  id: string;
  room_name: string;
  capacity: number;
  location?: string;
  is_available: boolean;
  created_at?: string;
}

// ──── Event Proposal & Multi-Stage Approval Entities ────
export type ProposalStage =
  | 'youth_union' // Bước 1: Đoàn TN Học viện
  | 'ctsv'        // Bước 2: Phòng CTSV (nếu > 50 người)
  | 'facility'    // Bước 3: Phòng Quản trị/Tổ chức (nếu mượn phòng)
  | 'super_admin' // Bước 4: Super Admin Đoàn Trường duyệt cuối
  | 'approved'    // Đã hoàn tất & Tự động tạo sự kiện
  | 'rejected';   // Bị từ chối

export type ProposalStatus = 'pending' | 'approved' | 'rejected';

export interface ProposalSessionItem {
  id: string;
  name: string;
  session_date: string;
  start_time: string;
  end_time: string;
  room_id?: string | null;
  room_name?: string;
  participant_count?: number;
  purpose?: string;
  status?: 'pending' | 'approved' | 'rejected';
  rejection_reason?: string;
}

export interface EventProposal {
  id: string;
  title: string;
  created_by: string;
  organization_unit?: string;
  semester?: string;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
  start_datetime: string;
  end_datetime: string;
  participant_count: number;
  volunteer_count: number;
  organizer_count: number;
  total_count: number;
  room_id?: string | null;
  room_name: string;
  requires_ctsv_approval: boolean;
  requires_facility_approval: boolean;
  current_stage: ProposalStage;
  status: ProposalStatus;
  description?: string | null;
  plan_url?: string | null;
  drive_folder_id?: string | null;
  drive_folder_url?: string | null;
  archived_plan_url?: string | null;
  archived_plan_file_id?: string | null;
  drive_archive_status?: DriveArchiveStatus;
  drive_archive_error?: string | null;
  drive_archived_at?: string | null;
  allowed_cohorts?: string[] | null;
  allowed_lcds?: string[] | null;
  sessions?: ProposalSessionItem[];
  key_status?: 'pending' | 'handed_over' | 'returned';
  key_handed_at?: string | null;
  key_handed_by?: string | null;
  key_returned_at?: string | null;
  key_returned_by?: string | null;
  created_event_id?: string | null;
  ratingSummary?: UnitRatingSummary;
  eventRatings?: UnitRating[];
  created_at: string;
  updated_at: string;
}

export interface ProposalDetail extends EventProposal {
  logs?: ProposalLog[];
  eventRatings?: UnitRating[];
  semester?: string;
}

export interface ProposalLog {
  id: string;
  proposal_id: string;
  stage: ProposalStage;
  action: 'approved' | 'rejected' | 'comment';
  actor_email: string;
  actor_name?: string;
  notes?: string;
  created_at: string;
}

// ──── Academic Semester & Ranking Types ────
export interface AcademicSemester {
  id: string;
  name: string;
  academic_year: string;
  start_date: string; // YYYY-MM-DD
  end_date: string; // YYYY-MM-DD
  is_active: boolean;
  notes?: string;
  created_at?: string;
  updated_at?: string;
}

export interface LcdRankingItem {
  rank: number;
  lcd_code: string;
  lcd_name: string;
  lcd_short_name: string;
  lcd_color: string;
  total_students: number;
  active_students_count: number;
  total_participations: number;
  participation_rate: number; // 0 - 100
  /** Tỷ trọng tổng lượt tham gia trên tổng SV của LCĐ (%) */
  participation_weight_rate?: number;
  /** Trung bình số lượt tham gia trên 1 SV của LCĐ */
  avg_participations_per_student?: number;
  events_organized_count: number;
}

export interface UnitRankingItem {
  rank: number;
  unit_name: string;
  unit_type: 'lcd' | 'clb' | 'school';
  lcd_code: string | null;
  lcd_color: string | null;
  events_count: number;
  total_participants: number;
  unique_participants: number;
  avg_participants_per_event: number;
}

export interface StudentRankingItem {
  rank: number;
  mssv: string;
  full_name: string;
  class_id: string;
  lcd_code: string | null;
  lcd_name: string | null;
  lcd_color: string | null;
  participations_count: number;
}

export interface MyRankingSummary extends StudentRankingItem {
  total_ranked_students: number;
  gap_to_top50: number;
}

export type RankingScopeKey = 'all' | 'school' | 'other';

export interface SchoolCampaignEventItem {
  rank: number;
  event_id: string;
  event_name: string;
  event_date?: string | null;
  unit_name: string;
  campaign_kind: 'support' | 'official';
  total_participants: number;
}

export interface RankingScopeDataset {
  scope: RankingScopeKey;
  total_events: number;
  support_events_count?: number;
  official_school_events_count?: number;
  total_participations: number;
  total_students_participated: number;
  lcd_rankings: LcdRankingItem[];
  top_students: StudentRankingItem[];
  my_rank?: MyRankingSummary | null;
}

export interface RankingResponseData {
  semester: AcademicSemester;
  all_semesters: AcademicSemester[];
  can_select_semester?: boolean;
  my_rank?: MyRankingSummary | null;
  lcd_rankings: LcdRankingItem[];
  unit_rankings: UnitRankingItem[];
  top_students: StudentRankingItem[];
  total_events_in_semester: number;
  total_participations_in_semester: number;
  total_students_participated: number;
  /** Danh sách chi tiết các hoạt động Đoàn Trường & Phát động trong học kỳ */
  school_events?: SchoolCampaignEventItem[];
  /** Bộ dữ liệu 3 phân hệ thi đua tính sẵn trong RAM (all = school + other) */
  scopes?: {
    all: RankingScopeDataset;
    school: RankingScopeDataset;
    other: RankingScopeDataset;
  };
}
