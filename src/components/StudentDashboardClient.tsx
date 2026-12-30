'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import QRCodeDisplay from '@/components/QRCodeDisplay';
import RoleBadge from '@/components/RoleBadge';
import DataTable from '@/components/DataTable';
import StudentWeeklyTimetable from '@/components/StudentWeeklyTimetable';
import {
  getTodayDateVN,
  type BorrowRequestInput,
  type DutyShiftHours,
  type DutyShiftInput,
} from '@/lib/utils/student-schedule';
import ExcelExportButton from '@/components/ExcelExportButton';
import { useToast } from '@/components/ToastProvider';
import { fetchMeCached, invalidateClientMeCache } from '@/lib/client/me-cache';
import { resolveStudentLcd } from '@/lib/utils/lcd';
import { getCohortFromMssv } from '@/lib/utils/cohort';
import { isEventPastDeadline } from '@/lib/utils/event-logic';
import { isUnitAccount } from '@/lib/utils/extract-mssv';
import {
  ShieldCheckIcon,
  ScanCameraIcon,
  CheckCircleIcon,
  ClockIcon,
  UsersIcon,
  CloseIcon,
  CalendarIcon,
  AlertTriangleIcon,
  MapPinIcon,
  SearchIcon,
  BuildingIcon,
  PencilIcon,
} from '@/components/icons';
import type { HistoryItem } from '@/lib/types';
import styles from './StudentDashboardClient.module.css';

const StudentSelfScannerModal = dynamic(() => import('@/components/StudentSelfScannerModal'), {
  ssr: false,
});

const EMPTY_REGISTRATIONS: any[] = [];
const EMPTY_OPEN_EVENTS: OpenEventSummary[] = [];
const EMPTY_DUTY_SHIFTS: DutyShiftInput[] = [];
const EMPTY_BORROW_REQUESTS: BorrowRequestInput[] = [];

export interface OpenEventSummary {
  event_id: string;
  event_name: string;
  event_date: string | null;
  start_time: string | null;
  end_time: string | null;
  semester: string | null;
  is_registration_open?: boolean;
  is_recruitment_open?: boolean;
}

interface StudentDashboardClientProps {
  user: {
    mssv: string;
    full_name: string;
    class_id: string;
    gender?: string;
    phone?: string;
  };
  tier: string;
  initialHistory: HistoryItem[];
  initialRegistrations?: any[];
  initialOpenEvents?: OpenEventSummary[];
  initialDutyShifts?: DutyShiftInput[];
  initialBorrowRequests?: BorrowRequestInput[];
  dutyShiftConfig?: DutyShiftHours;
  initialDelegateInfo?: {
    isDelegate: boolean;
    class_id?: string;
    daysLeft?: number;
    expires_at?: string;
  } | null;
  todayVN?: string;
  activeSection?: 'overview' | 'registered' | 'history' | 'delegate';
  isDutyVolunteer?: boolean;
}

