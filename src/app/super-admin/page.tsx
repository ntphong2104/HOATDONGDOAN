'use client';

import React, { useCallback, useEffect, useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import Header from '@/components/Header';
import { fetchMeCached } from '@/lib/client/me-cache';
import DualLogos from '@/components/DualLogos';
import StatCard from '@/components/StatCard';
import FileUploadZone from '@/components/FileUploadZone';
import ExcelExportButton from '@/components/ExcelExportButton';
import MaintenanceToggle from '@/components/MaintenanceToggle';
import DataTable from '@/components/DataTable';
import RankingBoard from '@/components/RankingBoard';
import SemesterManagerSection from '@/components/SemesterManagerSection';
import GraduatedCohortsManager from '@/components/GraduatedCohortsManager';
import PushBroadcastManager from '@/components/PushBroadcastManager';
import AdminOverviewDashboard from '@/components/AdminOverviewDashboard';
import FinalReportsTab from '@/components/FinalReportsTab';
import PaginationBar from '@/components/PaginationBar';
import {
  UsersIcon,
  CalendarIcon,
  BadgeMedalIcon,
  CheckIcon,
  CheckCircleIcon,
  ClockIcon,
  SettingsIcon,
  ShieldCheckIcon,
  BuildingIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlusIcon,
  CloseIcon,
  MenuIcon,
  SidebarIcon,
  TrashIcon,
  QrCodeIcon,
  KeyIcon,
  SpinnerIcon,
  RotateCcwIcon,
  UnlockIcon,
  SearchIcon,
  AlertTriangleIcon,
  PencilIcon,
  MapPinIcon,
} from '@/components/icons';
import { OFFICIAL_UNITS, ACADEMIC_FACULTIES, type OfficialUnit } from '@/lib/constants/units';
import { getStageLabel } from '@/lib/utils/proposal-logic';
import { isSafeExternalUrl } from '@/lib/security/redirect';
import { isSameUnit } from '@/lib/utils/rating-logic';
import {
  getEffectiveEventStatus,
  isEventPastDeadline,
  getEventLifecycleState,
  getEarliestCheckinTime,
  getEffectiveEndDate,
  resolveEventDisplayLocation,
} from '@/lib/utils/event-logic';
import { parsePenaltyNotes, type ParsedPenaltyItem, hasActiveManualBan } from '@/lib/utils/blacklist-logic';
import type { Event, User, EventProposal, Room, UserPenalty, UserTier } from '@/lib/types';
import styles from './page.module.css';

type SuperAdminTab = 'overview' | 'events' | 'proposals' | 'reports' | 'officers' | 'rooms' | 'units' | 'students' | 'delegates' | 'blacklist' | 'ranking' | 'settings';

const VALID_SUPER_ADMIN_TABS = new Set<SuperAdminTab>([
  'overview',
  'events',
  'proposals',
  'reports',
  'officers',
  'rooms',
  'units',
  'students',
  'delegates',
  'blacklist',
  'ranking',
  'settings',
]);

function parseValidSuperAdminTab(raw: string | null): SuperAdminTab | null {
  if (!raw) return null;
  return VALID_SUPER_ADMIN_TABS.has(raw as SuperAdminTab) ? (raw as SuperAdminTab) : null;
}

const createToastId = () => Math.random().toString(36).substring(2, 9);
const createPasteRowId = (i: number) => `paste_${Date.now()}_${i}_${Math.random().toString(36).substring(2, 6)}`;

function SuperAdminContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const tabParam = parseValidSuperAdminTab(searchParams.get('tab'));

  const [activeTab, setActiveTab] = useState<SuperAdminTab>(tabParam || 'overview');
  const [selectedUnitFilter, setSelectedUnitFilter] = useState<string | null>(null);

  const [stats, setStats] = useState({ events: 0, checkins: 0, students: 0 });
  const [events, setEvents] = useState<Event[]>([]);
  const [proposals, setProposals] = useState<EventProposal[]>([]);
  const [officers, setOfficers] = useState<any[]>([]);
  const [unitsList, setUnitsList] = useState<OfficialUnit[]>(OFFICIAL_UNITS);
  const [unitFilterTab, setUnitFilterTab] = useState<'all' | 'lcd' | 'clb'>('all');
  const [rooms, setRooms] = useState<Room[]>([]);
  const [students, setStudents] = useState<User[]>([]);
  const [penalties, setPenalties] = useState<UserPenalty[]>([]);
  const [delegates, setDelegates] = useState<any[]>([]);
  const [finalReportsBadgeCount, setFinalReportsBadgeCount] = useState<number | undefined>(undefined);
  const handleFinalReportsBadgeChange = useCallback((count: number) => {
    setFinalReportsBadgeCount((prev) => {
      if (prev === count) return prev;
      if (typeof window !== 'undefined') {
        queueMicrotask(() => window.dispatchEvent(new Event('hdd:pending-counts-changed')));
      }
      return count;
    });
  }, []);

  // Loading states for smooth initial render without flashing defaults
  const [statsLoading, setStatsLoading] = useState(true);
  const [eventsLoading, setEventsLoading] = useState(true);
  const [proposalsLoading, setProposalsLoading] = useState(true);
  const [officersLoading, setOfficersLoading] = useState(true);
  const [unitsLoading, setUnitsLoading] = useState(false);
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [studentsLoading, setStudentsLoading] = useState(true);
  const [penaltiesLoading, setPenaltiesLoading] = useState(true);
  const [delegatesLoading, setDelegatesLoading] = useState(true);
  const [reconcilingAll, setReconcilingAll] = useState(false);
  const [eventStatusFilter, setEventStatusFilter] = useState<'all' | 'pending' | 'active' | 'closed'>('all');
  const [eventSearchQuery, setEventSearchQuery] = useState('');
  const [eventsPage, setEventsPage] = useState(1);
  const [eventsPageSize, setEventsPageSize] = useState(20);
  const [proposalStatusFilter, setProposalStatusFilter] = useState<'all' | 'pending' | 'active' | 'closed'>('all');
  const [proposalsPage, setProposalsPage] = useState(1);
  const [proposalsPageSize, setProposalsPageSize] = useState(20);
  const [toasts, setToasts] = useState<Array<{ id: string; type: 'success' | 'error' | 'info'; message: string }>>([]);

  // Blacklist & Penalty Pardon states
  const [pardonModalOpen, setPardonModalOpen] = useState(false);
  const [pardonTarget, setPardonTarget] = useState<{
    student: UserPenalty;
    action: 'single_event' | 'unban_all';
    eventItem?: ParsedPenaltyItem;
  } | null>(null);
  const [pardonReason, setPardonReason] = useState('');
  const [pardonSubmitting, setPardonSubmitting] = useState(false);
  const [pardonEventModalOpen, setPardonEventModalOpen] = useState(false);
  const [pardonEventId, setPardonEventId] = useState('');
  const [pardonEventReason, setPardonEventReason] = useState('');
  const [pardonEventSubmitting, setPardonEventSubmitting] = useState(false);
  const [blacklistFilter, setBlacklistFilter] = useState<'all' | 'blacklisted' | 'warning' | 'pardoned'>('all');
  const [blacklistSearch, setBlacklistSearch] = useState('');
  const [blacklistPage, setBlacklistPage] = useState(1);
  const BLACKLIST_PAGE_SIZE = 25;

  const studentsMap = React.useMemo(() => {
    const map = new Map<string, User>();
    for (const s of students) {
      if (s.mssv) {
        map.set(s.mssv.toUpperCase().trim(), s);
        map.set(s.mssv.toLowerCase().trim(), s);
      }
      if (s.email) {
        map.set(s.email.toLowerCase().trim(), s);
      }
    }
    return map;
  }, [students]);

  const resolvePenaltyStudent = React.useCallback(
    (pen: UserPenalty) => {
      const cleanM = (pen.mssv || '').toUpperCase().trim();
      const cleanE = (pen.email || '').toLowerCase().trim();
      const s = studentsMap.get(cleanM) || (cleanE ? studentsMap.get(cleanE) : undefined);
      const isPlaceholder = (val?: string) =>
        !val || !val.trim() || val.trim().toUpperCase() === cleanM || val.includes('@');

      const full_name = !isPlaceholder(s?.full_name)
        ? s!.full_name!.trim()
        : !isPlaceholder(pen.full_name)
          ? pen.full_name.trim()
          : (s?.full_name || pen.full_name || pen.mssv);

      const class_id =
        s?.class_id && s.class_id.trim() !== 'PTIT-HCM'
          ? s.class_id.trim()
          : pen.class_id && pen.class_id.trim() !== 'PTIT-HCM'
            ? pen.class_id.trim()
            : (s?.class_id || pen.class_id || 'PTIT-HCM');

      const email = s?.email || pen.email;

      return { full_name, class_id, email };
    },
    [studentsMap]
  );

  const isPenBlacklisted = React.useCallback((p: UserPenalty) => {
    return Boolean(p.is_blacklisted || hasActiveManualBan(p.notes));
  }, []);

  const displayedPenalties = React.useMemo(() => {
    return penalties.filter((pen) => {
      const { full_name, class_id } = resolvePenaltyStudent(pen);

      if (blacklistSearch.trim()) {
        const q = blacklistSearch.toLowerCase().trim();
        const matchMssv = (pen.mssv || '').toLowerCase().includes(q);
        const matchName =
          (full_name || '').toLowerCase().includes(q) || (pen.full_name || '').toLowerCase().includes(q);
        const matchClass =
          (class_id || '').toLowerCase().includes(q) || (pen.class_id || '').toLowerCase().includes(q);
        const matchNotes = (pen.notes || '').toLowerCase().includes(q);
        if (!matchMssv && !matchName && !matchClass && !matchNotes) return false;
      }

      if (blacklistFilter === 'blacklisted') return isPenBlacklisted(pen);
      if (blacklistFilter === 'warning') return !isPenBlacklisted(pen) && pen.missed_count > 0;
      if (blacklistFilter === 'pardoned') return !isPenBlacklisted(pen) && pen.missed_count === 0;
      return true;
    });
  }, [penalties, blacklistSearch, blacklistFilter, resolvePenaltyStudent, isPenBlacklisted]);

  const totalBlacklistPages = Math.max(1, Math.ceil(displayedPenalties.length / BLACKLIST_PAGE_SIZE));
  const currentBlacklistPage = Math.min(Math.max(1, blacklistPage), totalBlacklistPages);
  const paginatedPenalties = React.useMemo(() => {
    const start = (currentBlacklistPage - 1) * BLACKLIST_PAGE_SIZE;
    return displayedPenalties.slice(start, start + BLACKLIST_PAGE_SIZE);
  }, [displayedPenalties, currentBlacklistPage]);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    const id = createToastId();
    setToasts((prev) => [...prev, { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4000);
  };

  // Form states for Officer Role Management
  const [officerEmail, setOfficerEmail] = useState('');
  const [officerFullName, setOfficerFullName] = useState('');
  const [officerRoleTier, setOfficerRoleTier] = useState<UserTier>('event_admin');
  const [officerUnitCode, setOfficerUnitCode] = useState('LCD_CNTT');
  const [officerNotes, setOfficerNotes] = useState('');
  const [grantingOfficer, setGrantingOfficer] = useState(false);
  const [officerFilter, setOfficerFilter] = useState<string>('all');

  // Form states for adding custom unit when assigning officer
  const [customUnitCode, setCustomUnitCode] = useState('');
  const [customUnitName, setCustomUnitName] = useState('');
  const [customUnitType, setCustomUnitType] = useState('Liên Chi Đoàn (LCĐ)');
  const [customUnitEmail, setCustomUnitEmail] = useState('');

  // Form states for Units tab management
  const [showAddUnitModal, setShowAddUnitModal] = useState(false);
  const [newUnitCode, setNewUnitCode] = useState('');
  const [newUnitName, setNewUnitName] = useState('');
  const [newUnitType, setNewUnitType] = useState('Liên Chi Đoàn (LCĐ)');
  const [newUnitEmail, setNewUnitEmail] = useState('');
  const [creatingUnit, setCreatingUnit] = useState(false);

  // Form states for Room creation
  const [newRoomName, setNewRoomName] = useState('');
  const [newRoomCapacity, setNewRoomCapacity] = useState(100);
  const [newRoomLocation, setNewRoomLocation] = useState('');
  const [creatingRoom, setCreatingRoom] = useState(false);

  // Form states for Blacklist Manual Ban
  const [banMssv, setBanMssv] = useState('');
  const [banReason, setBanReason] = useState('');
  const [banning, setBanning] = useState(false);

  // Form states for Class Delegates Grant
  const [grantMssv, setGrantMssv] = useState('');
  const [grantNotes, setGrantNotes] = useState('');
  const [granting, setGranting] = useState(false);

  // Modal for assigning event admin / checker
  const [assignModalEvent, setAssignModalEvent] = useState<Event | null>(null);
  const [selectedUnitCode, setSelectedUnitCode] = useState<string>('LCD_CNTT');
  const [customEmail, setCustomEmail] = useState<string>('lcdcntt@student.ptithcm.edu.vn');
  const [selectedRoleType, setSelectedRoleType] = useState<'event_admin' | 'checker'>('event_admin');
  const [submittingRole, setSubmittingRole] = useState(false);

  // Modal for quick-editing event location & end date/time
  const [editEventModal, setEditEventModal] = useState<{
    event_id: string;
    event_name: string;
    event_date: string;
    end_date: string;
    start_time: string;
    end_time: string;
    location: string;
    sessionsCount: number;
  } | null>(null);
  const [editEventSaving, setEditEventSaving] = useState(false);

  // Student activity history lookup modal
  const [selectedStudentMssv, setSelectedStudentMssv] = useState<string | null>(null);
  const [studentHistoryData, setStudentHistoryData] = useState<any | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);

  // Manual student entry states
  const [studentInputMode, setStudentInputMode] = useState<'table' | 'single'>('table');
  const [manualSingleStudent, setManualSingleStudent] = useState({
    mssv: '',
    full_name: '',
    class_id: '',
    email: '',
    gender: '',
    phone: '',
  });
  const [manualTableRows, setManualTableRows] = useState<Array<{
    id: string;
    mssv: string;
    full_name: string;
    class_id: string;
    email: string;
    gender: string;
    phone: string;
  }>>([
    { id: '1', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
    { id: '2', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
    { id: '3', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
  ]);
  const [submittingManualStudent, setSubmittingManualStudent] = useState(false);
  const [deletingStudentMssv, setDeletingStudentMssv] = useState<string | null>(null);
  const [editStudent, setEditStudent] = useState<{
    mssv: string;
    full_name: string;
    class_id: string;
    phone: string;
    gender: string;
  } | null>(null);
  const [editStudentSaving, setEditStudentSaving] = useState(false);
  const [detailStudent, setDetailStudent] = useState<{
    mssv: string;
    full_name: string;
    class_id: string;
    email: string;
    phone?: string;
    gender?: string;
  } | null>(null);
  const [detailStudentExtra, setDetailStudentExtra] = useState<any>(null);
  const [detailStudentLoading, setDetailStudentLoading] = useState(false);
  const [showQuickPaste, setShowQuickPaste] = useState(false);
  const [quickPasteText, setQuickPasteText] = useState('');

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      if (tabParam) {
        setActiveTab(tabParam);
        try {
          localStorage.setItem('superadmin_active_tab', tabParam);
        } catch {}
      } else if (typeof window !== 'undefined') {
        try {
          const savedTab = parseValidSuperAdminTab(localStorage.getItem('superadmin_active_tab'));
          if (savedTab) {
            setActiveTab(savedTab);
            const url = new URL(window.location.href);
            url.searchParams.set('tab', savedTab);
            window.history.replaceState(null, '', url.toString());
          }
        } catch {}
      }
    });
    return () => {
      cancelled = true;
    };
  }, [tabParam]);

  useEffect(() => {
    const verifySuperAdmin = async () => {
      try {
        const { ok, json: data } = await fetchMeCached();
        if (!ok || !data?.success) {
          window.location.replace('/login');
          return;
        }
        if (data.data?.tier !== 'super_admin' && !data.data?.isSuperAdmin) {
          if (data.data?.isEventAdmin) {
            window.location.replace('/admin');
          } else {
            window.location.replace('/');
          }
          return;
        }
      } catch {
        window.location.replace('/login');
      }
    };

    verifySuperAdmin();

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        verifySuperAdmin();
      }
    };

    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, []);

  const fetchStats = async () => {
    try {
      const statsRes = await fetch('/api/admin/stats');
      const statsData = await statsRes.json();
      if (statsData.success) {
        setStats(statsData.data);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setStatsLoading(false);
    }
  };

  const fetchEvents = async () => {
    try {
      const eventsRes = await fetch('/api/events');
      const eventsData = await eventsRes.json();
      if (eventsData.success) {
        setEvents(Array.isArray(eventsData.data) ? eventsData.data : []);
      }
    } catch (err) {
      console.error('fetchEvents error:', err);
    } finally {
      setEventsLoading(false);
    }
  };

  const fetchProposals = async () => {
    try {
      const res = await fetch('/api/proposals');
      const data = await res.json();
      if (data.success && data.data) {
        setProposals(Array.isArray(data.data) ? data.data : []);
      }
    } catch (err) {
      console.error('fetchProposals error:', err);
    } finally {
      setProposalsLoading(false);
    }
  };

  const fetchUnits = async () => {
    setUnitsLoading(true);
    try {
      const res = await fetch('/api/admin/units');
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setUnitsList(json.data);
      }
    } catch (err) {
      console.error('fetchUnits error:', err);
    } finally {
      setUnitsLoading(false);
    }
  };

  const handleCreateUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUnitCode.trim() || !newUnitName.trim()) {
      showToast('Vui lòng nhập mã và tên đơn vị / LCĐ mới', 'error');
      return;
    }
    setCreatingUnit(true);
    try {
      const res = await fetch('/api/admin/units', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: newUnitCode.trim().toUpperCase(),
          name: newUnitName.trim(),
          type: newUnitType,
          email: newUnitEmail.trim().toLowerCase(),
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã thêm đơn vị mới thành công!', 'success');
        setNewUnitCode('');
        setNewUnitName('');
        setNewUnitEmail('');
        setShowAddUnitModal(false);
        fetchUnits();
      } else {
        showToast(data.message || data.error || 'Lỗi thêm đơn vị', 'error');
      }
    } catch (err: any) {
      showToast('Lỗi kết nối: ' + err.message, 'error');
    } finally {
      setCreatingUnit(false);
    }
  };

  const handleDeleteUnit = async (code: string, name: string) => {
    if (!confirm(`Bạn có chắc muốn xóa đơn vị "${name}" (${code})?`)) return;
    try {
      const res = await fetch(`/api/admin/units?code=${encodeURIComponent(code)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã xóa đơn vị thành công!', 'success');
        fetchUnits();
      } else {
        showToast(data.message || data.error || 'Lỗi xóa đơn vị', 'error');
      }
    } catch (err: any) {
      showToast('Lỗi kết nối: ' + err.message, 'error');
    }
  };

  const fetchOfficers = async () => {
    try {
      const res = await fetch('/api/admin/officers');
      const data = await res.json();
      if (data.success) {
        setOfficers(data.data || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setOfficersLoading(false);
    }
  };

  const [cleaningExpiredRoles, setCleaningExpiredRoles] = useState(false);

  const handleCleanupExpiredRoles = async () => {
    if (
      !confirm(
        'Hệ thống sẽ quét và thu hồi các quyền Admin / CTV theo từng sự kiện (kể cả tài khoản LCĐ, CLB, Đội) nếu sự kiện đó đã đóng và buổi cuối cùng đã kết thúc quá 3 ngày.\n\n(Sự kiện đang mở không bị ảnh hưởng. Super Admin và cán bộ Phòng ban được giữ lại.)\n\nBạn có muốn thực hiện ngay không?'
      )
    ) {
      return;
    }
    setCleaningExpiredRoles(true);
    try {
      const res = await fetch('/api/admin/officers/cleanup-expired', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast(data.message, 'success');
        fetchOfficers();
      } else {
        showToast(data.error || 'Có lỗi xảy ra', 'error');
      }
    } catch (err: any) {
      showToast(err.message || 'Lỗi kết nối', 'error');
    } finally {
      setCleaningExpiredRoles(false);
    }
  };

  const grantOfficerRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!officerEmail || grantingOfficer) return;
    const rawEmailInput = officerEmail.trim().toLowerCase();
    const targetEmailNormalized = rawEmailInput.includes('@')
      ? rawEmailInput
      : `${rawEmailInput}@student.ptithcm.edu.vn`;

    let revokeSuperAdmin = false;
    if (officerRoleTier === 'super_admin') {
      const ok = window.confirm(
        `CẢNH BÁO: Bạn đang cấp TOÀN QUYỀN Super Admin cho ${targetEmailNormalized}. Tài khoản này sẽ truy cập được toàn bộ các mục Quản Trị Toàn Trường. Bạn chắc chắn muốn tiếp tục?`
      );
      if (!ok) return;
    } else if (
      targetEmailNormalized !== 'n22dccn158@student.ptithcm.edu.vn' &&
      officers.some(
        (o) =>
          o.email?.toLowerCase().trim() === targetEmailNormalized &&
          o.role_tier === 'super_admin'
      )
    ) {
      revokeSuperAdmin = window.confirm(
        `Tài khoản ${targetEmailNormalized} hiện đang có quyền Super Admin (toàn quyền hệ thống).\n\n` +
          `• Bấm OK để GỠ quyền Super Admin cũ và chuyển sang quyền mới.\n` +
          `• Bấm Hủy (Cancel) để GIỮ NGUYÊN Super Admin và chỉ cấp thêm quyền mới.`
      );
    }

    setGrantingOfficer(true);
    try {
      let finalUnitCode = officerUnitCode;
      let finalUnitName = 'Ban Quản Trị Toàn Trường';
      let customUnitPayload: any = null;

      if (officerRoleTier === 'super_admin') {
        finalUnitCode = 'BCH_DOAN';
        finalUnitName = 'Ban Quản Trị Toàn Trường';
      } else if (officerRoleTier === 'youth_union') {
        finalUnitCode = 'BCH_DOAN';
        finalUnitName = 'Đoàn TNCS Học Viện Cơ Sở TP.HCM';
      } else if (officerRoleTier === 'ctsv') {
        finalUnitCode = 'PHONG_CTSV';
        finalUnitName = 'Phòng Công Tác Sinh Viên (CTSV)';
      } else if (officerRoleTier === 'facility') {
        finalUnitCode = 'PHONG_TCHCQT';
        finalUnitName = 'Phòng Tổ Chức - Hành Chính - Quản Trị (TC-HC-QT)';
      } else if (officerRoleTier === 'security') {
        finalUnitCode = 'TO_BAO_VE';
        finalUnitName = 'Tổ Bảo Vệ & Quản Lý Chìa Khóa Phòng';
      } else if (officerRoleTier === 'office_admin') {
        finalUnitCode = 'VAN_PHONG_DOAN';
        finalUnitName = 'Văn phòng Đoàn (Trực VP & Mượn dụng cụ)';
      } else if (officerRoleTier === 'event_admin') {
        if (officerUnitCode === '__NEW_CUSTOM__') {
          if (!customUnitCode.trim() || !customUnitName.trim()) {
            showToast('Vui lòng nhập mã và tên đơn vị / LCĐ mới', 'error');
            setGrantingOfficer(false);
            return;
          }
          finalUnitCode = customUnitCode.trim().toUpperCase().replace(/\s+/g, '_');
          finalUnitName = customUnitName.trim();
          customUnitPayload = {
            code: finalUnitCode,
            name: finalUnitName,
            type: customUnitType,
            email: customUnitEmail.trim().toLowerCase(),
          };
        } else {
          const foundUnit = [...ACADEMIC_FACULTIES, ...unitsList].find((u) => u.code === officerUnitCode);
          finalUnitName = foundUnit?.name || officerUnitCode;
        }
      }

      const res = await fetch('/api/admin/officers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: targetEmailNormalized,
          full_name: officerFullName,
          role_tier: officerRoleTier,
          unit_code: finalUnitCode,
          unit_name: finalUnitName,
          notes: officerNotes,
          custom_unit: customUnitPayload,
          revoke_super_admin: revokeSuperAdmin,
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Phân quyền cán bộ thành công!', 'success');
        setOfficerEmail('');
        setOfficerFullName('');
        setOfficerNotes('');
        setCustomUnitCode('');
        setCustomUnitName('');
        setCustomUnitEmail('');
        if (officerRoleTier === 'super_admin') {
          setOfficerRoleTier('event_admin');
        }
        if (officerUnitCode === '__NEW_CUSTOM__') {
          setOfficerUnitCode(finalUnitCode);
        }
        fetchOfficers();
        fetchUnits();
      } else {
        showToast(data.error || 'Lỗi phân quyền cán bộ', 'error');
      }
    } catch (e) {
      showToast('Lỗi kết nối máy chủ', 'error');
    } finally {
      setGrantingOfficer(false);
    }
  };

  const revokeOfficerRole = async (officer: any) => {
    if (officer.isRootAdmin || officer.email.toLowerCase() === 'n22dccn158@student.ptithcm.edu.vn') {
      showToast('BẢO VỆ BẤT BIẾN: Không thể thu hồi quyền của Super Admin Gốc!', 'error');
      return;
    }

    const officerDisplayName = officer.full_name || officer.email;
    const roleLabel =
      officer.role_tier === 'super_admin'
        ? 'Super Admin'
        : officer.role_tier === 'youth_union'
        ? 'Đoàn Học Viện'
        : officer.role_tier === 'ctsv'
        ? 'Phòng CTSV'
        : officer.role_tier === 'facility'
        ? 'Phòng. TC-HC-QT'
        : officer.role_tier === 'security'
        ? 'Tổ Bảo Vệ'
        : officer.role_tier === 'office_admin'
        ? 'Admin Văn phòng Đoàn'
        : 'Admin Đơn vị LCĐ';

    if (!confirm(`Xác nhận THU HỒI QUYỀN "${roleLabel}" của cán bộ ${officerDisplayName} (${officer.email})?`)) {
      return;
    }

    // Optimistic UI removal
    setOfficers((prev) =>
      prev.filter(
        (o) =>
          !(
            o.email.toLowerCase() === officer.email.toLowerCase() &&
            (officer.role_tier ? o.role_tier === officer.role_tier : true)
          )
      )
    );

    try {
      const res = await fetch(
        `/api/admin/officers?email=${encodeURIComponent(officer.email)}&role_tier=${encodeURIComponent(
          officer.role_tier
        )}&id=${encodeURIComponent(officer.id || '')}`,
        { method: 'DELETE' }
      );
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã thu hồi quyền cán bộ', 'info');
        fetchOfficers();
      } else {
        showToast(data.error || 'Lỗi thu hồi quyền', 'error');
        fetchOfficers();
      }
    } catch (e) {
      showToast('Lỗi kết nối máy chủ', 'error');
      fetchOfficers();
    }
  };

  const deleteAllEvents = async () => {
    if (!confirm('CẢNH BÁO NGUY HIỂM: Bạn có chắc chắn muốn XÓA SẠCH TOÀN BỘ SỰ KIỆN và dữ liệu check-in trong hệ thống? Hành động này không thể hoàn tác!')) {
      return;
    }
    try {
      const res = await fetch('/api/admin/events/delete-all', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã xóa sạch toàn bộ sự kiện', 'success');
        fetchEvents();
        fetchProposals();
        fetchOfficers();
      } else {
        showToast(data.error || 'Lỗi xóa sự kiện', 'error');
      }
    } catch {
      showToast('Lỗi kết nối máy chủ', 'error');
    }
  };

  const normalizeForSearch = React.useCallback((val: unknown): string => {
    return String(val || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'd')
      .toLowerCase()
      .trim();
  }, []);

  const formatVNDateStr = (dateStr?: string | null): string => {
    if (!dateStr) return '';
    const clean = String(dateStr).split('T')[0].trim();
    const m = clean.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[3]}/${m[2]}/${m[1]}`;
    const dt = new Date(dateStr);
    return Number.isNaN(dt.getTime()) ? String(dateStr) : dt.toLocaleDateString('vi-VN');
  };

  const filteredEvents = React.useMemo(() => {
    let list = events;
    if (selectedUnitFilter) {
      list = list.filter((ev) => {
        return (
          isSameUnit(ev.created_by, selectedUnitFilter) ||
          (ev.event_name || '').toLowerCase().includes(selectedUnitFilter.toLowerCase())
        );
      });
    }
    const q = normalizeForSearch(eventSearchQuery);
    if (q) {
      list = list.filter((ev: any) => {
        const dateStr = ev.event_date ? new Date(ev.event_date).toLocaleDateString('vi-VN') : '';
        const roleEmails = Array.isArray(ev.event_roles)
          ? ev.event_roles.map((r: any) => r?.email || '').join(' ')
          : '';
        const haystack = normalizeForSearch(
          `${ev.event_name || ''} ${ev.created_by || ''} ${ev.semester || ''} ${ev.event_date || ''} ${ev.end_date || ''} ${ev.location || ev.room_name || ''} ${dateStr} ${roleEmails}`
        );
        return haystack.includes(q);
      });
    }
    return list;
  }, [events, selectedUnitFilter, eventSearchQuery, normalizeForSearch]);

  const filteredUnitsList = React.useMemo(() => {
    if (unitFilterTab === 'lcd') {
      return unitsList.filter((u) => u.type.includes('LCĐ') || u.code.startsWith('LCD_'));
    }
    if (unitFilterTab === 'clb') {
      return unitsList.filter((u) => !u.type.includes('LCĐ') && !u.code.startsWith('LCD_'));
    }
    return unitsList;
  }, [unitsList, unitFilterTab]);

  const pendingProposals = React.useMemo(() => {
    let list = proposals.filter((p) => p.status === 'pending');
    if (selectedUnitFilter) {
      list = list.filter((p) => isSameUnit(p.organization_unit, selectedUnitFilter));
    }
    const q = normalizeForSearch(eventSearchQuery);
    if (q) {
      list = list.filter((p) => {
        const dateStr = p.start_date ? new Date(p.start_date).toLocaleDateString('vi-VN') : '';
        const haystack = normalizeForSearch(
          `${p.title || ''} ${p.organization_unit || ''} ${p.created_by || ''} ${p.room_name || ''} ${p.start_date || ''} ${dateStr} ${getStageLabel(p.current_stage)}`
        );
        return haystack.includes(q);
      });
    }
    return list;
  }, [proposals, selectedUnitFilter, eventSearchQuery, normalizeForSearch]);

  const getProposalDisplayStatus = React.useCallback((p: EventProposal) => {
    if (p.status === 'rejected') {
      return {
        type: 'rejected' as const,
        label: '● Đã từ chối',
        badgeBg: 'var(--tint-red-bg)',
        badgeColor: 'var(--status-red-text)',
        badgeBorder: 'var(--tint-red-border)',
      };
    }
    if (p.status === 'pending') {
      return {
        type: 'pending' as const,
        label: `● Chờ: ${getStageLabel(p.current_stage)}`,
        badgeBg: 'var(--tint-amber-bg)',
        badgeColor: 'var(--status-amber-text)',
        badgeBorder: 'var(--tint-amber-border)',
      };
    }

    // p.status === 'approved'
    const matchedEvent = events.find(
      (e) =>
        e.event_id === (p as any).created_event_id ||
        e.event_id === (p as any).event_id ||
        (p.title && e.event_name && e.event_name.toLowerCase() === p.title.toLowerCase())
    );
    const scheduleInfo = matchedEvent
      ? {
          event_date: matchedEvent.event_date,
          start_time: matchedEvent.start_time,
          end_time: matchedEvent.end_time,
          status: matchedEvent.status,
          sessions: (matchedEvent as any).sessions || null,
        }
      : {
          event_date: p.start_date,
          start_time: p.start_time,
          end_time: p.end_time,
          status: 'active',
        };

    const lifecycle = getEventLifecycleState(scheduleInfo);

    if (lifecycle === 'closed') {
      return {
        type: 'closed' as const,
        label: '● Đã kết thúc',
        badgeBg: 'var(--bg-subtle)',
        badgeColor: 'var(--text-muted)',
        badgeBorder: 'var(--border-color)',
      };
    }

    if (lifecycle === 'upcoming') {
      return {
        type: 'upcoming' as const,
        label: '● Đang mở đăng ký',
        badgeBg: 'var(--tint-blue-bg)',
        badgeColor: 'var(--text-brand)',
        badgeBorder: 'var(--tint-blue-border)',
      };
    }

    return {
      type: 'active' as const,
      label: '● Đang mở điểm danh',
      badgeBg: 'var(--tint-green-bg)',
      badgeColor: 'var(--status-green-text)',
      badgeBorder: 'var(--tint-green-border)',
    };
  }, [events]);

  const filteredProposals = React.useMemo(() => {
    let list = proposals;
    if (selectedUnitFilter) {
      list = list.filter((p) => isSameUnit(p.organization_unit, selectedUnitFilter));
    }

    if (proposalStatusFilter !== 'all') {
      list = list.filter((p) => {
        const displayStatus = getProposalDisplayStatus(p);
        if (proposalStatusFilter === 'pending') return displayStatus.type === 'pending';
        if (proposalStatusFilter === 'active') return displayStatus.type === 'active' || displayStatus.type === 'upcoming';
        if (proposalStatusFilter === 'closed') return displayStatus.type === 'closed' || displayStatus.type === 'rejected';
        return true;
      });
    }

    // Sort: Chờ duyệt lên đầu -> Đang mở/sắp tới -> Đã đóng/Từ chối xuống cuối cùng
    return [...list].sort((a, b) => {
      const statusA = getProposalDisplayStatus(a);
      const statusB = getProposalDisplayStatus(b);

      const score = (type: string) => {
        if (type === 'pending') return 1;
        if (type === 'upcoming') return 2;
        if (type === 'active') return 3;
        if (type === 'closed') return 4;
        return 5; // rejected
      };

      const diff = score(statusA.type) - score(statusB.type);
      if (diff !== 0) return diff;

      // Secondary sort: mới nhất lên trước
      return new Date(b.created_at || '').getTime() - new Date(a.created_at || '').getTime();
    });
  }, [proposals, selectedUnitFilter, proposalStatusFilter, getProposalDisplayStatus]);

  const visibleEvents = React.useMemo(() => {
    return filteredEvents.filter((event) => {
      if (eventStatusFilter === 'active') return getEffectiveEventStatus(event) === 'active';
      if (eventStatusFilter === 'closed') return getEffectiveEventStatus(event) === 'closed';
      return true;
    });
  }, [filteredEvents, eventStatusFilter]);

  const safeEventsPage = Math.min(eventsPage, Math.max(1, Math.ceil(visibleEvents.length / eventsPageSize)));
  const paginatedEvents = React.useMemo(
    () => visibleEvents.slice((safeEventsPage - 1) * eventsPageSize, safeEventsPage * eventsPageSize),
    [visibleEvents, safeEventsPage, eventsPageSize]
  );

  const safeProposalsPage = Math.min(proposalsPage, Math.max(1, Math.ceil(filteredProposals.length / proposalsPageSize)));
  const paginatedProposals = React.useMemo(
    () => filteredProposals.slice((safeProposalsPage - 1) * proposalsPageSize, safeProposalsPage * proposalsPageSize),
    [filteredProposals, safeProposalsPage, proposalsPageSize]
  );

  const proposalCounts = React.useMemo(() => {
    const base = selectedUnitFilter
      ? proposals.filter((p) => isSameUnit(p.organization_unit, selectedUnitFilter))
      : proposals;
    let pending = 0;
    let active = 0;
    let closed = 0;

    for (const p of base) {
      const st = getProposalDisplayStatus(p);
      if (st.type === 'pending') pending++;
      else if (st.type === 'active' || st.type === 'upcoming') active++;
      else closed++;
    }

    return { all: base.length, pending, active, closed };
  }, [proposals, selectedUnitFilter, getProposalDisplayStatus]);

  const fetchPenalties = async () => {
    try {
      const res = await fetch('/api/admin/blacklist');
      const data = await res.json();
      if (data.success) {
        setPenalties(data.data || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setPenaltiesLoading(false);
    }
  };

  const SINGLE_EVENT_REASONS = [
    'Có giấy xin phép của Khoa / Cố vấn học tập',
    'Lý do ốm đau / sức khỏe (có xác nhận y tế)',
    'Trùng lịch thi chính khóa / học phần',
    'Được Ban Tổ Chức / Đoàn TN xét miễn trừ',
    'Sinh viên có tham gia nhưng gặp sự cố quét mã',
  ];

  const UNBAN_ALL_REASONS = [
    'Đã hoàn thành giải trình và bản kiểm điểm',
    'Được Ban Thường vụ Đoàn trường phục hồi quyền lợi',
    'Tích cực tham gia hoạt động khắc phục vi phạm',
    'Mở khóa do sự cố dữ liệu kỹ thuật',
  ];

  const openPardonSingleModal = (student: UserPenalty, item: ParsedPenaltyItem) => {
    const { full_name, class_id, email } = resolvePenaltyStudent(student);
    setPardonTarget({
      student: { ...student, full_name, class_id, email },
      action: 'single_event',
      eventItem: item,
    });
    setPardonReason('Có giấy xin phép của Khoa / Cố vấn học tập');
    setPardonModalOpen(true);
  };

  const openUnbanAllModal = (student: UserPenalty) => {
    const { full_name, class_id, email } = resolvePenaltyStudent(student);
    setPardonTarget({
      student: { ...student, full_name, class_id, email },
      action: 'unban_all',
    });
    setPardonReason('Đã hoàn thành giải trình và bản kiểm điểm');
    setPardonModalOpen(true);
  };

  const handlePardonSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!pardonTarget) return;

    if (!pardonReason.trim()) {
      alert('Vui lòng nhập lý do / ghi chú nghiệp vụ để lưu vết xử lý');
      return;
    }

    setPardonSubmitting(true);
    try {
      const res = await fetch('/api/admin/blacklist/pardon', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mssv: pardonTarget.student.mssv,
          action: pardonTarget.action,
          event_id: pardonTarget.eventItem?.eventId,
          reason: pardonReason.trim(),
        }),
      });

      const data = await res.json();
      if (data.success) {
        showToast(data.message, 'success');
        setPardonModalOpen(false);
        setPardonTarget(null);
        setPardonReason('');
        fetchPenalties();
      } else {
        alert(data.error || 'Có lỗi xảy ra khi xử lý nghiệp vụ');
      }
    } catch (err) {
      console.error('Error submitting pardon:', err);
      alert('Lỗi kết nối máy chủ');
    } finally {
      setPardonSubmitting(false);
    }
  };

  const unbanStudent = (mssv: string) => {
    const found = penalties.find((p) => p.mssv === mssv);
    if (found) {
      openUnbanAllModal(found);
    }
  };

  const manualBan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!banMssv) return;
    setBanning(true);
    try {
      const res = await fetch('/api/admin/blacklist/ban', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mssv: banMssv, reason: banReason }),
      });
      const data = await res.json();
      if (data.success) {
        alert(data.message);
        setBanMssv('');
        setBanReason('');
        fetchPenalties();
      } else {
        alert(data.error || 'Lỗi thêm vào blacklist');
      }
    } catch (e) {
      alert('Lỗi kết nối');
    } finally {
      setBanning(false);
    }
  };

  const handlePardonEvent = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!pardonEventId || !pardonEventReason.trim()) {
      showToast('Vui lòng chọn sự kiện và nhập lý do', 'error');
      return;
    }
    setPardonEventSubmitting(true);
    try {
      const res = await fetch('/api/admin/blacklist/pardon-event', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event_id: pardonEventId, reason: pardonEventReason.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.success) {
        showToast(json.error || `Lỗi (${res.status}): Không thể xử lý yêu cầu`, 'error');
        return;
      }
      showToast(json.message || 'Đã gỡ vi phạm thành công!', 'success');
      setPardonEventModalOpen(false);
      setPardonEventId('');
      setPardonEventReason('');
      // Refresh penalties list
      const refreshRes = await fetch('/api/admin/blacklist');
      const refreshJson = await refreshRes.json();
      if (refreshJson.success !== false && refreshJson.data) {
        setPenalties(refreshJson.data);
      }
    } catch (err: any) {
      showToast(err?.message || 'Lỗi kết nối', 'error');
    } finally {
      setPardonEventSubmitting(false);
    }
  };

  const handleReconcileAllPastEvents = async () => {
    if (!confirm('Xác nhận quét & chốt sổ TOÀN BỘ các sự kiện đã kết thúc từ 3 ngày trước trên hệ thống?\n\n- Tự động đối chiếu Danh sách đăng ký và Điểm danh\n- Sinh viên đăng ký nhưng vắng mặt sẽ bị ghi nhận phạt (+1 strike)\n- Sinh viên vắng từ 3 lần sẽ tự động bị đưa vào Blacklist\n- Sự kiện sẽ được chốt sổ và khóa chỉnh sửa với các admin cấp dưới')) return;

    setReconcilingAll(true);
    try {
      const res = await fetch('/api/admin/blacklist/reconcile-all', {
        method: 'POST',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alert(data.message || 'Đã chốt sổ toàn bộ sự kiện thành công!');
        fetchPenalties();
      } else {
        alert(data.error || 'Lỗi khi chốt sổ sự kiện');
      }
    } catch (err: any) {
      alert(`Lỗi kết nối: ${err.message || 'Vui lòng thử lại'}`);
    } finally {
      setReconcilingAll(false);
    }
  };

  const fetchRooms = async () => {
    try {
      const res = await fetch('/api/rooms');
      const data = await res.json();
      if (data.success && data.data) {
        setRooms(data.data);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setRoomsLoading(false);
    }
  };

  const fetchStudents = async (query?: string) => {
    setStudentsLoading(true);
    try {
      const url = query ? `/api/admin/students?q=${encodeURIComponent(query)}` : '/api/admin/students';
      const res = await fetch(url);
      const data = await res.json();
      if (data.success) {
        setStudents(data.data || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setStudentsLoading(false);
    }
  };

  const openStudentHistory = async (student: { mssv: string; full_name?: string; class_id?: string; email?: string } | string) => {
    const mssv = typeof student === 'string' ? student : student.mssv;
    const initialUser = typeof student === 'object' ? student : { mssv, full_name: mssv, class_id: '', email: '' };

    setSelectedStudentMssv(mssv);
    setStudentHistoryData({
      user: initialUser,
      total_attended: 0,
      penalty: { missed_count: 0, is_blacklisted: false },
      history: [],
    });
    setHistoryLoading(true);

    try {
      const res = await fetch(`/api/admin/students/history?mssv=${encodeURIComponent(mssv)}`);
      const data = await res.json();
      if (data.success && data.data) {
        setStudentHistoryData(data.data);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setHistoryLoading(false);
    }
  };

  const openStudentDetail = async (student: {
    mssv: string;
    full_name?: string;
    class_id?: string;
    email?: string;
    phone?: string;
    gender?: string;
  }) => {
    const cleanMssv = String(student.mssv || '').trim().toUpperCase();
    setDetailStudent({
      mssv: cleanMssv,
      full_name: student.full_name || cleanMssv,
      class_id: student.class_id || 'N/A',
      email: student.email || `${cleanMssv.toLowerCase()}@student.ptithcm.edu.vn`,
      phone: student.phone || '',
      gender: student.gender || '',
    });
    setDetailStudentExtra(null);
    setDetailStudentLoading(true);

    try {
      const res = await fetch(`/api/admin/students/history?mssv=${encodeURIComponent(cleanMssv)}`);
      const data = await res.json();
      if (data.success && data.data) {
        setDetailStudentExtra(data.data);
        if (data.data.user) {
          setDetailStudent((prev) =>
            prev && prev.mssv === cleanMssv
              ? {
                  ...prev,
                  full_name: data.data.user.full_name || prev.full_name,
                  class_id: data.data.user.class_id || prev.class_id,
                  email: data.data.user.email || prev.email,
                  phone: data.data.user.phone || prev.phone || '',
                  gender: data.data.user.gender || prev.gender || '',
                }
              : prev
          );
        }
      }
    } catch (e) {
      console.error(e);
    } finally {
      setDetailStudentLoading(false);
    }
  };

  const handleAddTableRow = (count = 1) => {
    const newRows = Array.from({ length: count }, () => ({
      id: Math.random().toString(36).substring(2, 9),
      mssv: '',
      full_name: '',
      class_id: '',
      email: '',
      gender: '',
      phone: '',
    }));
    setManualTableRows((prev) => [...prev, ...newRows]);
  };

  const handleRemoveTableRow = (id: string) => {
    setManualTableRows((prev) => {
      if (prev.length <= 1) {
        return [{ id: '1', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' }];
      }
      return prev.filter((r) => r.id !== id);
    });
  };

  const handleResetTable = () => {
    setManualTableRows([
      { id: '1', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
      { id: '2', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
      { id: '3', mssv: '', full_name: '', class_id: '', email: '', gender: '', phone: '' },
    ]);
  };

  const formatStudentEmail = (raw: string, mssv?: string): string => {
    const clean = (raw || '').trim().toLowerCase();
    if (!clean) {
      return mssv ? `${mssv.trim().toLowerCase()}@student.ptithcm.edu.vn` : '';
    }
    if (clean.includes('@')) {
      if (clean.endsWith('@')) {
        return `${clean}student.ptithcm.edu.vn`;
      }
      return clean;
    }
    return `${clean}@student.ptithcm.edu.vn`;
  };

  const inferPTITClass = (mssv: string): string => {
    const clean = (mssv || '').trim().toUpperCase();
    const match = clean.match(/^[A-Z](\d{2})DC([A-Z]{2})/);
    if (match) {
      const year = match[1];
      const major = match[2];
      return `D${year}CQ${major}01-N`;
    }
    return '';
  };

  const handleTableFieldChange = (id: string, field: string, value: string) => {
    setManualTableRows((prev) =>
      prev.map((row) => {
        if (row.id !== id) return row;
        const updated = { ...row, [field]: value };
        if (field === 'mssv') {
          const upperMssv = value.toUpperCase().replace(/\s+/g, '');
          updated.mssv = upperMssv;
          // Auto-generate email based on MSSV if empty or matches standard ptithcm domain
          if (!row.email || row.email.endsWith('@student.ptithcm.edu.vn')) {
            updated.email = upperMssv ? `${upperMssv.toLowerCase()}@student.ptithcm.edu.vn` : '';
          }
          // Auto-suggest class if currently empty
          if (!row.class_id && upperMssv) {
            const inferred = inferPTITClass(upperMssv);
            if (inferred) updated.class_id = inferred;
          }
        } else if (field === 'class_id') {
          updated.class_id = value.toUpperCase().trim();
        } else if (field === 'email') {
          updated.email = value.toLowerCase().trim();
        }
        return updated;
      })
    );
  };

  const handleTableFieldBlur = (id: string, field: string) => {
    if (field === 'email') {
      setManualTableRows((prev) =>
        prev.map((row) => {
          if (row.id !== id) return row;
          return { ...row, email: formatStudentEmail(row.email, row.mssv) };
        })
      );
    }
  };

  const handleParseAndFillTable = () => {
    if (!quickPasteText.trim()) {
      showToast('Vui lòng dán danh sách sinh viên vào ô', 'error');
      return;
    }

    const lines = quickPasteText.split('\n').map((l) => l.trim()).filter(Boolean);
    const newRows: Array<{
      id: string;
      mssv: string;
      full_name: string;
      class_id: string;
      email: string;
      gender: string;
      phone: string;
    }> = [];

    const mssvRegex = /\b([A-Za-z]\d{2}[A-Za-z0-9]{3,5}\d{3}(?:-[A-Za-z0-9]{1,3})?)\b/;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const parts = line.split(/\t/);
      let mssv = '';
      let fullName = '';
      let classId = '';
      let email = '';
      let gender = '';
      let phone = '';

      if (parts.length >= 2) {
        for (const p of parts) {
          const trimmed = p.trim();
          if (!mssv && mssvRegex.test(trimmed)) {
            const m = trimmed.match(mssvRegex);
            if (m) mssv = m[1].toUpperCase();
          } else if (!classId && /^D\d{2}[A-Z0-9\-]+$/i.test(trimmed)) {
            classId = trimmed.toUpperCase();
          } else if (!email && trimmed.includes('@')) {
            email = trimmed.toLowerCase();
          } else if (!gender && ['nam', 'nữ', 'nu'].includes(trimmed.toLowerCase())) {
            gender = trimmed.toLowerCase() === 'nam' ? 'Nam' : 'Nữ';
          } else if (!phone && /(0\d{9,10})/.test(trimmed)) {
            phone = trimmed;
          } else if (!fullName && /^[A-ZÀ-Ỹa-zà-ỹ\s]{3,50}$/.test(trimmed)) {
            fullName = trimmed;
          }
        }
      }

      if (!mssv) {
        const match = line.match(mssvRegex);
        if (match) {
          mssv = match[1].toUpperCase();
          const rest = line.replace(match[0], '').replace(/^\d+[\.\-\s]+/, '').trim();
          let cleanName = rest.replace(/^nguyên\s*/i, '').trim();
          const classMatch = cleanName.match(/\b(D\d{2}[A-Z0-9\-]+)\b/i);
          if (classMatch) {
            classId = classMatch[1].toUpperCase();
            cleanName = cleanName.replace(classMatch[0], '').trim();
          }
          if (cleanName && !fullName) {
            fullName = cleanName;
          }
        }
      }

      if (mssv) {
        const finalClass = classId || inferPTITClass(mssv) || 'D24CQCN01-N';
        const finalEmail = formatStudentEmail(email, mssv);
        newRows.push({
          id: createPasteRowId(i),
          mssv,
          full_name: fullName,
          class_id: finalClass,
          email: finalEmail,
          gender: gender || '',
          phone: phone || '',
        });
      }
    }

    if (newRows.length === 0) {
      showToast('Không tìm thấy MSSV hợp lệ trong văn bản vừa dán', 'error');
      return;
    }

    setManualTableRows((prev) => {
      const existingFilled = prev.filter((r) => r.mssv.trim() || r.full_name.trim());
      return [...existingFilled, ...newRows];
    });

    setQuickPasteText('');
    setShowQuickPaste(false);
    showToast(`Đã nạp ${newRows.length} sinh viên! Email đã được tự động gắn đuôi @student.ptithcm.edu.vn`, 'success');
  };

  const handleSubmitManualTable = async (e: React.FormEvent) => {
    e.preventDefault();
    const filledRows = manualTableRows.filter(
      (r) => r.mssv.trim() || r.full_name.trim() || r.class_id.trim()
    );

    if (filledRows.length === 0) {
      showToast('Vui lòng điền thông tin ít nhất một sinh viên vào bảng', 'error');
      return;
    }

    // Validate all filled rows
    for (let i = 0; i < filledRows.length; i++) {
      const r = filledRows[i];
      if (!r.mssv.trim()) {
        showToast(`Dòng ${i + 1}: MSSV không được để trống`, 'error');
        return;
      }
      if (!r.full_name.trim()) {
        showToast(`Dòng ${i + 1} (${r.mssv}): Họ và tên không được để trống`, 'error');
        return;
      }
      if (!r.class_id.trim()) {
        showToast(`Dòng ${i + 1} (${r.mssv}): Lớp không được để trống`, 'error');
        return;
      }
    }

    const studentsToSubmit = filledRows.map((r) => {
      const cleanMssv = r.mssv.trim().toUpperCase();
      return {
        ...r,
        mssv: cleanMssv,
        full_name: r.full_name.trim(),
        class_id: r.class_id.trim().toUpperCase(),
        email: formatStudentEmail(r.email, cleanMssv),
        gender: r.gender ? r.gender.trim() : undefined,
        phone: r.phone ? r.phone.trim() : undefined,
      };
    });

    setSubmittingManualStudent(true);
    try {
      const res = await fetch('/api/admin/students', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ students: studentsToSubmit }),
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || `Đã lưu thành công ${studentsToSubmit.length} sinh viên!`, 'success');
        handleResetTable();
        fetchStudents();
        fetchStats();
      } else {
        showToast(data.error || 'Lỗi khi lưu dữ liệu sinh viên', 'error');
      }
    } catch (err: any) {
      console.error(err);
      showToast('Lỗi kết nối máy chủ, vui lòng thử lại sau', 'error');
    } finally {
      setSubmittingManualStudent(false);
    }
  };

  const handleSubmitSingleStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    const { mssv, full_name, class_id, email, gender, phone } = manualSingleStudent;
    if (!mssv.trim() || !full_name.trim() || !class_id.trim()) {
      showToast('Vui lòng điền đầy đủ MSSV, Họ tên và Lớp', 'error');
      return;
    }

    const cleanMssv = mssv.trim().toUpperCase();
    const cleanEmail = formatStudentEmail(email, cleanMssv);

    setSubmittingManualStudent(true);
    try {
      const res = await fetch('/api/admin/students', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mssv: cleanMssv,
          full_name: full_name.trim(),
          class_id: class_id.trim().toUpperCase(),
          email: cleanEmail,
          gender: gender ? gender.trim() : undefined,
          phone: phone ? phone.trim() : undefined,
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã thêm sinh viên thành công!', 'success');
        setManualSingleStudent({
          mssv: '',
          full_name: '',
          class_id: '',
          email: '',
          gender: '',
          phone: '',
        });
        fetchStudents();
        fetchStats();
      } else {
        showToast(data.error || 'Lỗi khi thêm sinh viên', 'error');
      }
    } catch (err: any) {
      console.error(err);
      showToast('Lỗi kết nối máy chủ, vui lòng thử lại sau', 'error');
    } finally {
      setSubmittingManualStudent(false);
    }
  };

  const handleDeleteStudent = async (mssvToDelete: string) => {
    if (!window.confirm(`Bạn có chắc chắn muốn xóa sinh viên ${mssvToDelete} khỏi hệ thống không?`)) {
      return;
    }
    setDeletingStudentMssv(mssvToDelete);
    try {
      const res = await fetch(`/api/admin/students?mssv=${encodeURIComponent(mssvToDelete)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || `Đã xóa sinh viên ${mssvToDelete}!`, 'success');
        setStudents((prev) => prev.filter((s: any) => s.mssv !== mssvToDelete));
        setDetailStudent((prev) => (prev?.mssv === mssvToDelete ? null : prev));
        fetchStudents();
        fetchStats();
      } else {
        showToast(data.error || 'Không thể xóa sinh viên', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Lỗi kết nối khi xóa sinh viên', 'error');
    } finally {
      setDeletingStudentMssv(null);
    }
  };

  const handleSaveEditStudent = async () => {
    if (!editStudent) return;
    setEditStudentSaving(true);
    try {
      const res = await fetch('/api/admin/students', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mssv: editStudent.mssv,
          full_name: editStudent.full_name,
          class_id: editStudent.class_id,
          phone: editStudent.phone,
          gender: editStudent.gender,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        alert(json.error || 'Lỗi cập nhật');
        return;
      }
      setStudents((prev) =>
        prev.map((s: any) =>
          s.mssv === editStudent.mssv
            ? {
                ...s,
                full_name: editStudent.full_name,
                class_id: editStudent.class_id,
                phone: editStudent.phone.trim(),
                gender: editStudent.gender.trim(),
              }
            : s
        )
      );
      setDetailStudent((prev) =>
        prev && prev.mssv === editStudent.mssv
          ? {
              ...prev,
              full_name: editStudent.full_name,
              class_id: editStudent.class_id,
              phone: editStudent.phone.trim(),
              gender: editStudent.gender.trim(),
            }
          : prev
      );
      setEditStudent(null);
      showToast('Đã cập nhật thông tin & SĐT sinh viên', 'success');
    } catch {
      alert('Lỗi kết nối');
    } finally {
      setEditStudentSaving(false);
    }
  };

  const fetchDelegates = async () => {
    try {
      const res = await fetch('/api/admin/delegates');
      const data = await res.json();
      if (data.success) {
        setDelegates(data.data || []);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setDelegatesLoading(false);
    }
  };

  const secondaryLoadedRef = React.useRef(false);
  const ensureSecondaryDataLoaded = () => {
    if (secondaryLoadedRef.current) return;
    secondaryLoadedRef.current = true;
    Promise.all([
      fetchStudents(),
      fetchOfficers(),
      fetchUnits(),
      fetchRooms(),
      fetchPenalties(),
      fetchDelegates(),
    ]).catch((e) => console.error(e));
  };

  const switchTab = (tab: SuperAdminTab) => {
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('superadmin_active_tab', tab);
        const url = new URL(window.location.href);
        url.searchParams.set('tab', tab);
        if (tab !== activeTab) {
          window.history.pushState({ superAdminTab: tab }, '', url.toString());
        } else {
          window.history.replaceState({ superAdminTab: tab }, '', url.toString());
        }
      } catch {}
    }
    setActiveTab(tab);
    if (tab !== 'overview') {
      ensureSecondaryDataLoaded();
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      try {
        const params = new URLSearchParams(window.location.search);
        const nextTab = parseValidSuperAdminTab(params.get('tab')) || 'overview';
        setActiveTab(nextTab);
        if (nextTab !== 'overview') {
          ensureSecondaryDataLoaded();
        }
        localStorage.setItem('superadmin_active_tab', nextTab);
      } catch {}
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Primary critical data (load first for instant UI response)
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      Promise.all([fetchStats(), fetchEvents(), fetchProposals()]).catch((e) => console.error(e));
    })();

    let initialSavedTab: string | null = tabParam;
    if (!initialSavedTab && typeof window !== 'undefined') {
      try {
        initialSavedTab = localStorage.getItem('superadmin_active_tab');
      } catch {}
    }

    if (initialSavedTab && initialSavedTab !== 'overview') {
      queueMicrotask(() => {
        if (!cancelled) ensureSecondaryDataLoaded();
      });
      return () => {
        cancelled = true;
      };
    }

    // Defer secondary fetches when landing on Overview so initial dashboard APIs finish cleanly first
    const timer = setTimeout(() => {
      if (!cancelled) ensureSecondaryDataLoaded();
    }, 900);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const grantPermission = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!grantMssv || granting) return;
    setGranting(true);
    try {
      const res = await fetch('/api/admin/delegates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mssv: grantMssv, notes: grantNotes }),
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Cấp quyền tra cứu ĐRL thành công!', 'success');
        setGrantMssv('');
        setGrantNotes('');
        fetchDelegates();
      } else {
        showToast(data.error || 'Lỗi cấp quyền', 'error');
      }
    } catch (e) {
      showToast('Lỗi kết nối máy chủ', 'error');
    } finally {
      setGranting(false);
    }
  };

  const revokePermission = async (id: string, name: string) => {
    if (!confirm(`Xác nhận thu hồi quyền Ban cán sự tra cứu ĐRL của ${name}?`)) return;
    try {
      const res = await fetch(`/api/admin/delegates?id=${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã thu hồi quyền', 'info');
        fetchDelegates();
      } else {
        showToast(data.error || 'Lỗi thu hồi', 'error');
      }
    } catch (e) {
      showToast('Lỗi kết nối', 'error');
    }
  };

  const createRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRoomName || creatingRoom) return;
    setCreatingRoom(true);
    try {
      const res = await fetch('/api/rooms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_name: newRoomName,
          capacity: newRoomCapacity,
          location: newRoomLocation,
        }),
      });
      const data = await res.json();
      if (data.success) {
        setNewRoomName('');
        setNewRoomCapacity(100);
        setNewRoomLocation('');
        fetchRooms();
        showToast('Đã thêm phòng mới thành công!', 'success');
      } else {
        showToast(data.error || 'Lỗi thêm phòng', 'error');
      }
    } catch (err) {
      console.error(err);
    } finally {
      setCreatingRoom(false);
    }
  };

  const editRoom = async (room: Room) => {
    const newName = prompt('Nhập tên phòng mới:', room.room_name);
    if (!newName || !newName.trim()) return;

    const newCapStr = prompt('Nhập sức chứa (người):', String(room.capacity || 100));
    const newCap = Number(newCapStr) || room.capacity;

    const newLoc = prompt('Nhập vị trí cụ thể:', room.location || '');

    try {
      const res = await fetch(`/api/rooms/${room.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          room_name: newName.trim(),
          capacity: newCap,
          location: newLoc !== null ? newLoc.trim() : room.location,
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Đã cập nhật thông tin phòng thành công!', 'success');
        fetchRooms();
      } else {
        showToast(data.error || 'Lỗi cập nhật', 'error');
      }
    } catch (err) {
      showToast('Lỗi kết nối', 'error');
    }
  };

  const deleteRoom = async (id: string, name: string) => {
    if (!confirm(`Bạn có chắc muốn xóa phòng "${name}"?`)) return;
    try {
      const res = await fetch(`/api/rooms/${id}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        showToast('Đã xóa phòng thành công', 'info');
        fetchRooms();
      } else {
        showToast(data.error || 'Lỗi xóa phòng', 'error');
      }
    } catch (err) {
      console.error(err);
    }
  };

  const approveProposal = async (id: string) => {
    if (!confirm('Xác nhận phê duyệt giai đoạn này của kế hoạch?')) return;
    try {
      const res = await fetch(`/api/proposals/${id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (data.success) {
        showToast(data.message || 'Đã duyệt kế hoạch thành công!', 'success');
        fetchProposals();
        fetchEvents();
        fetchStats();
      } else {
        showToast(data.error || 'Lỗi duyệt kế hoạch', 'error');
      }
    } catch (err) {
      showToast('Lỗi kết nối máy chủ', 'error');
    }
  };

  const rejectProposal = async (id: string) => {
    const reason = prompt('Nhập lý do từ chối kế hoạch này:', 'Chưa đạt yêu cầu nội dung/địa điểm');
    if (!reason) return;

    try {
      const res = await fetch(`/api/proposals/${id}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Đã từ chối kế hoạch và giải phóng phòng', 'info');
        fetchProposals();
      } else {
        showToast(data.error || 'Lỗi từ chối kế hoạch', 'error');
      }
    } catch (err) {
      showToast('Lỗi kết nối máy chủ', 'error');
    }
  };

  const toggleEventStatus = async (eventId: string, currentStatus?: string) => {
    const nextStatus = currentStatus === 'active' ? 'closed' : 'active';
    try {
      const res = await fetch(`/api/events/${eventId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.success !== false) {
        showToast(`Đã ${nextStatus === 'active' ? 'mở' : 'đóng'} sự kiện thành công!`, 'success');
        fetchEvents();
      } else {
        showToast(json?.error || 'Không thể cập nhật trạng thái sự kiện', 'error');
      }
    } catch (err) {
      console.error(err);
      showToast('Lỗi kết nối máy chủ khi cập nhật sự kiện', 'error');
    }
  };

  const assignAdmin = async (eventId: string) => {
    const email = prompt('Nhập email của Admin nhỏ (Event Admin) hoặc CTV:');
    if (!email) return;
    const roleType = confirm('Chọn OK để gán làm Admin Sự Kiện (Event Admin), hoặc Cancel để gán làm CTV Quét Mã (Checker)?') 
      ? 'event_admin' 
      : 'checker';

    try {
      const res = await fetch(`/api/events/${eventId}/roles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: email.trim().toLowerCase(), role_type: roleType }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('Gán quyền thành công!', 'success');
        fetchEvents();
      } else {
        showToast(data.error || 'Không thể gán quyền', 'error');
      }
    } catch (err) {
      showToast('Lỗi kết nối', 'error');
    }
  };

  const removeAdmin = async (eventId: string, roleId: number, email: string) => {
    if (!confirm(`Bạn có chắc muốn thu hồi quyền của ${email}?`)) return;
    try {
      const res = await fetch(`/api/events/${eventId}/roles/${roleId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        showToast('Đã thu hồi quyền thành công', 'info');
        fetchEvents();
      } else {
        showToast(data.error || 'Lỗi thu hồi quyền', 'error');
      }
    } catch (err) {
      showToast('Lỗi kết nối', 'error');
    }
  };

  const handleDeleteEvent = async (eventId: string, eventName: string) => {
    if (!confirm(`Bạn có chắc chắn muốn XÓA VĨNH VIỄN sự kiện "${eventName}"?\n\nToàn bộ dữ liệu điểm danh, phân quyền và đánh giá liên quan sẽ bị xóa hoàn toàn khỏi cơ sở dữ liệu.`)) {
      return;
    }

    try {
      const res = await fetch(`/api/events/${eventId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        showToast(`Đã xóa thành công sự kiện "${eventName}" và giải phóng phòng!`, 'info');
        fetchEvents();
        fetchStats();
      } else {
        showToast(data.message || data.error || 'Không thể xóa sự kiện', 'error');
      }
    } catch (err: any) {
      showToast(`Đã xảy ra lỗi: ${err.message || 'Lỗi kết nối'}`, 'error');
    }
  };

  return (
    <div className={styles.container}>
      {/* FLOATING TOAST NOTIFICATION CONTAINER FOR MOBILE & DESKTOP */}
      {toasts.length > 0 && (
        <div
          style={{
            position: 'fixed',
            top: '1.25rem',
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 999999,
            display: 'flex',
            flexDirection: 'column',
            gap: '0.65rem',
            width: '90%',
            maxWidth: '440px',
            pointerEvents: 'none',
          }}
        >
          {toasts.map((toast) => (
            <div
              key={toast.id}
              style={{
                pointerEvents: 'auto',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                padding: '0.85rem 1.15rem',
                borderRadius: '12px',
                background:
                  toast.type === 'success'
                    ? 'var(--btn-dark-bg)'
                    : toast.type === 'error'
                    ? 'var(--status-red-text)'
                    : 'var(--btn-dark-hover)',
                color: '#ffffff',
                border:
                  toast.type === 'success'
                    ? '1.5px solid #22c55e'
                    : toast.type === 'error'
                    ? '1.5px solid #ef4444'
                    : '1.5px solid #38bdf8',
                boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.4), 0 8px 10px -6px rgba(0, 0, 0, 0.3)',
                fontSize: '0.9rem',
                fontWeight: 600,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <span
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    width: '24px',
                    height: '24px',
                    borderRadius: '50%',
                    background:
                      toast.type === 'success'
                        ? '#22c55e'
                        : toast.type === 'error'
                        ? '#ef4444'
                        : '#38bdf8',
                    color: '#ffffff',
                    fontSize: '0.8rem',
                    fontWeight: 900,
                    flexShrink: 0,
                  }}
                >
                  {toast.type === 'success' ? '✓' : toast.type === 'error' ? '!' : 'i'}
                </span>
                <span>{toast.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                style={{
                  background: 'none',
                  border: 'none',
                  color: 'rgba(255, 255, 255, 0.7)',
                  cursor: 'pointer',
                  fontSize: '1.1rem',
                  padding: '0 0.25rem',
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      <Header
        title="HOẠT ĐỘNG ĐOÀN"
        activeSuperAdminTab={activeTab}
        onSelectSuperAdminTab={switchTab}
        superAdminBadges={{
          events: events.length,
          proposals: proposals.filter((p) => p.status === 'pending').length,
          ...(typeof finalReportsBadgeCount === 'number' ? { reports: finalReportsBadgeCount } : {}),
          officers: officers.length,
          rooms: rooms.length,
          units: unitsList.length,
          students: stats.students || students.length,
          delegates: delegates.filter((d) => d.status === 'active').length,
          blacklist: penalties.filter(isPenBlacklisted).length,
        }}
      />

      {/* MAIN DASHBOARD CONTENT */}
      <main className={styles.main}>
        <div className={styles.contentArea}>
            {/* Luxury Hero Banner */}
            {/* Admin Header Banner */}
            <div className={styles.heroBanner}>
              <div className={styles.heroLeft}>
                <h1 className={styles.heroTitle}>
                  <span className={styles.heroLine1}>Quản Trị Hệ Thống Sự Kiện Đoàn Học Viện Công Nghệ Bưu Chính Viễn Thông</span>
                  <span className={styles.heroLine2}>Cơ Sở Tại TP. Hồ Chí Minh</span>
                </h1>
              </div>

              <div className={styles.heroRight}>
                <div className={styles.heroQuickActions}>
                  <Link href="/admin/proposals/new" className={`${styles.heroBtn} ${styles.heroBtnPrimary}`}>
                    <PlusIcon size={15} />
                    <span>Trình Kế Hoạch Sự Kiện</span>
                  </Link>
                </div>
              </div>
            </div>

            {/* Global Statistics Cards (shown on operational sub-tabs; Overview has its own executive KPIs) */}
            {activeTab !== 'overview' && (
              <section className={styles.statsGrid}>
                <StatCard
                  title="Tổng sinh viên"
                  value={stats.students || students.length}
                  loading={statsLoading}
                  color="primary"
                  icon={<UsersIcon size={20} />}
                  subtitle="Dữ liệu sinh viên toàn trường"
                  onClick={() => switchTab('students')}
                  isActive={activeTab === 'students'}
                />
                <StatCard
                  title="Tổng sự kiện"
                  value={stats.events || events.length}
                  loading={statsLoading}
                  color="warning"
                  icon={<CalendarIcon size={20} />}
                  subtitle="Sự kiện Đoàn Thanh Niên hoạt động"
                  onClick={() => switchTab('events')}
                  isActive={activeTab === 'events'}
                />
                <StatCard
                  title="Lượt điểm danh"
                  value={stats.checkins}
                  loading={statsLoading}
                  color="success"
                  icon={<CheckCircleIcon size={20} />}
                  subtitle="Lượt quét minh chứng hợp lệ"
                  onClick={() => switchTab('events')}
                  isActive={activeTab === 'events'}
                />
              </section>
            )}

        {/* TAB 0: TỔNG QUAN ĐIỀU HÀNH */}
        {activeTab === 'overview' && (
          <div className={styles.tabContent}>
            <AdminOverviewDashboard onNavigateTab={switchTab} />
          </div>
        )}

        {/* TAB 1: QUẢN LÝ SỰ KIỆN */}
        {activeTab === 'events' && (
          <div className={styles.tabContent}>
            {/* Danh sách sự kiện & kế hoạch */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <CalendarIcon size={20} color="var(--text-brand)" />
                    Danh Sách Sự Kiện & Kế Hoạch Toàn Trường ({pendingProposals.length + filteredEvents.length})
                  </h2>
                  {selectedUnitFilter && (
                    <p className={styles.sectionSubtitle}>
                      Đang lọc hiển thị theo đơn vị: <strong style={{ color: 'var(--text-brand)' }}>{selectedUnitFilter}</strong>
                    </p>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                  {selectedUnitFilter && (
                    <button
                      type="button"
                      onClick={() => setSelectedUnitFilter(null)}
                      style={{
                        background: 'var(--tint-blue-bg)',
                        border: '1.5px solid var(--tint-blue-border)',
                        color: 'var(--text-brand)',
                        borderRadius: '8px',
                        padding: '0.4rem 0.85rem',
                        fontSize: '0.825rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Bỏ lọc đơn vị (Xem tất cả)
                    </button>
                  )}
                  {events.length > 0 && (
                    <button
                      type="button"
                      onClick={deleteAllEvents}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        padding: '0.5rem 0.85rem',
                        background: 'var(--tint-red-strong)',
                        color: 'var(--status-red-text)',
                        border: '1px solid var(--tint-red-border)',
                        borderRadius: '8px',
                        fontSize: '0.825rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <TrashIcon size={15} color="var(--status-red-text)" />
                      <span>Xóa Hết Sự Kiện ({events.length})</span>
                    </button>
                  )}
                  <Link
                    href="/office/admin?tab=support_events"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      padding: '0.5rem 1rem',
                      background: '#16a34a',
                      color: '#ffffff',
                      borderRadius: '8px',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    <PlusIcon size={16} />
                    <span>Tạo Sự Kiện Hỗ Trợ</span>
                  </Link>
                  <Link
                    href="/admin/proposals/new"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      padding: '0.5rem 1rem',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      borderRadius: '8px',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    <PlusIcon size={16} />
                    <span>Trình kế hoạch mới</span>
                  </Link>
                </div>
              </div>

              {/* Bộ lọc trạng thái kiểu Pills + Ô tìm kiếm sự kiện / kế hoạch */}
              <div className={styles.eventsFilterBar}>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setEventStatusFilter('all');
                      setEventsPage(1);
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      borderRadius: '8px',
                      border: '1px solid',
                      borderColor: eventStatusFilter === 'all' ? 'var(--pill-active-border, #18181b)' : 'var(--border-color)',
                      background: eventStatusFilter === 'all' ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-surface)',
                      color: eventStatusFilter === 'all' ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-secondary)',
                      fontSize: '0.84rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    Tất cả ({pendingProposals.length + filteredEvents.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEventStatusFilter('pending');
                      setEventsPage(1);
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      borderRadius: '20px',
                      border: '1.5px solid',
                      borderColor: eventStatusFilter === 'pending' ? '#d97706' : 'var(--tint-amber-border)',
                      background: eventStatusFilter === 'pending' ? '#d97706' : 'var(--tint-amber-bg)',
                      color: eventStatusFilter === 'pending' ? '#ffffff' : 'var(--status-amber-text)',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    Chờ duyệt ({pendingProposals.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEventStatusFilter('active');
                      setEventsPage(1);
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      borderRadius: '20px',
                      border: '1.5px solid',
                      borderColor: eventStatusFilter === 'active' ? '#16a34a' : 'var(--tint-green-border)',
                      background: eventStatusFilter === 'active' ? '#16a34a' : 'var(--tint-green-bg)',
                      color: eventStatusFilter === 'active' ? '#ffffff' : 'var(--status-green-text)',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    Đang mở ({filteredEvents.filter((ev) => getEffectiveEventStatus(ev) === 'active').length})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEventStatusFilter('closed');
                      setEventsPage(1);
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      borderRadius: '20px',
                      border: '1.5px solid',
                      borderColor: eventStatusFilter === 'closed' ? '#475569' : 'var(--border-color)',
                      background: eventStatusFilter === 'closed' ? '#475569' : 'var(--bg-subtle)',
                      color: eventStatusFilter === 'closed' ? '#ffffff' : 'var(--text-muted)',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    Đã đóng ({filteredEvents.filter((ev) => getEffectiveEventStatus(ev) === 'closed').length})
                  </button>
                </div>

                {/* Ô tìm kiếm sự kiện / kế hoạch */}
                <div className={styles.eventSearchWrapper}>
                  <span className={styles.eventSearchIcon} aria-hidden="true">
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                  </span>
                  <input
                    type="text"
                    value={eventSearchQuery}
                    onChange={(e) => {
                      setEventSearchQuery(e.target.value);
                      setEventsPage(1);
                    }}
                    placeholder="Tìm tên sự kiện, đơn vị (LCĐ/CLB), phòng, email, ngày..."
                    aria-label="Tìm kiếm sự kiện và kế hoạch"
                    className={styles.eventSearchInput}
                  />
                  {eventSearchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setEventSearchQuery('');
                        setEventsPage(1);
                      }}
                      title="Xóa từ khóa tìm kiếm"
                      aria-label="Xóa từ khóa tìm kiếm"
                      className={styles.eventSearchClearBtn}
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>
              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ width: '32%', minWidth: '280px' }}>Tên sự kiện / Kế hoạch</th>
                      <th style={{ width: '19%', minWidth: '190px' }}>Thời gian & Địa điểm</th>
                      <th style={{ width: '14%', minWidth: '150px' }}>Trạng thái</th>
                      <th style={{ width: '35%', minWidth: '400px' }}>Ban quản trị & Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {eventsLoading && proposalsLoading ? (
                      <tr>
                        <td colSpan={4} className={styles.emptyState} style={{ padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', color: 'var(--text-muted)' }}>
                            <div className={styles.tableSpinner}></div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Đang tải danh sách sự kiện & kế hoạch...</span>
                          </div>
                        </td>
                      </tr>
                    ) : (
                      <>
                        {/* 1. HỒ SƠ CHỜ DUYỆT (Chỉ hiện ở trang 1 khi xem 'all', hoặc khi chọn filter 'pending') */}
                        {((eventStatusFilter === 'all' && safeEventsPage === 1) || eventStatusFilter === 'pending') &&
                          pendingProposals.map((p) => (
                            <tr
                              key={`prop-${p.id}`}
                              style={{ background: 'var(--tint-amber-bg)' }}
                              className={styles.clickableRow}
                              onClick={() => router.push(`/admin/proposals/${p.id}`)}
                              title="Bấm vào để xem hồ sơ kế hoạch"
                            >
                              <td>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                                  <Link
                                    href={`/admin/proposals/${p.id}`}
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '0.4rem',
                                      color: 'var(--text-brand-strong)',
                                      fontWeight: 800,
                                      fontSize: '0.975rem',
                                      textDecoration: 'none',
                                    }}
                                    className={styles.eventName}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <span>{p.title}</span>
                                    <span style={{ fontSize: '0.85rem', color: 'var(--text-brand)' }}>➔</span>
                                  </Link>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', fontSize: '0.775rem', color: 'var(--text-muted)' }}>
                                    <span style={{ padding: '0.15rem 0.5rem', background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', borderRadius: '4px', fontWeight: 700 }}>
                                      {p.organization_unit}
                                    </span>
                                  </div>
                                </div>
                              </td>
                              <td>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.825rem' }}>
                                  <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>
                                    {p.end_date && p.end_date !== p.start_date
                                      ? `${formatVNDateStr(p.start_date)} → ${formatVNDateStr(p.end_date)}`
                                      : formatVNDateStr(p.start_date)}
                                    {` (${p.start_time?.slice(0, 5) || '07:30'} – ${p.end_time?.slice(0, 5) || '11:30'})`}
                                  </span>
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', color: 'var(--text-secondary)', fontSize: '0.8rem' }}>
                                    <MapPinIcon size={13} color="var(--text-muted)" />
                                    <span>{p.room_name && p.room_name !== 'Không mượn' ? p.room_name : 'Chưa chọn địa điểm'} • {p.total_count} người</span>
                                  </span>
                                </div>
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    padding: '0.35rem 0.75rem',
                                    background: 'var(--tint-amber-bg)',
                                    color: 'var(--status-amber-text)',
                                    border: '1.5px solid var(--tint-amber-border)',
                                    borderRadius: '20px',
                                    fontSize: '0.78rem',
                                    fontWeight: 700,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {getStageLabel(p.current_stage)}
                                </span>
                              </td>
                              <td onClick={(e) => e.stopPropagation()}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', width: '100%' }}>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', alignItems: 'flex-start' }}>
                                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '6px', fontSize: '0.8rem', color: 'var(--text-secondary)', maxWidth: '260px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={p.created_by}>
                                      {p.created_by}
                                    </span>
                                    <span style={{ fontSize: '0.72rem', color: 'var(--text-subtle)' }}>Người lập hồ sơ</span>
                                  </div>

                                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexShrink: 0 }}>
                                    <button
                                      type="button"
                                      onClick={() => approveProposal(p.id)}
                                      style={{
                                        padding: '0.45rem 0.8rem',
                                        background: '#16a34a',
                                        color: '#ffffff',
                                        border: 'none',
                                        borderRadius: '8px',
                                        fontSize: '0.8rem',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        whiteSpace: 'nowrap',
                                        transition: 'all 0.15s ease',
                                      }}
                                    >
                                      Duyệt
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => rejectProposal(p.id)}
                                      style={{
                                        padding: '0.45rem 0.8rem',
                                        background: 'var(--tint-red-bg)',
                                        color: 'var(--status-red-text)',
                                        border: '1.5px solid var(--tint-red-border)',
                                        borderRadius: '8px',
                                        fontSize: '0.8rem',
                                        fontWeight: 700,
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        whiteSpace: 'nowrap',
                                        transition: 'all 0.15s ease',
                                      }}
                                    >
                                      Từ chối
                                    </button>
                                    <Link
                                      href={`/admin/proposals/${p.id}`}
                                      style={{
                                        padding: '0.45rem 0.85rem',
                                        borderRadius: '8px',
                                        border: '1.5px solid var(--tint-blue-border)',
                                        background: 'var(--tint-blue-bg)',
                                        color: 'var(--text-brand)',
                                        fontSize: '0.8rem',
                                        fontWeight: 700,
                                        textDecoration: 'none',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '0.35rem',
                                        whiteSpace: 'nowrap',
                                        transition: 'all 0.15s ease',
                                      }}
                                    >
                                      <span>Hồ Sơ</span>
                                      <span>➔</span>
                                    </Link>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          ))}

                        {/* 2. SỰ KIỆN ĐÃ DUYỆT (Khi chọn filter 'all', 'active', hoặc 'closed') */}
                        {eventStatusFilter !== 'pending' &&
                          paginatedEvents.map((event) => {
                              const startDate = event.event_date ? String(event.event_date).split('T')[0] : '';
                              const effectiveEnd = getEffectiveEndDate(event);
                              const endDate = effectiveEnd?.date
                                ? String(effectiveEnd.date).split('T')[0]
                                : event.end_date
                                ? String(event.end_date).split('T')[0]
                                : '';
                              const displayStartTime = event.start_time?.slice(0, 5) || '08:00';
                              const displayEndTime = (effectiveEnd?.endTime || event.end_time)?.slice(0, 5) || '22:00';
                              const sessionCount = Array.isArray(event.sessions) ? event.sessions.length : 0;
                              const linkedProp = proposals.find((p) => (p as any).created_event_id === event.event_id);
                              const displayLocation = resolveEventDisplayLocation({
                                location: event.location,
                                room_name: event.room_name || linkedProp?.room_name,
                                sessions: event.sessions,
                              });

                              return (
                              <tr
                                key={event.event_id}
                                onClick={() => router.push(`/admin/events/${event.event_id}`)}
                                className={styles.clickableRow}
                                title="Bấm vào dòng này để mở trang quản trị sự kiện"
                              >
                                <td>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                                    <Link
                                      href={`/admin/events/${event.event_id}`}
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '0.4rem',
                                        color: 'var(--text-brand-strong)',
                                        fontWeight: 800,
                                        fontSize: '0.975rem',
                                        textDecoration: 'none',
                                      }}
                                      className={styles.eventName}
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      <span>{event.event_name}</span>
                                      <span style={{ fontSize: '0.85rem', color: 'var(--text-brand)' }}>➔</span>
                                    </Link>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', fontSize: '0.775rem', color: 'var(--text-muted)' }}>
                                      <span style={{ padding: '0.15rem 0.5rem', background: 'var(--tint-blue-bg)', color: 'var(--text-brand-strong)', borderRadius: '4px', fontWeight: 600 }}>
                                        Sự kiện chính thức
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.825rem' }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', fontWeight: 700, color: 'var(--text-primary)' }}>
                                      <span>
                                        {startDate && endDate && endDate !== startDate
                                          ? `${formatVNDateStr(startDate)} → ${formatVNDateStr(endDate)}`
                                          : startDate
                                          ? formatVNDateStr(startDate)
                                          : 'Hôm nay'}
                                      </span>
                                      {sessionCount > 1 && (
                                        <span style={{ fontSize: '0.7rem', padding: '1px 6px', borderRadius: '999px', background: 'var(--tint-blue-bg)', color: 'var(--text-brand)', fontWeight: 700 }}>
                                          {sessionCount} ca
                                        </span>
                                      )}
                                    </div>
                                    <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                                      {displayStartTime} – {displayEndTime}
                                    </span>
                                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.78rem', color: displayLocation ? 'var(--text-body)' : 'var(--text-subtle)' }}>
                                      <MapPinIcon size={13} color={displayLocation ? 'var(--text-primary)' : '#94a3b8'} />
                                      <span style={{ fontWeight: displayLocation ? 600 : 400, fontStyle: displayLocation ? 'normal' : 'italic' }}>
                                        {displayLocation || 'Chưa cập nhật địa điểm'}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td onClick={(e) => e.stopPropagation()}>
                                  {(() => {
                                    const isPast = isEventPastDeadline(event);
                                    const effectiveStatus = getEffectiveEventStatus(event);
                                    const lifecycle = getEventLifecycleState(event);
                                    const earliest = getEarliestCheckinTime(event, 15);

                                    return (
                                      <button
                                        onClick={() => toggleEventStatus(event.event_id, effectiveStatus)}
                                        className={`${styles.statusBadge} ${
                                          lifecycle === 'upcoming'
                                            ? styles.statusPending
                                            : effectiveStatus === 'active'
                                            ? styles.statusActive
                                            : styles.statusClosed
                                        }`}
                                        style={
                                          lifecycle === 'upcoming'
                                            ? { background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', borderColor: 'var(--tint-amber-border)' }
                                            : undefined
                                        }
                                        title={
                                          lifecycle === 'upcoming'
                                            ? `Sắp diễn ra lúc ${event.start_time?.slice(0, 5)}. Cổng mở lúc ${earliest}. Nhấn để đóng sự kiện.`
                                            : isPast
                                            ? 'Sự kiện đã hết thời gian (tự động đóng sau 1 giờ)'
                                            : 'Nhấn để Bật/Tắt trạng thái sự kiện'
                                        }
                                      >
                                        <span
                                          className={
                                            lifecycle === 'upcoming'
                                              ? styles.dotPending
                                              : effectiveStatus === 'active'
                                              ? styles.dotActive
                                              : styles.dotClosed
                                          }
                                          style={lifecycle === 'upcoming' ? { background: '#f59e0b' } : undefined}
                                        ></span>
                                        {lifecycle === 'upcoming'
                                          ? `Sắp diễn ra (${earliest || '15p'})`
                                          : effectiveStatus === 'active'
                                          ? 'Đang mở'
                                          : 'Đã đóng'}
                                      </button>
                                    );
                                  })()}
                                </td>
                                <td onClick={(e) => e.stopPropagation()}>
                                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem', width: '100%' }}>
                                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', alignItems: 'flex-start' }}>
                                      {(event as any).event_roles && (event as any).event_roles.length > 0 ? (
                                        <details style={{ width: '100%' }}>
                                          <summary style={{ cursor: 'pointer', listStyle: 'none', fontSize: '0.775rem', color: 'var(--text-brand-strong)', fontWeight: 600, userSelect: 'none', display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                                            Admin đã gán
                                            <span style={{ background: 'var(--tint-blue-strong)', padding: '1px 7px', borderRadius: '10px', fontSize: '0.7rem', fontWeight: 700 }}>{(event as any).event_roles.length}</span>
                                            <span style={{ fontSize: '0.65rem', color: 'var(--text-subtle)' }}>▼</span>
                                          </summary>
                                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', marginTop: '0.35rem' }}>
                                            {(event as any).event_roles.map((r: any) => (
                                              <span key={r.id} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.5rem', background: 'var(--tint-blue-bg)', border: '1px solid var(--tint-blue-border)', borderRadius: '6px', fontSize: '0.775rem', color: 'var(--text-brand-strong)', maxWidth: '160px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                                {r.email}
                                                <button 
                                                  onClick={() => removeAdmin(event.event_id, r.id, r.email)} 
                                                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--status-red-text)', fontWeight: 'bold', padding: '0 2px' }} 
                                                  title="Thu hồi quyền"
                                                >
                                                  ×
                                                </button>
                                              </span>
                                            ))}
                                          </div>
                                        </details>
                                      ) : (
                                        <span style={{ fontSize: '0.775rem', color: 'var(--text-subtle)' }}>Chưa gán Admin</span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => {
                                          setAssignModalEvent(event);
                                          setSelectedUnitCode('LCD_CNTT');
                                          const defaultUnit = OFFICIAL_UNITS.find((u) => u.code === 'LCD_CNTT');
                                          setCustomEmail(defaultUnit ? defaultUnit.email : '');
                                          setSelectedRoleType('event_admin');
                                        }}
                                        className={styles.actionButton}
                                        style={{ fontSize: '0.75rem', padding: '0.25rem 0.6rem' }}
                                      >
                                        + Gán Admin Đơn Vị
                                      </button>
                                    </div>

                                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexShrink: 0 }}>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setEditEventModal({
                                            event_id: event.event_id,
                                            event_name: event.event_name || '',
                                            event_date: startDate,
                                            end_date: endDate || startDate,
                                            start_time: displayStartTime,
                                            end_time: displayEndTime,
                                            location: displayLocation || '',
                                            sessionsCount: sessionCount,
                                          })
                                        }
                                        style={{
                                          padding: '0.45rem 0.75rem',
                                          borderRadius: '8px',
                                          border: '1.5px solid var(--border-strong)',
                                          background: 'var(--bg-surface)',
                                          color: 'var(--text-body)',
                                          fontSize: '0.8rem',
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '0.3rem',
                                          whiteSpace: 'nowrap',
                                          transition: 'all 0.15s ease',
                                        }}
                                        title="Cập nhật nhanh thời gian kết thúc & địa điểm"
                                      >
                                        <PencilIcon size={13} />
                                        <span>Sửa</span>
                                      </button>

                                      <Link
                                        href={`/admin/events/${event.event_id}`}
                                        style={{
                                          padding: '0.45rem 0.85rem',
                                          borderRadius: '8px',
                                          border: '1.5px solid var(--tint-blue-border)',
                                          background: 'var(--tint-blue-bg)',
                                          color: 'var(--text-brand)',
                                          fontSize: '0.8rem',
                                          fontWeight: 700,
                                          textDecoration: 'none',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '0.35rem',
                                          whiteSpace: 'nowrap',
                                          transition: 'all 0.15s ease',
                                        }}
                                        title={`Vào trang quản trị sự kiện "${event.event_name}"`}
                                      >
                                        <span>Vào Sự Kiện</span>
                                        <span>➔</span>
                                      </Link>

                                      <button
                                        type="button"
                                        onClick={() => handleDeleteEvent(event.event_id, event.event_name)}
                                        style={{
                                          padding: '0.45rem 0.8rem',
                                          borderRadius: '8px',
                                          border: '1.5px solid var(--tint-red-border)',
                                          background: 'var(--tint-red-bg)',
                                          color: 'var(--status-red-text)',
                                          fontSize: '0.8rem',
                                          fontWeight: 700,
                                          cursor: 'pointer',
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '0.35rem',
                                          whiteSpace: 'nowrap',
                                          transition: 'all 0.15s ease',
                                        }}
                                        title={`Xóa sự kiện "${event.event_name}"`}
                                      >
                                        <TrashIcon size={14} />
                                        <span>Xóa</span>
                                      </button>
                                    </div>
                                  </div>
                                </td>
                              </tr>
                              );
                            })}

                        {/* Empty state check across both pendingProposals and filteredEvents */}
                        {((eventStatusFilter === 'pending' && pendingProposals.length === 0) ||
                          (eventStatusFilter === 'active' && filteredEvents.filter((ev) => getEffectiveEventStatus(ev) === 'active').length === 0) ||
                          (eventStatusFilter === 'closed' && filteredEvents.filter((ev) => getEffectiveEventStatus(ev) === 'closed').length === 0) ||
                          (eventStatusFilter === 'all' && pendingProposals.length === 0 && filteredEvents.length === 0)) && (
                          <tr>
                            <td colSpan={4} className={styles.emptyState}>
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.6rem' }}>
                                <span>
                                  Không có sự kiện hoặc kế hoạch nào {selectedUnitFilter ? `của đơn vị ${selectedUnitFilter} ` : ''}
                                  {eventSearchQuery.trim() ? `khớp với từ khóa "${eventSearchQuery.trim()}"` : 'phù hợp bộ lọc'}
                                </span>
                                {eventSearchQuery.trim() && (
                                  <button
                                    type="button"
                                    onClick={() => {
                        setEventSearchQuery('');
                        setEventsPage(1);
                      }}
                                    style={{
                                      padding: '0.35rem 0.85rem',
                                      borderRadius: '8px',
                                      border: '1.5px solid var(--tint-blue-border)',
                                      background: 'var(--tint-blue-bg)',
                                      color: 'var(--text-brand)',
                                      fontSize: '0.825rem',
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Xóa từ khóa tìm kiếm
                                  </button>
                                )}
                              </div>
                            </td>
                          </tr>
                        )}
                      </>
                    )}
                  </tbody>
                </table>
              </div>
              {eventStatusFilter !== 'pending' && (
                <PaginationBar
                  currentPage={safeEventsPage}
                  totalItems={visibleEvents.length}
                  pageSize={eventsPageSize}
                  onPageChange={setEventsPage}
                  onPageSizeChange={setEventsPageSize}
                  pageSizeOptions={[20, 40, 80]}
                  itemLabel="sự kiện"
                />
              )}
            </section>
          </div>
        )}

        {/* TAB 2: DUYỆT KẾ HOẠCH ĐA TẦNG */}
        {activeTab === 'proposals' && (
          <div className={styles.tabContent}>
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <ShieldCheckIcon size={20} color="var(--status-amber-text)" />
                    Danh Sách Kế Hoạch Trình Duyệt ({filteredProposals.length})
                  </h2>
                  {selectedUnitFilter && (
                    <p className={styles.sectionSubtitle}>
                      Đang lọc kế hoạch của đơn vị: <strong style={{ color: 'var(--status-amber-text)' }}>{selectedUnitFilter}</strong>
                    </p>
                  )}
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center' }}>
                  {selectedUnitFilter && (
                    <button
                      type="button"
                      onClick={() => setSelectedUnitFilter(null)}
                      style={{
                        background: 'var(--tint-amber-bg)',
                        border: '1px solid var(--tint-amber-border)',
                        color: 'var(--status-amber-text)',
                        borderRadius: '8px',
                        padding: '0.4rem 0.85rem',
                        fontSize: '0.825rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Bỏ lọc đơn vị
                    </button>
                  )}
                  <Link
                    href="/office/admin?tab=support_events"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      padding: '0.5rem 1rem',
                      background: '#16a34a',
                      color: '#ffffff',
                      borderRadius: '8px',
                      fontSize: '0.85rem',
                      fontWeight: 700,
                      textDecoration: 'none',
                    }}
                  >
                    <PlusIcon size={16} />
                    <span>Tạo Sự Kiện Hỗ Trợ</span>
                  </Link>
                  <Link
                    href="/admin/proposals/new"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                      padding: '0.5rem 1rem',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      borderRadius: '8px',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      textDecoration: 'none',
                    }}
                  >
                    <PlusIcon size={16} />
                    <span>Trình kế hoạch mới</span>
                  </Link>
                </div>
              </div>

              {/* Bộ lọc trạng thái kế hoạch */}
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.75rem', marginBottom: '1.25rem' }}>
                <button
                  type="button"
                  onClick={() => {
                    setProposalStatusFilter('all');
                    setProposalsPage(1);
                  }}
                  style={{
                    padding: '0.4rem 0.85rem',
                    borderRadius: '8px',
                    border: '1px solid',
                    borderColor: proposalStatusFilter === 'all' ? 'var(--pill-active-border, #18181b)' : 'var(--border-color)',
                    background: proposalStatusFilter === 'all' ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-surface)',
                    color: proposalStatusFilter === 'all' ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-secondary)',
                    fontSize: '0.825rem',
                    fontWeight: 600,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  Tất cả ({proposalCounts.all})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProposalStatusFilter('pending');
                    setProposalsPage(1);
                  }}
                  style={{
                    padding: '0.4rem 0.85rem',
                    borderRadius: '20px',
                    border: '1.5px solid',
                    borderColor: proposalStatusFilter === 'pending' ? '#d97706' : 'var(--tint-amber-border)',
                    background: proposalStatusFilter === 'pending' ? '#d97706' : 'var(--tint-amber-bg)',
                    color: proposalStatusFilter === 'pending' ? '#ffffff' : 'var(--status-amber-text)',
                    fontSize: '0.825rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  Chờ duyệt ({proposalCounts.pending})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProposalStatusFilter('active');
                    setProposalsPage(1);
                  }}
                  style={{
                    padding: '0.4rem 0.85rem',
                    borderRadius: '20px',
                    border: '1.5px solid',
                    borderColor: proposalStatusFilter === 'active' ? '#16a34a' : 'var(--tint-green-border)',
                    background: proposalStatusFilter === 'active' ? '#16a34a' : 'var(--tint-green-bg)',
                    color: proposalStatusFilter === 'active' ? '#ffffff' : 'var(--status-green-text)',
                    fontSize: '0.825rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  Đang mở sự kiện ({proposalCounts.active})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setProposalStatusFilter('closed');
                    setProposalsPage(1);
                  }}
                  style={{
                    padding: '0.4rem 0.85rem',
                    borderRadius: '20px',
                    border: '1.5px solid',
                    borderColor: proposalStatusFilter === 'closed' ? '#475569' : 'var(--border-color)',
                    background: proposalStatusFilter === 'closed' ? '#475569' : 'var(--bg-subtle)',
                    color: proposalStatusFilter === 'closed' ? '#ffffff' : 'var(--text-muted)',
                    fontSize: '0.825rem',
                    fontWeight: 700,
                    cursor: 'pointer',
                    transition: 'all 0.15s ease',
                  }}
                >
                  Đã kết thúc / Đóng ({proposalCounts.closed})
                </button>
              </div>

              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th style={{ minWidth: '220px' }}>Chương trình & Đơn vị</th>
                      <th style={{ minWidth: '190px' }}>Thời gian & Quy mô</th>
                      <th style={{ minWidth: '160px' }}>Địa điểm</th>
                      <th style={{ minWidth: '170px', textAlign: 'center' }}>Trạng thái</th>
                      <th style={{ minWidth: '140px', textAlign: 'right' }}>Thao tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proposalsLoading ? (
                      <tr>
                        <td colSpan={5} className={styles.emptyState} style={{ padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', color: 'var(--text-muted)' }}>
                            <div className={styles.tableSpinner}></div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Đang tải danh sách kế hoạch sự kiện...</span>
                          </div>
                        </td>
                      </tr>
                    ) : filteredProposals.length === 0 ? (
                      <tr><td colSpan={5} className={styles.emptyState}>Không có kế hoạch nào phù hợp bộ lọc</td></tr>
                    ) : (
                      paginatedProposals.map((p) => (
                        <tr key={p.id}>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
                              <Link
                                href={`/admin/proposals/${p.id}`}
                                style={{
                                  fontWeight: 800,
                                  color: 'var(--text-brand-strong)',
                                  textDecoration: 'none',
                                  fontSize: '0.925rem',
                                  lineHeight: 1.35,
                                }}
                              >
                                {p.title}
                              </Link>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                  <span style={{ fontWeight: 600, color: 'var(--text-body)' }}>{p.organization_unit}</span>
                                  <span style={{ color: '#cbd5e1' }}>•</span>
                                  <span>{p.created_by}</span>
                                  {isSafeExternalUrl(p.plan_url) && (
                                    <>
                                      <span style={{ color: '#cbd5e1' }}>•</span>
                                      <a
                                        href={p.plan_url!}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        style={{
                                          display: 'inline-flex',
                                          alignItems: 'center',
                                          gap: '0.2rem',
                                          color: 'var(--text-brand)',
                                          fontWeight: 700,
                                          textDecoration: 'none',
                                          background: 'var(--tint-blue-bg)',
                                          border: '1px solid var(--tint-blue-border)',
                                          borderRadius: '6px',
                                          padding: '1px 6px',
                                          fontSize: '0.75rem',
                                        }}
                                      >
                                        <span>File Kế Hoạch ↗</span>
                                      </a>
                                    </>
                                  )}
                                </div>
                              </div>
                            </td>
                          <td>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.85rem' }}>
                              <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                                {new Date(p.start_date).toLocaleDateString('vi-VN')} ({p.start_time.slice(0, 5)} - {p.end_time.slice(0, 5)})
                              </span>
                              <span style={{ color: 'var(--status-green-text)', fontWeight: 700, fontSize: '0.8rem' }}>
                                {p.total_count} người ({p.participant_count} SV, {p.volunteer_count} CTV)
                              </span>
                            </div>
                          </td>
                          <td>
                            <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--text-body)' }}>
                              {p.room_name || 'Hội trường / Phòng họp'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            {(() => {
                              const displayStatus = getProposalDisplayStatus(p);
                              return (
                                <span
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: '0.35rem',
                                    padding: '0.4rem 0.85rem',
                                    background: displayStatus.badgeBg,
                                    color: displayStatus.badgeColor,
                                    border: `1.5px solid ${displayStatus.badgeBorder || 'var(--border-color)'}`,
                                    borderRadius: '20px',
                                    fontSize: '0.78rem',
                                    fontWeight: 700,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {displayStatus.label}
                                </span>
                              );
                            })()}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: '0.5rem', alignItems: 'center', justifyContent: 'flex-end' }}>
                              {p.status === 'pending' && (
                                <>
                                  <button
                                    onClick={() => approveProposal(p.id)}
                                    style={{
                                      padding: '0.4rem 0.75rem',
                                      background: '#16a34a',
                                      color: 'white',
                                      border: 'none',
                                      borderRadius: '8px',
                                      fontWeight: 700,
                                      fontSize: '0.8rem',
                                      cursor: 'pointer',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    Duyệt cấp này
                                  </button>
                                  <button
                                    onClick={() => rejectProposal(p.id)}
                                    style={{
                                      padding: '0.4rem 0.75rem',
                                      background: 'var(--tint-red-strong)',
                                      color: 'var(--status-red-text)',
                                      border: '1px solid var(--tint-red-border)',
                                      borderRadius: '8px',
                                      fontWeight: 700,
                                      fontSize: '0.8rem',
                                      cursor: 'pointer',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    Từ chối
                                  </button>
                                </>
                              )}
                              <Link
                                href={`/admin/proposals/${p.id}`}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.25rem',
                                  padding: '0.4rem 0.75rem',
                                  background: 'var(--tint-blue-bg)',
                                  color: 'var(--text-brand)',
                                  border: '1px solid var(--tint-blue-border)',
                                  borderRadius: '8px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                  textDecoration: 'none',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                Xem tiến độ ➔
                              </Link>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
              <PaginationBar
                currentPage={safeProposalsPage}
                totalItems={filteredProposals.length}
                pageSize={proposalsPageSize}
                onPageChange={setProposalsPage}
                onPageSizeChange={setProposalsPageSize}
                pageSizeOptions={[20, 40, 80]}
                itemLabel="kế hoạch"
              />
            </section>
          </div>
        )}

        {/* TAB: DUYỆT BÁO CÁO TỔNG KẾT */}
        {activeTab === 'reports' && (
          <div className={styles.tabContent}>
            <section className={styles.section}>
              <FinalReportsTab onBadgeCountChange={handleFinalReportsBadgeChange} />
            </section>
          </div>
        )}

        {/* TAB: CÁN BỘ & PHÂN QUYỀN ĐA TÀI KHOẢN */}
        {activeTab === 'officers' && (
          <div className={styles.tabContent}>
            {/* Form Cấp Quyền Cán Bộ Mới Card */}
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '16px',
                border: '1.5px solid var(--border-strong)',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
                padding: '1.25rem 1.5rem',
                marginBottom: '1.5rem',
              }}
            >
              <div style={{ marginBottom: '1rem' }}>
                <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', background: 'var(--tint-red-strong)', color: 'var(--status-red-text)', padding: '0.2rem 0.55rem', borderRadius: '6px', fontSize: '0.72rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <ShieldCheckIcon size={13} color="var(--status-red-text)" /> Phân Quyền Cán Bộ
                </div>
                <h2 style={{ fontSize: '1.15rem', fontWeight: 800, color: 'var(--text-primary)', margin: '0.35rem 0 0.15rem' }}>
                  Thêm & Gán Quyền Cán Bộ / Ban Chấp Hành
                </h2>
                <p style={{ margin: 0, fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.35 }}>
                  Cấp quyền cho cán bộ, chuyên viên các phòng ban, Bí thư/Phó Bí thư LCĐ, Tổ Bảo vệ sử dụng tài khoản Google (@ptithcm.edu.vn hoặc @student.ptithcm.edu.vn)
                </p>
              </div>

              <form onSubmit={grantOfficerRole} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem', alignItems: 'flex-end' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                    Email Cán Bộ / Sinh Viên *
                  </label>
                  <input
                    type="email"
                    required
                    placeholder="VD: nguyenvana@ptithcm.edu.vn"
                    value={officerEmail}
                    onChange={(e) => {
                      const val = e.target.value;
                      setOfficerEmail(val);
                      const matched = students.find((s) => s.email?.toLowerCase() === val.trim().toLowerCase());
                      if (matched && !officerFullName) {
                        setOfficerFullName(matched.full_name || '');
                      }
                    }}
                    onBlur={() => {
                      if (officerEmail && !officerEmail.includes('@')) {
                        const formatted = `${officerEmail.trim().toLowerCase()}@student.ptithcm.edu.vn`;
                        setOfficerEmail(formatted);
                        const matched = students.find((s) => s.email?.toLowerCase() === formatted);
                        if (matched && !officerFullName) {
                          setOfficerFullName(matched.full_name || '');
                        }
                      }
                    }}
                    style={{
                      width: '100%',
                      height: '40px',
                      padding: '0 0.75rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '0.875rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                    Họ và Tên Cán Bộ
                  </label>
                  <input
                    type="text"
                    placeholder="VD: Nguyễn Văn A (Để trống tự lấy)"
                    value={officerFullName}
                    onChange={(e) => setOfficerFullName(e.target.value)}
                    style={{
                      width: '100%',
                      height: '40px',
                      padding: '0 0.75rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '0.875rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                    Cấp Quyền / Vai Trò *
                  </label>
                  <select
                    value={officerRoleTier}
                    onChange={(e) => setOfficerRoleTier(e.target.value as UserTier)}
                    style={{
                      width: '100%',
                      height: '40px',
                      padding: '0 0.75rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '0.825rem',
                      fontWeight: 700,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  >
                    <option value="youth_union">Đoàn Thanh Niên Học Viện</option>
                    <option value="ctsv">Phòng Công Tác Sinh Viên (CTSV)</option>
                    <option value="facility">Phòng Tổ Chức - Hành Chính - Quản Trị (TC-HC-QT)</option>
                    <option value="security">Tổ Bảo Vệ (Quản Lý & Bàn Giao Chìa Khóa)</option>
                    <option value="office_admin">Admin Văn phòng Đoàn (Trực VP & Mượn dụng cụ)</option>
                    <option value="event_admin">Ban Chủ Nhiệm / Trợ Lý Khoa & Ban Chấp Hành LCĐ / CLB</option>
                    <option value="super_admin">Super Admin (Toàn Quyền Quản Trị)</option>
                  </select>
                </div>

                {officerRoleTier === 'event_admin' && (
                  <div>
                    <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                      Chọn Khoa Đào Tạo / Đơn Vị LCĐ / CLB Phụ Trách *
                    </label>
                    <select
                      value={officerUnitCode}
                      onChange={(e) => setOfficerUnitCode(e.target.value)}
                      style={{
                        width: '100%',
                        height: '40px',
                        padding: '0 0.75rem',
                        border: '1.5px solid var(--border-strong)',
                        borderRadius: '8px',
                        fontSize: '0.825rem',
                        fontWeight: 600,
                        color: 'var(--text-primary)',
                        background: 'var(--bg-subtle)',
                        outline: 'none',
                        boxSizing: 'border-box',
                      }}
                    >
                      <optgroup label="Khoa Đào Tạo (5 Khoa)">
                        {ACADEMIC_FACULTIES.map((k) => (
                          <option key={k.code} value={k.code}>
                            {k.name} ({k.code})
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Liên Chi Đoàn Khoa (8 LCĐ)">
                        {unitsList.filter(u => u.type.includes('LCĐ') || u.code.startsWith('LCD_')).map((u) => (
                          <option key={u.code} value={u.code}>
                            {u.name} ({u.code})
                          </option>
                        ))}
                      </optgroup>
                      <optgroup label="Câu Lạc Bộ / Đội / Nhóm (16 CLB)">
                        {unitsList.filter(u => !u.type.includes('LCĐ') && !u.code.startsWith('LCD_') && !u.type.includes('Đoàn')).map((u) => (
                          <option key={u.code} value={u.code}>
                            {u.name} ({u.code})
                          </option>
                        ))}
                      </optgroup>
                      <option value="__NEW_CUSTOM__">+ Thêm Đơn Vị / LCĐ / Khoa Mới...</option>
                    </select>
                  </div>
                )}

                {officerRoleTier === 'event_admin' && officerUnitCode === '__NEW_CUSTOM__' && (
                  <>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-brand)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Mã Đơn Vị Mới (VD: LCD_AI) *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="VD: LCD_AI"
                        value={customUnitCode}
                        onChange={(e) => setCustomUnitCode(e.target.value.toUpperCase())}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 700,
                          color: 'var(--text-brand-strong)',
                          background: 'var(--tint-blue-bg)',
                          outline: 'none',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-brand)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Tên Đơn Vị / LCĐ Mới *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="VD: LCĐ Khoa Trí Tuệ Nhân Tạo"
                        value={customUnitName}
                        onChange={(e) => setCustomUnitName(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--tint-blue-bg)',
                          outline: 'none',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-brand)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Phân Loại Đơn Vị
                      </label>
                      <select
                        value={customUnitType}
                        onChange={(e) => setCustomUnitType(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.825rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--tint-blue-bg)',
                          outline: 'none',
                          boxSizing: 'border-box',
                        }}
                      >
                        <option value="Liên Chi Đoàn (LCĐ)">Liên Chi Đoàn (LCĐ)</option>
                        <option value="Câu Lạc Bộ Học Thuật">Câu Lạc Bộ Học Thuật</option>
                        <option value="Câu Lạc Bộ Kỹ Năng">Câu Lạc Bộ Kỹ Năng</option>
                        <option value="Đội / Nhóm Sinh Viên">Đội / Nhóm Sinh Viên</option>
                        <option value="Khoa Đào Tạo">Khoa Đào Tạo</option>
                      </select>
                    </div>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-brand)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Email Đơn Vị (Tùy chọn)
                      </label>
                      <input
                        type="email"
                        placeholder="VD: lcdai@student.ptithcm.edu.vn"
                        value={customUnitEmail}
                        onChange={(e) => setCustomUnitEmail(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--tint-blue-bg)',
                          outline: 'none',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>
                  </>
                )}

                <div>
                  <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                    Chức Vụ / Ghi Chú Phân Công
                  </label>
                  <input
                    type="text"
                    placeholder="VD: Bí thư LCĐ, Chuyên viên CTSV, Tổ trưởng bảo vệ..."
                    value={officerNotes}
                    onChange={(e) => setOfficerNotes(e.target.value)}
                    style={{
                      width: '100%',
                      height: '40px',
                      padding: '0 0.75rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '0.875rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'flex-end' }}>
                  <button
                    type="submit"
                    disabled={grantingOfficer}
                    style={{
                      width: '100%',
                      height: '40px',
                      padding: '0 1rem',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontWeight: 600,
                      fontSize: '0.875rem',
                      cursor: grantingOfficer ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.4rem',
                    }}
                  >
                    <PlusIcon size={15} />
                    <span>{grantingOfficer ? 'Đang cấp...' : 'Gán quyền cán bộ'}</span>
                  </button>
                </div>
              </form>
            </div>

            {/* Bảng Danh Sách Cán Bộ Đang Có Quyền */}
            <section className={styles.section}>
              <div className={styles.sectionHeader} style={{ flexWrap: 'wrap', gap: '0.85rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', flexWrap: 'wrap', gap: '0.75rem' }}>
                  <div>
                    <h2 className={styles.sectionTitle} style={{ fontSize: '1.15rem', marginBottom: '0.2rem' }}>
                      <UsersIcon size={18} color="var(--status-red-text)" />
                      Danh Sách Cán Bộ & Phân Quyền ({officers.length})
                    </h2>
                    <p style={{ margin: 0, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                      Quyền Admin/CTV sự kiện gán cho sinh viên sẽ tự động thu hồi sau 3 ngày kết thúc SK (LCĐ / CLB / Phòng ban giữ vĩnh viễn).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleCleanupExpiredRoles}
                    disabled={cleaningExpiredRoles}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      padding: '0.45rem 0.95rem',
                      background: 'var(--tint-red-bg)',
                      color: 'var(--status-red-text)',
                      border: '1px solid var(--tint-red-border)',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      cursor: cleaningExpiredRoles ? 'not-allowed' : 'pointer',
                      transition: 'all 0.15s ease',
                    }}
                  >
                    {cleaningExpiredRoles ? 'Đang dọn dẹp...' : 'Thu hồi quyền SK đã kết thúc (> 3 ngày)'}
                  </button>
                </div>

                {/* Filter Pill Tabs */}
                <div className={styles.officersFilterScroll}>
                  {[
                    { key: 'all', label: `Tất cả (${officers.length})` },
                    { key: 'super_admin', label: `Super Admin (${officers.filter(o => o.role_tier === 'super_admin').length})` },
                    { key: 'youth_union', label: `Đoàn Học Viện (${officers.filter(o => o.role_tier === 'youth_union').length})` },
                    { key: 'ctsv', label: `Phòng CTSV (${officers.filter(o => o.role_tier === 'ctsv').length})` },
                    { key: 'facility', label: `Phòng. TC-HC-QT (${officers.filter(o => o.role_tier === 'facility').length})` },
                    { key: 'security', label: `Tổ Bảo Vệ (${officers.filter(o => o.role_tier === 'security').length})` },
                    { key: 'office_admin', label: `Admin Văn phòng Đoàn (${officers.filter(o => o.role_tier === 'office_admin').length})` },
                    { key: 'lcd_clb', label: `Admin LCĐ / CLB (${officers.filter(o => o.role_tier === 'event_admin' && !o.unit_name?.startsWith('Sự kiện:') && !o.notes?.includes('Admin sự kiện') && !o.notes?.includes('CTV quét mã')).length})` },
                    { key: 'event_specific', label: `Admin Sự Kiện (${officers.filter(o => o.unit_name?.startsWith('Sự kiện:') || o.notes?.includes('Admin sự kiện') || o.notes?.includes('CTV quét mã')).length})` },
                  ].map((f) => (
                    <button
                      key={f.key}
                      onClick={() => setOfficerFilter(f.key)}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '8px',
                        border: officerFilter === f.key ? '1px solid var(--pill-active-border, #18181b)' : '1px solid var(--border-color)',
                        background: officerFilter === f.key ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-surface)',
                        color: officerFilter === f.key ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-muted)',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* DESKTOP TABLE VIEW */}
              <div className={styles.officerTableDesktop}>
                <div className={styles.tableWrapper}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th>Cán Bộ / Tài Khoản</th>
                        <th>Cấp Thẩm Quyền</th>
                        <th>Đơn Vị Phụ Trách</th>
                        <th>Chức Vụ / Ghi Chú</th>
                        <th>Ngày Cấp & Người Cấp</th>
                        <th style={{ textAlign: 'center' }}>Thao Tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {officersLoading ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
                            Đang tải danh sách cán bộ...
                          </td>
                        </tr>
                      ) : officers.filter((o) => {
                          if (officerFilter === 'all') return true;
                          if (officerFilter === 'lcd_clb') {
                            return o.role_tier === 'event_admin' && !o.unit_name?.startsWith('Sự kiện:') && !o.notes?.includes('Admin sự kiện') && !o.notes?.includes('CTV quét mã');
                          }
                          if (officerFilter === 'event_specific') {
                            return o.unit_name?.startsWith('Sự kiện:') || o.notes?.includes('Admin sự kiện') || o.notes?.includes('CTV quét mã') || (o as any).event_role_type;
                          }
                          return o.role_tier === officerFilter;
                        }).length === 0 ? (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--text-muted)' }}>
                            Chưa có cán bộ nào trong mục này.
                          </td>
                        </tr>
                      ) : (
                        officers
                          .filter((o) => {
                            if (officerFilter === 'all') return true;
                            if (officerFilter === 'lcd_clb') {
                              return o.role_tier === 'event_admin' && !o.unit_name?.startsWith('Sự kiện:') && !o.notes?.includes('Admin sự kiện') && !o.notes?.includes('CTV quét mã');
                            }
                            if (officerFilter === 'event_specific') {
                              return o.unit_name?.startsWith('Sự kiện:') || o.notes?.includes('Admin sự kiện') || o.notes?.includes('CTV quét mã') || (o as any).event_role_type;
                            }
                            return o.role_tier === officerFilter;
                          })
                          .map((officer) => (
                            <tr key={officer.id || officer.email}>
                              <td>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                                  <strong style={{ color: 'var(--text-primary)', fontSize: '0.95rem' }}>
                                    {officer.full_name || officer.email}
                                  </strong>
                                  <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                                    {officer.email}
                                  </span>
                                  {officer.mssv && (
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-brand)', fontWeight: 600 }}>
                                      MSSV: {officer.mssv} {officer.class_id ? `• Lớp ${officer.class_id}` : ''}
                                    </span>
                                  )}
                                </div>
                              </td>
                              <td>
                                {officer.role_tier === 'super_admin' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-red-strong)', color: 'var(--status-red-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <ShieldCheckIcon size={14} color="var(--status-red-text)" />
                                    <span>Super Admin</span>
                                  </span>
                                ) : officer.role_tier === 'youth_union' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-green-strong)', color: 'var(--status-green-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <CheckCircleIcon size={14} color="var(--status-green-text)" />
                                    <span>Đoàn Học Viện</span>
                                  </span>
                                ) : officer.role_tier === 'ctsv' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-blue-strong)', color: 'var(--text-brand-strong)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <UsersIcon size={14} color="var(--text-brand-strong)" />
                                    <span>Phòng CTSV</span>
                                  </span>
                                ) : officer.role_tier === 'facility' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <BuildingIcon size={14} color="var(--status-amber-text)" />
                                    <span>Phòng. TC-HC-QT</span>
                                  </span>
                                ) : officer.role_tier === 'security' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-green-bg)', color: 'var(--status-green-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <KeyIcon size={14} color="var(--status-green-text)" />
                                    <span>Tổ Bảo Vệ</span>
                                  </span>
                                ) : officer.role_tier === 'office_admin' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <BuildingIcon size={14} color="var(--status-amber-text)" />
                                    <span>Admin Văn phòng Đoàn</span>
                                  </span>
                                ) : officer.notes?.includes('CTV quét mã') || (officer as any).event_role_type === 'checker' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-blue-strong)', color: 'var(--text-brand)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <QrCodeIcon size={14} color="var(--text-brand)" />
                                    <span>CTV Quét Mã</span>
                                  </span>
                                ) : officer.unit_name?.startsWith('Sự kiện:') || officer.notes?.includes('Admin sự kiện') || (officer as any).event_role_type === 'event_admin' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-purple-strong)', color: 'var(--status-purple-text)', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <CalendarIcon size={14} color="var(--status-purple-text)" />
                                    <span>Admin Sự Kiện</span>
                                  </span>
                                ) : (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.6rem', borderRadius: '8px', background: 'var(--tint-purple-bg)', color: '#a21caf', fontSize: '0.78rem', fontWeight: 800 }}>
                                    <SettingsIcon size={14} color="#a21caf" />
                                    <span>Admin LCĐ / CLB</span>
                                  </span>
                                )}
                              </td>
                              <td>
                                <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-body)' }}>
                                  {officer.unit_name || officer.unit_code || '—'}
                                </span>
                              </td>
                              <td>
                                <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                                  {officer.notes || '—'}
                                </span>
                              </td>
                              <td>
                                <div style={{ display: 'flex', flexDirection: 'column', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                                  <span>{new Date(officer.created_at).toLocaleDateString('vi-VN')}</span>
                                  <span style={{ fontSize: '0.725rem', color: 'var(--text-subtle)' }}>Bởi: {officer.created_by || 'Super Admin'}</span>
                                </div>
                              </td>
                              <td style={{ textAlign: 'center' }}>
                                {officer.isRootAdmin || officer.email.toLowerCase() === 'n22dccn158@student.ptithcm.edu.vn' ? (
                                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', fontSize: '0.75rem', fontWeight: 800, color: 'var(--status-green-text)', background: 'var(--tint-green-bg)', padding: '0.3rem 0.65rem', borderRadius: '6px', border: '1px solid var(--tint-green-border)' }}>
                                    <ShieldCheckIcon size={13} color="var(--status-green-text)" />
                                    <span>Admin Gốc</span>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => revokeOfficerRole(officer)}
                                    style={{
                                      padding: '0.35rem 0.75rem',
                                      background: 'var(--tint-red-strong)',
                                      color: 'var(--status-red-text)',
                                      border: '1px solid var(--tint-red-border)',
                                      borderRadius: '8px',
                                      fontSize: '0.8rem',
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Thu Hồi Quyền
                                  </button>
                                )}
                              </td>
                            </tr>
                          ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* MOBILE CARD VIEW FOR OFFICERS */}
              <div className={styles.officerCardsMobile}>
                {officersLoading ? (
                  <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)', fontSize: '0.875rem' }}>
                    Đang tải danh sách cán bộ...
                  </div>
                ) : officers.filter((o) => {
                    if (officerFilter === 'all') return true;
                    if (officerFilter === 'lcd_clb') {
                      return o.role_tier === 'event_admin' && !o.unit_name?.startsWith('Sự kiện:') && !o.notes?.includes('Admin sự kiện') && !o.notes?.includes('CTV quét mã');
                    }
                    if (officerFilter === 'event_specific') {
                      return o.unit_name?.startsWith('Sự kiện:') || o.notes?.includes('Admin sự kiện') || o.notes?.includes('CTV quét mã') || (o as any).event_role_type;
                    }
                    return o.role_tier === officerFilter;
                  }).length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)', fontSize: '0.875rem', background: 'var(--bg-surface)', borderRadius: '12px', border: '1px dashed var(--border-strong)' }}>
                    Chưa có cán bộ nào trong mục này.
                  </div>
                ) : (
                  officers
                    .filter((o) => {
                      if (officerFilter === 'all') return true;
                      if (officerFilter === 'lcd_clb') {
                        return o.role_tier === 'event_admin' && !o.unit_name?.startsWith('Sự kiện:') && !o.notes?.includes('Admin sự kiện') && !o.notes?.includes('CTV quét mã');
                      }
                      if (officerFilter === 'event_specific') {
                        return o.unit_name?.startsWith('Sự kiện:') || o.notes?.includes('Admin sự kiện') || o.notes?.includes('CTV quét mã') || (o as any).event_role_type;
                      }
                      return o.role_tier === officerFilter;
                    })
                    .map((officer) => (
                      <div key={officer.id || officer.email} className={styles.officerCard}>
                        <div className={styles.officerCardHeader}>
                          <div className={styles.officerCardIdentity}>
                            <span className={styles.officerCardName}>
                              {officer.full_name || officer.email}
                            </span>
                            <span className={styles.officerCardEmail}>{officer.email}</span>
                            {officer.mssv && (
                              <span className={styles.officerCardMssv}>
                                MSSV: {officer.mssv} {officer.class_id ? `• Lớp ${officer.class_id}` : ''}
                              </span>
                            )}
                          </div>
                          <div>
                            {officer.role_tier === 'super_admin' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-red-strong)', color: 'var(--status-red-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <ShieldCheckIcon size={12} color="var(--status-red-text)" /> Super Admin
                              </span>
                            ) : officer.role_tier === 'youth_union' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-green-strong)', color: 'var(--status-green-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <CheckCircleIcon size={12} color="var(--status-green-text)" /> Đoàn Học Viện
                              </span>
                            ) : officer.role_tier === 'ctsv' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-blue-strong)', color: 'var(--text-brand-strong)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <UsersIcon size={12} color="var(--text-brand-strong)" /> Phòng CTSV
                              </span>
                            ) : officer.role_tier === 'facility' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <BuildingIcon size={12} color="var(--status-amber-text)" /> Phòng. TC-HC-QT
                              </span>
                            ) : officer.role_tier === 'security' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-green-bg)', color: 'var(--status-green-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <KeyIcon size={12} color="var(--status-green-text)" /> Tổ Bảo Vệ
                              </span>
                            ) : officer.role_tier === 'office_admin' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-amber-strong)', color: 'var(--status-amber-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <BuildingIcon size={12} color="var(--status-amber-text)" /> Admin Văn phòng Đoàn
                              </span>
                            ) : officer.notes?.includes('CTV quét mã') || (officer as any).event_role_type === 'checker' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-blue-strong)', color: 'var(--text-brand)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <QrCodeIcon size={12} color="var(--text-brand)" /> CTV Quét Mã
                              </span>
                            ) : officer.unit_name?.startsWith('Sự kiện:') || officer.notes?.includes('Admin sự kiện') || (officer as any).event_role_type === 'event_admin' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-purple-strong)', color: 'var(--status-purple-text)', fontSize: '0.72rem', fontWeight: 800 }}>
                                <CalendarIcon size={12} color="var(--status-purple-text)" /> Admin Sự Kiện
                              </span>
                            ) : (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.2rem 0.5rem', borderRadius: '6px', background: 'var(--tint-purple-bg)', color: '#a21caf', fontSize: '0.72rem', fontWeight: 800 }}>
                                <SettingsIcon size={12} color="#a21caf" /> LCĐ / CLB
                              </span>
                            )}
                          </div>
                        </div>

                        <div className={styles.officerCardDetails}>
                          <div className={styles.officerCardRow}>
                            <span className={styles.officerCardLabel}>Đơn vị phụ trách:</span>
                            <span className={styles.officerCardValue}>{officer.unit_name || officer.unit_code || '—'}</span>
                          </div>
                          {officer.notes && (
                            <div className={styles.officerCardRow}>
                              <span className={styles.officerCardLabel}>Chức vụ / Ghi chú:</span>
                              <span className={styles.officerCardValue}>{officer.notes}</span>
                            </div>
                          )}
                          <div className={styles.officerCardRow}>
                            <span className={styles.officerCardLabel}>Ngày cấp quyền:</span>
                            <span className={styles.officerCardValue}>
                              {new Date(officer.created_at).toLocaleDateString('vi-VN')}
                            </span>
                          </div>
                        </div>

                        <div className={styles.officerCardFooter}>
                          <span className={styles.officerCardDate}>
                            Cấp bởi: {officer.created_by || 'Super Admin'}
                          </span>
                          {officer.isRootAdmin || officer.email.toLowerCase() === 'n22dccn158@student.ptithcm.edu.vn' ? (
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.75rem', fontWeight: 800, color: 'var(--status-green-text)', background: 'var(--tint-green-bg)', padding: '0.25rem 0.55rem', borderRadius: '6px', border: '1px solid var(--tint-green-border)' }}>
                              <ShieldCheckIcon size={12} color="var(--status-green-text)" /> Admin Gốc
                            </span>
                          ) : (
                            <button
                              type="button"
                              onClick={() => revokeOfficerRole(officer)}
                              style={{
                                padding: '0.35rem 0.75rem',
                                background: 'var(--tint-red-strong)',
                                color: 'var(--status-red-text)',
                                border: '1px solid var(--tint-red-border)',
                                borderRadius: '8px',
                                fontSize: '0.8rem',
                                fontWeight: 700,
                                cursor: 'pointer',
                              }}
                            >
                              Thu Hồi Quyền
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                )}
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: QUẢN LÝ PHÒNG & SÂN BÃI */}
        {activeTab === 'rooms' && (
          <div className={styles.tabContent}>
            {/* Thêm phòng mới */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <SettingsIcon size={20} color="var(--text-brand)" />
                    Thêm Phòng / Hội Trường / Sân Bãi Mới
                  </h2>
                  <p className={styles.sectionSubtitle}>
                    Quản lý danh mục phòng ốc phục vụ tổ chức và kiểm tra trùng lịch tự động
                  </p>
                </div>
              </div>

              <form onSubmit={createRoom} className={styles.roomFormGrid}>
                <div className={styles.formGroup}>
                  <label className={styles.label}>Tên Phòng / Địa Điểm</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: Hội trường 2B, Sân bóng đá..."
                    value={newRoomName}
                    onChange={(e) => setNewRoomName(e.target.value)}
                    className={styles.input}
                  />
                </div>
                <div className={styles.formGroup}>
                  <label className={styles.label}>Sức chứa (Người)</label>
                  <input
                    type="number"
                    required
                    min="1"
                    value={newRoomCapacity}
                    onChange={(e) => setNewRoomCapacity(Number(e.target.value))}
                    className={styles.input}
                  />
                </div>
                <div className={styles.formGroup}>
                  <label className={styles.label}>Vị trí cụ thể</label>
                  <input
                    type="text"
                    placeholder="VD: Tầng 2, Tòa nhà B"
                    value={newRoomLocation}
                    onChange={(e) => setNewRoomLocation(e.target.value)}
                    className={styles.input}
                  />
                </div>
                <button type="submit" disabled={creatingRoom} className={styles.submitBtn}>
                  <PlusIcon size={16} />
                  <span>{creatingRoom ? 'Đang thêm...' : 'Thêm Địa Điểm Mới'}</span>
                </button>
              </form>
            </section>

            {/* Danh sách phòng */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>
                  <SettingsIcon size={20} color="var(--text-brand)" />
                  Danh Sách Phòng & Sân Bãi Trong Hệ Thống ({rooms.length})
                </h2>
              </div>

              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>Tên Phòng / Sân Bãi</th>
                      <th>Sức Chứa</th>
                      <th>Vị Trí</th>
                      <th>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {roomsLoading ? (
                      <tr>
                        <td colSpan={4} className={styles.emptyState} style={{ padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', color: 'var(--text-muted)' }}>
                            <div className={styles.tableSpinner}></div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Đang tải danh sách phòng & sân bãi...</span>
                          </div>
                        </td>
                      </tr>
                    ) : rooms.length === 0 ? (
                      <tr><td colSpan={4} className={styles.emptyState}>Chưa có phòng nào</td></tr>
                    ) : (
                      rooms.map((r) => (
                        <tr key={r.id}>
                          <td style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{r.room_name}</td>
                          <td>
                            <span style={{ padding: '0.2rem 0.5rem', background: 'var(--tint-blue-bg)', color: 'var(--text-brand-strong)', borderRadius: '6px', fontWeight: 600, fontSize: '0.85rem' }}>
                              {r.capacity} người
                            </span>
                          </td>
                          <td style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>{r.location || 'Khuôn viên trường'}</td>
                          <td>
                            <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                              <button
                                onClick={() => editRoom(r)}
                                style={{
                                  padding: '0.3rem 0.6rem',
                                  background: 'var(--tint-blue-bg)',
                                  color: 'var(--text-brand)',
                                  border: '1px solid var(--tint-blue-border)',
                                  borderRadius: '6px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Sửa
                              </button>
                              <button
                                onClick={() => deleteRoom(r.id, r.room_name)}
                                style={{
                                  padding: '0.3rem 0.6rem',
                                  background: 'var(--tint-red-strong)',
                                  color: 'var(--status-red-text)',
                                  border: '1px solid var(--tint-red-border)',
                                  borderRadius: '6px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Xóa
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}

        {/* TAB: QUẢN LÝ ĐƠN VỊ & LIÊN CHI ĐOÀN */}
        {activeTab === 'units' && (
          <div className={styles.tabContent}>
            <section className={styles.section}>
              <div className={styles.sectionHeader} style={{ flexWrap: 'wrap', gap: '0.85rem' }}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <BuildingIcon size={20} color="var(--text-brand)" />
                    Danh Sách Các Đơn Vị & Liên Chi Đoàn ({unitsList.length})
                  </h2>
                  <p className={styles.sectionSubtitle}>
                    Các đơn vị LCĐ, Khoa, CLB/Đội/Nhóm có quyền nộp kế hoạch chương trình và quản lý sự kiện
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => setShowAddUnitModal(!showAddUnitModal)}
                    style={{
                      padding: '0.45rem 0.9rem',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontWeight: 600,
                      fontSize: '0.825rem',
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <PlusIcon size={14} />
                    <span>{showAddUnitModal ? 'Đóng form' : 'Thêm đơn vị / LCĐ mới'}</span>
                  </button>
                  <ExcelExportButton
                    data={unitsList.map((u, idx) => ({
                      stt: idx + 1,
                      code: u.code,
                      name: u.name,
                      type: u.type,
                      email: u.email,
                    }))}
                    filename="danh-sach-don-vi-doan-hoi-ptit.xlsx"
                    label="Xuất Excel Đơn Vị"
                    reportTitle="DANH BẠ ĐƠN VỊ ĐOÀN – HỘI & CÂU LẠC BỘ TRỰC THUỘC"
                    reportSubtitle="Danh sách tài khoản quản trị cấp Liên Chi Đoàn và CLB / Đội / Nhóm"
                    sheetName="DanhBa_DonVi"
                  />
                </div>
              </div>

              {/* Form Thêm Đơn Vị / LCĐ Mới */}
              {showAddUnitModal && (
                <div
                  style={{
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '12px',
                    padding: '1.25rem',
                    marginBottom: '1.5rem',
                    boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05)',
                  }}
                >
                  <h3 style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text-brand-strong)', margin: '0 0 0.85rem', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <PlusIcon size={16} /> Thêm Đơn Vị / Liên Chi Đoàn Mới Vào Hệ Thống
                  </h3>
                  <form onSubmit={handleCreateUnit} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem', alignItems: 'flex-end' }}>
                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Mã Định Danh (Code) *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="VD: LCD_AI, CLB_ROBOT..."
                        value={newUnitCode}
                        onChange={(e) => setNewUnitCode(e.target.value.toUpperCase())}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 700,
                          color: 'var(--text-primary)',
                          background: 'var(--bg-surface)',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Tên Đơn Vị / LCĐ *
                      </label>
                      <input
                        type="text"
                        required
                        placeholder="VD: LCĐ Khoa Trí Tuệ Nhân Tạo"
                        value={newUnitName}
                        onChange={(e) => setNewUnitName(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--bg-surface)',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Phân Loại Đơn Vị *
                      </label>
                      <select
                        value={newUnitType}
                        onChange={(e) => setNewUnitType(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.825rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--bg-surface)',
                          boxSizing: 'border-box',
                        }}
                      >
                        <option value="Liên Chi Đoàn (LCĐ)">Liên Chi Đoàn (LCĐ)</option>
                        <option value="Khoa Đào Tạo">Khoa Đào Tạo</option>
                        <option value="Câu Lạc Bộ Học Thuật">Câu Lạc Bộ Học Thuật</option>
                        <option value="Câu Lạc Bộ Kỹ Năng">Câu Lạc Bộ Kỹ Năng</option>
                        <option value="Đội / Nhóm Văn Thể">Đội / Nhóm Văn Thể</option>
                        <option value="Đội / Nhóm Tình Nguyện">Đội / Nhóm Tình Nguyện</option>
                      </select>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem', textTransform: 'uppercase' }}>
                        Email Đăng Nhập Chính Thức
                      </label>
                      <input
                        type="email"
                        placeholder="VD: lcdai@student.ptithcm.edu.vn"
                        value={newUnitEmail}
                        onChange={(e) => setNewUnitEmail(e.target.value)}
                        style={{
                          width: '100%',
                          height: '40px',
                          padding: '0 0.75rem',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.875rem',
                          fontWeight: 600,
                          color: 'var(--text-primary)',
                          background: 'var(--bg-surface)',
                          boxSizing: 'border-box',
                        }}
                      />
                    </div>

                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      <button
                        type="submit"
                        disabled={creatingUnit}
                        style={{
                          flex: 1,
                          height: '40px',
                          padding: '0 1rem',
                          background: 'var(--ptit-red, #c8102e)',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontWeight: 600,
                          fontSize: '0.875rem',
                          cursor: creatingUnit ? 'not-allowed' : 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.4rem',
                        }}
                      >
                        <PlusIcon size={14} />
                        <span>{creatingUnit ? 'Đang thêm...' : 'Lưu đơn vị'}</span>
                      </button>
                    </div>
                  </form>
                </div>
              )}

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                <button
                  type="button"
                  onClick={() => setUnitFilterTab(unitFilterTab === 'lcd' ? 'all' : 'lcd')}
                  style={{
                    textAlign: 'left',
                    background: unitFilterTab === 'lcd' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                    border: unitFilterTab === 'lcd' ? '1.5px solid var(--text-primary)' : '1px solid var(--border-color)',
                    borderRadius: '12px',
                    padding: '1rem',
                    cursor: 'pointer',
                    transition: 'border-color 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>LIÊN CHI ĐOÀN KHOA</div>
                    {unitFilterTab === 'lcd' && (
                      <span style={{ fontSize: '0.7rem', fontWeight: 600, background: 'var(--pill-active-bg, #18181b)', color: 'var(--pill-active-fg, #fff)', padding: '0.15rem 0.45rem', borderRadius: '6px' }}>
                        Đang lọc
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 900, color: 'var(--text-brand-strong)', marginTop: '0.25rem' }}>
                    {unitsList.filter(u => u.type.includes('LCĐ') || u.code.startsWith('LCD_')).length} Đơn vị
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Bấm để lọc Đoàn các Khoa</div>
                </button>

                <button
                  type="button"
                  onClick={() => setUnitFilterTab(unitFilterTab === 'clb' ? 'all' : 'clb')}
                  style={{
                    textAlign: 'left',
                    background: unitFilterTab === 'clb' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                    border: unitFilterTab === 'clb' ? '1.5px solid var(--text-primary)' : '1px solid var(--border-color)',
                    borderRadius: '12px',
                    padding: '1rem',
                    cursor: 'pointer',
                    transition: 'border-color 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>CLB / ĐỘI / NHÓM</div>
                    {unitFilterTab === 'clb' && (
                      <span style={{ fontSize: '0.7rem', fontWeight: 600, background: 'var(--pill-active-bg, #18181b)', color: 'var(--pill-active-fg, #fff)', padding: '0.15rem 0.45rem', borderRadius: '6px' }}>
                        Đang lọc
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.25rem' }}>
                    {unitsList.filter(u => !u.type.includes('LCĐ') && !u.code.startsWith('LCD_')).length} Đơn vị
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Bấm để lọc CLB / Đội / Nhóm</div>
                </button>

                <button
                  type="button"
                  onClick={() => setUnitFilterTab('all')}
                  style={{
                    textAlign: 'left',
                    background: unitFilterTab === 'all' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                    border: unitFilterTab === 'all' ? '1.5px solid var(--text-primary)' : '1px solid var(--border-color)',
                    borderRadius: '12px',
                    padding: '1rem',
                    cursor: 'pointer',
                    transition: 'border-color 0.15s ease',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-primary)' }}>TỔNG SỐ ĐƠN VỊ</div>
                    {unitFilterTab === 'all' && (
                      <span style={{ fontSize: '0.7rem', fontWeight: 600, background: 'var(--pill-active-bg, #18181b)', color: 'var(--pill-active-fg, #fff)', padding: '0.15rem 0.45rem', borderRadius: '6px' }}>
                        Tất cả
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: '1.5rem', fontWeight: 700, color: 'var(--text-primary)', marginTop: '0.25rem' }}>
                    {unitsList.length} Đơn vị
                  </div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '0.2rem' }}>Bấm để xem toàn bộ 24 đơn vị</div>
                </button>
              </div>

              {/* DESKTOP TABLE VIEW */}
              <div className={styles.officerTableDesktop}>
                <div className={styles.tableWrapper}>
                  <table className={styles.table}>
                    <thead>
                      <tr>
                        <th style={{ width: '20%' }}>Mã Định Danh</th>
                        <th style={{ width: '35%' }}>Tên Đơn Vị</th>
                        <th style={{ width: '20%' }}>Phân Loại</th>
                        <th style={{ width: '25%' }}>Email Đăng Nhập Chính Thức</th>
                        <th style={{ width: '80px', textAlign: 'center' }}>Thao Tác</th>
                      </tr>
                    </thead>
                    <tbody>
                      {unitsLoading ? (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                            Đang tải danh sách đơn vị...
                          </td>
                        </tr>
                      ) : filteredUnitsList.length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)' }}>
                            Không có đơn vị nào phù hợp bộ lọc.
                          </td>
                        </tr>
                      ) : (
                        filteredUnitsList.map((unit) => {
                          const isCustom = !OFFICIAL_UNITS.some((u) => u.code === unit.code);
                          return (
                            <tr key={unit.code}>
                              <td>
                                <span style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--text-brand-strong)', background: 'var(--tint-blue-bg)', padding: '0.2rem 0.5rem', borderRadius: '6px', fontSize: '0.825rem' }}>
                                  {unit.code}
                                </span>
                              </td>
                              <td>
                                <strong style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>{unit.name}</strong>
                              </td>
                              <td>
                                <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', background: 'var(--bg-muted)', padding: '0.2rem 0.5rem', borderRadius: '6px', fontWeight: 600 }}>
                                  {unit.type}
                                </span>
                              </td>
                              <td>
                                <span style={{ fontSize: '0.85rem', color: 'var(--text-primary)', fontFamily: 'monospace' }}>
                                  {unit.email || '—'}
                                </span>
                              </td>
                              <td style={{ textAlign: 'center' }}>
                                {isCustom ? (
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteUnit(unit.code, unit.name)}
                                    style={{
                                      padding: '0.3rem 0.6rem',
                                      background: 'var(--tint-red-strong)',
                                      color: 'var(--status-red-text)',
                                      border: '1px solid var(--tint-red-border)',
                                      borderRadius: '6px',
                                      fontSize: '0.78rem',
                                      fontWeight: 700,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Xóa
                                  </button>
                                ) : (
                                  <span style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', fontWeight: 600 }}>Mặc định</span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* MOBILE CARD VIEW FOR UNITS */}
              <div className={styles.officerCardsMobile}>
                {unitsLoading ? (
                  <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)', fontSize: '0.875rem' }}>
                    Đang tải danh sách đơn vị...
                  </div>
                ) : filteredUnitsList.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '2rem', color: 'var(--text-muted)', fontSize: '0.875rem', background: 'var(--bg-surface)', borderRadius: '12px', border: '1px dashed var(--border-strong)' }}>
                    Không có đơn vị nào phù hợp bộ lọc.
                  </div>
                ) : (
                  filteredUnitsList.map((unit) => {
                    const isCustom = !OFFICIAL_UNITS.some((u) => u.code === unit.code);
                    return (
                      <div key={unit.code} className={styles.officerCard}>
                        <div className={styles.officerCardHeader} style={{ alignItems: 'flex-start' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', flex: 1 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                              <span style={{ fontFamily: 'monospace', fontWeight: 800, color: 'var(--text-brand-strong)', background: 'var(--tint-blue-bg)', padding: '0.2rem 0.5rem', borderRadius: '6px', fontSize: '0.775rem' }}>
                                {unit.code}
                              </span>
                              <span style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', background: 'var(--bg-muted)', padding: '0.2rem 0.5rem', borderRadius: '6px', fontWeight: 600 }}>
                                {unit.type}
                              </span>
                            </div>
                            <strong style={{ color: 'var(--text-primary)', fontSize: '0.95rem', lineHeight: 1.35 }}>{unit.name}</strong>
                          </div>
                          <div>
                            {isCustom ? (
                              <button
                                type="button"
                                onClick={() => handleDeleteUnit(unit.code, unit.name)}
                                style={{
                                  padding: '0.35rem 0.65rem',
                                  background: 'var(--tint-red-strong)',
                                  color: 'var(--status-red-text)',
                                  border: '1px solid var(--tint-red-border)',
                                  borderRadius: '8px',
                                  fontSize: '0.75rem',
                                  fontWeight: 700,
                                  cursor: 'pointer',
                                }}
                              >
                                Xóa
                              </button>
                            ) : (
                              <span style={{ fontSize: '0.725rem', color: 'var(--text-subtle)', fontWeight: 600, fontStyle: 'italic' }}>Mặc định</span>
                            )}
                          </div>
                        </div>
                        <div className={styles.officerCardDetails}>
                          <div className={styles.officerCardRow}>
                            <span className={styles.officerCardLabel}>Email:</span>
                            <span className={styles.officerCardValue} style={{ fontFamily: 'monospace', fontSize: '0.825rem', wordBreak: 'break-all' }}>
                              {unit.email || '—'}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </section>
          </div>
        )}

        {/* TAB 4: QUẢN LÝ SINH VIÊN */}
        {activeTab === 'students' && (
          <div className={styles.tabContent}>
            {/* Thêm sinh viên thủ công (Bảng điền & Biểu mẫu) */}
            <section className={styles.section}>
              <div className={styles.sectionHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <UsersIcon size={20} color="var(--text-brand)" />
                    Thêm & Nạp Sinh Viên Thủ Công
                  </h2>
                  <p className={styles.sectionSubtitle}>
                    Nạp nhanh sinh viên vào hệ thống mà không cần file Excel. Hỗ trợ nhập trực tiếp theo bảng hoặc từng sinh viên.
                  </p>
                </div>
                {/* Mode Selector Tabs */}
                <div style={{ display: 'flex', gap: '0.4rem', background: 'var(--bg-muted)', padding: '0.25rem', borderRadius: '10px' }}>
                  <button
                    type="button"
                    onClick={() => setStudentInputMode('table')}
                    style={{
                      padding: '0.4rem 0.85rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: studentInputMode === 'table' ? 'var(--bg-surface)' : 'transparent',
                      color: studentInputMode === 'table' ? 'var(--text-brand)' : 'var(--text-muted)',
                      boxShadow: studentInputMode === 'table' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                    }}
                  >
                    <span>Bảng điền nhiều SV</span>
                    {manualTableRows.filter((r) => r.mssv.trim() || r.full_name.trim()).length > 0 && (
                      <span style={{ background: 'var(--tint-blue-strong)', color: 'var(--text-brand-strong)', padding: '0.1rem 0.4rem', borderRadius: '10px', fontSize: '0.72rem' }}>
                        {manualTableRows.filter((r) => r.mssv.trim() || r.full_name.trim()).length}
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStudentInputMode('single')}
                    style={{
                      padding: '0.4rem 0.85rem',
                      borderRadius: '8px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: studentInputMode === 'single' ? 'var(--bg-surface)' : 'transparent',
                      color: studentInputMode === 'single' ? 'var(--text-brand)' : 'var(--text-muted)',
                      boxShadow: studentInputMode === 'single' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                    }}
                  >
                    Biểu mẫu điền 1 SV
                  </button>
                </div>
              </div>

              {/* MODE 1: BẢNG ĐIỀN NHIỀU SINH VIÊN */}
              {studentInputMode === 'table' && (
                <form onSubmit={handleSubmitManualTable}>
                  <div style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    marginBottom: '0.75rem',
                    flexWrap: 'wrap',
                    gap: '0.5rem',
                    background: 'var(--bg-subtle)',
                    padding: '0.65rem 0.85rem',
                    borderRadius: '10px',
                    border: '1px solid var(--border-color)',
                  }}>
                    <span style={{ fontSize: '0.82rem', color: 'var(--text-secondary)' }}>
                      <strong>Mẹo:</strong> Gõ MSSV thì hệ thống tự động viết hoa và tự sinh email sinh viên.
                    </span>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        onClick={() => setShowQuickPaste((prev) => !prev)}
                        style={{
                          padding: '0.35rem 0.75rem',
                          borderRadius: '6px',
                          border: '1px solid var(--border-strong)',
                          background: showQuickPaste ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-surface)',
                          color: showQuickPaste ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-primary)',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                        }}
                      >
                        <span>Dán nhanh văn bản / Excel</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddTableRow(1)}
                        style={{
                          padding: '0.35rem 0.65rem',
                          borderRadius: '6px',
                          border: '1px solid var(--border-strong)',
                          background: 'var(--bg-surface)',
                          color: 'var(--text-body)',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.25rem',
                        }}
                      >
                        <PlusIcon size={13} />
                        <span>1 dòng</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAddTableRow(5)}
                        style={{
                          padding: '0.35rem 0.65rem',
                          borderRadius: '6px',
                          border: '1px solid var(--border-strong)',
                          background: 'var(--bg-surface)',
                          color: 'var(--text-body)',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        + 5 dòng
                      </button>
                      <button
                        type="button"
                        onClick={handleResetTable}
                        style={{
                          padding: '0.35rem 0.65rem',
                          borderRadius: '6px',
                          border: '1px solid var(--border-strong)',
                          background: 'var(--bg-surface)',
                          color: 'var(--text-muted)',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Làm mới
                      </button>
                      <button
                        type="submit"
                        disabled={submittingManualStudent}
                        style={{
                          padding: '0.35rem 0.95rem',
                          borderRadius: '6px',
                          border: 'none',
                          background: 'var(--ptit-red, #c8102e)',
                          color: '#ffffff',
                          fontSize: '0.82rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.35rem',
                        }}
                      >
                        {submittingManualStudent ? (
                          <>
                            <SpinnerIcon size={14} />
                            <span>Đang lưu...</span>
                          </>
                        ) : (
                          <>
                            <CheckCircleIcon size={14} />
                            <span>Lưu vào hệ thống ({manualTableRows.filter((r) => r.mssv.trim() && r.full_name.trim()).length} SV)</span>
                          </>
                        )}
                      </button>
                    </div>
                  </div>

                  {/* QUICK PASTE BOX */}
                  {showQuickPaste && (
                    <div style={{
                      background: 'var(--tint-blue-bg)',
                      border: '1.5px solid var(--tint-blue-border)',
                      borderRadius: '10px',
                      padding: '1rem',
                      marginBottom: '0.85rem',
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <label style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-brand-strong)' }}>
                          Dán danh sách sinh viên vào đây (mỗi SV 1 dòng):
                        </label>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          Hỗ trợ: <em>Họ và tên MSSV</em>, <em>MSSV Họ tên</em> hoặc copy từ Excel
                        </span>
                      </div>
                      <textarea
                        rows={5}
                        value={quickPasteText}
                        onChange={(e) => setQuickPasteText(e.target.value)}
                        placeholder={`Ví dụ dán vào đây:
Nguyễn Thị Huyền Trang N24DCMR080
Le Cao Anh Thư N24DCQT074
Phạm Cao Huyền Trinh N24DCQT083`}
                        style={{
                          width: '100%',
                          padding: '0.6rem 0.75rem',
                          borderRadius: '8px',
                          border: '1px solid var(--tint-blue-border)',
                          fontSize: '0.85rem',
                          fontFamily: 'monospace',
                          marginBottom: '0.5rem',
                          background: 'var(--bg-surface)',
                          boxSizing: 'border-box',
                        }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <span style={{ fontSize: '0.78rem', color: 'var(--status-green-text)', fontWeight: 600 }}>
                          Đuôi email @student.ptithcm.edu.vn và mã lớp sẽ được tự động điền ngay lập tức!
                        </span>
                        <div style={{ display: 'flex', gap: '0.5rem' }}>
                          <button
                            type="button"
                            onClick={() => {
                              setQuickPasteText('');
                              setShowQuickPaste(false);
                            }}
                            style={{
                              padding: '0.35rem 0.75rem',
                              borderRadius: '6px',
                              border: '1px solid var(--border-strong)',
                              background: 'var(--bg-surface)',
                              fontSize: '0.8rem',
                              cursor: 'pointer',
                            }}
                          >
                            Đóng
                          </button>
                          <button
                            type="button"
                            onClick={handleParseAndFillTable}
                            style={{
                              padding: '0.35rem 1rem',
                              borderRadius: '6px',
                              border: 'none',
                              background: 'var(--btn-dark-bg, #18181b)',
                              color: 'var(--btn-dark-fg, #ffffff)',
                              fontSize: '0.82rem',
                              fontWeight: 600,
                              cursor: 'pointer',
                            }}
                          >
                            Phân tích & Nạp vào bảng
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  <div style={{ overflowX: 'auto', border: '1px solid var(--border-strong)', borderRadius: '10px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                      <thead>
                        <tr style={{ background: 'var(--bg-muted)', borderBottom: '2px solid var(--border-strong)' }}>
                          <th style={{ padding: '0.6rem 0.5rem', width: '40px', textAlign: 'center', color: 'var(--text-secondary)', fontWeight: 700 }}>#</th>
                          <th style={{ padding: '0.6rem 0.5rem', width: '145px', textAlign: 'left', color: 'var(--text-brand-strong)', fontWeight: 700 }}>MSSV *</th>
                          <th style={{ padding: '0.6rem 0.5rem', minWidth: '180px', textAlign: 'left', color: 'var(--text-brand-strong)', fontWeight: 700 }}>Họ và tên *</th>
                          <th style={{ padding: '0.6rem 0.5rem', width: '150px', textAlign: 'left', color: 'var(--text-brand-strong)', fontWeight: 700 }}>Lớp sinh hoạt *</th>
                          <th style={{ padding: '0.6rem 0.5rem', minWidth: '240px', textAlign: 'left', color: 'var(--text-brand-strong)', fontWeight: 700 }}>
                            <span>Email sinh viên</span>
                            <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--status-green-text)', fontWeight: 600 }}>
                              (Tự động gắn @student.ptithcm.edu.vn)
                            </span>
                          </th>
                          <th style={{ padding: '0.6rem 0.5rem', width: '105px', textAlign: 'left', color: 'var(--text-secondary)', fontWeight: 700 }}>Giới tính</th>
                          <th style={{ padding: '0.6rem 0.5rem', width: '130px', textAlign: 'left', color: 'var(--text-secondary)', fontWeight: 700 }}>SĐT</th>
                          <th style={{ padding: '0.6rem 0.5rem', width: '55px', textAlign: 'center', color: 'var(--text-muted)' }}>Xóa</th>
                        </tr>
                      </thead>
                      <tbody>
                        {manualTableRows.map((row, idx) => (
                          <tr key={row.id} style={{ borderBottom: '1px solid var(--border-color)', background: idx % 2 === 0 ? 'var(--bg-surface)' : 'var(--bg-subtle)' }}>
                            <td style={{ padding: '0.4rem', textAlign: 'center', color: 'var(--text-subtle)', fontWeight: 600 }}>{idx + 1}</td>
                            <td style={{ padding: '0.4rem' }}>
                              <input
                                type="text"
                                value={row.mssv}
                                onChange={(e) => handleTableFieldChange(row.id, 'mssv', e.target.value)}
                                placeholder="N22DCCN001"
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.55rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontFamily: 'monospace',
                                  fontWeight: 700,
                                  fontSize: '0.85rem',
                                  textTransform: 'uppercase',
                                }}
                              />
                            </td>
                            <td style={{ padding: '0.4rem' }}>
                              <input
                                type="text"
                                value={row.full_name}
                                onChange={(e) => handleTableFieldChange(row.id, 'full_name', e.target.value)}
                                placeholder="Nguyễn Văn A"
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.55rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontSize: '0.85rem',
                                  fontWeight: 600,
                                }}
                              />
                            </td>
                            <td style={{ padding: '0.4rem' }}>
                              <input
                                type="text"
                                value={row.class_id}
                                onChange={(e) => handleTableFieldChange(row.id, 'class_id', e.target.value)}
                                placeholder="D22CQCN01-N"
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.55rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontSize: '0.85rem',
                                  textTransform: 'uppercase',
                                }}
                              />
                            </td>
                            <td style={{ padding: '0.4rem' }}>
                              <input
                                type="text"
                                value={row.email}
                                onChange={(e) => handleTableFieldChange(row.id, 'email', e.target.value)}
                                onBlur={() => handleTableFieldBlur(row.id, 'email')}
                                placeholder={row.mssv ? `${row.mssv.toLowerCase()}@student.ptithcm.edu.vn` : 'Tự động theo MSSV'}
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.55rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontSize: '0.82rem',
                                  color: 'var(--text-body)',
                                  background: row.email ? 'var(--tint-green-bg)' : 'var(--bg-surface)',
                                }}
                              />
                            </td>
                            <td style={{ padding: '0.4rem' }}>
                              <select
                                value={row.gender}
                                onChange={(e) => handleTableFieldChange(row.id, 'gender', e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.35rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontSize: '0.82rem',
                                  background: 'var(--bg-surface)',
                                }}
                              >
                                <option value="">--</option>
                                <option value="Nam">Nam</option>
                                <option value="Nữ">Nữ</option>
                              </select>
                            </td>
                            <td style={{ padding: '0.4rem' }}>
                              <input
                                type="text"
                                value={row.phone}
                                onChange={(e) => handleTableFieldChange(row.id, 'phone', e.target.value)}
                                placeholder="09xxxxxxxx"
                                style={{
                                  width: '100%',
                                  padding: '0.4rem 0.55rem',
                                  borderRadius: '6px',
                                  border: '1px solid var(--border-strong)',
                                  fontSize: '0.82rem',
                                }}
                              />
                            </td>
                            <td style={{ padding: '0.4rem', textAlign: 'center' }}>
                              <button
                                type="button"
                                onClick={() => handleRemoveTableRow(row.id)}
                                style={{
                                  background: 'transparent',
                                  border: 'none',
                                  color: '#ef4444',
                                  cursor: 'pointer',
                                  padding: '0.25rem',
                                  borderRadius: '4px',
                                }}
                                title="Xóa dòng"
                              >
                                <TrashIcon size={14} color="#ef4444" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div style={{ marginTop: '0.75rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={() => handleAddTableRow(1)}
                      style={{
                        padding: '0.45rem 0.85rem',
                        borderRadius: '8px',
                        border: '1px dashed var(--border-strong)',
                        background: 'var(--bg-subtle)',
                        color: 'var(--text-primary)',
                        fontSize: '0.82rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      <PlusIcon size={14} />
                      <span>Thêm dòng sinh viên</span>
                    </button>

                    <button
                      type="submit"
                      disabled={submittingManualStudent}
                      style={{
                        padding: '0.55rem 1.25rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#16a34a',
                        color: '#ffffff',
                        fontSize: '0.88rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                        boxShadow: '0 2px 4px rgba(22, 163, 74, 0.2)',
                      }}
                    >
                      {submittingManualStudent ? (
                        <>
                          <SpinnerIcon size={16} />
                          <span>Đang lưu dữ liệu...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircleIcon size={16} />
                          <span>Lưu Danh Sách Vào Hệ Thống</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}

              {/* MODE 2: BIỂU MẪU ĐIỀN TỪNG SINH VIÊN */}
              {studentInputMode === 'single' && (
                <form onSubmit={handleSubmitSingleStudent} style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                  gap: '1rem',
                  background: 'var(--bg-subtle)',
                  padding: '1.25rem',
                  borderRadius: '12px',
                  border: '1px solid var(--border-color)',
                }}>
                  <div className={styles.formGroup}>
                    <label className={styles.label}>Mã Số Sinh Viên (MSSV) *</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: N22DCCN001"
                      value={manualSingleStudent.mssv}
                      onChange={(e) => {
                        const mssvVal = e.target.value.toUpperCase().replace(/\s+/g, '');
                        setManualSingleStudent((prev) => ({
                          ...prev,
                          mssv: mssvVal,
                          email: !prev.email || prev.email.endsWith('@student.ptithcm.edu.vn')
                            ? (mssvVal ? `${mssvVal.toLowerCase()}@student.ptithcm.edu.vn` : '')
                            : prev.email,
                          class_id: prev.class_id || inferPTITClass(mssvVal),
                        }));
                      }}
                      className={styles.input}
                      style={{ fontFamily: 'monospace', fontWeight: 700 }}
                    />
                  </div>

                  <div className={styles.formGroup}>
                    <label className={styles.label}>Họ và Tên *</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: Nguyễn Văn A"
                      value={manualSingleStudent.full_name}
                      onChange={(e) => setManualSingleStudent((prev) => ({ ...prev, full_name: e.target.value }))}
                      className={styles.input}
                    />
                  </div>

                  <div className={styles.formGroup}>
                    <label className={styles.label}>Lớp Sinh Hoạt *</label>
                    <input
                      type="text"
                      required
                      placeholder="VD: D22CQCN01-N"
                      value={manualSingleStudent.class_id}
                      onChange={(e) => setManualSingleStudent((prev) => ({ ...prev, class_id: e.target.value.toUpperCase() }))}
                      className={styles.input}
                    />
                  </div>

                  <div className={styles.formGroup}>
                    <label className={styles.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span>Email Sinh Viên</span>
                      <span style={{ fontSize: '0.75rem', color: 'var(--status-green-text)', fontWeight: 600 }}>
                        (Tự động gắn @student.ptithcm.edu.vn)
                      </span>
                    </label>
                    <input
                      type="text"
                      placeholder={manualSingleStudent.mssv ? `${manualSingleStudent.mssv.toLowerCase()}@student.ptithcm.edu.vn` : 'Tự động sinh theo MSSV'}
                      value={manualSingleStudent.email}
                      onChange={(e) => setManualSingleStudent((prev) => ({ ...prev, email: e.target.value }))}
                      onBlur={() =>
                        setManualSingleStudent((prev) => ({
                          ...prev,
                          email: formatStudentEmail(prev.email, prev.mssv),
                        }))
                      }
                      className={styles.input}
                      style={{ background: manualSingleStudent.email ? 'var(--tint-green-bg)' : 'var(--bg-surface)' }}
                    />
                    <span style={{ fontSize: '0.73rem', color: 'var(--text-muted)', marginTop: '0.25rem', display: 'block' }}>
                      Tự động điền theo MSSV. Đuôi <code>@student.ptithcm.edu.vn</code> luôn được tự động gắn kèm khi lưu.
                    </span>
                  </div>

                  <div className={styles.formGroup}>
                    <label className={styles.label}>Giới Tính</label>
                    <select
                      value={manualSingleStudent.gender}
                      onChange={(e) => setManualSingleStudent((prev) => ({ ...prev, gender: e.target.value }))}
                      className={styles.input}
                      style={{ background: 'var(--bg-surface)' }}
                    >
                      <option value="">Chọn giới tính</option>
                      <option value="Nam">Nam</option>
                      <option value="Nữ">Nữ</option>
                    </select>
                  </div>

                  <div className={styles.formGroup}>
                    <label className={styles.label}>Số Điện Thoại</label>
                    <input
                      type="text"
                      placeholder="09xxxxxxxx"
                      value={manualSingleStudent.phone}
                      onChange={(e) => setManualSingleStudent((prev) => ({ ...prev, phone: e.target.value }))}
                      className={styles.input}
                    />
                  </div>

                  <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
                    <button
                      type="submit"
                      disabled={submittingManualStudent}
                      style={{
                        padding: '0.6rem 1.5rem',
                        borderRadius: '8px',
                        border: 'none',
                        background: '#16a34a',
                        color: '#ffffff',
                        fontSize: '0.88rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.4rem',
                      }}
                    >
                      {submittingManualStudent ? (
                        <>
                          <SpinnerIcon size={16} />
                          <span>Đang lưu...</span>
                        </>
                      ) : (
                        <>
                          <CheckCircleIcon size={16} />
                          <span>Lưu Sinh Viên Vào Hệ Thống</span>
                        </>
                      )}
                    </button>
                  </div>
                </form>
              )}
            </section>

            {/* Nạp danh sách sinh viên bằng file Excel */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>
                  <UsersIcon size={20} color="var(--status-green-text)" />
                  Hoặc Nạp Danh Sách Bằng File Excel (.xlsx, .xls)
                </h2>
              </div>
              <FileUploadZone
                onUploadSuccess={() => {
                  fetchStats();
                  fetchStudents();
                }}
                accept=".xlsx, .xls"
              />
            </section>

            {/* Danh sách sinh viên */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>
                  <UsersIcon size={20} color="var(--status-green-text)" />
                  Danh sách sinh viên trong hệ thống ({stats.students || students.length})
                </h2>
                <ExcelExportButton
                  data={students.map((s, idx) => ({
                    stt: idx + 1,
                    mssv: s.mssv,
                    full_name: s.full_name,
                    class_id: s.class_id,
                    phone: (s as any).phone || '',
                    gender: (s as any).gender || '',
                    email: s.email,
                  }))}
                  filename="danh-sach-sinh-vien-ptit.xlsx"
                  label="Xuất Excel danh sách"
                  reportTitle="DANH SÁCH ĐOÀN VIÊN – SINH VIÊN ĐANG THEO HỌC"
                  reportSubtitle="Dữ liệu đồng bộ từ hệ thống quản lý Đoàn viên PTIT HCM"
                  sheetName="DanhSach_SinhVien"
                />
              </div>
              <DataTable
                columns={[
                  {
                    key: 'mssv',
                    label: 'MSSV',
                    render: (val) => (
                      <span style={{ fontWeight: 800, color: 'var(--text-brand)', fontFamily: 'monospace', fontSize: '0.9rem' }}>
                        {val}
                      </span>
                    ),
                  },
                  {
                    key: 'full_name',
                    label: 'Họ và tên',
                    render: (val) => <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{val}</span>,
                  },
                  { key: 'class_id', label: 'Lớp' },
                  {
                    key: 'phone',
                    label: 'SĐT',
                    render: (val) =>
                      val ? (
                        <span style={{ fontFamily: 'monospace', fontWeight: 600, color: 'var(--text-primary)', fontSize: '0.84rem' }}>
                          {val}
                        </span>
                      ) : (
                        <span style={{ color: 'var(--text-subtle)', fontSize: '0.8rem' }}>—</span>
                      ),
                  },
                  { key: 'email', label: 'Email', render: (val) => <span style={{ color: 'var(--text-muted)' }}>{val}</span> },
                  {
                    key: 'actions',
                    label: 'Thao Tác',
                    render: (_, row) => (
                      <button
                        type="button"
                        onClick={() => openStudentDetail(row as any)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.3rem',
                          padding: '0.4rem 0.72rem',
                          background: 'var(--bg-subtle)',
                          border: '1px solid var(--border-strong)',
                          color: 'var(--text-body)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.8rem',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                        title="Xem thông tin chi tiết & thao tác sinh viên"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                          <circle cx="12" cy="12" r="10" />
                          <path d="M12 16v-4" />
                          <path d="M12 8h.01" />
                        </svg>
                        <span>Chi tiết</span>
                      </button>
                    ),
                  },
                ]}
                data={students}
                loading={studentsLoading}
                searchable={true}
                searchPlaceholder="Tìm kiếm theo MSSV, họ tên, lớp, SĐT, email..."
                emptyMessage="Không tìm thấy sinh viên nào phù hợp."
                onSearchChange={(query) => {
                  fetchStudents(query);
                }}
              />
            </section>
          </div>
        )}

        {/* TAB: ỦY QUYỀN BAN CHẤP HÀNH CHI ĐOÀN (BÍ THƯ / PHÓ BÍ THƯ CHẤM ĐRL) */}
        {activeTab === 'delegates' && (
          <div className={styles.tabContent}>
            {/* Form Cấp Quyền Card */}
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '16px',
                border: '1px solid var(--border-color)',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05)',
                padding: '1.75rem',
                marginBottom: '1.75rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div>
                  <div style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', background: 'var(--tint-blue-bg)', color: 'var(--text-brand)', padding: '0.25rem 0.65rem', borderRadius: '8px', fontSize: '0.75rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                    <CheckCircleIcon size={14} /> Phân Quyền Tạm Thời 30 Ngày
                  </div>
                  <h2 style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', margin: '0.4rem 0 0.2rem' }}>
                    Cấp Quyền Tra Cứu ĐRL Cho Bí Thư / Phó Bí Thư Chi Đoàn
                  </h2>
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)', lineHeight: 1.4 }}>
                    Cấp quyền trong 1 tháng để Bí thư/Phó Bí thư tra cứu và xuất dữ liệu minh chứng của đoàn viên trong Chi đoàn (Lớp) mình phụ trách.
                  </p>
                </div>
              </div>

              <form onSubmit={grantPermission} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr)) auto', gap: '1rem', alignItems: 'flex-end' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.4rem', textTransform: 'uppercase' }}>
                    MSSV Bí Thư / Phó Bí Thư
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="VD: N22DCCN158 hoặc N25DCVT109"
                    value={grantMssv}
                    onChange={(e) => setGrantMssv(e.target.value.toUpperCase())}
                    style={{
                      width: '100%',
                      height: '44px',
                      padding: '0 0.85rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '10px',
                      fontSize: '0.9rem',
                      fontWeight: 700,
                      color: 'var(--text-primary)',
                      fontFamily: 'monospace',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.4rem', textTransform: 'uppercase' }}>
                    Chức Vụ Trong Chi Đoàn
                  </label>
                  <select
                    value={grantNotes}
                    onChange={(e) => setGrantNotes(e.target.value)}
                    style={{
                      width: '100%',
                      height: '44px',
                      padding: '0 0.85rem',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '10px',
                      fontSize: '0.85rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-subtle)',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  >
                    <option value="Bí thư Chi đoàn">Bí thư Chi đoàn</option>
                    <option value="Phó Bí thư Chi đoàn">Phó Bí thư Chi đoàn</option>
                    <option value="Ủy viên BCH Chi đoàn">Ủy viên BCH Chi đoàn</option>
                    <option value="Cán bộ phụ trách chấm ĐRL">Cán bộ phụ trách chấm ĐRL</option>
                  </select>
                </div>

                <div>
                  <button
                    type="submit"
                    disabled={granting}
                    style={{
                      height: '42px',
                      padding: '0 1.35rem',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontWeight: 600,
                      fontSize: '0.86rem',
                      cursor: granting ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      transition: 'background 0.15s ease',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    <ShieldCheckIcon size={14} color="#ffffff" />
                    <span>{granting ? 'Đang cấp quyền...' : 'Cấp quyền 30 ngày'}</span>
                  </button>
                </div>
              </form>

              {/* Live Preview Student Info */}
              {students.find((s) => s.mssv.toUpperCase() === grantMssv.trim().toUpperCase()) && (
                <div
                  style={{
                    marginTop: '0.85rem',
                    padding: '0.6rem 0.9rem',
                    background: 'var(--tint-green-bg)',
                    border: '1.5px solid var(--tint-green-border)',
                    borderRadius: '10px',
                    fontSize: '0.82rem',
                    color: 'var(--status-green-text)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                  }}
                >
                  <CheckCircleIcon size={16} color="var(--status-green-text)" />
                  <span>
                    Đã nhận diện: <strong style={{ color: 'var(--text-primary)' }}>{students.find((s) => s.mssv.toUpperCase() === grantMssv.trim().toUpperCase())?.full_name}</strong> — Chi đoàn (Lớp): <strong style={{ color: 'var(--text-brand-strong)', background: 'var(--tint-blue-strong)', padding: '0.15rem 0.5rem', borderRadius: '6px' }}>{students.find((s) => s.mssv.toUpperCase() === grantMssv.trim().toUpperCase())?.class_id}</strong>
                  </span>
                </div>
              )}
            </div>

            {/* Bảng danh sách cán bộ được cấp quyền */}
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '16px',
                border: '1px solid var(--border-color)',
                boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.05), 0 2px 4px -2px rgba(0, 0, 0, 0.05)',
                padding: '1.5rem',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '0.75rem' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'var(--tint-blue-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-brand)' }}>
                    <UsersIcon size={20} />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      Danh Sách Cán Bộ Chi Đoàn Đang Được Ủy Quyền
                    </h3>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Tổng cộng {delegates.length} tài khoản có hiệu lực
                    </span>
                  </div>
                </div>
              </div>

              <div className={styles.tableWrapper}>
                <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '0.85rem' }}>
                  <thead>
                    <tr style={{ background: 'var(--bg-subtle)', borderBottom: '1.5px solid var(--border-color)', color: 'var(--text-secondary)' }}>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em' }}>MSSV</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em' }}>Họ Và Tên</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Chi Đoàn (Lớp)</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Chức Vụ</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Ngày Cấp</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Hết Hạn</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', whiteSpace: 'nowrap' }}>Thời Hạn Còn Lại</th>
                      <th style={{ padding: '0.85rem 1rem', fontWeight: 800, textTransform: 'uppercase', fontSize: '0.72rem', letterSpacing: '0.05em', textAlign: 'center', whiteSpace: 'nowrap' }}>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {delegatesLoading ? (
                      <tr>
                        <td colSpan={8} style={{ padding: '3.5rem 1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem' }}>
                            <div className={styles.tableSpinner}></div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Đang tải danh sách cán bộ Chi đoàn...</span>
                          </div>
                        </td>
                      </tr>
                    ) : delegates.length === 0 ? (
                      <tr>
                        <td colSpan={8} style={{ padding: '3rem 1rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: '0.5rem' }}>
                            <UsersIcon size={32} color="var(--text-subtle)" />
                          </div>
                          Chưa có cán bộ Chi đoàn nào được cấp quyền tra cứu ĐRL.
                        </td>
                      </tr>
                    ) : (
                      delegates.map((del) => (
                        <tr key={del.id} style={{ borderBottom: '1px solid var(--border-color)', transition: 'background 0.15s ease' }}>
                          <td style={{ padding: '0.85rem 1rem', fontWeight: 800, fontFamily: 'monospace', color: 'var(--text-brand)', whiteSpace: 'nowrap' }}>
                            {del.mssv}
                          </td>
                          <td style={{ padding: '0.85rem 1rem' }}>
                            <div style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{del.full_name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{del.email}</div>
                          </td>
                          <td style={{ padding: '0.85rem 1rem', whiteSpace: 'nowrap' }}>
                            <span style={{ display: 'inline-block', padding: '0.25rem 0.65rem', background: 'var(--tint-blue-bg)', color: 'var(--text-brand-strong)', border: '1px solid var(--tint-blue-border)', borderRadius: '8px', fontWeight: 800, fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                              {del.class_id}
                            </span>
                          </td>
                          <td style={{ padding: '0.85rem 1rem', whiteSpace: 'nowrap' }}>
                            <span style={{ display: 'inline-block', padding: '0.25rem 0.65rem', background: 'var(--tint-purple-strong)', color: '#7e22ce', border: '1px solid var(--tint-purple-border)', borderRadius: '8px', fontWeight: 700, fontSize: '0.78rem' }}>
                              {del.notes || 'Bí thư Chi đoàn'}
                            </span>
                          </td>
                          <td style={{ padding: '0.85rem 1rem', color: 'var(--text-muted)', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                            {new Date(del.granted_at).toLocaleDateString('vi-VN')}
                          </td>
                          <td style={{ padding: '0.85rem 1rem', color: 'var(--text-muted)', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                            {new Date(del.expires_at).toLocaleDateString('vi-VN')}
                          </td>
                          <td style={{ padding: '0.85rem 1rem', whiteSpace: 'nowrap' }}>
                            {del.status === 'active' ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.65rem', background: 'var(--tint-green-strong)', color: 'var(--status-green-text)', border: '1px solid var(--tint-green-border)', borderRadius: '12px', fontSize: '0.78rem', fontWeight: 800, whiteSpace: 'nowrap' }}>
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#16a34a' }}></span>
                                Còn {del.daysLeft} ngày
                              </span>
                            ) : (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.25rem 0.65rem', background: 'var(--tint-red-strong)', color: 'var(--status-red-text)', border: '1px solid var(--tint-red-border)', borderRadius: '12px', fontSize: '0.78rem', fontWeight: 800, whiteSpace: 'nowrap' }}>
                                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#dc2626' }}></span>
                                Đã Hết Hạn
                              </span>
                            )}
                          </td>
                          <td style={{ padding: '0.85rem 1rem', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <button
                              type="button"
                              onClick={() => revokePermission(del.id, del.full_name)}
                              style={{
                                padding: '0.4rem 0.85rem',
                                background: 'var(--tint-red-bg)',
                                border: '1px solid var(--tint-red-border)',
                                color: 'var(--status-red-text)',
                                borderRadius: '8px',
                                fontWeight: 700,
                                fontSize: '0.78rem',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '0.3rem',
                                transition: 'all 0.15s ease',
                              }}
                            >
                              <span>Thu Hồi Quyền</span>
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {/* TAB 5: DANH SÁCH ĐEN (BLACKLIST) */}
        {activeTab === 'blacklist' && (
          <div className={styles.tabContent}>
            {/* Thêm vào blacklist thủ công */}
            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <ShieldCheckIcon size={20} color="var(--status-red-text)" />
                    Khóa Đăng Ký Thủ Công (Thêm Vào Blacklist)
                  </h2>
                  <p className={styles.sectionSubtitle}>
                    Dành cho các trường hợp sinh viên vi phạm kỷ luật, gian lận điểm danh đặc biệt cần cấm tham gia sự kiện
                  </p>
                </div>
              </div>

              <form onSubmit={manualBan} className={styles.roomFormGrid}>
                <div className={styles.formGroup}>
                  <label className={styles.label}>Mã Số Sinh Viên (MSSV)</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: N22DCCN001"
                    value={banMssv}
                    onChange={(e) => setBanMssv(e.target.value)}
                    className={styles.input}
                  />
                </div>
                <div className={styles.formGroup} style={{ flex: 2 }}>
                  <label className={styles.label}>Lý do khóa tài khoản</label>
                  <input
                    type="text"
                    required
                    placeholder="VD: Vi phạm kỷ luật, gian lận điểm danh..."
                    value={banReason}
                    onChange={(e) => setBanReason(e.target.value)}
                    className={styles.input}
                  />
                </div>
                <button
                  type="submit"
                  disabled={banning}
                  className={styles.submitBtn}
                  style={{ background: '#dc2626' }}
                >
                  <ShieldCheckIcon size={16} />
                  <span>{banning ? 'Đang khóa...' : 'Khóa Blacklist'}</span>
                </button>
              </form>
            </section>

            {/* Hướng dẫn nghiệp vụ xử lý khiếu nại & miễn vắng */}
            <div
              style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border-strong)',
                borderRadius: '12px',
                padding: '1.25rem 1.5rem',
                marginBottom: '1.5rem',
                display: 'flex',
                gap: '1rem',
                alignItems: 'flex-start',
              }}
            >
              <div
                style={{
                  background: 'var(--tint-blue-bg)',
                  color: 'var(--text-brand)',
                  borderRadius: '10px',
                  padding: '0.6rem',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <ShieldCheckIcon size={24} />
              </div>
              <div style={{ flex: 1, fontSize: '0.88rem', color: 'var(--text-body)', lineHeight: 1.6 }}>
                <strong style={{ color: 'var(--text-primary)', fontSize: '0.95rem', display: 'block', marginBottom: '0.25rem' }}>
                  Quy trình nghiệp vụ xử lý khiếu nại & Miễn trừ điểm vắng (Super Admin)
                </strong>
                <span>
                  • Sinh viên tích lũy đủ <strong>3 lần vắng mặt</strong> sau khi đã đăng ký sẽ tự động bị hệ thống khóa quyền đăng ký sự kiện (Blacklist).
                </span>
                <br />
                <span>
                  • Khi có khiếu nại kèm minh chứng hợp lệ (giấy xin phép Khoa, lịch thi trùng, giấy y tế), Super Admin có thể nhấn <strong>&quot;Xóa đánh dấu&quot;</strong> cho từng sự kiện tương ứng hoặc <strong>&quot;Mở Khóa Toàn Bộ&quot;</strong>.
                </span>
                <br />
                <span>
                  • Mỗi thao tác gỡ vắng bắt buộc nhập <strong>Lý do nghiệp vụ</strong> để lưu vết thanh tra (người duyệt, thời gian, căn cứ). Khi số lần vắng giảm dưới 3, hệ thống sẽ tự động mở khóa quyền đăng ký cho sinh viên.
                </span>
              </div>
            </div>

            {/* Bộ lọc & Tìm kiếm sinh viên kỷ luật */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '1rem',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: '1.25rem',
                background: 'var(--bg-surface)',
                padding: '1rem 1.25rem',
                borderRadius: '12px',
                border: '1px solid var(--border-color)',
              }}
            >
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => { setBlacklistFilter('all'); setBlacklistPage(1); }}
                  style={{
                    padding: '0.45rem 0.9rem',
                    borderRadius: '8px',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    border: '1px solid',
                    borderColor: blacklistFilter === 'all' ? 'var(--pill-active-border, #18181b)' : 'var(--border-color)',
                    background: blacklistFilter === 'all' ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-surface)',
                    color: blacklistFilter === 'all' ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  Tất cả ({penalties.length})
                </button>
                <button
                  type="button"
                  onClick={() => { setBlacklistFilter('blacklisted'); setBlacklistPage(1); }}
                  style={{
                    padding: '0.45rem 0.9rem',
                    borderRadius: '8px',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    border: '1px solid',
                    borderColor: blacklistFilter === 'blacklisted' ? '#ef4444' : 'var(--border-color)',
                    background: blacklistFilter === 'blacklisted' ? 'var(--tint-red-bg)' : 'var(--bg-surface)',
                    color: blacklistFilter === 'blacklisted' ? 'var(--status-red-text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  Đang Khóa Blacklist ({penalties.filter(isPenBlacklisted).length})
                </button>
                <button
                  type="button"
                  onClick={() => { setBlacklistFilter('warning'); setBlacklistPage(1); }}
                  style={{
                    padding: '0.45rem 0.9rem',
                    borderRadius: '8px',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    border: '1px solid',
                    borderColor: blacklistFilter === 'warning' ? '#f59e0b' : 'var(--border-color)',
                    background: blacklistFilter === 'warning' ? 'var(--tint-amber-bg)' : 'var(--bg-surface)',
                    color: blacklistFilter === 'warning' ? 'var(--status-amber-text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  Cảnh Báo 1-2 Lần ({penalties.filter((p) => !isPenBlacklisted(p) && p.missed_count > 0).length})
                </button>
                <button
                  type="button"
                  onClick={() => { setBlacklistFilter('pardoned'); setBlacklistPage(1); }}
                  style={{
                    padding: '0.45rem 0.9rem',
                    borderRadius: '8px',
                    fontSize: '0.85rem',
                    fontWeight: 700,
                    border: '1px solid',
                    borderColor: blacklistFilter === 'pardoned' ? '#10b981' : 'var(--border-color)',
                    background: blacklistFilter === 'pardoned' ? 'var(--tint-green-bg)' : 'var(--bg-surface)',
                    color: blacklistFilter === 'pardoned' ? 'var(--status-green-text)' : 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                >
                  Đã Mở Khóa / Miễn Trừ ({penalties.filter((p) => !isPenBlacklisted(p) && p.missed_count === 0).length})
                </button>
              </div>

              <div style={{ position: 'relative', minWidth: '260px' }}>
                <input
                  type="text"
                  placeholder="Tìm theo MSSV, tên, lớp, sự kiện..."
                  value={blacklistSearch}
                  onChange={(e) => {
                    setBlacklistSearch(e.target.value);
                    setBlacklistPage(1);
                  }}
                  style={{
                    width: '100%',
                    padding: '0.5rem 0.75rem 0.5rem 2.2rem',
                    borderRadius: '8px',
                    border: '1px solid var(--border-strong)',
                    fontSize: '0.85rem',
                    outline: 'none',
                    boxSizing: 'border-box',
                  }}
                />
                <div style={{ position: 'absolute', left: '0.75rem', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-subtle)' }}>
                  <SearchIcon size={15} />
                </div>
              </div>
            </div>

            {/* Danh sách sinh viên vi phạm & Blacklist */}
            <section className={styles.section}>
              <div className={styles.sectionHeader} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
                <div>
                  <h2 className={styles.sectionTitle}>
                    <ShieldCheckIcon size={20} color="var(--status-red-text)" />
                    Danh Sách Sinh Viên Vi Phạm & Đang Bị Khóa ({penalties.length})
                  </h2>
                  <p className={styles.sectionSubtitle}>
                    Hệ thống tự động khóa đăng ký khi sinh viên tích lũy đủ 3 lần vắng mặt sau khi đã đăng ký. Super Admin có quyền xóa khỏi Blacklist / mở khóa.
                  </p>
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setPardonEventModalOpen(true)}
                    className={styles.submitBtn}
                    style={{
                      background: '#b45309',
                      padding: '0.55rem 1.1rem',
                      fontSize: '0.84rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                    }}
                    title="Gỡ vi phạm hàng loạt cho tất cả SV bị đánh vắng ở 1 sự kiện cụ thể"
                  >
                    <ShieldCheckIcon size={16} />
                    <span>Gỡ VP theo sự kiện</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleReconcileAllPastEvents}
                    disabled={reconcilingAll}
                    className={styles.submitBtn}
                    style={{
                      background: 'var(--btn-dark-bg, #18181b)',
                      color: 'var(--btn-dark-fg, #ffffff)',
                      padding: '0.55rem 1.1rem',
                      fontSize: '0.84rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      cursor: reconcilingAll ? 'not-allowed' : 'pointer',
                      opacity: reconcilingAll ? 0.7 : 1,
                    }}
                    title="Quét và chốt sổ tất cả các sự kiện đã kết thúc từ 3 ngày trước"
                  >
                    <ClockIcon size={16} />
                    <span>{reconcilingAll ? 'Đang chốt sổ toàn trường...' : 'Chốt Sổ Sự Kiện Đã Qua (> 3 Ngày)'}</span>
                  </button>
                </div>
              </div>

              <div className={styles.tableWrapper}>
                <table className={styles.table}>
                  <thead>
                    <tr>
                      <th>MSSV & Họ Tên</th>
                      <th>Lớp & Email</th>
                      <th>Số Lần Vắng Mặt</th>
                      <th>Trạng Thái</th>
                      <th>Lý Do & Chi Tiết Từng Sự Kiện Vi Phạm</th>
                      <th>Thao Tác</th>
                    </tr>
                  </thead>
                  <tbody>
                    {penaltiesLoading ? (
                      <tr>
                        <td colSpan={6} className={styles.emptyState} style={{ padding: '3.5rem 1rem' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '0.75rem', color: 'var(--text-muted)' }}>
                            <div className={styles.tableSpinner}></div>
                            <span style={{ fontWeight: 600, fontSize: '0.9rem' }}>Đang tải danh sách vi phạm & Blacklist...</span>
                          </div>
                        </td>
                      </tr>
                    ) : penalties.length === 0 ? (
                      <tr>
                        <td colSpan={6} className={styles.emptyState}>
                          Hiện tại không có sinh viên nào trong danh sách đen hoặc bị cảnh cáo.
                        </td>
                      </tr>
                    ) : displayedPenalties.length === 0 ? (
                      <tr>
                        <td colSpan={6} className={styles.emptyState} style={{ padding: '2.5rem 1rem' }}>
                          Không tìm thấy sinh viên nào phù hợp với bộ lọc hiện tại.
                        </td>
                      </tr>
                    ) : (
                      paginatedPenalties.map((pen) => {
                        const { full_name: displayName, class_id: displayClass, email: displayEmail } = resolvePenaltyStudent(pen);
                        return (
                          <tr key={pen.mssv}>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                                <span style={{ fontWeight: 700, color: 'var(--text-primary)' }}>{pen.mssv}</span>
                                <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{displayName}</span>
                              </div>
                            </td>
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.85rem' }}>
                                <span style={{ fontWeight: 600 }}>{displayClass}</span>
                                <span style={{ color: 'var(--text-muted)' }}>{displayEmail}</span>
                              </div>
                            </td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                              <span
                                style={{
                                  padding: '0.25rem 0.65rem',
                                  background: isPenBlacklisted(pen) || pen.missed_count >= 3 ? 'var(--tint-red-strong)' : pen.missed_count === 2 ? 'var(--tint-amber-strong)' : pen.missed_count === 1 ? 'var(--tint-blue-bg)' : 'var(--tint-green-strong)',
                                  color: isPenBlacklisted(pen) || pen.missed_count >= 3 ? 'var(--status-red-text)' : pen.missed_count === 2 ? 'var(--status-amber-text)' : pen.missed_count === 1 ? 'var(--text-brand-strong)' : 'var(--status-green-text)',
                                  borderRadius: '12px',
                                  fontWeight: 800,
                                  fontSize: '0.85rem',
                                }}
                              >
                                {isPenBlacklisted(pen) ? Math.max(pen.missed_count, 3) : pen.missed_count} / 3 lần
                              </span>
                            </div>
                          </td>
                          <td>
                            {isPenBlacklisted(pen) ? (
                              <span
                                style={{
                                  padding: '0.3rem 0.75rem',
                                  background: 'var(--tint-red-strong)',
                                  color: 'var(--status-red-text)',
                                  borderRadius: '16px',
                                  fontSize: '0.8rem',
                                  fontWeight: 800,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.3rem',
                                }}
                              >
                                Đã Blacklist
                              </span>
                            ) : pen.missed_count > 0 ? (
                              <span
                                style={{
                                  padding: '0.3rem 0.75rem',
                                  background: 'var(--tint-amber-strong)',
                                  color: 'var(--status-amber-text)',
                                  borderRadius: '16px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                }}
                              >
                                Cảnh Báo ({pen.missed_count}/3)
                              </span>
                            ) : (
                              <span
                                style={{
                                  padding: '0.3rem 0.75rem',
                                  background: 'var(--tint-green-strong)',
                                  color: 'var(--status-green-text)',
                                  borderRadius: '16px',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                }}
                              >
                                Bình Thường (Đã gỡ)
                              </span>
                            )}
                          </td>
                          <td style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', minWidth: '320px', maxWidth: '440px' }}>
                            {(() => {
                              const items = parsePenaltyNotes(pen.notes);
                              if (items.length === 0) {
                                return (
                                  <span style={{ color: 'var(--text-subtle)', fontStyle: 'italic' }}>
                                    {pen.notes || 'Chưa có ghi chú vi phạm cụ thể'}
                                  </span>
                                );
                              }
                              return (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', minWidth: 0, maxWidth: '100%' }}>
                                  {items.map((item, idx) => {
                                    if (item.isPardoned) {
                                      return (
                                        <div
                                          key={item.id || idx}
                                          style={{
                                            background: 'var(--tint-green-bg)',
                                            border: '1px solid var(--tint-green-border)',
                                            borderRadius: '8px',
                                            padding: '0.5rem 0.65rem',
                                            display: 'flex',
                                            flexDirection: 'column',
                                            gap: '0.2rem',
                                            minWidth: 0,
                                            maxWidth: '100%',
                                            overflow: 'hidden',
                                          }}
                                        >
                                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0, flexWrap: 'wrap' }}>
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', minWidth: 0, maxWidth: '100%' }}>
                                              <span
                                                style={{
                                                  background: 'var(--tint-green-strong)',
                                                  color: 'var(--status-green-text)',
                                                  fontSize: '0.72rem',
                                                  fontWeight: 800,
                                                  padding: '0.15rem 0.45rem',
                                                  borderRadius: '4px',
                                                  display: 'inline-flex',
                                                  alignItems: 'center',
                                                  gap: '0.25rem',
                                                }}
                                              >
                                                <CheckCircleIcon size={12} />
                                                Đã miễn vắng
                                              </span>
                                              <span style={{ fontWeight: 700, fontSize: '0.82rem', color: 'var(--status-green-text)' }}>
                                                {item.eventName}
                                              </span>
                                            </div>
                                            {item.eventDate && (
                                              <span style={{ fontSize: '0.72rem', color: 'var(--status-green-text)', whiteSpace: 'nowrap' }}>
                                                {item.eventDate}
                                              </span>
                                            )}
                                          </div>
                                          {item.pardonReason && (
                                            <div style={{ fontSize: '0.78rem', color: '#14532d', fontWeight: 600 }}>
                                              Lý do: {item.pardonReason}
                                            </div>
                                          )}
                                          {item.pardonedBy && (
                                            <div style={{ fontSize: '0.7rem', color: 'var(--status-green-text)', opacity: 0.9 }}>
                                              Xử lý: <strong>{item.pardonedBy}</strong> {item.pardonedAt ? `• ${item.pardonedAt}` : ''}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    }

                                    // Active strike or custom note
                                    return (
                                      <div
                                        key={item.id || idx}
                                        style={{
                                          background: 'var(--tint-red-bg)',
                                          border: '1px solid var(--tint-red-border)',
                                          borderRadius: '8px',
                                          padding: '0.5rem 0.65rem',
                                          display: 'flex',
                                          flexDirection: 'column',
                                          gap: '0.35rem',
                                          minWidth: 0,
                                          maxWidth: '100%',
                                          overflow: 'hidden',
                                        }}
                                      >
                                        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '0.5rem', minWidth: 0, flexWrap: 'wrap' }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', minWidth: 0, flex: 1 }}>
                                            <span
                                              style={{
                                                background: 'var(--tint-red-strong)',
                                                color: 'var(--status-red-text)',
                                                fontSize: '0.72rem',
                                                fontWeight: 800,
                                                padding: '0.15rem 0.45rem',
                                                borderRadius: '4px',
                                                flexShrink: 0,
                                              }}
                                            >
                                              Vắng mặt
                                            </span>
                                            <span
                                              style={{
                                                fontWeight: 700,
                                                fontSize: '0.82rem',
                                                color: 'var(--text-body)',
                                                whiteSpace: 'normal',
                                                overflowWrap: 'anywhere',
                                                wordBreak: 'break-word',
                                                minWidth: 0,
                                              }}
                                            >
                                              {item.eventName}
                                            </span>
                                          </div>
                                          {item.eventDate && (
                                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                                              {item.eventDate}
                                            </span>
                                          )}
                                        </div>
                                        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.15rem' }}>
                                          <button
                                            type="button"
                                            onClick={() => openPardonSingleModal(pen, item)}
                                            style={{
                                              padding: '0.25rem 0.6rem',
                                              background: 'var(--bg-surface)',
                                              border: '1px solid #f87171',
                                              color: 'var(--status-red-text)',
                                              borderRadius: '6px',
                                              fontSize: '0.75rem',
                                              fontWeight: 700,
                                              display: 'inline-flex',
                                              alignItems: 'center',
                                              gap: '0.3rem',
                                              cursor: 'pointer',
                                              transition: 'all 0.15s ease',
                                            }}
                                            title="Gỡ vắng sự kiện này & cập nhật hồ sơ nghiệp vụ"
                                          >
                                            <RotateCcwIcon size={12} />
                                            Xóa đánh dấu (Gỡ vắng)
                                          </button>
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              );
                            })()}
                          </td>
                          <td>
                            {pen.is_blacklisted || pen.missed_count > 0 ? (
                              <button
                                type="button"
                                onClick={() => openUnbanAllModal(pen)}
                                style={{
                                  padding: '0.45rem 0.85rem',
                                  background: '#16a34a',
                                  color: '#ffffff',
                                  border: 'none',
                                  borderRadius: '8px',
                                  fontWeight: 700,
                                  fontSize: '0.8rem',
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.35rem',
                                  whiteSpace: 'nowrap',
                                }}
                                title="Mở khóa toàn bộ và xóa khỏi danh sách đen"
                              >
                                <UnlockIcon size={14} />
                                Mở Khóa Toàn Bộ
                              </button>
                            ) : (
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.3rem',
                                  color: 'var(--status-green-text)',
                                  fontSize: '0.8rem',
                                  fontWeight: 700,
                                  background: 'var(--tint-green-bg)',
                                  padding: '0.35rem 0.65rem',
                                  borderRadius: '6px',
                                }}
                              >
                                <CheckCircleIcon size={15} />
                                Đã xử lý xong
                              </span>
                            )}
                          </td>
                        </tr>
                      );
                    })
                    )}
                  </tbody>
                </table>

                {!penaltiesLoading && displayedPenalties.length > 0 && (
                  <div className={styles.tableFooter}>
                    <div>
                      Hiển thị <strong>{(currentBlacklistPage - 1) * BLACKLIST_PAGE_SIZE + 1} - {Math.min(currentBlacklistPage * BLACKLIST_PAGE_SIZE, displayedPenalties.length)}</strong> / Tổng <strong>{displayedPenalties.length}</strong> sinh viên vi phạm
                    </div>

                    {totalBlacklistPages > 1 && (
                      <div className={styles.tablePagination}>
                        <button
                          type="button"
                          className={styles.tablePageBtn}
                          onClick={() => setBlacklistPage(1)}
                          disabled={currentBlacklistPage <= 1}
                          title="Trang đầu"
                        >
                          «
                        </button>
                        <button
                          type="button"
                          className={styles.tablePageBtn}
                          onClick={() => setBlacklistPage((p) => Math.max(1, p - 1))}
                          disabled={currentBlacklistPage <= 1}
                          title="Trang trước"
                        >
                          ‹ Trước
                        </button>
                        <span className={styles.tablePageInfo}>
                          Trang {currentBlacklistPage} / {totalBlacklistPages}
                        </span>
                        <button
                          type="button"
                          className={styles.tablePageBtn}
                          onClick={() => setBlacklistPage((p) => Math.min(totalBlacklistPages, p + 1))}
                          disabled={currentBlacklistPage >= totalBlacklistPages}
                          title="Trang sau"
                        >
                          Sau ›
                        </button>
                        <button
                          type="button"
                          className={styles.tablePageBtn}
                          onClick={() => setBlacklistPage(totalBlacklistPages)}
                          disabled={currentBlacklistPage >= totalBlacklistPages}
                          title="Trang cuối"
                        >
                          »
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* TAB 6: BẢO TRÌ & CÀI ĐẶT */}
        {activeTab === 'ranking' && (
          <div className={styles.tabContent}>
            <RankingBoard
              canExport
              onManageSemestersClick={() => switchTab('settings')}
            />
          </div>
        )}

        {activeTab === 'settings' && (
          <div className={styles.tabContent}>
            <section className={styles.section}>
              <SemesterManagerSection />
              <GraduatedCohortsManager
                onCohortChanged={() => {
                  fetchStats();
                  fetchStudents();
                }}
              />
              <PushBroadcastManager />
            </section>

            <section className={styles.section}>
              <div className={styles.sectionHeader}>
                <h2 className={styles.sectionTitle}>
                  <ShieldCheckIcon size={20} color="var(--status-red-text)" />
                  Bảo trì chốt điểm rèn luyện & Toàn hệ thống
                </h2>
              </div>
              <MaintenanceToggle />
            </section>
          </div>
        )}
        {/* MODAL: TRA CỨU CHI TIẾT HOẠT ĐỘNG SINH VIÊN */}
        {selectedStudentMssv && (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 23, 42, 0.65)',
              backdropFilter: 'blur(4px)',
              zIndex: 999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={() => setSelectedStudentMssv(null)}
          >
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '20px',
                maxWidth: '780px',
                width: '100%',
                maxHeight: '88vh',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                border: '1px solid var(--border-color)',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div
                style={{
                  padding: '1.15rem 1.5rem',
                  background: 'var(--bg-subtle)',
                  borderBottom: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    Hồ sơ minh chứng hoạt động Đoàn
                  </div>
                  <h3 style={{ margin: '0.2rem 0 0', fontSize: '1.15rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                    {studentHistoryData?.user?.full_name || selectedStudentMssv}
                  </h3>
                  <div style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', marginTop: '0.2rem' }}>
                    MSSV: <strong>{selectedStudentMssv}</strong> • Lớp: <strong>{studentHistoryData?.user?.class_id || 'Chưa rõ'}</strong> • SĐT: <strong>{studentHistoryData?.user?.phone || 'Chưa có'}</strong> • Email: <strong>{studentHistoryData?.user?.email || 'N/A'}</strong>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedStudentMssv(null)}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    borderRadius: '8px',
                    width: '32px',
                    height: '32px',
                    fontSize: '1.2rem',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <CloseIcon size={18} color="currentColor" />
                </button>
              </div>

              {/* Modal Content */}
              <div style={{ padding: '1.5rem', overflowY: 'auto', flex: 1 }}>
                {historyLoading ? (
                  <div style={{ padding: '3rem', textAlign: 'center', color: 'var(--text-muted)' }}>
                    <div style={{ width: '28px', height: '28px', border: '2.5px solid var(--text-primary)', borderTopColor: 'transparent', borderRadius: '50%', animation: 'spin 0.8s linear infinite', margin: '0 auto 1rem' }}></div>
                    Đang tải dữ liệu hoạt động của sinh viên {selectedStudentMssv}...
                  </div>
                ) : studentHistoryData ? (
                  <>
                    {/* Summary Cards */}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '1rem', marginBottom: '1.5rem' }}>
                      <div style={{ background: 'var(--tint-green-bg)', border: '1.5px solid var(--tint-green-border)', borderRadius: '12px', padding: '0.85rem 1rem' }}>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--status-green-text)', textTransform: 'uppercase' }}>
                          Sự Kiện Đã Điểm Danh
                        </div>
                        <div style={{ fontSize: '1.6rem', fontWeight: 900, color: 'var(--status-green-text)', marginTop: '0.2rem' }}>
                          {studentHistoryData.total_attended} sự kiện
                        </div>
                      </div>

                      <div style={{ background: studentHistoryData.penalty?.is_blacklisted ? 'var(--tint-red-bg)' : 'var(--bg-subtle)', border: `1.5px solid ${studentHistoryData.penalty?.is_blacklisted ? 'var(--tint-red-border)' : 'var(--border-color)'}`, borderRadius: '12px', padding: '0.85rem 1rem' }}>
                        <div style={{ fontSize: '0.75rem', fontWeight: 700, color: studentHistoryData.penalty?.is_blacklisted ? 'var(--status-red-text)' : 'var(--text-muted)', textTransform: 'uppercase' }}>
                          Trạng Thái Kỷ Luật
                        </div>
                        <div style={{ fontSize: '1rem', fontWeight: 800, color: studentHistoryData.penalty?.is_blacklisted ? 'var(--status-red-text)' : 'var(--status-green-text)', marginTop: '0.35rem' }}>
                          {studentHistoryData.penalty?.is_blacklisted ? 'Đang Bị Khóa Đăng Ký' : `Bình Thường (Vắng ${studentHistoryData.penalty?.missed_count || 0}/3)`}
                        </div>
                      </div>
                    </div>

                    {/* History Table */}
                    <h4 style={{ margin: '0 0 0.75rem', fontSize: '0.95rem', fontWeight: 800, color: 'var(--text-body)' }}>
                      Danh Sách Sự Kiện Đã Tham Gia ({studentHistoryData.history?.length || 0})
                    </h4>

                    {studentHistoryData.history && studentHistoryData.history.length > 0 ? (
                      <div className={styles.tableWrapper}>
                        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', textAlign: 'left' }}>
                          <thead>
                            <tr style={{ background: 'var(--bg-subtle)', borderBottom: '1px solid var(--border-color)', color: 'var(--text-muted)' }}>
                              <th style={{ padding: '0.75rem 1rem' }}>Tên Sự Kiện</th>
                              <th style={{ padding: '0.75rem 1rem' }}>Số Buổi</th>
                              <th style={{ padding: '0.75rem 1rem' }}>Đơn Vị Tổ Chức</th>
                              <th style={{ padding: '0.75rem 1rem' }}>Thời Gian Check-in</th>
                              <th style={{ padding: '0.75rem 1rem' }}>Vai Trò</th>
                            </tr>
                          </thead>
                          <tbody>
                            {studentHistoryData.history.map((h: any) => {
                              const sCount = h.session_count || 1;
                              const sTotal = h.total_sessions || 1;
                              const isFull = sCount >= sTotal;
                              return (
                                <tr key={h.id} style={{ borderBottom: '1px solid var(--border-color)' }}>
                                  <td style={{ padding: '0.75rem 1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                                    <div>{h.event_name}</div>
                                    {(sTotal > 1 || (h.session_names && h.session_names !== 'Buổi chính')) && (
                                      <div style={{ fontSize: '0.73rem', color: 'var(--text-secondary)', fontWeight: 600, marginTop: '0.15rem' }}>
                                        Buổi: {h.session_names}
                                      </div>
                                    )}
                                  </td>
                                  <td style={{ padding: '0.75rem 1rem', whiteSpace: 'nowrap' }}>
                                    <span
                                      style={{
                                        padding: '0.2rem 0.55rem',
                                        borderRadius: '999px',
                                        fontSize: '0.75rem',
                                        fontWeight: 800,
                                        background: isFull ? 'var(--tint-green-strong)' : 'var(--tint-amber-strong)',
                                        color: isFull ? 'var(--status-green-text)' : 'var(--status-amber-text)',
                                        border: `1px solid ${isFull ? 'var(--tint-green-border)' : 'var(--tint-amber-border)'}`,
                                      }}
                                    >
                                      {sCount}/{sTotal} buổi
                                    </span>
                                  </td>
                                  <td style={{ padding: '0.75rem 1rem', color: 'var(--text-secondary)' }}>
                                    {h.organizer}
                                  </td>
                                  <td style={{ padding: '0.75rem 1rem', color: 'var(--text-muted)' }}>
                                    {new Date(h.checkin_time).toLocaleString('vi-VN')}
                                  </td>
                                  <td style={{ padding: '0.75rem 1rem' }}>
                                    <span
                                      style={{
                                        padding: '0.25rem 0.6rem',
                                        borderRadius: '12px',
                                        fontSize: '0.75rem',
                                        fontWeight: 700,
                                        background: h.participate_role === 'volunteer' ? 'var(--tint-amber-strong)' : h.participate_role === 'organizer' ? 'var(--tint-purple-strong)' : 'var(--tint-green-strong)',
                                        color: h.participate_role === 'volunteer' ? 'var(--status-amber-text)' : h.participate_role === 'organizer' ? '#7e22ce' : 'var(--status-green-text)',
                                      }}
                                    >
                                      {h.participate_role === 'volunteer' ? 'Tình Nguyện Viên' : h.participate_role === 'organizer' ? 'Ban Tổ Chức' : 'Người Tham Gia'}
                                    </span>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div style={{ padding: '2.5rem', textAlign: 'center', background: 'var(--bg-subtle)', borderRadius: '12px', color: 'var(--text-muted)' }}>
                        Sinh viên chưa có dữ liệu điểm danh sự kiện nào trong hệ thống.
                      </div>
                    )}
                  </>
                ) : null}
              </div>

              {/* Modal Footer */}
              <div style={{ padding: '1rem 1.5rem', background: 'var(--bg-subtle)', borderTop: '1px solid var(--border-color)', display: 'flex', justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  onClick={() => setSelectedStudentMssv(null)}
                  style={{
                    padding: '0.5rem 1.25rem',
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                    color: 'var(--text-body)',
                  }}
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        )}

        {/* MODAL: CẬP NHẬT NHANH THỜI GIAN & ĐỊA ĐIỂM SỰ KIỆN */}
        {editEventModal && (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 23, 42, 0.65)',
              backdropFilter: 'blur(4px)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={() => !editEventSaving && setEditEventModal(null)}
          >
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '16px',
                maxWidth: '540px',
                width: '100%',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                border: '1px solid var(--border-color)',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div
                style={{
                  padding: '1.1rem 1.4rem',
                  borderBottom: '1px solid var(--border-color)',
                  borderLeft: '3px solid var(--brand-accent)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: 'var(--text-brand)' }}>
                    Cập nhật nhanh thông tin sự kiện
                  </div>
                  <div style={{ fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)', marginTop: '0.15rem' }}>
                    {editEventModal.event_name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => !editEventSaving && setEditEventModal(null)}
                  style={{
                    background: 'var(--bg-muted)',
                    border: 'none',
                    color: 'var(--text-secondary)',
                    width: '32px',
                    height: '32px',
                    borderRadius: '50%',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.15rem',
                    fontWeight: 700,
                  }}
                >
                  ×
                </button>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!editEventModal.event_name.trim()) {
                    showToast('Tên sự kiện không được để trống', 'error');
                    return;
                  }
                  if (
                    editEventModal.end_date &&
                    editEventModal.event_date &&
                    editEventModal.end_date < editEventModal.event_date
                  ) {
                    showToast('Ngày kết thúc không được nhỏ hơn ngày bắt đầu', 'error');
                    return;
                  }

                  setEditEventSaving(true);
                  try {
                    const res = await fetch(`/api/events/${editEventModal.event_id}`, {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        event_name: editEventModal.event_name.trim(),
                        event_date: editEventModal.event_date || undefined,
                        end_date: editEventModal.end_date || '',
                        start_time: editEventModal.start_time || undefined,
                        end_time: editEventModal.end_time || undefined,
                        location: editEventModal.location.trim(),
                      }),
                    });
                    const json = await res.json().catch(() => ({}));
                    if (!res.ok || !json.success) {
                      showToast(json?.error || 'Không thể cập nhật sự kiện', 'error');
                      return;
                    }
                    setEvents((prev) =>
                      prev.map((ev) =>
                        ev.event_id === editEventModal.event_id
                          ? {
                              ...ev,
                              event_name: editEventModal.event_name.trim(),
                              event_date: editEventModal.event_date || ev.event_date,
                              end_date: json.data?.end_date ?? (editEventModal.end_date || null),
                              start_time: editEventModal.start_time || ev.start_time,
                              end_time: editEventModal.end_time || ev.end_time,
                              location: json.data?.location ?? (editEventModal.location.trim() || null),
                              room_name: json.data?.room_name ?? (editEventModal.location.trim() || null),
                            }
                          : ev
                      )
                    );
                    showToast('Đã cập nhật thời gian & địa điểm sự kiện!', 'success');
                    setEditEventModal(null);
                    fetchEvents();
                  } catch {
                    showToast('Lỗi kết nối máy chủ khi cập nhật sự kiện', 'error');
                  } finally {
                    setEditEventSaving(false);
                  }
                }}
                style={{ padding: '1.25rem 1.4rem', display: 'flex', flexDirection: 'column', gap: '0.95rem' }}
              >
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                    Tên sự kiện *
                  </label>
                  <input
                    type="text"
                    required
                    value={editEventModal.event_name}
                    onChange={(e) => setEditEventModal({ ...editEventModal, event_name: e.target.value })}
                    style={{ width: '100%', height: '40px', padding: '0 0.75rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.9rem', color: 'var(--text-primary)' }}
                  />
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                      Ngày bắt đầu
                    </label>
                    <input
                      type="date"
                      value={editEventModal.event_date}
                      onChange={(e) => setEditEventModal({ ...editEventModal, event_date: e.target.value })}
                      style={{ width: '100%', height: '40px', padding: '0 0.65rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.88rem', color: 'var(--text-primary)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                      Giờ bắt đầu
                    </label>
                    <input
                      type="time"
                      value={editEventModal.start_time}
                      onChange={(e) => setEditEventModal({ ...editEventModal, start_time: e.target.value })}
                      style={{ width: '100%', height: '40px', padding: '0 0.65rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.88rem', color: 'var(--text-primary)' }}
                    />
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                      Ngày kết thúc
                    </label>
                    <input
                      type="date"
                      value={editEventModal.end_date}
                      min={editEventModal.event_date || undefined}
                      onChange={(e) => setEditEventModal({ ...editEventModal, end_date: e.target.value })}
                      style={{ width: '100%', height: '40px', padding: '0 0.65rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.88rem', color: 'var(--text-primary)' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                      Giờ kết thúc
                    </label>
                    <input
                      type="time"
                      value={editEventModal.end_time}
                      onChange={(e) => setEditEventModal({ ...editEventModal, end_time: e.target.value })}
                      style={{ width: '100%', height: '40px', padding: '0 0.65rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.88rem', color: 'var(--text-primary)' }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                    Địa điểm tổ chức
                  </label>
                  <input
                    type="text"
                    list="super-admin-event-rooms"
                    value={editEventModal.location}
                    onChange={(e) => setEditEventModal({ ...editEventModal, location: e.target.value })}
                    placeholder="VD: Hội trường A, Sân bóng PTIT, Phòng 2A08..."
                    style={{ width: '100%', height: '40px', padding: '0 0.75rem', borderRadius: '8px', border: '1.5px solid var(--border-strong)', fontSize: '0.9rem', color: 'var(--text-primary)' }}
                  />
                  <datalist id="super-admin-event-rooms">
                    {rooms.map((r) => (
                      <option key={r.id} value={r.room_name} />
                    ))}
                  </datalist>
                </div>

                {editEventModal.sessionsCount > 1 && (
                  <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '8px', padding: '0.6rem 0.75rem' }}>
                    Sự kiện hiện có <strong>{editEventModal.sessionsCount} ca</strong>. Cập nhật tại đây áp dụng cho thông tin tổng quan; chi tiết từng ca có thể chỉnh trong mục <strong>Vào Sự Kiện</strong>.
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.25rem' }}>
                  <button
                    type="button"
                    disabled={editEventSaving}
                    onClick={() => setEditEventModal(null)}
                    style={{ padding: '0.5rem 1rem', borderRadius: '8px', border: '1px solid var(--border-strong)', background: 'var(--bg-subtle)', color: 'var(--text-secondary)', fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer' }}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={editEventSaving}
                    style={{ padding: '0.5rem 1.2rem', borderRadius: '8px', border: 'none', background: 'var(--ptit-red, #c8102e)', color: '#ffffff', fontSize: '0.84rem', fontWeight: 600, cursor: editEventSaving ? 'not-allowed' : 'pointer' }}
                  >
                    {editEventSaving ? 'Đang lưu...' : 'Lưu cập nhật'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL: PHÂN QUYỀN BAN TỔ CHỨC SỰ KIỆN TỪ 24 ĐƠN VỊ */}
        {assignModalEvent && (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 23, 42, 0.65)',
              backdropFilter: 'blur(4px)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={() => setAssignModalEvent(null)}
          >
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '20px',
                maxWidth: '540px',
                width: '100%',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                border: '1px solid var(--border-color)',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Header */}
              <div
                style={{
                  padding: '1.15rem 1.5rem',
                  background: 'var(--bg-subtle)',
                  borderBottom: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
                    Phân quyền Ban tổ chức sự kiện
                  </div>
                  <div style={{ fontSize: '1.1rem', fontWeight: 700, marginTop: '0.2rem', color: 'var(--text-primary)' }}>
                    {assignModalEvent.event_name}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAssignModalEvent(null)}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    width: '32px',
                    height: '32px',
                    borderRadius: '8px',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.2rem',
                    fontWeight: 'bold',
                  }}
                >
                  ×
                </button>
              </div>

              {/* Form Body */}
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  let finalEmail = selectedUnitCode === 'CUSTOM'
                    ? customEmail.trim().toLowerCase()
                    : (unitsList.find(u => u.code === selectedUnitCode)?.email || customEmail.trim().toLowerCase());
                  
                  // Auto-convert MSSV to email
                  if (finalEmail && /^[a-z]\d{2}[a-z]{3,5}\d{3}$/i.test(finalEmail)) {
                    finalEmail = `${finalEmail}@student.ptithcm.edu.vn`;
                  }

                  if (!finalEmail) {
                    showToast('Vui lòng nhập MSSV hoặc email đơn vị', 'error');
                    return;
                  }

                  setSubmittingRole(true);
                  try {
                    const res = await fetch(`/api/events/${assignModalEvent.event_id}/roles`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ email: finalEmail, role_type: selectedRoleType }),
                    });
                    const data = await res.json();
                    if (data.success) {
                      showToast('Gán quyền Admin đơn vị thành công!', 'success');
                      setAssignModalEvent(null);
                      fetchEvents();
                    } else {
                      showToast(data.error || 'Không thể gán quyền', 'error');
                    }
                  } catch (err) {
                    showToast('Lỗi kết nối máy chủ', 'error');
                  } finally {
                    setSubmittingRole(false);
                  }
                }}
                style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}
              >
                {/* Unit Selector */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 800, color: 'var(--text-body)', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    1. Chọn Đơn Vị Trực Thuộc Được Phân Quyền
                  </label>
                  <select
                    value={selectedUnitCode}
                    onChange={(e) => {
                      const code = e.target.value;
                      setSelectedUnitCode(code);
                      if (code !== 'CUSTOM') {
                        const u = unitsList.find(unit => unit.code === code);
                        if (u) setCustomEmail(u.email);
                      } else {
                        setCustomEmail('');
                      }
                    }}
                    style={{
                      width: '100%',
                      height: '46px',
                      padding: '0 0.85rem',
                      borderRadius: '10px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.9rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: 'var(--bg-surface)',
                      outline: 'none',
                    }}
                  >
                    <optgroup label="Liên Chi Đoàn Khoa">
                      {unitsList.filter(u => u.type.includes('LCĐ')).map(u => (
                        <option key={u.code} value={u.code}>
                          {u.name} ({u.email || u.code})
                        </option>
                      ))}
                    </optgroup>
                    <optgroup label="CLB / Đội / Nhóm">
                      {unitsList.filter(u => !u.type.includes('LCĐ') && !u.type.includes('Đoàn')).map(u => (
                        <option key={u.code} value={u.code}>
                          {u.name} ({u.email || u.code})
                        </option>
                      ))}
                    </optgroup>
                    <option value="CUSTOM">-- Nhập email cá nhân / Khác --</option>
                  </select>
                </div>

                {/* Email Display / Custom Input */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 800, color: 'var(--text-body)', marginBottom: '0.4rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    2. MSSV hoặc Email Tài Khoản Tiếp Nhận Quyền
                  </label>
                  <input
                    type="text"
                    required
                    value={selectedUnitCode === 'CUSTOM' ? customEmail : (unitsList.find(u => u.code === selectedUnitCode)?.email || customEmail)}
                    onChange={(e) => setCustomEmail(e.target.value)}
                    readOnly={selectedUnitCode !== 'CUSTOM'}
                    placeholder="VD: N22DCCN158 hoặc btc.sukien@student.ptithcm.edu.vn"
                    style={{
                      width: '100%',
                      height: '44px',
                      padding: '0 0.85rem',
                      borderRadius: '10px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.9rem',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      background: selectedUnitCode === 'CUSTOM' ? 'var(--bg-surface)' : 'var(--bg-subtle)',
                      boxSizing: 'border-box',
                    }}
                  />
                  {selectedUnitCode !== 'CUSTOM' && (
                    <p style={{ margin: '0.35rem 0 0', fontSize: '0.775rem', color: 'var(--status-green-text)', fontWeight: 600 }}>
                      Email chính thức của: <strong>{unitsList.find(u => u.code === selectedUnitCode)?.name}</strong>
                    </p>
                  )}
                </div>

                {/* Role Type Selector */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 800, color: 'var(--text-body)', marginBottom: '0.5rem', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                    3. Vai Trò Được Cấp
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                    <label
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.25rem',
                        padding: '0.85rem',
                        borderRadius: '12px',
                        border: selectedRoleType === 'event_admin' ? '1.5px solid var(--text-primary)' : '1px solid var(--border-color)',
                        background: selectedRoleType === 'event_admin' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <input
                          type="radio"
                          name="roleType"
                          value="event_admin"
                          checked={selectedRoleType === 'event_admin'}
                          onChange={() => setSelectedRoleType('event_admin')}
                        />
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 800, fontSize: '0.85rem', color: 'var(--text-brand-strong)' }}>
                          <ShieldCheckIcon size={15} color="var(--text-brand-strong)" /> Admin Sự Kiện
                        </span>
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: '1.5rem' }}>
                        Toàn quyền xem danh sách, chiếu mã QR & xuất Excel
                      </span>
                    </label>

                    <label
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: '0.25rem',
                        padding: '0.85rem',
                        borderRadius: '12px',
                        border: selectedRoleType === 'checker' ? '1.5px solid var(--text-primary)' : '1px solid var(--border-color)',
                        background: selectedRoleType === 'checker' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                        <input
                          type="radio"
                          name="roleType"
                          value="checker"
                          checked={selectedRoleType === 'checker'}
                          onChange={() => setSelectedRoleType('checker')}
                        />
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 800, fontSize: '0.85rem', color: 'var(--text-brand-strong)' }}>
                          <QrCodeIcon size={15} color="var(--text-brand-strong)" /> CTV Quét Mã
                        </span>
                      </div>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginLeft: '1.5rem' }}>
                        Chỉ mở máy quét camera điểm danh sinh viên
                      </span>
                    </label>
                  </div>
                </div>

                {/* Modal Actions */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.75rem', marginTop: '0.5rem', paddingTop: '1rem', borderTop: '1px solid var(--border-color)' }}>
                  <button
                    type="button"
                    onClick={() => setAssignModalEvent(null)}
                    style={{
                      padding: '0.6rem 1.25rem',
                      borderRadius: '10px',
                      border: '1.5px solid var(--border-strong)',
                      background: 'var(--bg-surface)',
                      color: 'var(--text-secondary)',
                      fontWeight: 700,
                      fontSize: '0.875rem',
                      cursor: 'pointer',
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={submittingRole}
                    style={{
                      padding: '0.55rem 1.35rem',
                      borderRadius: '8px',
                      border: 'none',
                      background: 'var(--ptit-red, #c8102e)',
                      color: '#ffffff',
                      fontWeight: 600,
                      fontSize: '0.86rem',
                      cursor: 'pointer',
                    }}
                  >
                    {submittingRole ? 'Đang gán...' : 'Xác nhận gán quyền'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL GỠ VI PHẠM THEO SỰ KIỆN */}
        {pardonEventModalOpen && (
          <div
            style={{
              position: 'fixed',
              inset: 0,
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: 'rgba(0,0,0,0.5)',
              backdropFilter: 'blur(4px)',
            }}
            onClick={() => !pardonEventSubmitting && setPardonEventModalOpen(false)}
          >
            <div
              style={{
                background: 'var(--bg-elevated)',
                border: '1px solid var(--border-color)',
                borderRadius: '16px',
                width: '100%',
                maxWidth: '520px',
                margin: '1rem',
                boxShadow: 'var(--dropdown-shadow)',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div style={{
                padding: '1.25rem 1.5rem',
                borderBottom: '1px solid var(--border-color)',
                background: 'var(--tint-amber-bg)',
              }}>
                <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: 'var(--status-amber-text)' }}>
                  Gỡ vi phạm theo sự kiện
                </h3>
                <p style={{ margin: '0.25rem 0 0', fontSize: '0.8rem', color: 'var(--status-amber-text)' }}>
                  Tất cả SV bị đánh vắng ở sự kiện được chọn sẽ được giảm 1 lần vắng và cập nhật trạng thái
                </p>
              </div>
              <form onSubmit={handlePardonEvent} style={{ padding: '1.5rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, fontSize: '0.85rem', marginBottom: '0.5rem', color: 'var(--text-body)' }}>
                    Chọn sự kiện *
                  </label>
                  <select
                    value={pardonEventId}
                    onChange={(e) => setPardonEventId(e.target.value)}
                    required
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border-strong)',
                      fontSize: '0.85rem',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  >
                    <option value="">-- Chọn sự kiện cần gỡ vi phạm --</option>
                    {(events || [])
                      .filter((ev: any) => ev.status === 'closed' || ev.status === 'active')
                      .sort((a: any, b: any) => (b.event_date || '').localeCompare(a.event_date || ''))
                      .map((ev: any) => (
                        <option key={ev.event_id} value={ev.event_id}>
                          {ev.event_name} ({ev.event_date || 'N/A'})
                        </option>
                      ))
                    }
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontWeight: 600, fontSize: '0.85rem', marginBottom: '0.5rem', color: 'var(--text-body)' }}>
                    Lý do nghiệp vụ *
                  </label>
                  <textarea
                    value={pardonEventReason}
                    onChange={(e) => setPardonEventReason(e.target.value)}
                    required
                    placeholder="VD: Sự kiện bị hủy do mưa bão, gỡ vi phạm cho toàn bộ SV..."
                    rows={3}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.75rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border-strong)',
                      fontSize: '0.85rem',
                      outline: 'none',
                      resize: 'vertical',
                      boxSizing: 'border-box',
                    }}
                  />
                </div>
                <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end', paddingTop: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => setPardonEventModalOpen(false)}
                    disabled={pardonEventSubmitting}
                    style={{
                      padding: '0.55rem 1.25rem',
                      borderRadius: '8px',
                      border: '1px solid var(--border-strong)',
                      background: 'var(--bg-subtle)',
                      color: 'var(--text-body)',
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Hủy
                  </button>
                  <button
                    type="submit"
                    disabled={pardonEventSubmitting || !pardonEventId || !pardonEventReason.trim()}
                    className={styles.submitBtn}
                    style={{
                      padding: '0.55rem 1.25rem',
                      fontSize: '0.85rem',
                      background: '#b45309',
                      opacity: pardonEventSubmitting ? 0.7 : 1,
                      cursor: pardonEventSubmitting ? 'not-allowed' : 'pointer',
                    }}
                  >
                    {pardonEventSubmitting ? 'Đang xử lý...' : 'Xác nhận gỡ vi phạm'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL GỠ ĐÁNH DẤU VẮNG MẶT / MỞ KHÓA BLACKLIST */}
        {pardonModalOpen && pardonTarget && (
          <div
            style={{
              position: 'fixed',
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              background: 'rgba(15, 23, 42, 0.65)',
              backdropFilter: 'blur(4px)',
              zIndex: 9999,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '1rem',
            }}
            onClick={() => {
              if (!pardonSubmitting) {
                setPardonModalOpen(false);
                setPardonTarget(null);
              }
            }}
          >
            <div
              style={{
                background: 'var(--bg-surface)',
                borderRadius: '20px',
                maxWidth: '600px',
                width: '100%',
                maxHeight: '90vh',
                display: 'flex',
                flexDirection: 'column',
                boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
                border: '1px solid var(--border-color)',
                overflow: 'hidden',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              {/* Modal Header */}
              <div
                style={{
                  padding: '1.15rem 1.5rem',
                  background: 'var(--bg-subtle)',
                  borderBottom: '1px solid var(--border-color)',
                  color: 'var(--text-primary)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  {pardonTarget.action === 'single_event' ? (
                    <RotateCcwIcon size={20} color="var(--text-primary)" />
                  ) : (
                    <UnlockIcon size={20} color="var(--status-green-text)" />
                  )}
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)' }}>
                      {pardonTarget.action === 'single_event'
                        ? 'Xóa đánh dấu vắng mặt sự kiện'
                        : 'Mở khóa toàn bộ & xóa Blacklist'}
                    </h3>
                    <p style={{ margin: '0.15rem 0 0', fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                      Cập nhật căn cứ nghiệp vụ và lưu vết thanh tra xử lý kỷ luật
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (!pardonSubmitting) {
                      setPardonModalOpen(false);
                      setPardonTarget(null);
                    }
                  }}
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--border-color)',
                    color: 'var(--text-secondary)',
                    borderRadius: '8px',
                    width: '32px',
                    height: '32px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                  }}
                >
                  <CloseIcon size={16} />
                </button>
              </div>

              {/* Modal Body */}
              <form onSubmit={handlePardonSubmit} style={{ padding: '1.5rem', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
                {/* Sinh viên Info Card */}
                <div
                  style={{
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border-color)',
                    borderRadius: '12px',
                    padding: '1rem',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.5rem',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', fontWeight: 700, textTransform: 'uppercase' }}>
                      Sinh viên vi phạm
                    </span>
                    <span
                      style={{
                        padding: '0.2rem 0.55rem',
                        borderRadius: '6px',
                        fontSize: '0.75rem',
                        fontWeight: 800,
                        background: pardonTarget.student.is_blacklisted ? 'var(--tint-red-strong)' : 'var(--tint-amber-strong)',
                        color: pardonTarget.student.is_blacklisted ? 'var(--status-red-text)' : 'var(--status-amber-text)',
                      }}
                    >
                      {pardonTarget.student.is_blacklisted ? 'Đang bị Blacklist' : 'Cảnh báo vi phạm'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'baseline' }}>
                    <div style={{ fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                      {pardonTarget.student.full_name}
                    </div>
                    <div style={{ fontSize: '0.9rem', fontWeight: 700, color: 'var(--text-brand)' }}>
                      MSSV: {pardonTarget.student.mssv}
                    </div>
                    <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                      Lớp: <strong>{pardonTarget.student.class_id}</strong>
                    </div>
                  </div>

                  {/* Penalty change impact preview */}
                  <div
                    style={{
                      marginTop: '0.25rem',
                      padding: '0.65rem 0.85rem',
                      background: 'var(--bg-surface)',
                      border: '1px dashed var(--border-strong)',
                      borderRadius: '8px',
                      fontSize: '0.82rem',
                      color: 'var(--text-body)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.5rem',
                    }}
                  >
                    <span>Số lần vắng hiện tại: <strong>{pardonTarget.student.missed_count}/3</strong></span>
                    <span>&rarr;</span>
                    <span style={{ color: 'var(--status-green-text)', fontWeight: 800 }}>
                      Sau khi gỡ:{' '}
                      {pardonTarget.action === 'single_event'
                        ? `${Math.max(0, pardonTarget.student.missed_count - 1)}/3 lần`
                        : '0/3 lần (Xóa sạch)'}
                    </span>
                    {pardonTarget.action === 'single_event' &&
                      pardonTarget.student.is_blacklisted &&
                      Math.max(0, pardonTarget.student.missed_count - 1) < 3 && (
                        <span style={{ color: 'var(--text-brand)', fontWeight: 700 }}>
                          (Tự động mở khóa đăng ký)
                        </span>
                      )}
                  </div>
                </div>

                {/* Chi tiết sự kiện (nếu gỡ sự kiện đơn lẻ) */}
                {pardonTarget.action === 'single_event' && (
                  <div
                    style={{
                      background: 'var(--tint-blue-bg)',
                      border: '1px solid var(--tint-blue-border)',
                      borderRadius: '12px',
                      padding: '0.85rem 1rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.25rem',
                    }}
                  >
                    <span style={{ fontSize: '0.75rem', fontWeight: 800, color: 'var(--text-brand)', textTransform: 'uppercase' }}>
                      Sự kiện được miễn điểm vắng
                    </span>
                    <div style={{ fontWeight: 800, fontSize: '0.95rem', color: 'var(--text-brand-strong)' }}>
                      {pardonTarget.eventItem?.eventName || 'Sự kiện đã chọn'}
                    </div>
                    {pardonTarget.eventItem?.eventDate && (
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-brand)' }}>
                        Thời gian diễn ra: {pardonTarget.eventItem.eventDate}
                      </div>
                    )}
                  </div>
                )}

                {/* Chọn nhanh lý do nghiệp vụ */}
                <div>
                  <label
                    style={{
                      display: 'block',
                      fontSize: '0.82rem',
                      fontWeight: 800,
                      color: 'var(--text-body)',
                      marginBottom: '0.45rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.03em',
                    }}
                  >
                    Chọn nhanh căn cứ nghiệp vụ
                  </label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                    {(pardonTarget.action === 'single_event' ? SINGLE_EVENT_REASONS : UNBAN_ALL_REASONS).map((reason) => (
                      <button
                        key={reason}
                        type="button"
                        onClick={() => setPardonReason(reason)}
                        style={{
                          padding: '0.35rem 0.65rem',
                          background: pardonReason === reason ? 'var(--pill-active-bg, #18181b)' : 'var(--bg-muted)',
                          color: pardonReason === reason ? 'var(--pill-active-fg, #ffffff)' : 'var(--text-body)',
                          border: '1px solid',
                          borderColor: pardonReason === reason ? 'var(--pill-active-border, #18181b)' : 'var(--border-color)',
                          borderRadius: '8px',
                          fontSize: '0.78rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                        }}
                      >
                        {reason}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Textarea nhập lý do cụ thể */}
                <div>
                  <label
                    style={{
                      display: 'block',
                      fontSize: '0.82rem',
                      fontWeight: 800,
                      color: 'var(--text-body)',
                      marginBottom: '0.45rem',
                      textTransform: 'uppercase',
                      letterSpacing: '0.03em',
                    }}
                  >
                    Ghi chú chi tiết / Căn cứ lưu vết nghiệp vụ <span style={{ color: 'var(--status-red-text)' }}>*</span>
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={pardonReason}
                    onChange={(e) => setPardonReason(e.target.value)}
                    placeholder="VD: Sinh viên có đơn xin phép số 12/Đ-CNTT có chữ ký Cố vấn học tập, hoặc có giấy hẹn thi lại môn..."
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      borderRadius: '10px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.88rem',
                      fontFamily: 'inherit',
                      outline: 'none',
                      boxSizing: 'border-box',
                    }}
                  />
                  <p style={{ margin: '0.35rem 0 0', fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                    Thông tin này sẽ được lưu cố định vào nhật ký kỷ luật và ghi nhận tài khoản Super Admin thực hiện để phục vụ công tác thanh tra.
                  </p>
                </div>

                {/* Modal Footer Actions */}
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: '0.75rem',
                    paddingTop: '0.75rem',
                    borderTop: '1px solid var(--border-color)',
                  }}
                >
                  <button
                    type="button"
                    disabled={pardonSubmitting}
                    onClick={() => {
                      setPardonModalOpen(false);
                      setPardonTarget(null);
                    }}
                    style={{
                      padding: '0.6rem 1.25rem',
                      background: 'var(--bg-muted)',
                      color: 'var(--text-secondary)',
                      border: '1px solid var(--border-strong)',
                      borderRadius: '10px',
                      fontWeight: 700,
                      fontSize: '0.85rem',
                      cursor: 'pointer',
                    }}
                  >
                    Hủy Bỏ
                  </button>
                  <button
                    type="submit"
                    disabled={pardonSubmitting}
                    style={{
                      padding: '0.55rem 1.35rem',
                      background:
                        pardonTarget.action === 'single_event'
                          ? 'var(--ptit-red, #c8102e)'
                          : '#15803d',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontWeight: 600,
                      fontSize: '0.85rem',
                      cursor: pardonSubmitting ? 'not-allowed' : 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                    }}
                  >
                    {pardonSubmitting ? (
                      <>
                        <SpinnerIcon size={16} />
                        <span>Đang lưu nghiệp vụ...</span>
                      </>
                    ) : (
                      <>
                        <CheckIcon size={16} />
                        <span>
                          {pardonTarget.action === 'single_event'
                            ? 'Xác Nhận Xóa Đánh Dấu'
                            : 'Xác Nhận Mở Khóa Toàn Bộ'}
                        </span>
                      </>
                    )}
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
        </div>
      </main>
      {/* MODAL: Chi tiết thông tin sinh viên */}
      {detailStudent && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            zIndex: 9998,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => setDetailStudent(null)}
        >
          <div
            style={{
              background: 'var(--bg-surface)',
              borderRadius: '16px',
              width: '100%',
              maxWidth: '580px',
              boxShadow: '0 24px 64px rgba(15, 23, 42, 0.25)',
              overflow: 'hidden',
              border: '1px solid var(--border-color)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div
              style={{
                background: 'var(--bg-subtle)',
                borderBottom: '1px solid var(--border-color)',
                padding: '1.15rem 1.5rem',
                color: 'var(--text-primary)',
                display: 'flex',
                alignItems: 'flex-start',
                justifyContent: 'space-between',
                gap: '1rem',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.9rem', minWidth: 0 }}>
                <div
                  style={{
                    width: 44,
                    height: 44,
                    borderRadius: '10px',
                    background: 'var(--pill-active-bg, #18181b)',
                    color: 'var(--pill-active-fg, #ffffff)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '1.05rem',
                    fontWeight: 700,
                    flexShrink: 0,
                  }}
                >
                  {(detailStudent.full_name || detailStudent.mssv).trim().charAt(0).toUpperCase()}
                </div>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: '0.7rem',
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      letterSpacing: '0.06em',
                      color: 'var(--text-muted)',
                    }}
                  >
                    Hồ sơ chi tiết đoàn viên
                  </div>
                  <h3 style={{ margin: '0.15rem 0 0.35rem', fontSize: '1.1rem', fontWeight: 700, color: 'var(--text-primary)', wordBreak: 'break-word' }}>
                    {detailStudent.full_name}
                  </h3>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontSize: '0.76rem',
                        fontWeight: 700,
                        padding: '2px 8px',
                        borderRadius: '6px',
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--border-color)',
                        color: 'var(--text-primary)',
                      }}
                    >
                      {detailStudent.mssv}
                    </span>
                    {detailStudentExtra?.user?.cohort && (
                      <span
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: '6px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-color)',
                          color: 'var(--text-secondary)',
                        }}
                      >
                        Khóa {detailStudentExtra.user.cohort}
                      </span>
                    )}
                    {detailStudentExtra?.user?.lcd_short_name && (
                      <span
                        style={{
                          fontSize: '0.74rem',
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: '6px',
                          background: 'var(--bg-surface)',
                          border: '1px solid var(--border-color)',
                          color: 'var(--text-primary)',
                        }}
                      >
                        {detailStudentExtra.user.lcd_short_name}
                      </span>
                    )}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailStudent(null)}
                style={{
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-color)',
                  color: 'var(--text-secondary)',
                  borderRadius: '8px',
                  width: 32,
                  height: 32,
                  cursor: 'pointer',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
                aria-label="Đóng"
              >
                <CloseIcon size={17} color="currentColor" />
              </button>
            </div>

            {/* Body */}
            <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {(() => {
                const phoneVal = detailStudentExtra?.user?.phone || detailStudent.phone || '';
                const phoneDigits = String(phoneVal).replace(/\D/g, '');
                const genderVal = detailStudentExtra?.user?.gender || detailStudent.gender || '';
                const lcdName = detailStudentExtra?.user?.lcd_name || 'Chưa phân Liên Chi Đoàn';
                const isDutyVol = Boolean(detailStudentExtra?.roles?.is_duty_volunteer);
                const delegateRole = detailStudentExtra?.roles?.delegate;
                const penaltyInfo = detailStudentExtra?.penalty;
                const totalAttended = detailStudentExtra?.total_attended ?? 0;

                return (
                  <>
                    {/* Phone highlight card */}
                    <div
                      style={{
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '12px',
                        padding: '0.9rem 1rem',
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: '0.75rem',
                      }}
                    >
                      <div>
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          Số Điện Thoại Liên Hệ
                        </div>
                        <div
                          style={{
                            marginTop: '0.2rem',
                            fontFamily: 'monospace',
                            fontSize: '1.1rem',
                            fontWeight: 800,
                            color: phoneVal ? 'var(--text-primary)' : 'var(--text-subtle)',
                          }}
                        >
                          {detailStudentLoading && !phoneVal ? 'Đang kiểm tra...' : phoneVal || 'Chưa cập nhật SĐT'}
                        </div>
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                        {phoneDigits.length >= 8 ? (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard?.writeText(phoneVal);
                                showToast('Đã sao chép số điện thoại', 'success');
                              }}
                              style={{
                                padding: '0.4rem 0.75rem',
                                borderRadius: '8px',
                                border: '1px solid var(--border-strong)',
                                background: 'var(--bg-surface)',
                                color: 'var(--text-body)',
                                fontWeight: 700,
                                fontSize: '0.78rem',
                                cursor: 'pointer',
                              }}
                            >
                              Copy SĐT
                            </button>
                            <a
                              href={`https://zalo.me/${phoneDigits}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              style={{
                                padding: '0.4rem 0.75rem',
                                borderRadius: '8px',
                                border: '1px solid var(--tint-blue-border)',
                                background: 'var(--tint-blue-bg)',
                                color: 'var(--text-brand)',
                                fontWeight: 700,
                                fontSize: '0.78rem',
                                textDecoration: 'none',
                              }}
                            >
                              Mở Zalo
                            </a>
                            <a
                              href={`tel:${phoneDigits}`}
                              style={{
                                padding: '0.4rem 0.75rem',
                                borderRadius: '8px',
                                border: '1px solid var(--tint-green-border)',
                                background: 'var(--tint-green-bg)',
                                color: 'var(--status-green-text)',
                                fontWeight: 700,
                                fontSize: '0.78rem',
                                textDecoration: 'none',
                              }}
                            >
                              Gọi ngay
                            </a>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setEditStudent({
                                mssv: detailStudent.mssv,
                                full_name: detailStudent.full_name,
                                class_id: detailStudent.class_id,
                                phone: '',
                                gender: genderVal,
                              });
                            }}
                            style={{
                              padding: '0.4rem 0.8rem',
                              borderRadius: '8px',
                              border: '1px solid var(--tint-blue-border)',
                              background: 'var(--tint-blue-bg)',
                              color: 'var(--text-brand)',
                              fontWeight: 700,
                              fontSize: '0.78rem',
                              cursor: 'pointer',
                            }}
                          >
                            + Nhập SĐT ngay
                          </button>
                        )}
                      </div>
                    </div>

                    {/* 2-Column Info Grid */}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                        gap: '0.75rem',
                      }}
                    >
                      <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.75rem 0.9rem' }}>
                        <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          Lớp Niên Chế
                        </div>
                        <div style={{ marginTop: '0.2rem', fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                          {detailStudent.class_id || 'Chưa rõ'}
                        </div>
                      </div>

                      <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.75rem 0.9rem' }}>
                        <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          Giới Tính
                        </div>
                        <div style={{ marginTop: '0.2rem', fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                          {genderVal || 'Chưa cập nhật'}
                        </div>
                      </div>

                      <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.75rem 0.9rem' }}>
                        <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                          Liên Chi Đoàn
                        </div>
                        <div style={{ marginTop: '0.2rem', fontWeight: 700, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                          {detailStudentLoading && !detailStudentExtra ? 'Đang tải...' : lcdName}
                        </div>
                      </div>

                      <div style={{ background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '0.75rem 0.9rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase' }}>
                            Email Học Viện
                          </div>
                          <div style={{ marginTop: '0.2rem', fontWeight: 600, color: 'var(--text-body)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {detailStudent.email}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard?.writeText(detailStudent.email);
                            showToast('Đã sao chép email', 'success');
                          }}
                          style={{
                            padding: '0.28rem 0.55rem',
                            borderRadius: '6px',
                            border: '1px solid var(--border-strong)',
                            background: 'var(--bg-surface)',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                            color: 'var(--text-secondary)',
                            cursor: 'pointer',
                            flexShrink: 0,
                          }}
                        >
                          Copy
                        </button>
                      </div>
                    </div>

                    {/* Roles & Status Badges */}
                    <div
                      style={{
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border-color)',
                        borderRadius: '10px',
                        padding: '0.75rem 0.9rem',
                      }}
                    >
                      <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', marginBottom: '0.45rem' }}>
                        Vai Trò &amp; Hoạt Động Trong Hệ Thống
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem' }}>
                        <span
                          style={{
                            padding: '3px 10px',
                            borderRadius: '999px',
                            fontSize: '0.76rem',
                            fontWeight: 700,
                            background: 'var(--tint-blue-strong)',
                            color: 'var(--text-brand-strong)',
                          }}
                        >
                          {detailStudentLoading ? 'Đang tải minh chứng...' : `${totalAttended} minh chứng ĐRL`}
                        </span>
                        {isDutyVol && (
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '999px',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              background: 'var(--tint-green-strong)',
                              color: 'var(--status-green-text)',
                            }}
                          >
                            CTV Trực VPĐ
                          </span>
                        )}
                        {delegateRole && (
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '999px',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              background: 'var(--tint-amber-strong)',
                              color: 'var(--status-amber-text)',
                            }}
                          >
                            {delegateRole.role_title || 'BCH Chi đoàn'} ({delegateRole.class_id})
                          </span>
                        )}
                        {penaltyInfo?.is_blacklisted ? (
                          <span
                            style={{
                              padding: '3px 10px',
                              borderRadius: '999px',
                              fontSize: '0.76rem',
                              fontWeight: 700,
                              background: 'var(--tint-red-strong)',
                              color: 'var(--status-red-text)',
                            }}
                          >
                            Danh sách đen ({penaltyInfo.missed_count || 0} lần vắng)
                          </span>
                        ) : (
                          !detailStudentLoading && (
                            <span
                              style={{
                                padding: '3px 10px',
                                borderRadius: '999px',
                                fontSize: '0.76rem',
                                fontWeight: 700,
                                background: 'var(--tint-green-bg)',
                                color: 'var(--status-green-text)',
                              }}
                            >
                              Hồ sơ sạch (Vắng: {penaltyInfo?.missed_count || 0})
                            </span>
                          )
                        )}
                      </div>
                    </div>
                  </>
                );
              })()}

              {/* Footer Actions */}
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: '0.6rem',
                  paddingTop: '0.5rem',
                  borderTop: '1px solid var(--border-color)',
                }}
              >
                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                  <button
                    type="button"
                    onClick={() => {
                      const target = detailStudent;
                      setDetailStudent(null);
                      openStudentHistory(target);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.48rem 0.9rem',
                      borderRadius: '9px',
                      border: '1px solid var(--tint-blue-border)',
                      background: 'var(--tint-blue-bg)',
                      color: 'var(--text-brand-strong)',
                      fontWeight: 700,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                    }}
                  >
                    <CheckCircleIcon size={14} />
                    <span>Lịch Sử</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setEditStudent({
                        mssv: detailStudent.mssv,
                        full_name: detailStudent.full_name,
                        class_id: detailStudent.class_id,
                        phone: detailStudent.phone || '',
                        gender: detailStudent.gender || '',
                      });
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.48rem 0.9rem',
                      borderRadius: '9px',
                      border: '1px solid var(--tint-green-border)',
                      background: 'var(--tint-green-bg)',
                      color: 'var(--status-green-text)',
                      fontWeight: 700,
                      fontSize: '0.82rem',
                      cursor: 'pointer',
                    }}
                  >
                    <PencilIcon size={13} color="var(--status-green-text)" />
                    <span>Sửa Thông Tin</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteStudent(detailStudent.mssv)}
                    disabled={deletingStudentMssv === detailStudent.mssv}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      padding: '0.48rem 0.85rem',
                      borderRadius: '9px',
                      border: '1px solid var(--tint-red-border)',
                      background: 'var(--tint-red-strong)',
                      color: 'var(--status-red-text)',
                      fontWeight: 700,
                      fontSize: '0.82rem',
                      cursor: deletingStudentMssv === detailStudent.mssv ? 'not-allowed' : 'pointer',
                      opacity: deletingStudentMssv === detailStudent.mssv ? 0.6 : 1,
                    }}
                    title="Xóa sinh viên khỏi hệ thống"
                  >
                    <TrashIcon size={13} color="var(--status-red-text)" />
                    <span>{deletingStudentMssv === detailStudent.mssv ? 'Đang xóa...' : 'Xóa'}</span>
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setDetailStudent(null)}
                  style={{
                    padding: '0.48rem 1.1rem',
                    borderRadius: '9px',
                    border: '1px solid var(--border-strong)',
                    background: 'var(--bg-muted)',
                    color: 'var(--text-body)',
                    fontWeight: 700,
                    fontSize: '0.82rem',
                    cursor: 'pointer',
                  }}
                >
                  Đóng
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: Sửa thông tin sinh viên */}
      {editStudent && (
        <div
          style={{
            position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
            background: 'rgba(0,0,0,0.5)', zIndex: 9999,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}
          onClick={() => setEditStudent(null)}
        >
          <div
            style={{
              background: 'var(--bg-elevated)', border: '1px solid var(--border-color)', borderRadius: '16px', padding: '2rem',
              width: '90%', maxWidth: '460px', boxShadow: 'var(--dropdown-shadow)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 style={{ margin: '0 0 1.25rem', fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-body)' }}>
              ✏️ Sửa thông tin: {editStudent.mssv}
            </h3>
            <div style={{ marginBottom: '0.9rem' }}>
              <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.3rem', color: 'var(--text-body)' }}>Họ và tên</label>
              <input
                type="text"
                value={editStudent.full_name}
                onChange={(e) => setEditStudent({ ...editStudent, full_name: e.target.value })}
                style={{
                  width: '100%', padding: '0.6rem 0.8rem', border: '1.5px solid var(--border-strong)',
                  borderRadius: '10px', fontSize: '0.9rem', outline: 'none',
                }}
                placeholder="Nhập họ và tên"
              />
            </div>
            <div style={{ marginBottom: '0.9rem' }}>
              <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.3rem', color: 'var(--text-body)' }}>Lớp</label>
              <input
                type="text"
                value={editStudent.class_id}
                onChange={(e) => setEditStudent({ ...editStudent, class_id: e.target.value })}
                style={{
                  width: '100%', padding: '0.6rem 0.8rem', border: '1.5px solid var(--border-strong)',
                  borderRadius: '10px', fontSize: '0.9rem', outline: 'none',
                }}
                placeholder="Nhập mã lớp"
              />
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 130px', gap: '0.75rem', marginBottom: '1.5rem' }}>
              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.3rem', color: 'var(--text-body)' }}>Số điện thoại</label>
                <input
                  type="text"
                  value={editStudent.phone}
                  onChange={(e) => setEditStudent({ ...editStudent, phone: e.target.value })}
                  style={{
                    width: '100%', padding: '0.6rem 0.8rem', border: '1.5px solid var(--border-strong)',
                    borderRadius: '10px', fontSize: '0.9rem', outline: 'none', fontFamily: 'monospace',
                  }}
                  placeholder="09xxxxxxxx"
                />
              </div>
              <div>
                <label style={{ display: 'block', fontWeight: 700, fontSize: '0.85rem', marginBottom: '0.3rem', color: 'var(--text-body)' }}>Giới tính</label>
                <select
                  value={editStudent.gender}
                  onChange={(e) => setEditStudent({ ...editStudent, gender: e.target.value })}
                  style={{
                    width: '100%', padding: '0.6rem 0.7rem', border: '1.5px solid var(--border-strong)',
                    borderRadius: '10px', fontSize: '0.9rem', outline: 'none', background: 'var(--bg-surface)',
                  }}
                >
                  <option value="">Chưa rõ</option>
                  <option value="Nam">Nam</option>
                  <option value="Nữ">Nữ</option>
                </select>
              </div>
            </div>
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'flex-end' }}>
              <button
                onClick={() => setEditStudent(null)}
                style={{
                  padding: '0.5rem 1.25rem', background: 'var(--bg-muted)', border: '1px solid var(--border-color)',
                  borderRadius: '10px', fontWeight: 600, fontSize: '0.85rem', cursor: 'pointer',
                }}
              >
                Hủy
              </button>
              <button
                onClick={handleSaveEditStudent}
                disabled={editStudentSaving}
                style={{
                  padding: '0.5rem 1.25rem', background: 'var(--ptit-red, #c8102e)', color: 'white',
                  border: 'none', borderRadius: '8px', fontWeight: 600, fontSize: '0.85rem',
                  cursor: 'pointer', opacity: editStudentSaving ? 0.7 : 1,
                }}
              >
                {editStudentSaving ? 'Đang lưu...' : 'Lưu thay đổi'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default function SuperAdminPage() {
  return (
    <Suspense fallback={<div style={{ padding: '4rem', textAlign: 'center' }}>Đang tải bảng quản trị...</div>}>
      <SuperAdminContent />
    </Suspense>
  );
}