function normalizeVN(val: string): string {
  return String(val || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim();
}

function formatDayMonthBadge(isoDate?: string | null): { day: string; month: string } {
  if (!isoDate) return { day: '--', month: 'Lịch' };
  const parts = String(isoDate).slice(0, 10).split('-');
  if (parts.length === 3) {
    return { day: parts[2], month: `Th${Number(parts[1]) || parts[1]}` };
  }
  const d = new Date(isoDate);
  if (isNaN(d.getTime())) return { day: '--', month: 'Lịch' };
  return {
    day: String(d.getDate()).padStart(2, '0'),
    month: `Th${d.getMonth() + 1}`,
  };
}

export default function StudentDashboardClient({
  user,
  tier,
  initialHistory,
  initialRegistrations = EMPTY_REGISTRATIONS,
  initialOpenEvents = EMPTY_OPEN_EVENTS,
  initialDutyShifts = EMPTY_DUTY_SHIFTS,
  initialBorrowRequests = EMPTY_BORROW_REQUESTS,
  dutyShiftConfig,
  initialDelegateInfo = null,
  todayVN,
  activeSection = 'overview',
}: StudentDashboardClientProps) {
  const resolvedTodayVN = useMemo(() => todayVN || getTodayDateVN(), [todayVN]);
  const toast = useToast();
  const [currentUser, setCurrentUser] = useState(user);
  const [history, setHistory] = useState<HistoryItem[]>(initialHistory);
  const [registeredEvents, setRegisteredEvents] = useState<any[]>(initialRegistrations);
  const [loadingRegistrations, setLoadingRegistrations] = useState(false);
  const [showScanner, setShowScanner] = useState(false);
  const [userGender, setUserGender] = useState(user.gender || 'Nam');
  const [userPhone, setUserPhone] = useState(user.phone || '');
  const [showProfileModal, setShowProfileModal] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);

  // History Filters
  const [historySearch, setHistorySearch] = useState('');
  const [semesterFilter, setSemesterFilter] = useState('ALL');
  const [roleFilter, setRoleFilter] = useState<'all' | 'participant' | 'volunteer' | 'organizer'>(
    'all'
  );

  // Delegate states
  const [delegateInfo, setDelegateInfo] = useState<{
    isDelegate: boolean;
    class_id?: string;
    daysLeft?: number;
    expires_at?: string;
  } | null>(initialDelegateInfo);
  const [classStudents, setClassStudents] = useState<any[]>([]);
  const [loadingClass, setLoadingClass] = useState(false);

  // Modal classmate history states
  const [selectedClassmate, setSelectedClassmate] = useState<any | null>(null);
  const [classmateHistory, setClassmateHistory] = useState<any | null>(null);
  const [loadingClassmateHistory, setLoadingClassmateHistory] = useState(false);
  const [classmateHistoryError, setClassmateHistoryError] = useState<string | null>(null);

  const myLcd = useMemo(
    () => resolveStudentLcd(currentUser.class_id, currentUser.mssv),
    [currentUser.class_id, currentUser.mssv]
  );
  const myCohort = useMemo(() => getCohortFromMssv(currentUser.mssv), [currentUser.mssv]);

  const checkedInEventIdSet = useMemo(
    () => new Set(history.map((h) => h.event_id).filter((id): id is string => Boolean(id))),
    [history]
  );

  const pendingRegistrations = useMemo(
    () =>
      registeredEvents.filter((ev) => {
        if (ev.attended || checkedInEventIdSet.has(ev.event_id)) return false;
        const isClosedOrPast =
          ev.status === 'closed' ||
          ev.status === 'rejected' ||
          isEventPastDeadline({
            event_date: ev.event_date,
            start_time: ev.start_time,
            end_time: ev.end_time,
            status: ev.status,
            sessions: ev.sessions,
          });
        return !isClosedOrPast;
      }),
    [registeredEvents, checkedInEventIdSet]
  );

  const pastMissedRegistrations = useMemo(
    () =>
      registeredEvents.filter((ev) => {
        if (ev.attended || checkedInEventIdSet.has(ev.event_id)) return false;
        return (
          ev.status === 'closed' ||
          ev.status === 'rejected' ||
          isEventPastDeadline({
            event_date: ev.event_date,
            start_time: ev.start_time,
            end_time: ev.end_time,
            status: ev.status,
            sessions: ev.sessions,
          })
        );
      }),
    [registeredEvents, checkedInEventIdSet]
  );

  // Unified real upcoming activities list (registered upcoming + open campus events)
  const upcomingActivities = useMemo(() => {
    const regIdSet = new Set(
      registeredEvents.map((r) => String(r.event_id || '')).filter(Boolean)
    );

    const fromRegistered = pendingRegistrations.map((ev) => ({
      key: `reg-${ev.event_id || ev.id}`,
      event_id: String(ev.event_id),
      event_name: String(ev.event_name || 'Sự kiện đã đăng ký'),
      event_date: ev.event_date ? String(ev.event_date) : null,
      start_time: ev.start_time ? String(ev.start_time).slice(0, 5) : null,
      end_time: ev.end_time ? String(ev.end_time).slice(0, 5) : null,
      semester: ev.semester && ev.semester !== 'Chưa xếp kỳ' ? String(ev.semester) : null,
      isRegistered: true,
      roleType: ev.role_type || 'participant',
      href:
        ev.role_type === 'volunteer'
          ? `/events/${ev.event_id}/recruitment`
          : `/events/${ev.event_id}/register`,
      actionLabel: ev.role_type === 'volunteer' ? 'Đã ứng tuyển CTV' : 'Đã đăng ký',
    }));

    const fromOpen = initialOpenEvents
      .filter((ev) => !regIdSet.has(ev.event_id) && !checkedInEventIdSet.has(ev.event_id))
      .map((ev) => ({
        key: `open-${ev.event_id}`,
        event_id: ev.event_id,
        event_name: ev.event_name,
        event_date: ev.event_date,
        start_time: ev.start_time,
        end_time: ev.end_time,
        semester: ev.semester,
        isRegistered: false,
        roleType: 'participant',
        href:
          ev.is_registration_open === false && ev.is_recruitment_open
            ? `/events/${ev.event_id}/recruitment`
            : `/events/${ev.event_id}/register`,
        actionLabel:
          ev.is_registration_open === false && ev.is_recruitment_open ? 'Ứng tuyển CTV' : 'Đăng ký',
      }));

    return [...fromRegistered, ...fromOpen]
      .sort((a, b) => {
        const da = a.event_date || '9999-12-31';
        const db = b.event_date || '9999-12-31';
        return da.localeCompare(db);
      })
      .slice(0, 4);
  }, [pendingRegistrations, initialOpenEvents, registeredEvents, checkedInEventIdSet]);

  const officialHistoryCount = useMemo(
    () => history.filter((h) => h.attendance_finalized !== false).length,
    [history]
  );
  const pendingFinalReportCount = history.length - officialHistoryCount;

  const volunteerOrOrganizerCount = useMemo(
    () =>
      history.filter(
        (h) =>
          h.attendance_finalized !== false &&
          (h.participate_role === 'volunteer' || h.participate_role === 'organizer')
      ).length,
    [history]
  );

  const availableSemesters = useMemo(() => {
    const set = new Set<string>();
    for (const h of history) {
      if (h.semester) set.add(h.semester);
    }
    return Array.from(set);
  }, [history]);

  const filteredHistory = useMemo(() => {
    const q = normalizeVN(historySearch);
    return history.filter((item) => {
      if (semesterFilter !== 'ALL' && (item.semester || '') !== semesterFilter) return false;
      if (roleFilter !== 'all' && item.participate_role !== roleFilter) return false;
      if (q) {
        const hay = normalizeVN(
          `${item.event_name} ${item.semester || ''} ${item.session_names || ''}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [history, historySearch, semesterFilter, roleFilter]);

  const isPhoneMissing = !userPhone || userPhone.trim().length < 8;

  const fetchHistory = async () => {
    try {
      const res = await fetch('/api/me/history');
      const data = await res.json();
      if (data.success && data.data) {
        setHistory(data.data);
      }
    } catch (err) {
      console.error(err);
    }
  };

  const fetchClassStudents = async (query?: string) => {
    setLoadingClass(true);
    try {
      const url = query
        ? `/api/me/class-lookup/students?q=${encodeURIComponent(query)}`
        : '/api/me/class-lookup/students';
      const res = await fetch(url);
      const data = await res.json();
      if (data.success && data.data?.students) {
        setClassStudents(data.data.students);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingClass(false);
    }
  };

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/me/class-lookup');
        const data = await res.json();
        if (active && data.success && data.data?.isDelegate) {
          setDelegateInfo(data.data);
          const stRes = await fetch('/api/me/class-lookup/students');
          const stData = await stRes.json();
          if (active && stData.success && stData.data?.students) {
            setClassStudents(stData.data.students);
          }
        }
      } catch (err) {
        console.error(err);
      }
    })();

    (async () => {
      try {
        const { json: data } = await fetchMeCached();
        if (active && data?.success && data?.data) {
          const d = data.data;
          setCurrentUser((prev) => ({
            ...prev,
            mssv: d.mssv || prev.mssv,
            full_name: d.full_name && !d.full_name.includes('@') ? d.full_name : prev.full_name,
            class_id: d.class_id && d.class_id !== 'PTIT-HCM' ? d.class_id : prev.class_id,
            gender: d.gender || prev.gender,
            phone: d.phone || prev.phone,
          }));
          if (d.gender) setUserGender(d.gender);
          if (d.phone) setUserPhone(d.phone);
        }
      } catch {}
    })();

    if (initialRegistrations.length > 0 && initialRegistrations[0]?.review_status === undefined) {
      (async () => {
        try {
          const res = await fetch('/api/me/registrations');
          const data = await res.json();
          if (active && data.success && Array.isArray(data.data)) {
            setRegisteredEvents(data.data);
          }
        } catch (err) {
          console.error(err);
        } finally {
          if (active) setLoadingRegistrations(false);
        }
      })();
    }

    return () => {
      active = false;
    };
  }, [initialRegistrations]);

  const openClassmateHistory = async (student: any) => {
    setSelectedClassmate(student);
    setLoadingClassmateHistory(true);
    setClassmateHistory(null);
    setClassmateHistoryError(null);
    try {
      const res = await fetch(
        `/api/me/class-lookup/history?mssv=${encodeURIComponent(student.mssv)}`
      );
      const data = await res.json();
      if (data.success && data.data) {
        setClassmateHistory(data.data);
      } else {
        setClassmateHistoryError(data.error || 'Không thể tải minh chứng của sinh viên');
      }
    } catch (err: any) {
      console.error(err);
      setClassmateHistoryError('Lỗi kết nối máy chủ khi tải minh chứng');
    } finally {
      setLoadingClassmateHistory(false);
    }
  };

  const isUnit = isUnitAccount({ mssv: currentUser.mssv });
  if (isUnit) {
    const primaryHref =
      tier === 'super_admin'
        ? '/super-admin'
        : tier === 'ctsv' || tier === 'facility'
        ? '/admin/proposals'
        : tier === 'security'
        ? '/security'
        : tier === 'checker'
        ? '/scanner'
        : '/admin';

    const primaryLabel =
      tier === 'super_admin'
        ? 'Vào quản trị toàn trường'
        : tier === 'ctsv' || tier === 'facility'
        ? 'Vào duyệt kế hoạch'
        : tier === 'security'
        ? 'Vào chìa khóa phòng'
        : tier === 'checker'
        ? 'Mở máy quét QR'
        : 'Vào bàn làm việc LCĐ';

    return (
      <div className={styles.unitWelcomeCard}>
        <div className={styles.unitWelcomeHeader}>
          <div className={styles.unitIconBox}>
            <BuildingIcon size={20} />
          </div>
          <div>
            <div className={styles.unitEyebrow}>Không gian đơn vị · cán bộ</div>
            <h2 className={styles.unitTitle}>{currentUser.full_name || currentUser.mssv}</h2>
          </div>
        </div>

        <p className={styles.unitDesc}>
          Chọn khu vực nghiệp vụ bên dưới hoặc dùng thanh điều hướng bên trái để quản lý sự kiện,
          duyệt kế hoạch, xem bảng xếp hạng và mượn dụng cụ Văn phòng Đoàn.
        </p>

        <div className={styles.unitActions}>
          <Link href={primaryHref} className={styles.btnPrimary}>
            {primaryLabel}
          </Link>
          <Link href="/events" className={styles.btnNeutral}>
            Sự kiện toàn Học viện
          </Link>
          <Link href="/ranking" className={styles.btnNeutral}>
            Bảng xếp hạng
          </Link>
          <Link href="/office/borrow" className={styles.btnNeutral}>
            Mượn dụng cụ
          </Link>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* Officer Shortcut Bar */}
      {tier !== 'user' && (
        <div className={styles.officerBanner}>
          <div>
            <span className={styles.officerTitle}>
              Không gian cán bộ Đoàn — {currentUser.full_name || currentUser.mssv}
            </span>
            <span className={styles.officerSub}>
              Đang xem cổng sinh viên cá nhân. Chuyển nhanh sang bàn quản trị khi cần xử lý nghiệp vụ.
            </span>
          </div>

          <div className={styles.officerActions}>
            <Link href="/admin/proposals" className={styles.btnNeutralSm}>
              Trình kế hoạch
            </Link>

            <Link
              href={
                tier === 'super_admin'
                  ? '/super-admin'
                  : tier === 'youth_union' || tier === 'ctsv' || tier === 'facility'
                  ? '/admin/proposals'
                  : '/admin'
              }
              className={styles.btnDarkSm}
            >
              Bàn quản trị
            </Link>
          </div>
        </div>
      )}

      {/* ═══ SECTION 1: TỔNG QUAN CÁ NHÂN (/?view=student) ═══ */}
      {activeSection === 'overview' && (
        <div className={styles.overviewWrap}>
          {/* Top Page Heading (Desktop: "Tổng quan", Mobile: Student Name + MSSV · Class) */}
          <header className={styles.overviewHeader}>
            <div className={styles.desktopHeadingBlock}>
              <h1 className={styles.pageHeading}>Tổng quan</h1>
            </div>

            <div className={styles.mobileIdentityBlock}>
              <h1 className={styles.mobileStudentName}>
                {currentUser.full_name || currentUser.mssv}
              </h1>
              <p className={styles.mobileStudentMeta}>
                <span>{currentUser.mssv}</span>
                {currentUser.class_id && (
                  <>
                    <span className={styles.metaSep} aria-hidden="true">
                      ·
                    </span>
                    <span>{currentUser.class_id}</span>
                  </>
                )}
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowProfileModal(true)}
              className={styles.editProfileBtn}
              title="Cập nhật số điện thoại và giới tính"
            >
              <PencilIcon size={13} color="currentColor" />
              <span>Hồ sơ</span>
            </button>
          </header>

          <div className={styles.portalGrid}>
            {/* ── LEFT COLUMN: Electronic PTIT Student ID Card + Primary Check-In CTA ── */}
            <aside className={styles.leftColumn}>
              <div className={styles.studentIdCard}>
                <div className={styles.idCardBrandBar} aria-hidden="true" />

                <div className={styles.idCardTop}>
                  <div className={styles.idCardCrestRow}>
                    <span className={styles.idCardCrestDot} aria-hidden="true" />
                    <span className={styles.idCardIssuer}>THẺ SINH VIÊN · PTIT TP.HCM</span>
                  </div>
                  {myCohort && <span className={styles.cohortTag}>Khóa {myCohort}</span>}
                </div>

                <QRCodeDisplay
                  value={currentUser.mssv}
                  studentName={currentUser.full_name}
                  studentClass={currentUser.class_id}
                  studentId={currentUser.mssv}
                  hideHeaderOnMobile
                  className={styles.embeddedQrCard}
                />

                <div className={styles.idCardFooter}>
                  {myLcd ? (
                    <span className={styles.idCardUnit}>{myLcd.shortName}</span>
                  ) : (
                    <span className={styles.idCardUnit}>Đoàn viên Học viện</span>
                  )}
                  <span className={styles.metaSep} aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowProfileModal(true)}
                    className={`${styles.idCardPhoneBtn} ${
                      !userPhone ? styles.idCardPhoneMissing : ''
                    }`}
                  >
                    {userPhone ? `SĐT ${userPhone}` : 'Thêm số điện thoại'}
                  </button>
                </div>
              </div>

              {/* Primary Check-In Action positioned directly below the Student ID Card */}
              <div className={styles.primaryScanBlock}>
                <button
                  type="button"
                  onClick={() => setShowScanner(true)}
                  className={styles.scanPrimaryBtn}
                >
                  <ScanCameraIcon size={17} color="#ffffff" />
                  <span>Quét điểm danh</span>
                </button>
              </div>

              {/* Compact 3-Metric Tabular Summary Strip */}
              <div className={styles.statsStrip}>
                <Link href="/?view=student&tab=history" className={styles.statCell}>
                  <span className={styles.statValue}>{officialHistoryCount}</span>
                  <span className={styles.statLabel}>Minh chứng ĐRL</span>
                </Link>

                <div className={`${styles.statCell} ${styles.statCellMid}`}>
                  <span className={styles.statValue}>{volunteerOrOrganizerCount}</span>
                  <span className={styles.statLabel}>CTV / BTC</span>
                </div>

                <Link href="/?view=student&tab=registered" className={styles.statCell}>
                  <span className={styles.statValue}>{pendingRegistrations.length}</span>
                  <span className={styles.statLabel}>Đã đăng ký</span>
                </Link>
              </div>
            </aside>

            {/* ── RIGHT MAIN COLUMN: Schedule + Real Upcoming Activities + Recent Proofs ── */}
            <div className={styles.rightColumn}>
              {/* Missing Phone Notice */}
              {isPhoneMissing && (
                <div className={styles.phoneAlert}>
                  <div className={styles.phoneAlertText}>
                    <AlertTriangleIcon size={16} color="var(--status-amber-text)" />
                    <span>
                      Cập nhật số điện thoại / Zalo để đăng ký sự kiện và nhận liên hệ từ Ban tổ chức.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowProfileModal(true)}
                    className={styles.phoneAlertBtn}
                  >
                    Cập nhật
                  </button>
                </div>
              )}

              {/* Activity Schedule (Auto-collapses when empty week) */}
              <StudentWeeklyTimetable
                registrations={registeredEvents}
                checkedInEventIds={checkedInEventIdSet}
                dutyShifts={initialDutyShifts}
                borrowRequests={initialBorrowRequests}
                shiftHours={dutyShiftConfig}
                todayVN={resolvedTodayVN}
                onOpenScanner={() => setShowScanner(true)}
              />

              {/* Real Upcoming Activities (replaces generic promo banner) */}
              <section className={styles.listPanel} aria-label="Hoạt động sắp tới">
                <div className={styles.panelHeader}>
                  <h2 className={styles.panelTitle}>Hoạt động sắp tới</h2>
                  <Link href="/events" className={styles.panelAllLink}>
                    Xem tất cả
                  </Link>
                </div>

                {upcomingActivities.length === 0 ? (
                  <div className={styles.flatEmptyRow}>
                    <span>Hiện chưa có hoạt động mới sắp diễn ra.</span>
                    <Link href="/events" className={styles.inlineLink}>
                      Xem danh sách sự kiện
                    </Link>
                  </div>
                ) : (
                  <ul className={styles.flatList}>
                    {upcomingActivities.map((act) => {
                      const badge = formatDayMonthBadge(act.event_date);
                      const timeStr = act.start_time
                        ? `${act.start_time}${act.end_time ? ` – ${act.end_time}` : ''}`
                        : 'Theo lịch thông báo';

                      return (
                        <li key={act.key} className={styles.flatRow}>
                          <Link href={act.href} className={styles.upcomingRowLink}>
                            <div className={styles.dateBox} aria-hidden="true">
                              <span className={styles.dateBoxDay}>{badge.day}</span>
                              <span className={styles.dateBoxMonth}>{badge.month}</span>
                            </div>

                            <div className={styles.rowMain}>
                              <span className={styles.rowTitle}>{act.event_name}</span>
                              <span className={styles.rowSub}>
                                <span>{timeStr}</span>
                                {act.semester && (
                                  <>
                                    <span className={styles.metaSep}>·</span>
                                    <span>{act.semester}</span>
                                  </>
                                )}
                              </span>
                            </div>

                            <span
                              className={`${styles.rowActionTag} ${
                                act.isRegistered
                                  ? styles.rowActionRegistered
                                  : styles.rowActionOpen
                              }`}
                            >
                              <span
                                className={`${styles.statusDot} ${
                                  act.isRegistered ? styles.dotBlue : styles.dotGreen
                                }`}
                              />
                              <span>{act.actionLabel}</span>
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>

              {/* Recent Attendance Proofs */}
              <section className={styles.listPanel} aria-label="Minh chứng gần đây">
                <div className={styles.panelHeader}>
                  <h2 className={styles.panelTitle}>Minh chứng gần đây</h2>
                  <Link href="/?view=student&tab=history" className={styles.panelAllLink}>
                    Xem tất cả{history.length > 0 ? ` (${history.length})` : ''}
                  </Link>
                </div>

                {history.length === 0 ? (
                  <div className={styles.flatEmptyRow}>
                    <span>Bạn chưa có lượt điểm danh minh chứng nào.</span>
                  </div>
                ) : (
                  <ul className={styles.flatList}>
                    {history.slice(0, 4).map((item, idx) => {
                      const isPendingReport = item.attendance_finalized === false;
                      const dateLabel = item.event_date
                        ? new Date(item.event_date).toLocaleDateString('vi-VN')
                        : new Date(item.checkin_time).toLocaleDateString('vi-VN');

                      return (
                        <li
                          key={item.event_id ? `${item.event_id}-${idx}` : idx}
                          className={styles.flatRow}
                        >
                          <div className={styles.proofRowInner}>
                            <div className={styles.rowMain}>
                              <span className={styles.rowTitle}>{item.event_name}</span>
                              <span className={styles.rowSub}>
                                <span>{dateLabel}</span>
                                {item.semester && (
                                  <>
                                    <span className={styles.metaSep}>·</span>
                                    <span>{item.semester}</span>
                                  </>
                                )}
                              </span>
                            </div>

                            <div className={styles.proofRowRight}>
                              <span
                                className={styles.statusInline}
                                title={
                                  isPendingReport
                                    ? 'Điểm danh tạm tính — chờ đơn vị nộp và Đoàn Trường duyệt báo cáo tổng kết'
                                    : 'Minh chứng chính thức'
                                }
                              >
                                <span
                                  className={`${styles.statusDot} ${
                                    isPendingReport ? styles.dotAmber : styles.dotGreen
                                  }`}
                                />
                                <span>{isPendingReport ? 'Chờ BCTK' : 'Chính thức'}</span>
                              </span>
                              <RoleBadge role={item.participate_role} size="sm" />
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </div>
      )}

      {/* ═══ SECTION 2 / 3 / 4: DEDICATED FULL-WIDTH PAGES (history | registered | delegate) ═══ */}
      {activeSection !== 'overview' && (
        <section className={styles.historySection}>
          <div className={styles.historyHeader}>
            <h2 className={styles.historyTitle}>
              {activeSection === 'history' ? (
                <>
                  <CheckCircleIcon size={18} color="var(--status-green-text)" />
                  <span>
                    Minh chứng điểm rèn luyện ({officialHistoryCount} chính thức
                    {pendingFinalReportCount > 0 ? ` · ${pendingFinalReportCount} chờ BCTK` : ''})
                  </span>
                </>
              ) : activeSection === 'registered' ? (
                <>
                  <CalendarIcon size={18} color="var(--text-secondary)" />
                  <span>Sự kiện đã đăng ký ({pendingRegistrations.length})</span>
                </>
              ) : (
                <>
                  <ShieldCheckIcon size={18} color="var(--text-secondary)" />
                  <span>Tra cứu minh chứng Chi đoàn {delegateInfo?.class_id || ''}</span>
                </>
              )}
            </h2>

            <div className={styles.subpageActions}>
              <Link href="/?view=student" className={styles.btnNeutralSm}>
                Về tổng quan
              </Link>
              <Link href="/events" className={styles.btnPrimarySm}>
                Sự kiện
              </Link>
            </div>
          </div>

          {/* DEDICATED VIEW: ATTENDANCE HISTORY WITH SEARCH & FILTERS */}
          {activeSection === 'history' && (
            <div>
              {history.length > 0 && (
                <>
                  <div className={styles.filterToolbar}>
                    <div className={styles.searchInputWrap}>
                      <span className={styles.searchIcon}>
                        <SearchIcon size={15} />
                      </span>
                      <input
                        type="text"
                        value={historySearch}
                        onChange={(e) => setHistorySearch(e.target.value)}
                        placeholder="Tìm tên sự kiện minh chứng..."
                        className={styles.searchInput}
                      />
                    </div>
                    {availableSemesters.length > 0 && (
                      <select
                        value={semesterFilter}
                        onChange={(e) => setSemesterFilter(e.target.value)}
                        className={styles.semesterSelect}
                        aria-label="Lọc theo học kỳ"
                      >
                        <option value="ALL">Tất cả học kỳ</option>
                        {availableSemesters.map((sem) => (
                          <option key={sem} value={sem}>
                            {sem}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  <div className={styles.rolePills}>
                    {(
                      [
                        { id: 'all', label: 'Tất cả vai trò' },
                        { id: 'participant', label: 'Người tham gia' },
                        { id: 'volunteer', label: 'Cộng tác viên' },
                        { id: 'organizer', label: 'Ban tổ chức' },
                      ] as const
                    ).map((r) => (
                      <button
                        key={r.id}
                        type="button"
                        onClick={() => setRoleFilter(r.id)}
                        className={`${styles.rolePill} ${
                          roleFilter === r.id ? styles.rolePillActive : ''
                        }`}
                      >
                        {r.label}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {filteredHistory.length === 0 ? (
                <div className={styles.emptyHistory}>
                  {history.length === 0
                    ? 'Bạn chưa có lượt điểm danh minh chứng nào.'
                    : 'Không tìm thấy sự kiện minh chứng nào phù hợp bộ lọc.'}
                </div>
              ) : (
                <ul className={styles.historyList}>
                  {filteredHistory.map((item, idx) => {
                    const sessionCount = item.session_count || 1;
                    const totalSessions = item.total_sessions || 1;
                    const isFullAttendance = sessionCount >= totalSessions;
                    const showSessionNames =
                      totalSessions > 1 ||
                      Boolean(item.session_names && item.session_names !== 'Buổi chính');

                    return (
                      <li
                        key={item.event_id ? `${item.event_id}-${idx}` : idx}
                        className={styles.historyItem}
                      >
                        <div className={styles.historyMeta}>
                          <span className={styles.eventName}>{item.event_name}</span>
                          <span className={styles.semester}>
                            <ClockIcon size={13} />
                            <span>
                              Ngày tổ chức:{' '}
                              {item.event_date
                                ? new Date(item.event_date).toLocaleDateString('vi-VN')
                                : new Date(item.checkin_time).toLocaleDateString('vi-VN')}
                            </span>
                            {item.semester && (
                              <span className={styles.semesterTag}>{item.semester}</span>
                            )}
                          </span>
                          {showSessionNames && (
                            <span className={styles.sessionNote}>
                              <CalendarIcon size={13} color="var(--text-secondary)" />
                              <span>
                                Buổi đã tham gia: <strong>{item.session_names}</strong>
                              </span>
                            </span>
                          )}
                        </div>
                        <div className={styles.historyDetails}>
                          <div className={styles.historyBadgesGroup}>
                            {item.attendance_finalized === false ? (
                              <span
                                className={styles.statusInline}
                                title="Điểm danh tạm tính — chỉ tính chính thức vào ĐRL sau khi đơn vị nộp và ĐTN duyệt báo cáo tổng kết"
                              >
                                <span className={`${styles.statusDot} ${styles.dotAmber}`} />
                                <span>Tạm tính (chờ BCTK)</span>
                              </span>
                            ) : (
                              <span className={styles.statusInline}>
                                <span className={`${styles.statusDot} ${styles.dotGreen}`} />
                                <span>Chính thức</span>
                              </span>
                            )}
                            <RoleBadge role={item.participate_role} size="sm" />
                            <span
                              title={`Đã điểm danh ${sessionCount} trên tổng số ${totalSessions} buổi`}
                              className={`${styles.sessionRatioTag} ${
                                isFullAttendance
                                  ? styles.sessionRatioFull
                                  : styles.sessionRatioPartial
                              }`}
                            >
                              {sessionCount}/{totalSessions} buổi
                            </span>
                          </div>
                          <span className={styles.time}>
                            {new Date(item.checkin_time).toLocaleTimeString('vi-VN', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {/* DEDICATED VIEW: REGISTERED UPCOMING EVENTS */}
          {activeSection === 'registered' && (
            <div>
              {loadingRegistrations ? (
                <p className={styles.loadingNote}>Đang tải sự kiện đã đăng ký...</p>
              ) : pendingRegistrations.length === 0 ? (
                <div className={styles.emptyHistory}>
                  <p className={styles.emptyLead}>
                    Bạn chưa có sự kiện nào đang chờ điểm danh.
                  </p>
                  <Link href="/events" className={styles.btnPrimarySm}>
                    Xem sự kiện đang mở
                  </Link>
                </div>
              ) : (
                <div className={styles.registeredGrid}>
                  {pendingRegistrations.map((ev) => (
                    <div key={ev.id || ev.event_id} className={styles.registeredCard}>
                      <div>
                        <div className={styles.registeredCardTop}>
                          {ev.semester && ev.semester !== 'Chưa xếp kỳ' ? (
                            <span className={styles.semesterTag}>{ev.semester}</span>
                          ) : (
                            <span />
                          )}
                          {ev.role_type === 'volunteer' && ev.review_status === 'pending' ? (
                            <span className={styles.statusInline}>
                              <span className={`${styles.statusDot} ${styles.dotAmber}`} />
                              <span>Chờ duyệt CTV</span>
                            </span>
                          ) : ev.role_type === 'volunteer' && ev.review_status === 'rejected' ? (
                            <span className={styles.statusInline}>
                              <span className={`${styles.statusDot} ${styles.dotRed}`} />
                              <span>Chưa trúng tuyển CTV</span>
                            </span>
                          ) : (
                            <span className={styles.statusInline}>
                              <span className={`${styles.statusDot} ${styles.dotBlue}`} />
                              <span>Chờ điểm danh</span>
                            </span>
                          )}
                        </div>

                        <h3 className={styles.registeredEventTitle}>{ev.event_name}</h3>

                        <div className={styles.registeredMetaList}>
                          <div className={styles.registeredMetaRow}>
                            <ClockIcon size={13} color="var(--text-muted)" />
                            <span>
                              {ev.event_date
                                ? new Date(ev.event_date).toLocaleDateString('vi-VN')
                                : 'Chưa xếp ngày'}{' '}
                              {ev.start_time
                                ? `(${String(ev.start_time).slice(0, 5)}${
                                    ev.end_time ? ` – ${String(ev.end_time).slice(0, 5)}` : ''
                                  })`
                                : ''}
                            </span>
                          </div>
                          {ev.location && (
                            <div className={styles.registeredMetaRow}>
                              <MapPinIcon size={13} color="var(--text-muted)" />
                              <span>{ev.location}</span>
                            </div>
                          )}
                          <div className={styles.registeredMetaRow}>
                            <span>Vai trò:</span>
                            <strong className={styles.registeredRoleText}>
                              {ev.role_type === 'volunteer'
                                ? `Cộng tác viên${
                                    ev.department_name ? ` (${ev.department_name})` : ''
                                  }`
                                : 'Người tham gia'}
                            </strong>
                          </div>

                          {ev.session_ratio && (
                            <div className={styles.registeredMetaRow}>
                              <span>Điểm danh ca:</span>
                              <strong className={styles.registeredRoleText}>
                                {ev.session_ratio}{' '}
                                {ev.session_names?.length
                                  ? `(${ev.session_names.join(', ')})`
                                  : ''}
                              </strong>
                            </div>
                          )}
                        </div>
                      </div>

                      <Link
                        href={
                          ev.role_type === 'volunteer'
                            ? `/events/${ev.event_id}/recruitment`
                            : `/events/${ev.event_id}/register`
                        }
                        className={styles.registeredDetailBtn}
                      >
                        Xem chi tiết đăng ký
                      </Link>
                    </div>
                  ))}
                </div>
              )}

              {pastMissedRegistrations.length > 0 && (
                <div className={styles.pastMissedSection}>
                  <h3 className={styles.pastMissedHeading}>
                    Sự kiện đã kết thúc — chưa ghi nhận điểm danh ({pastMissedRegistrations.length})
                  </h3>
                  <div className={styles.registeredGrid}>
                    {pastMissedRegistrations.map((ev) => (
                      <div key={ev.id || ev.event_id} className={styles.pastMissedCard}>
                        <div className={styles.registeredCardTop}>
                          <span className={styles.semesterTag}>
                            {ev.role_type === 'volunteer'
                              ? `Cộng tác viên${
                                  ev.department_name ? ` (${ev.department_name})` : ''
                                }`
                              : 'Người tham gia'}
                          </span>
                          <span className={styles.statusInline}>
                            <span className={`${styles.statusDot} ${styles.dotAmber}`} />
                            <span>Chưa check-in</span>
                          </span>
                        </div>
                        <div className={styles.pastMissedTitle}>{ev.event_name}</div>
                        <div className={styles.registeredMetaRow}>
                          <ClockIcon size={13} color="var(--text-muted)" />
                          <span>
                            {ev.event_date
                              ? new Date(ev.event_date).toLocaleDateString('vi-VN')
                              : 'Chưa xếp ngày'}{' '}
                            {ev.start_time
                              ? `(${String(ev.start_time).slice(0, 5)}${
                                  ev.end_time ? ` – ${String(ev.end_time).slice(0, 5)}` : ''
                                })`
                              : ''}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* DEDICATED VIEW: CLASS DELEGATE LOOKUP */}
          {activeSection === 'delegate' && delegateInfo?.isDelegate && (
            <div>
              <div className={styles.delegateInfoBar}>
                <div>
                  <div className={styles.delegateEyebrow}>
                    <ShieldCheckIcon size={13} color="currentColor" />
                    <span>Ban Chấp hành Chi đoàn</span>
                  </div>
                  <h3 className={styles.delegateHeading}>
                    Tra cứu hoạt động &amp; chấm ĐRL Chi đoàn {delegateInfo.class_id}
                  </h3>
                  <p className={styles.delegateDesc}>
                    Danh sách đoàn viên, số sự kiện đã tham gia và chi tiết minh chứng của lớp{' '}
                    {delegateInfo.class_id}.
                  </p>
                </div>
                <div className={styles.delegateDaysBox}>
                  <span className={styles.delegateDaysLabel}>Hiệu lực</span>
                  <span className={styles.delegateDaysVal}>{delegateInfo.daysLeft} ngày</span>
                </div>
              </div>

              <div className={styles.historyHeader}>
                <h3 className={styles.historyTitle}>
                  <UsersIcon size={17} color="var(--text-secondary)" />
                  <span>
                    Danh sách đoàn viên lớp {delegateInfo.class_id} ({classStudents.length})
                  </span>
                </h3>
                <ExcelExportButton
                  data={classStudents.map((s, idx) => ({
                    stt: idx + 1,
                    mssv: s.mssv,
                    full_name: s.full_name,
                    class_id: s.class_id,
                    email: s.email,
                    so_su_kien_tham_gia: s.total_attended,
                    danh_sach_su_kien: s.attended_events_summary || '',
                  }))}
                  filename={`danh-sach-drl-chidoan-${delegateInfo.class_id}.xlsx`}
                  label={`Xuất Excel ĐRL ${delegateInfo.class_id}`}
                  reportTitle={`BẢNG TỔNG HỢP HOẠT ĐỘNG ĐOÀN — CHI ĐOÀN ${delegateInfo.class_id}`}
                  reportSubtitle="Tổng hợp minh chứng Điểm Rèn Luyện theo Chi đoàn"
                  sheetName={`DRL_${delegateInfo.class_id}`}
                />
              </div>

              <DataTable
                columns={[
                  {
                    key: 'stt',
                    label: 'STT',
                    render: (_, __) => null,
                  },
                  {
                    key: 'mssv',
                    label: 'MSSV',
                    render: (val) => <strong className={styles.monoCode}>{val}</strong>,
                  },
                  {
                    key: 'full_name',
                    label: 'Họ và tên',
                    render: (val) => <span className={styles.studentCellName}>{val}</span>,
                  },
                  {
                    key: 'total_attended',
                    label: 'Đã tham gia',
                    render: (val) => (
                      <span
                        className={`${styles.attendedCountTag} ${
                          val > 0 ? styles.attendedCountPositive : ''
                        }`}
                      >
                        {val} sự kiện
                      </span>
                    ),
                  },
                  {
                    key: 'actions',
                    label: 'Minh chứng ĐRL',
                    render: (_, row) => (
                      <button
                        type="button"
                        onClick={() => openClassmateHistory(row)}
                        className={styles.tableActionBtn}
                      >
                        Xem minh chứng
                      </button>
                    ),
                  },
                ]}
                data={classStudents}
                searchable={true}
                searchPlaceholder={`Tìm MSSV, họ tên trong lớp ${delegateInfo.class_id}...`}
                emptyMessage={
                  loadingClass
                    ? 'Đang tải danh sách lớp...'
                    : `Không tìm thấy sinh viên nào trong lớp ${delegateInfo.class_id}.`
                }
                pageSize={50}
                onSearchChange={(q) => fetchClassStudents(q)}
              />
            </div>
          )}

          {activeSection === 'delegate' && !delegateInfo?.isDelegate && (
            <div className={styles.emptyHistory}>
              Tài khoản của bạn hiện chưa được cấp quyền Ban Chấp hành Chi đoàn (Bí thư / Phó Bí
              thư / BCS lớp).
            </div>
          )}
        </section>
      )}

      {/* Modal Cập nhật hồ sơ */}
      {showProfileModal && (
        <div className={styles.modalBackdrop} onClick={() => setShowProfileModal(false)}>
          <div
            className={styles.modalDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-modal-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <h3 id="profile-modal-title" className={styles.modalTitle}>
                Cập nhật thông tin cá nhân
              </h3>
              <button
                type="button"
                onClick={() => setShowProfileModal(false)}
                className={styles.modalCloseBtn}
                aria-label="Đóng"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setSavingProfile(true);
                try {
                  const res = await fetch('/api/me', {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ gender: userGender, phone: userPhone }),
                  });
                  const data = await res.json();
                  if (data.success) {
                    invalidateClientMeCache();
                    setCurrentUser((prev) => ({
                      ...prev,
                      gender: userGender,
                      phone: userPhone,
                    }));
                    toast.success('Đã lưu thông tin hồ sơ.');
                    setShowProfileModal(false);
                  } else {
                    toast.error(data.error || 'Lỗi cập nhật hồ sơ');
                  }
                } catch {
                  toast.error('Lỗi kết nối máy chủ');
                } finally {
                  setSavingProfile(false);
                }
              }}
              className={styles.modalForm}
            >
              <div className={styles.fieldGroup}>
                <label className={styles.fieldLabel} htmlFor="student-gender">
                  Giới tính
                </label>
                <select
                  id="student-gender"
                  value={userGender}
                  onChange={(e) => setUserGender(e.target.value)}
                  className={styles.fieldInput}
                >
                  <option value="Nam">Nam</option>
                  <option value="Nữ">Nữ</option>
                </select>
              </div>

              <div className={styles.fieldGroup}>
                <label className={styles.fieldLabel} htmlFor="student-phone">
                  Số điện thoại / Zalo
                </label>
                <input
                  id="student-phone"
                  type="tel"
                  value={userPhone}
                  onChange={(e) => setUserPhone(e.target.value)}
                  placeholder="Ví dụ: 0912345678"
                  className={styles.fieldInput}
                />
              </div>

              <div className={styles.modalFooter}>
                <button
                  type="button"
                  onClick={() => setShowProfileModal(false)}
                  className={styles.btnNeutralSm}
                >
                  Hủy
                </button>
                <button type="submit" disabled={savingProfile} className={styles.btnPrimarySm}>
                  {savingProfile ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal Minh chứng đoàn viên cùng lớp */}
      {selectedClassmate && (
        <div className={styles.modalBackdrop} onClick={() => setSelectedClassmate(null)}>
          <div
            className={styles.modalDialogWide}
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <div>
                <div className={styles.unitEyebrow}>Minh chứng chấm điểm rèn luyện</div>
                <h3 className={styles.modalTitle}>
                  {selectedClassmate.full_name} ({selectedClassmate.mssv})
                </h3>
                <div className={styles.classmateSub}>
                  Lớp {selectedClassmate.class_id} · {selectedClassmate.email}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedClassmate(null)}
                className={styles.modalCloseBtn}
                aria-label="Đóng"
              >
                <CloseIcon size={16} />
              </button>
            </div>

            <div className={styles.classmateBody}>
              {loadingClassmateHistory ? (
                <div className={styles.loadingNote}>Đang tải dữ liệu minh chứng...</div>
              ) : classmateHistoryError ? (
                <div className={styles.errorBox}>
                  <AlertTriangleIcon size={20} />
                  <div>
                    <strong>{classmateHistoryError}</strong>
                    <p>Vui lòng liên hệ Đoàn Trường nếu cần cấp lại quyền Ban cán sự lớp.</p>
                  </div>
                </div>
              ) : classmateHistory ? (
                <>
                  <div className={styles.classmateSummaryBox}>
                    <span className={styles.classmateSummaryLabel}>
                      Tổng số lượt điểm danh hợp lệ
                    </span>
                    <strong className={styles.classmateSummaryVal}>
                      {classmateHistory.total_attended} sự kiện
                    </strong>
                  </div>

                  {classmateHistory.history && classmateHistory.history.length > 0 ? (
                    <div className={styles.tableWrap}>
                      <table className={styles.simpleTable}>
                        <thead>
                          <tr>
                            <th>Tên sự kiện</th>
                            <th>Số buổi</th>
                            <th>Thời gian điểm danh</th>
                            <th>Vai trò</th>
                          </tr>
                        </thead>
                        <tbody>
                          {classmateHistory.history.map((h: any) => {
                            const sCount = h.session_count || 1;
                            const sTotal = h.total_sessions || 1;
                            const isFull = sCount >= sTotal;
                            return (
                              <tr key={h.id}>
                                <td>
                                  <div className={styles.studentCellName}>{h.event_name}</div>
                                  {(sTotal > 1 ||
                                    (h.session_names && h.session_names !== 'Buổi chính')) && (
                                    <div className={styles.classmateSub}>
                                      Buổi: {h.session_names}
                                    </div>
                                  )}
                                </td>
                                <td>
                                  <span
                                    className={`${styles.sessionRatioTag} ${
                                      isFull
                                        ? styles.sessionRatioFull
                                        : styles.sessionRatioPartial
                                    }`}
                                  >
                                    {sCount}/{sTotal} buổi
                                  </span>
                                </td>
                                <td className={styles.mutedCell}>
                                  {new Date(h.checkin_time).toLocaleString('vi-VN')}
                                </td>
                                <td>
                                  <RoleBadge role={h.participate_role} size="sm" />
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className={styles.emptyHistory}>
                      Sinh viên này chưa có lượt điểm danh sự kiện nào.
                    </div>
                  )}
                </>
              ) : null}
            </div>

            <div className={styles.modalFooterBar}>
              <button
                type="button"
                onClick={() => setSelectedClassmate(null)}
                className={styles.btnNeutralSm}
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal Scanner */}
      {showScanner && (
        <StudentSelfScannerModal
          isOpen={showScanner}
          onClose={() => setShowScanner(false)}
          onSuccess={fetchHistory}
        />
      )}
    </>
  );
}
