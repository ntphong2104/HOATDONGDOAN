'use client';

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import Header from '@/components/Header';
import StatCard from '@/components/StatCard';
import ExcelExportButton from '@/components/ExcelExportButton';
import { downloadStyledSheet } from '@/lib/utils/styled-excel';
import DataTable from '@/components/DataTable';
import DynamicEventQRModal from '@/components/DynamicEventQRModal';
import EventBulkImportModal from '@/components/EventBulkImportModal';
import EventPushNotifyButton from '@/components/EventPushNotifyButton';
import EventFinalReportPanel from '@/components/EventFinalReportPanel';
import {
  UsersIcon,
  CheckCircleIcon,
  ClockIcon,
  ArrowLeftIcon,
  ShieldCheckIcon,
  SettingsIcon,
  CloseIcon,
  QrCodeIcon,
  UserIcon,
  StarIcon,
  TrashIcon,
  UploadCloudIcon,
  LockIcon,
  UnlockIcon,
  CalendarIcon,
  DownloadIcon,
  LightbulbIcon,
  PlusIcon,
  MapPinIcon,
  BuildingIcon,
  PencilIcon,
} from '@/components/icons';
import { getSelectableCohorts, normalizeAllowedCohorts } from '@/lib/utils/cohort';
import { LCD_DEFINITIONS, normalizeAllowedLcds, formatLcdsLabel } from '@/lib/utils/lcd';
import type { Event, EventRole, CheckinExportRow, EventRegistration, EventDepartment } from '@/lib/types';
import {
  isEventPastDeadline,
  isEventScheduleExpired,
  getEventLifecycleState,
  getEarliestCheckinTime,
  isEventTooEarlyForCheckin,
  isEventLockedPast3Days,
  getEffectiveEndDate,
  resolveEventDisplayLocation,
} from '@/lib/utils/event-logic';
import { isRegistrationWindowOpen } from '@/lib/utils/blacklist-logic';
import { isValidMSSV } from '@/lib/utils/extract-mssv';
import { getVietnamDateString } from '@/lib/utils/vn-date';
import styles from './page.module.css';

const createDeptId = () => `dept_${Date.now()}`;
const nowTimestampMs = () => Date.now();

// Prevent Excel Formula Injection (CWE-1236)
const sanitizeForExcel = (val: any): any => {
  if (typeof val === 'string' && val.length > 0 && /^[=+\-@]/.test(val)) {
    return `'${val}`;
  }
  return val;
};

export default function EventDetailPage({ params }: { params?: any }) {
  const routeParams = useParams();
  const rawId =
    (typeof routeParams?.id === 'string' ? routeParams.id : Array.isArray(routeParams?.id) ? routeParams.id[0] : '') ||
    '';
  const resolvedParams = { id: rawId };
  const isMountedRef = useRef(true);
  const [event, setEvent] = useState<Event | null>(null);
  const [checkins, setCheckins] = useState<CheckinExportRow[]>([]);
  const [registrations, setRegistrations] = useState<EventRegistration[]>([]);
  const [roles, setRoles] = useState<EventRole[]>([]);
  const [currentUser, setCurrentUser] = useState<any>(null);
  const [newEmail, setNewEmail] = useState('');
  const [newBtcEmail, setNewBtcEmail] = useState('');
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [togglingReg, setTogglingReg] = useState(false);
  const [activeTab, setActiveTab] = useState<'checkins' | 'sessions' | 'registrations' | 'recruitment' | 'ratings' | 'noshow'>('checkins');
  const [sessions, setSessions] = useState<any[]>([]);
  const eventWithSessions = useMemo(() => {
    if (!event) return null;
    return {
      ...event,
      sessions: (sessions && sessions.length > 0) ? sessions : (event.sessions || []),
    };
  }, [event, sessions]);
  const [showAddSessionModal, setShowAddSessionModal] = useState(false);
  const [newSessionName, setNewSessionName] = useState('');
  const [newSessionDate, setNewSessionDate] = useState('');
  const [newSessionStartTime, setNewSessionStartTime] = useState('07:30');
  const [newSessionEndTime, setNewSessionEndTime] = useState('11:30');
  const [newSessionType, setNewSessionType] = useState<'participant' | 'internal'>('participant');
  const [newSessionIsMain, setNewSessionIsMain] = useState(false);
  const [savingSession, setSavingSession] = useState(false);
  const [departments, setDepartments] = useState<EventDepartment[]>([]);
  const [newDeptName, setNewDeptName] = useState('');
  const [newDeptQuota, setNewDeptQuota] = useState(5);
  const [newDeptGender, setNewDeptGender] = useState<'all' | 'male' | 'female'>('all');
  const [newDeptDesc, setNewDeptDesc] = useState('');
  const [savingDepts, setSavingDepts] = useState(false);
  const [showAddDeptForm, setShowAddDeptForm] = useState(false);
  const [reviewingMssv, setReviewingMssv] = useState<string | null>(null);
  const [selectedMssvs, setSelectedMssvs] = useState<string[]>([]);
  const [selectedRegMssvs, setSelectedRegMssvs] = useState<string[]>([]);
  const [deletingRegs, setDeletingRegs] = useState(false);
  const [togglingRecruitment, setTogglingRecruitment] = useState(false);
  const [bulkReviewing, setBulkReviewing] = useState(false);
  const [ratings, setRatings] = useState<any[]>([]);
  const [manualMSSV, setManualMSSV] = useState('');
  const [manualCheckinStatus, setManualCheckinStatus] = useState('');
  const [showImportModal, setShowImportModal] = useState(false);
  const [importRole, setImportRole] = useState<'participant' | 'volunteer' | 'organizer'>('participant');
  const [importMode, setImportMode] = useState<'checkin' | 'register'>('checkin');
  const [importDeptId, setImportDeptId] = useState<string>('');
  const [ratingStars, setRatingStars] = useState(5);
  const [ratingFeedback, setRatingFeedback] = useState('');
  const [showSupplementModal, setShowSupplementModal] = useState(false);
  const [supplementMssvs, setSupplementMssvs] = useState('');
  const [supplementSessionId, setSupplementSessionId] = useState('main');
  const [supplementRole, setSupplementRole] = useState<'volunteer' | 'organizer'>('volunteer');
  const [supplementReason, setSupplementReason] = useState('');
  const [supplementing, setSupplementing] = useState(false);
  const [supplementResult, setSupplementResult] = useState<any>(null);
  const [requireRegistration, setRequireRegistration] = useState<boolean>(true);
  const [cancellationPolicy, setCancellationPolicy] = useState<'before_2h' | 'disabled'>('before_2h');
  const [showEditMetaModal, setShowEditMetaModal] = useState(false);
  const [editEventForm, setEditEventForm] = useState({
    event_name: '',
    event_date: '',
    end_date: '',
    start_time: '07:30',
    end_time: '22:00',
    location: '',
  });
  const [savingEventMeta, setSavingEventMeta] = useState(false);
  const [savingCancelPolicy, setSavingCancelPolicy] = useState(false);
  const [submittingRating, setSubmittingRating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedRecruitment, setCopiedRecruitment] = useState(false);
  const [showDynamicQR, setShowDynamicQR] = useState(false);
  const [projectorRole, setProjectorRole] = useState<'participant' | 'volunteer' | 'organizer'>('participant');
  const [projectorSessionId, setProjectorSessionId] = useState<string | undefined>(undefined);
  const [showCapacityModal, setShowCapacityModal] = useState(false);
  const [newCapacity, setNewCapacity] = useState<number>(0);
  const [savingCapacity, setSavingCapacity] = useState(false);

  const fetchData = async (isInitial = false) => {
    if (!resolvedParams.id) return;
    if (isInitial) setLoading(true);
    try {
      // Run ALL fetches in parallel including /api/me
      const [meRes, eventRes, checkinsRes, rolesRes, regRes, ratingRes, sessionsRes] = await Promise.all([
        fetch('/api/me'),
        fetch(`/api/events/${resolvedParams.id}`, { cache: 'no-store' }),
        fetch(`/api/events/${resolvedParams.id}/checkins`, { cache: 'no-store' }),
        fetch(`/api/events/${resolvedParams.id}/roles`, { cache: 'no-store' }),
        fetch(`/api/events/${resolvedParams.id}/register`, { cache: 'no-store' }),
        fetch(`/api/events/${resolvedParams.id}/ratings`, { cache: 'no-store' }),
        fetch(`/api/events/${resolvedParams.id}/sessions`, { cache: 'no-store' }),
      ]);

      const meData = await meRes.json();
      if (!isMountedRef.current) return;
      if (meData.success && meData.data) {
        setCurrentUser(meData.data);
      } else {
        window.location.replace('/login');
        return;
      }

      const [eventData, checkinsData, rolesData, regData, ratingData, sessionsData] = await Promise.all([
        eventRes.json().catch(() => ({ success: false })),
        checkinsRes.json().catch(() => ({ success: false })),
        rolesRes.json().catch(() => ({ success: false })),
        regRes.json().catch(() => ({ success: false })),
        ratingRes.json().catch(() => ({ success: false })),
        sessionsRes.json().catch(() => ({ success: false })),
      ]);
      if (!isMountedRef.current) return;

      if (eventData.success && eventData.data) {
        setEvent(eventData.data);
        setDepartments(eventData.data.departments || []);
      }

      if (checkinsData.success) {
        setCheckins(checkinsData.data || []);
      }
      if (rolesData.success) {
        setRoles(rolesData.data || []);
      }
      if (regData.success && regData.data?.allRegistrations) {
        setRegistrations(regData.data.allRegistrations || []);
      }
      if (ratingData.success && ratingData.data) {
        setRatings(ratingData.data);
      }
      if (sessionsData.success && Array.isArray(sessionsData.data?.sessions)) {
        setSessions(sessionsData.data.sessions);
      } else if (eventData.success && Array.isArray(eventData.data?.sessions)) {
        setSessions(eventData.data.sessions);
      }

      // Load require_registration & cancellation_policy settings
      if (eventData.success && eventData.data) {
        setRequireRegistration(eventData.data.require_registration !== false);
        setCancellationPolicy(eventData.data.cancellation_policy === 'disabled' ? 'disabled' : 'before_2h');
      }
    } catch (err) {
      console.error('Failed to fetch event data:', err);
    } finally {
      if (isInitial && isMountedRef.current) setLoading(false);
    }
  };

  useEffect(() => {
    isMountedRef.current = true;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await fetchData(true);
    })();

    const handlePageShow = (e: PageTransitionEvent) => {
      if (e.persisted) {
        fetchData(false);
      }
    };
    window.addEventListener('pageshow', handlePageShow);
    return () => {
      cancelled = true;
      isMountedRef.current = false;
      window.removeEventListener('pageshow', handlePageShow);
    };
  }, [resolvedParams.id]);

  const handleAddDepartment = async () => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền thêm ban chuyên trách.');
      return;
    }

    if (!newDeptName.trim()) {
      alert('Vui lòng nhập tên Ban!');
      return;
    }

    const newDept: EventDepartment = {
      id: createDeptId(),
      name: newDeptName.trim(),
      quota: Number(newDeptQuota) || 5,
      gender_req: newDeptGender,
      description: newDeptDesc.trim(),
    };

    const updatedDepts = [...departments, newDept];
    const previousDepts = [...departments];

    setDepartments(updatedDepts);
    setNewDeptName('');
    setNewDeptDesc('');
    setShowAddDeptForm(false);

    setSavingDepts(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ departments: updatedDepts }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || `Lỗi lưu cấu hình Ban (HTTP ${res.status})`);
        setDepartments(previousDepts);
        return;
      }
      const data = await res.json();
      if (!data.success) {
        alert(data.error || 'Lỗi lưu cấu hình Ban');
        setDepartments(previousDepts);
      } else {
        notifyEventSync(resolvedParams.id);
        alert('Đã thêm Ban thành công!');
      }
    } catch (e) {
      alert('Lỗi kết nối khi lưu cấu hình Ban');
      setDepartments(previousDepts);
    } finally {
      setSavingDepts(false);
    }
  };

  const handleDeleteDepartment = async (deptId: string) => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền xóa ban chuyên trách.');
      return;
    }

    if (!confirm('Bạn có chắc chắn muốn xóa Ban này?')) return;
    const previousDepts = [...departments];
    const updatedDepts = departments.filter((d) => d.id !== deptId);
    setDepartments(updatedDepts);

    setSavingDepts(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ departments: updatedDepts }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || `Lỗi xóa Ban (HTTP ${res.status})`);
        setDepartments(previousDepts);
        return;
      }
      const data = await res.json();
      if (!data.success) {
        alert(data.error || 'Lỗi xóa Ban');
        setDepartments(previousDepts);
      } else {
        notifyEventSync(resolvedParams.id);
        alert('Đã xóa Ban thành công!');
      }
    } catch (e) {
      alert('Lỗi kết nối khi xóa Ban');
      setDepartments(previousDepts);
    } finally {
      setSavingDepts(false);
    }
  };

  const handleReviewApplicant = async (mssv: string, review_status: 'accepted' | 'rejected') => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền duyệt hồ sơ.');
      return;
    }

    setReviewingMssv(mssv);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/registrations/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mssv, review_status }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        alert(data.message || (review_status === 'accepted' ? 'Đã duyệt ứng viên thành công!' : 'Đã từ chối ứng viên thành công!'));
        fetchData(false);
      } else {
        alert(data.error || data.message || `Lỗi duyệt hồ sơ (HTTP ${res.status})`);
      }
    } catch (e) {
      alert('Lỗi kết nối khi duyệt hồ sơ');
    } finally {
      setReviewingMssv(null);
    }
  };

  const handleBulkReview = async (review_status: 'accepted' | 'rejected') => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền duyệt hồ sơ.');
      return;
    }

    if (selectedMssvs.length === 0) {
      alert('Vui lòng chọn ít nhất 1 ứng viên để phê duyệt!');
      return;
    }
    const actionName = review_status === 'accepted' ? 'Duyệt trúng tuyển' : 'Từ chối';
    if (!confirm(`Bạn có chắc chắn muốn ${actionName} cho ${selectedMssvs.length} ứng viên đã chọn?`)) return;

    setBulkReviewing(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/registrations/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mssvs: selectedMssvs, review_status }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        alert(data.message || `Đã ${actionName.toLowerCase()} ${selectedMssvs.length} ứng viên thành công!`);
        setSelectedMssvs([]);
        fetchData(false);
      } else {
        alert(data.error || data.message || `Lỗi phê duyệt hàng loạt (HTTP ${res.status})`);
      }
    } catch (e) {
      alert('Lỗi kết nối khi phê duyệt hàng loạt');
    } finally {
      setBulkReviewing(false);
    }
  };

  const handleDeleteSelectedRegs = async () => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền xóa đăng ký.');
      return;
    }

    if (selectedRegMssvs.length === 0) return;
    if (!confirm(`Bạn có chắc chắn muốn xóa ${selectedRegMssvs.length} sinh viên đã chọn khỏi danh sách đăng ký sự kiện này?`)) return;
    setDeletingRegs(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/register`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mssvs: selectedRegMssvs }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alert(data.message || `Đã xóa ${selectedRegMssvs.length} sinh viên!`);
        setSelectedRegMssvs([]);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi khi xóa đăng ký');
      }
    } catch {
      alert('Lỗi kết nối máy chủ');
    } finally {
      setDeletingRegs(false);
    }
  };

  const notifyEventSync = (eventId: string) => {
    try {
      if (typeof window !== 'undefined') {
        if ('BroadcastChannel' in window) {
          const bc = new BroadcastChannel('hdd_event_sync');
          bc.postMessage({ eventId, ts: nowTimestampMs() });
          bc.close();
        }
        localStorage.setItem('hdd_event_sync', JSON.stringify({ eventId, ts: nowTimestampMs() }));
      }
    } catch {}
  };

  const handleToggleRecruitment = async () => {
    setTogglingRecruitment(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/toggle-recruitment`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (data.success) {
        const nextOpen =
          typeof data.is_recruitment_open === 'boolean'
            ? data.is_recruitment_open
            : event?.is_recruitment_open === false;
        setEvent((prev) => (prev ? { ...prev, is_recruitment_open: nextOpen } : prev));
        notifyEventSync(resolvedParams.id);
        alert(data.message);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi thao tác');
      }
    } catch (e) {
      alert('Lỗi kết nối');
    } finally {
      setTogglingRecruitment(false);
    }
  };

  const isVolunteerApplicant = (r: EventRegistration) => {
    return (
      r.role_type === 'volunteer' ||
      !!r.department_id ||
      (!!r.department_name && r.department_name !== 'Khán giả')
    );
  };

  const validRegistrations = registrations.filter((r) => isValidMSSV(r.mssv || ''));
  const invalidRegistrationCount = registrations.length - validRegistrations.length;
  const volunteerRegistrations = validRegistrations.filter(isVolunteerApplicant);
  const participantRegistrations = validRegistrations.filter((r) => !isVolunteerApplicant(r));

  const attendedMssvSet = useMemo(
    () => new Set(checkins.map((c) => (c.mssv || '').toUpperCase().trim())),
    [checkins]
  );
  const isStudentAttended = useCallback(
    (r: EventRegistration) => Boolean(r.attended || attendedMssvSet.has((r.mssv || '').toUpperCase().trim())),
    [attendedMssvSet]
  );
  const unattendedRegistrations = useMemo(
    () => validRegistrations.filter((r) => !isStudentAttended(r)),
    [validRegistrations, isStudentAttended]
  );

  const handleExportCTVExcel = async () => {
    const ctvList = volunteerRegistrations;
    if (ctvList.length === 0) {
      alert('Chưa có dữ liệu ứng viên để xuất file!');
      return;
    }

    try {
      const cleanCtvList = ctvList.filter((r) => isValidMSSV(r.mssv || ''));
      const data = cleanCtvList.map((r, index) => ({
        stt: index + 1,
        mssv: r.mssv,
        full_name: r.full_name || '',
        class_id: r.class_id || '',
        department_name: r.department_name || 'Cộng tác viên',
        gender: r.gender || 'Nam',
        phone: r.phone || '',
        note: r.note || '',
        review_status:
          r.review_status === 'accepted'
            ? 'Trúng Tuyển'
            : r.review_status === 'rejected'
            ? 'Từ Chối'
            : 'Chờ Duyệt',
        created_at: r.created_at ? new Date(r.created_at).toLocaleString('vi-VN') : '',
      }));

      downloadStyledSheet({
        filename: `Danh_Sach_Ung_Tuyen_CTV_${event?.event_name ? event.event_name.replace(/[^a-zA-Z0-9]/g, '_') : 'Su_Kien'}.xlsx`,
        sheetName: 'Ung_Tuyen_CTV',
        reportTitle: 'DANH SÁCH ỨNG VIÊN ĐĂNG KÝ CỘNG TÁC VIÊN (CTV)',
        reportSubtitle: `${event?.event_name || 'Sự kiện'}  •  Tổng số: ${data.length} ứng viên`,
        columns: [
          { key: 'stt', label: 'STT', align: 'center', width: 7, numFmt: 'rawInt' },
          { key: 'mssv', label: 'MSSV', align: 'center', width: 15, tone: 'code' },
          { key: 'full_name', label: 'Họ Và Tên', align: 'left', width: 25, tone: 'bold' },
          { key: 'class_id', label: 'Lớp Niên Chế', align: 'center', width: 16 },
          { key: 'department_name', label: 'Ban Ứng Tuyển', align: 'left', width: 22 },
          { key: 'gender', label: 'Giới Tính', align: 'center', width: 12 },
          { key: 'phone', label: 'SĐT / Zalo', align: 'center', width: 17 },
          { key: 'note', label: 'Kỹ Năng / Ghi Chú', align: 'left', width: 32 },
          { key: 'review_status', label: 'Trạng Thái Duyệt', align: 'center', width: 17 },
          { key: 'created_at', label: 'Thời Gian Nộp Đơn', align: 'center', width: 21 },
        ],
        rows: data,
      });
    } catch (e) {
      console.error(e);
      alert('Lỗi xuất file Excel');
    }
  };

  const handleAddSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSessionName.trim()) {
      alert('Vui lòng nhập tên ca/buổi');
      return;
    }
    setSavingSession(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          session: {
            name: newSessionName.trim(),
            session_date: newSessionDate || (event?.event_date || getVietnamDateString(0)),
            start_time: newSessionStartTime || '07:30',
            end_time: newSessionEndTime || '11:30',
            session_type: newSessionType,
            is_main: newSessionIsMain,
          },
        }),
      });
      const data = await res.json();
      if (data.success) {
        alert('Thêm ca điểm danh thành công!');
        setNewSessionName('');
        setNewSessionType('participant');
        setNewSessionIsMain(false);
        setShowAddSessionModal(false);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi thêm ca');
      }
    } catch {
      alert('Lỗi kết nối');
    } finally {
      setSavingSession(false);
    }
  };

  const handleToggleSessionType = async (sessionId: string) => {
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return;
    const nextType = target.session_type === 'internal' ? 'participant' : 'internal';
    const updated = {
      ...target,
      session_type: nextType,
      is_main: nextType === 'internal' ? false : target.is_main,
    };
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: updated }),
      });
      const data = await res.json();
      if (data.success) {
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi cập nhật');
      }
    } catch {
      alert('Lỗi kết nối');
    }
  };

  const handleSetMainSession = async (sessionId: string) => {
    const target = sessions.find((s) => s.id === sessionId);
    if (!target) return;
    const updated = {
      ...target,
      is_main: true,
      session_type: 'participant',
    };
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/sessions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session: updated }),
      });
      const data = await res.json();
      if (data.success) {
        alert(`Đã đặt "${target.name}" làm Ca Chính dành cho Người tham gia!`);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi cập nhật');
      }
    } catch {
      alert('Lỗi kết nối');
    }
  };

  const handleDeleteSession = async (sessionId: string, sessionName: string) => {
    if (!confirm(`Bạn có chắc muốn xóa ca điểm danh "${sessionName}"?`)) return;
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/sessions?session_id=${sessionId}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        alert('Đã xóa ca thành công');
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi xóa ca');
      }
    } catch {
      alert('Lỗi kết nối');
    }
  };

  const handleUpdateCapacity = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isSuperAdmin) {
      alert('Chỉ Super Admin mới có quyền điều chỉnh sức chứa sự kiện!');
      return;
    }
    if (!event) return;
    setSavingCapacity(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          max_participants: Math.max(0, Number(newCapacity)),
        }),
      });
      const data = await res.json();
      if (data.success) {
        alert(
          newCapacity > 0
            ? `Đã cập nhật sức chứa sự kiện thành ${newCapacity} người!`
            : 'Đã hủy giới hạn số lượng người tham gia (không giới hạn)!'
        );
        setEvent((prev) => prev ? { ...prev, max_participants: Math.max(0, Number(newCapacity)) } : prev);
        setShowCapacityModal(false);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi khi cập nhật sức chứa');
      }
    } catch {
      alert('Lỗi kết nối máy chủ');
    } finally {
      setSavingCapacity(false);
    }
  };

  const handleSubmitEventRating = async () => {
    setSubmittingRating(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/ratings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          stars: ratingStars,
          feedback: ratingFeedback,
        }),
      });
      const data = await res.json();
      if (data.success) {
        alert(data.message || 'Đã gửi đánh giá thành công!');
        setRatingFeedback('');
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi gửi đánh giá');
      }
    } catch (e) {
      alert('Lỗi kết nối');
    } finally {
      setSubmittingRating(false);
    }
  };

  const handleToggleRegistration = async () => {
    if (!event) return;
    const currentWindow = isRegistrationWindowOpen(
      event.event_date,
      event.start_time,
      event.status,
      event.is_registration_open
    );
    const isCurrentlyOpen = currentWindow.isOpen;
    const isExpired = isEventScheduleExpired(event);

    if (!isCurrentlyOpen && isExpired && !isPrivileged) {
      alert(
        'Chương trình đã kết thúc quá 1 giờ và tự động đóng. Cán bộ đơn vị trực thuộc không được phép mở lại cổng đăng ký. Vui lòng liên hệ Super Admin hoặc Đoàn Thanh Niên Học Viện.'
      );
      return;
    }

    const msg = isCurrentlyOpen
      ? 'Bạn có chắc muốn ĐÓNG cổng đăng ký của sự kiện này sớm? (Sinh viên sẽ không thể đăng ký thêm)'
      : 'Bạn có chắc muốn MỞ LẠI cổng đăng ký cho sự kiện này? (Cho phép sinh viên đăng ký bổ sung)';
    if (!confirm(msg)) return;

    setTogglingReg(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/toggle-registration`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ open: !isCurrentlyOpen }),
      });
      const data = await res.json();
      if (data.success) {
        const nextOpen =
          typeof data.is_registration_open === 'boolean'
            ? data.is_registration_open
            : !isCurrentlyOpen;
        setEvent((prev) =>
          prev
            ? {
                ...prev,
                ...(data.data || {}),
                is_registration_open: nextOpen,
              }
            : prev
        );
        notifyEventSync(resolvedParams.id);
        alert(data.message);
        fetchData(false);
      } else {
        alert(data.error || 'Lỗi thay đổi trạng thái');
      }
    } catch (e) {
      alert('Lỗi kết nối');
    } finally {
      setTogglingReg(false);
    }
  };

  const handleCopyLink = () => {
    if (typeof window === 'undefined') return;
    const regUrl = `${window.location.origin}/events/${resolvedParams.id}/register`;
    navigator.clipboard.writeText(regUrl).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleCopyRecruitmentLink = () => {
    if (typeof window === 'undefined') return;
    const recUrl = `${window.location.origin}/events/${resolvedParams.id}/recruitment`;
    navigator.clipboard.writeText(recUrl).then(() => {
      setCopiedRecruitment(true);
      setTimeout(() => setCopiedRecruitment(false), 2000);
    });
  };

  const handleManualCheckin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualMSSV.trim()) return;

    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      setManualCheckinStatus('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền điểm danh thủ công.');
      return;
    }

    setManualCheckinStatus('Đang xử lý...');
    try {
      const now = new Date();
      const nowDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const activeSession = sessions.find((s: any) => {
        const sDate = s.session_date || '';
        const sStart = s.start_time || '00:00';
        const sEnd = s.end_time || '23:59';
        const endHour = parseInt(sEnd.split(':')[0], 10) + 1;
        const bufferedEnd = `${String(Math.min(endHour, 23)).padStart(2, '0')}:${sEnd.split(':')[1] || '00'}`;
        return sDate === nowDateStr && nowHHMM >= sStart && nowHHMM <= bufferedEnd;
      }) || sessions.find((s: any) => s.session_date === nowDateStr) || sessions[0];

      const res = await fetch('/api/checkin', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mssv: manualMSSV.trim(),
          event_id: event?.event_id || resolvedParams.id,
          session_id: activeSession?.id || undefined,
          participate_role: activeSession?.session_type === 'internal' ? 'volunteer' : 'participant',
          checked_by: `Điểm danh thủ công (${currentUser?.email || 'Super Admin'})`,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        setManualCheckinStatus(`Thành công: ${data.message || `Đã điểm danh cho ${manualMSSV}`}`);
        setManualMSSV('');
        fetchData();
      } else {
        setManualCheckinStatus(`Lỗi: ${data.message || data.error || `Lỗi HTTP ${res.status}`}`);
      }
    } catch (err: any) {
      setManualCheckinStatus(`Lỗi kết nối: ${err.message}`);
    }
  };

  const handleReconcileAttendance = async () => {
    const isLocked = isEventLockedPast3Days(eventWithSessions || event);
    const isSuper = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
    if (isLocked && !isSuper) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền chốt lại điểm danh.');
      return;
    }

    if (!confirm('Xác nhận chốt danh sách điểm danh và tự động xử lý vắng mặt (No-Show)?\n\nSinh viên đã đăng ký nhưng không quét mã sẽ bị tính +1 lần vắng mặt. Nếu đủ 3 lần vắng sẽ tự động bị khóa Blacklist.')) return;
    setReconciling(true);
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/reconcile-attendance`, {
        method: 'POST',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        alert(data.message || 'Đã chốt điểm danh thành công!');
        fetchData();
      } else {
        alert(data.error || data.message || `Lỗi xử lý điểm danh (HTTP ${res.status})`);
      }
    } catch (e) {
      alert('Lỗi kết nối khi chốt điểm danh');
    } finally {
      setReconciling(false);
    }
  };

  const addChecker = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newEmail.trim()) return;

    // Support batch input: split by space, comma, newline
    const inputs = newEmail.trim().split(/[\s,;]+/).filter(Boolean);
    const results: string[] = [];
    const errors: string[] = [];

    for (const input of inputs) {
      // Auto-convert MSSV to email
      let email = input.trim().toLowerCase();
      const isMSSV = /^[a-z]\d{2}[a-z]{3,5}\d{3}$/i.test(email);
      if (isMSSV) {
        email = `${email}@student.ptithcm.edu.vn`;
      }
      if (!email.includes('@')) {
        errors.push(`"${input}" không phải MSSV hoặc email hợp lệ`);
        continue;
      }

      try {
        const res = await fetch(`/api/events/${resolvedParams.id}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, role_type: 'checker' }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          results.push(email);
        } else if (res.status === 409) {
          errors.push(`${input}: đã có quyền`);
        } else {
          errors.push(`${input}: ${data.message || 'lỗi'}`);
        }
      } catch {
        errors.push(`${input}: lỗi kết nối`);
      }
    }

    let msg = '';
    if (results.length > 0) msg += `✅ Đã thêm ${results.length} checker thành công!\n`;
    if (errors.length > 0) msg += `⚠️ Lỗi:\n${errors.join('\n')}`;
    if (msg) alert(msg);
    if (results.length > 0) {
      setNewEmail('');
      fetchData();
    }
  };

  const addBtc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newBtcEmail.trim()) return;

    const inputs = newBtcEmail.trim().split(/[\s,;]+/).filter(Boolean);
    const results: string[] = [];
    const errors: string[] = [];

    for (const input of inputs) {
      let email = input.trim().toLowerCase();
      const isMSSV = /^[a-z]\d{2}[a-z]{3,5}\d{3}$/i.test(email);
      if (isMSSV) {
        email = `${email}@student.ptithcm.edu.vn`;
      }
      if (!email.includes('@')) {
        errors.push(`"${input}" không phải MSSV hoặc email hợp lệ`);
        continue;
      }

      try {
        const res = await fetch(`/api/events/${resolvedParams.id}/roles`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, role_type: 'event_admin' }),
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.success) {
          results.push(email);
        } else if (res.status === 409) {
          errors.push(`${input}: đã có quyền`);
        } else {
          errors.push(`${input}: ${data.message || 'lỗi'}`);
        }
      } catch {
        errors.push(`${input}: lỗi kết nối`);
      }
    }

    let msg = '';
    if (results.length > 0) msg += `✅ Đã thêm ${results.length} BTC thành công!\n`;
    if (errors.length > 0) msg += `⚠️ Lỗi:\n${errors.join('\n')}`;
    if (msg) alert(msg);
    if (results.length > 0) {
      setNewBtcEmail('');
      fetchData();
    }
  };

  const removeRole = async (roleId: number) => {
    if (!confirm('Bạn có chắc muốn xóa quyền của tài khoản này?')) return;
    try {
      const res = await fetch(`/api/events/${resolvedParams.id}/roles/${roleId}`, {
        method: 'DELETE',
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && (data.success !== false)) {
        alert('Đã xóa quyền thành công!');
        fetchData();
      } else {
        alert(data.error || data.message || `Lỗi xóa quyền (HTTP ${res.status})`);
      }
    } catch (err) {
      alert('Lỗi kết nối khi xóa quyền');
    }
  };

  const handleDeleteEvent = async () => {
    if (!event) return;
    if (isLockedPast3Days && !isSuperAdmin) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền xóa sự kiện này.');
      return;
    }
    if (!confirm(`Bạn có chắc chắn muốn XÓA VĨNH VIỄN sự kiện "${event.event_name}"?\n\nToàn bộ dữ liệu điểm danh, đánh giá và phân quyền của sự kiện này sẽ bị xóa hoàn toàn khỏi cơ sở dữ liệu.`)) {
      return;
    }

    try {
      const res = await fetch(`/api/events/${resolvedParams.id}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (res.ok && data.success) {
        alert(`Đã xóa thành công sự kiện "${event.event_name}"!`);
        window.location.href = backTarget;
      } else {
        alert(data.message || data.error || 'Không thể xóa sự kiện');
      }
    } catch (err: any) {
      alert(`Đã xảy ra lỗi: ${err.message || 'Lỗi kết nối'}`);
    }
  };

  const isSuperAdmin = currentUser?.tier === 'super_admin' || Boolean((currentUser as any)?.isSuperAdmin);
  const backTarget = isSuperAdmin ? '/super-admin' : '/admin';

  const isYouthUnion = currentUser?.tier === 'youth_union';
  const isEventCreator = Boolean(
    event?.created_by &&
    currentUser?.email &&
    event.created_by.toLowerCase() === currentUser.email.toLowerCase()
  );
  const hasEventRole = currentUser?.managed_events?.some(
    (e: any) => e.event_id === resolvedParams.id
  ) || roles?.some(
    (r: any) => r.email?.toLowerCase() === currentUser?.email?.toLowerCase()
  );
  const isPrivileged = isSuperAdmin || isYouthUnion;
  const isLockedPast3Days = isEventLockedPast3Days(eventWithSessions || event);
  const canBulkImport = isSuperAdmin || (!isLockedPast3Days && (isYouthUnion || isEventCreator || hasEventRole || Boolean(currentUser?.isEventAdmin)));

  // Authorization: super admin, youth union, event creator, assigned role or officer can view
  const hasEventAccess = isSuperAdmin || isYouthUnion || isPrivileged || isEventCreator || hasEventRole || Boolean(currentUser?.isEventAdmin) || (currentUser?.tier && currentUser?.tier !== 'user');

  const handleToggleEventStatus = async () => {
    if (!event) return;
    if (isLockedPast3Days && !isSuperAdmin) {
      alert('Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền điều chỉnh sự kiện này.');
      return;
    }
    const newStatus = event.status === 'active' ? 'closed' : 'active';

    const actionText = newStatus === 'active' ? 'MỞ LẠI' : 'ĐÓNG';
    if (!confirm(`Xác nhận ${actionText} sự kiện "${event.event_name}"?`)) return;

    try {
      const res = await fetch(`/api/events/${resolvedParams.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus }),
      });
      const data = await res.json();
      if (data.success && data.data) {
        setEvent(data.data);
        alert(`Đã ${actionText.toLowerCase()} sự kiện thành công!`);
      } else {
        alert(data.error || data.message || 'Lỗi cập nhật trạng thái sự kiện');
      }
    } catch (err: any) {
      alert(`Lỗi: ${err.message || 'Lỗi kết nối'}`);
    }
  };

  if (loading || !event) {
    return (
      <div className={styles.container}>
        <Header userName="Admin Sự Kiện" showBack backHref={backTarget} />
        <main className={styles.main}>
          <div className={styles.loading}>Đang tải thông tin sự kiện...</div>
        </main>
      </div>
    );
  }

  if (!hasEventAccess) {
    return (
      <div className={styles.container}>
        <Header userName={currentUser?.full_name || 'Admin'} showBack backHref={backTarget} title="KHÔNG CÓ QUYỀN" />
        <main className={styles.main}>
          <div style={{
            textAlign: 'center',
            padding: '3rem 1.5rem',
            background: 'var(--tint-red-bg)',
            borderRadius: '16px',
            border: '1.5px solid var(--tint-red-border)',
            color: 'var(--status-red-text)',
          }}>
            <p style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 0.5rem 0' }}>Bạn không có quyền xem sự kiện này</p>
            <p style={{ fontSize: '0.875rem', margin: 0, color: 'var(--text-muted)' }}>Chỉ Super Admin, Đoàn Học Viện hoặc đơn vị tạo sự kiện mới có quyền truy cập.</p>
          </div>
        </main>
      </div>
    );
  }

  const stats = {
    participant: registrations.filter(r => (r.role_type === 'participant' || (!r.role_type && !isVolunteerApplicant(r))) && (r.role_type as string) !== 'organizer' && (r.role_type as string) !== 'volunteer').length,
    volunteer: registrations.filter(r => r.role_type === 'volunteer').length,
    organizer: registrations.filter(r => r.role_type === 'organizer').length,
    checkedParticipant: checkins.filter(c => c.participate_role === 'Người tham gia').length,
    checkedVolunteer: checkins.filter(c => c.participate_role === 'Cộng tác viên').length,
    checkedOrganizer: checkins.filter(c => c.participate_role === 'Ban tổ chức').length,
  };

  const regUrl = typeof window !== 'undefined' ? `${window.location.origin}/events/${event.event_id}/register` : `/events/${event.event_id}/register`;

  const userTier = currentUser?.tier || 'user';
  const isApproverRole =
    userTier === 'youth_union' ||
    userTier === 'ctsv' ||
    userTier === 'facility' ||
    userTier === 'super_admin';

  return (
    <div className={styles.container}>
      <Header userName={currentUser?.full_name || 'Admin Sự Kiện'} showBack backHref={backTarget} title="CHI TIẾT SỰ KIỆN" />
      <main className={styles.main}>
        <div className={styles.breadcrumb}>
          <Link href={backTarget} className={styles.backLink}>
            <ArrowLeftIcon size={16} />
            <span>{isSuperAdmin ? 'Quay lại Bàn Quản Trị Toàn Trường' : 'Quay lại Danh Sách Sự Kiện'}</span>
          </Link>
        </div>

        <div className={styles.headerArea}>
          <h1 className={styles.title}>{event.event_name}</h1>
          {(() => {
            const effectiveEnd = getEffectiveEndDate(eventWithSessions || event);
            const startStr = (event.event_date || '').split('T')[0];
            const endStr = (effectiveEnd?.date || event.end_date || startStr || '').split('T')[0];
            const fmtVN = (d?: string) => {
              if (!d) return 'Hôm nay';
              const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
              return m ? `${m[3]}/${m[2]}/${m[1]}` : d;
            };
            const endTimeStr = (effectiveEnd?.endTime || event.end_time)?.slice(0, 5) || '22:00';
            const displayLoc = resolveEventDisplayLocation(eventWithSessions || event);
            return (
              <p className={styles.subtitle} style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  <ClockIcon size={16} />
                  {startStr && endStr && endStr !== startStr ? `${fmtVN(startStr)} → ${fmtVN(endStr)}` : fmtVN(startStr)}
                  {event.start_time && ` (${event.start_time.slice(0, 5)} – ${endTimeStr})`}
                </span>
                <span style={{ color: '#cbd5e1' }}>•</span>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', color: displayLoc ? 'var(--text-body)' : 'var(--text-subtle)', fontWeight: displayLoc ? 600 : 400 }}>
                  <MapPinIcon size={15} color={displayLoc ? '#1d4ed8' : '#94a3b8'} />
                  <span>{displayLoc || 'Chưa cập nhật địa điểm'}</span>
                </span>
              </p>
            );
          })()}

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', marginTop: '0.5rem', flexWrap: 'wrap' }}>
            {(() => {
              const lifecycleState = getEventLifecycleState(event);
              const earliestTime = getEarliestCheckinTime(event, 15);

              if (lifecycleState === 'upcoming') {
                return (
                  <span
                    style={{
                      color: 'var(--status-amber-text)',
                      fontWeight: 700,
                      fontSize: '0.9rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      background: 'var(--tint-amber-strong)',
                      border: '1.5px solid var(--tint-amber-border)',
                      padding: '0.35rem 0.85rem',
                      borderRadius: '10px',
                    }}
                  >
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><ClockIcon size={14} /> Sắp diễn ra (Mở điểm danh lúc {earliestTime || 'trước 15p'})</span>
                  </span>
                );
              }

              if (lifecycleState === 'active') {
                return (
                  <span
                    style={{
                      color: 'var(--status-green-text)',
                      fontWeight: 700,
                      fontSize: '0.9rem',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.35rem',
                      background: 'var(--tint-green-strong)',
                      border: '1.5px solid var(--tint-green-border)',
                      padding: '0.35rem 0.85rem',
                      borderRadius: '10px',
                    }}
                  >
                    <span>● Đang mở điểm danh</span>
                  </span>
                );
              }

              return (
                <span
                  style={{
                    color: 'var(--status-red-text)',
                    fontWeight: 700,
                    fontSize: '0.9rem',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    background: 'var(--tint-red-strong)',
                    border: '1.5px solid var(--tint-red-border)',
                    padding: '0.35rem 0.85rem',
                    borderRadius: '10px',
                  }}
                >
                  <span>● Đã đóng sự kiện</span>
                </span>
              );
            })()}
            {isLockedPast3Days && !isSuperAdmin ? (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.35rem 0.75rem',
                  borderRadius: '8px',
                  border: '1.5px solid var(--tint-red-border)',
                  background: 'var(--tint-red-bg)',
                  color: 'var(--status-red-text)',
                  fontSize: '0.8rem',
                  fontWeight: 700,
                }}
                title="Sự kiện đã kết thúc quá 3 ngày và đã được chốt sổ. Chỉ Super Admin mới có quyền điều chỉnh."
              >
                <LockIcon size={14} /> Đã chốt sổ (&gt; 3 ngày) - Đã khóa sửa
              </span>
            ) : event.status === 'active' ? (
              <button
                type="button"
                onClick={handleToggleEventStatus}
                style={{
                  padding: '0.35rem 0.85rem',
                  borderRadius: '8px',
                  border: '1.5px solid var(--tint-red-border)',
                  background: 'var(--tint-red-bg)',
                  color: 'var(--status-red-text)',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><LockIcon size={14} /> Đóng Sự Kiện</span>
              </button>
            ) : isPrivileged ? (
              <button
                type="button"
                onClick={handleToggleEventStatus}
                style={{
                  padding: '0.35rem 0.85rem',
                  borderRadius: '8px',
                  border: '1.5px solid var(--tint-green-border)',
                  background: 'var(--tint-green-bg)',
                  color: 'var(--status-green-text)',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><UnlockIcon size={14} /> Mở Lại Sự Kiện</span>
              </button>
            ) : (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.35rem 0.75rem',
                  borderRadius: '8px',
                  border: '1.5px solid var(--border-color)',
                  background: 'var(--bg-subtle)',
                  color: 'var(--text-muted)',
                  fontSize: '0.8rem',
                  fontWeight: 600,
                }}
                title="Sự kiện tự động đóng sau 1 giờ. Chỉ Super Admin và Đoàn Thanh Niên mới có quyền mở lại."
              >
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><LockIcon size={14} /> Đã tự động đóng (Liên hệ Đoàn TN để mở lại)</span>
              </span>
            )}
            <EventPushNotifyButton eventId={event.event_id} eventName={event.event_name} />
            {(!isLockedPast3Days || isSuperAdmin) && (
              <button
                type="button"
                onClick={() => {
                  const eff = getEffectiveEndDate(eventWithSessions || event);
                  const loc = resolveEventDisplayLocation(eventWithSessions || event) || '';
                  setEditEventForm({
                    event_name: event.event_name || '',
                    event_date: (event.event_date || '').split('T')[0],
                    end_date: (eff?.date || event.end_date || event.event_date || '').split('T')[0],
                    start_time: event.start_time?.slice(0, 5) || '07:30',
                    end_time: (eff?.endTime || event.end_time)?.slice(0, 5) || '22:00',
                    location: loc,
                  });
                  setShowEditMetaModal(true);
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.35rem 0.85rem',
                  borderRadius: '8px',
                  border: '1.5px solid var(--border-strong)',
                  background: 'var(--bg-surface)',
                  color: 'var(--text-body)',
                  fontWeight: 700,
                  fontSize: '0.8rem',
                  cursor: 'pointer',
                }}
              >
                <PencilIcon size={14} />
                <span>Sửa thời gian / địa điểm</span>
              </button>
            )}
          </div>

          {isLockedPast3Days && (
            <div style={{
              background: 'var(--tint-red-bg)',
              border: '1.5px solid var(--tint-red-border)',
              borderRadius: '12px',
              padding: '0.85rem 1.25rem',
              marginTop: '1rem',
              display: 'flex',
              alignItems: 'center',
              gap: '0.75rem',
              color: 'var(--status-red-text)',
            }}>
              <LockIcon size={22} color="var(--status-red-text)" />
              <div>
                <div style={{ fontWeight: 700, fontSize: '0.92rem' }}>
                  Sự kiện này đã kết thúc quá 3 ngày và đã được chốt sổ toàn hệ thống
                </div>
                <div style={{ fontSize: '0.82rem', color: 'var(--status-red-text)', marginTop: '0.2rem' }}>
                  {isSuperAdmin
                    ? 'Bạn đang quản trị với tư cách Super Admin: Bạn có quyền mở khóa hoặc chỉnh sửa bổ sung nếu có trường hợp đặc biệt.'
                    : 'Toàn bộ quyền điều chỉnh thông tin, thêm/xóa ca, duyệt nhân sự và nạp danh sách đã bị khóa tự động theo quy định. Chỉ Super Admin mới có quyền can thiệp.'}
                </div>
              </div>
            </div>
          )}

          {/* Require Registration Toggle (Super Admin Only) */}
          {isSuperAdmin && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.65rem',
              marginTop: '0.75rem',
              padding: '0.6rem 1rem',
              background: requireRegistration ? 'var(--tint-blue-bg)' : 'var(--tint-amber-strong)',
              border: `1.5px solid ${requireRegistration ? 'var(--tint-blue-border)' : 'var(--tint-amber-border)'}`,
              borderRadius: '10px',
              flexWrap: 'wrap',
            }}>
              <label style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                cursor: 'pointer',
                fontSize: '0.85rem',
                fontWeight: 700,
                color: requireRegistration ? 'var(--text-brand)' : 'var(--status-amber-text)',
              }}>
                <input
                  type="checkbox"
                  checked={requireRegistration}
                  onChange={async (e) => {
                    const newVal = e.target.checked;
                    setRequireRegistration(newVal);
                    try {
                      const res = await fetch(`/api/events/${resolvedParams.id}`, {
                        method: 'PATCH',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ require_registration: newVal }),
                      });
                      const data = await res.json().catch(() => ({}));
                      if (res.ok && data.success) {
                        alert(newVal
                          ? 'Đã BẬT yêu cầu đăng ký trước khi điểm danh!'
                          : 'Đã TẮT yêu cầu đăng ký — sinh viên có thể điểm danh mà không cần đăng ký trước!'
                        );
                      } else {
                        alert(data.error || 'Lỗi cập nhật cài đặt');
                        setRequireRegistration(!newVal);
                      }
                    } catch {
                      alert('Lỗi kết nối');
                      setRequireRegistration(!newVal);
                    }
                  }}
                  style={{ width: '18px', height: '18px', accentColor: requireRegistration ? '#2563eb' : '#d97706', cursor: 'pointer' }}
                />
                {requireRegistration
                  ? 'Yêu cầu đăng ký trước khi điểm danh'
                  : 'Không yêu cầu đăng ký (CTR không cần đăng ký)'
                }
              </label>
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                {requireRegistration
                  ? '(SV phải đăng ký trước mới được quét mã điểm danh)'
                  : '(SV quét mã QR điểm danh trực tiếp, không cần đăng ký trước)'
                }
              </span>
            </div>
          )}

          {/* Chế độ sinh viên tự hủy tham gia */}
          {(!isLockedPast3Days || isSuperAdmin) && (
            <div style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '0.75rem',
              marginTop: '0.75rem',
              padding: '0.65rem 1rem',
              background: cancellationPolicy === 'disabled' ? 'var(--tint-red-bg)' : 'var(--tint-green-bg)',
              border: `1.5px solid ${cancellationPolicy === 'disabled' ? 'var(--tint-red-border)' : 'var(--tint-green-border)'}`,
              borderRadius: '10px',
              flexWrap: 'wrap',
            }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ fontSize: '0.85rem', fontWeight: 700, color: cancellationPolicy === 'disabled' ? 'var(--status-red-text)' : 'var(--status-green-text)' }}>
                  Chế độ sinh viên tự hủy tham gia
                </span>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                  {cancellationPolicy === 'disabled'
                    ? 'Sinh viên không thể tự hủy sau khi đăng ký (phải liên hệ BTC để xóa).'
                    : 'Sinh viên được tự hủy đăng ký trước giờ diễn ra sự kiện ít nhất 2 tiếng.'}
                </span>
              </div>
              <div style={{ display: 'inline-flex', gap: '0.35rem', background: 'var(--bg-surface)', padding: '0.25rem', borderRadius: '9px', border: '1px solid var(--border-color)' }}>
                {([
                  { value: 'before_2h' as const, label: 'Hủy trước 2 tiếng' },
                  { value: 'disabled' as const, label: 'Không thể hủy' },
                ]).map((opt) => {
                  const active = cancellationPolicy === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={savingCancelPolicy}
                      onClick={async () => {
                        if (active || savingCancelPolicy) return;
                        const prev = cancellationPolicy;
                        setCancellationPolicy(opt.value);
                        setSavingCancelPolicy(true);
                        try {
                          const res = await fetch(`/api/events/${resolvedParams.id}`, {
                            method: 'PATCH',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ cancellation_policy: opt.value }),
                          });
                          const data = await res.json().catch(() => ({}));
                          if (res.ok && data.success) {
                            notifyEventSync(resolvedParams.id);
                          } else {
                            alert(data.error || 'Lỗi cập nhật chế độ hủy tham gia');
                            setCancellationPolicy(prev);
                          }
                        } catch {
                          alert('Lỗi kết nối');
                          setCancellationPolicy(prev);
                        } finally {
                          setSavingCancelPolicy(false);
                        }
                      }}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '7px',
                        border: 'none',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: savingCancelPolicy ? 'not-allowed' : 'pointer',
                        background: active
                          ? opt.value === 'disabled'
                            ? '#dc2626'
                            : '#16a34a'
                          : 'transparent',
                        color: active ? '#ffffff' : 'var(--text-secondary)',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Giới hạn khóa SV được đăng ký */}
          {!isLockedPast3Days && (
            <div
              style={{
                marginTop: '1rem',
                padding: '1rem 1.25rem',
                background: 'var(--tint-blue-bg)',
                border: '1px solid var(--tint-blue-border)',
                borderRadius: '12px',
              }}
            >
              <label style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--text-brand)', display: 'block', marginBottom: '0.5rem' }}>
                🎓 Giới hạn khóa SV được đăng ký
              </label>
              {(() => {
                const currentCohorts = normalizeAllowedCohorts(event.allowed_cohorts);
                const options = getSelectableCohorts(currentCohorts);
                const isAll = currentCohorts.length === 0;

                const saveCohorts = async (next: string[]) => {
                  try {
                    const res = await fetch(`/api/events/${event.event_id}`, {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ allowed_cohorts: next }),
                    });
                    const data = await res.json();
                    if (data.success !== false) {
                      setEvent((prev: any) => prev ? { ...prev, allowed_cohorts: next.length > 0 ? next : null } : prev);
                      notifyEventSync(event.event_id);
                    } else {
                      alert(data.error || 'Lỗi cập nhật');
                    }
                  } catch {
                    alert('Lỗi kết nối');
                  }
                };

                const toggleCohort = (cohort: string) => {
                  const base = isAll ? options : currentCohorts;
                  const next = base.includes(cohort) ? base.filter((c) => c !== cohort) : [...base, cohort];
                  if (next.length === 0) {
                    alert('Phải chọn ít nhất 1 khóa. Muốn mở cho tất cả, bấm "Tất cả khóa".');
                    return;
                  }
                  // Chọn lại đủ tất cả khóa = không giới hạn
                  saveCohorts(isAll && options.every((o) => next.includes(o)) ? [] : next.sort());
                };

                const chipStyle = (checked: boolean): React.CSSProperties => ({
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.4rem 0.75rem',
                  borderRadius: '8px',
                  border: checked ? '2px solid #2563eb' : '1px solid var(--border-strong)',
                  background: checked ? 'var(--tint-blue-strong)' : 'white',
                  cursor: 'pointer',
                  fontSize: '0.85rem',
                  fontWeight: checked ? 700 : 500,
                  transition: 'all 0.15s',
                });

                return (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.5rem' }}>
                      <label style={chipStyle(isAll)}>
                        <input
                          type="checkbox"
                          checked={isAll}
                          onChange={() => { if (!isAll) saveCohorts([]); }}
                          style={{ width: '16px', height: '16px', accentColor: '#2563eb' }}
                        />
                        Tất cả khóa
                      </label>
                      {options.map((cohort) => {
                        const isChecked = isAll || currentCohorts.includes(cohort);
                        return (
                          <label key={cohort} style={chipStyle(isChecked)}>
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleCohort(cohort)}
                              style={{ width: '16px', height: '16px', accentColor: '#2563eb' }}
                            />
                            {cohort}
                          </label>
                        );
                      })}
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      {isAll
                        ? 'Mặc định: tất cả khóa đều đăng ký được (khán giả & CTV). Bỏ chọn khóa nào thì khóa đó không đăng ký được.'
                        : `Chỉ SV khóa ${currentCohorts.join(', ')} được đăng ký (khán giả & CTV). SV khóa khác sẽ được báo "không nằm trong khóa".`}
                    </span>
                  </>
                );
              })()}
            </div>
          )}

          {/* Phân phạm vi Liên Chi Đoàn (LCĐ) được đăng ký */}
          {!isLockedPast3Days && (
            <div
              style={{
                marginTop: '0.85rem',
                padding: '1rem 1.25rem',
                background: 'var(--tint-purple-bg)',
                border: '1px solid var(--tint-purple-border)',
                borderRadius: '12px',
              }}
            >
              <label style={{ fontWeight: 700, fontSize: '0.85rem', color: 'var(--status-purple-text)', display: 'inline-flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem' }}>
                <BuildingIcon size={15} color="var(--status-purple-text)" />
                <span>Phạm vi Liên Chi Đoàn (LCĐ) được đăng ký</span>
              </label>
              {(() => {
                const currentLcds = normalizeAllowedLcds((event as any).allowed_lcds);
                const isAllLcds = currentLcds.length === 0;

                const saveLcds = async (next: string[]) => {
                  try {
                    const res = await fetch(`/api/events/${event.event_id}`, {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({ allowed_lcds: next }),
                    });
                    const data = await res.json();
                    if (data.success !== false) {
                      setEvent((prev: any) => prev ? { ...prev, allowed_lcds: next } : prev);
                      notifyEventSync(event.event_id);
                    } else {
                      alert(data.error || 'Lỗi cập nhật phạm vi LCĐ');
                    }
                  } catch {
                    alert('Lỗi kết nối');
                  }
                };

                const toggleLcd = (code: string) => {
                  if (isAllLcds) {
                    saveLcds([code]);
                    return;
                  }
                  const next = currentLcds.includes(code as any)
                    ? currentLcds.filter((c) => c !== code)
                    : [...currentLcds, code];
                  if (next.length === 0 || next.length === LCD_DEFINITIONS.length) {
                    saveLcds([]);
                  } else {
                    saveLcds(next);
                  }
                };

                const chipStyle = (active: boolean): React.CSSProperties => ({
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.35rem',
                  padding: '0.4rem 0.75rem',
                  borderRadius: '8px',
                  border: active ? '2px solid #7c3aed' : '1px solid var(--border-strong)',
                  background: active ? 'var(--tint-purple-strong)' : 'var(--bg-surface)',
                  color: active ? 'var(--status-purple-text)' : 'var(--text-body)',
                  cursor: 'pointer',
                  fontSize: '0.84rem',
                  fontWeight: active ? 700 : 500,
                  transition: 'all 0.15s',
                });

                return (
                  <>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', marginBottom: '0.5rem' }}>
                      <label style={chipStyle(isAllLcds)}>
                        <input
                          type="checkbox"
                          checked={isAllLcds}
                          onChange={() => { if (!isAllLcds) saveLcds([]); }}
                          style={{ width: '15px', height: '15px', accentColor: '#7c3aed' }}
                        />
                        Toàn Học viện (Tất cả LCĐ)
                      </label>
                      {LCD_DEFINITIONS.map((lcd) => {
                        const active = !isAllLcds && currentLcds.includes(lcd.code);
                        return (
                          <label key={lcd.code} style={chipStyle(active)}>
                            <input
                              type="checkbox"
                              checked={active}
                              onChange={() => toggleLcd(lcd.code)}
                              style={{ width: '15px', height: '15px', accentColor: '#7c3aed' }}
                            />
                            {lcd.shortName}
                          </label>
                        );
                      })}
                    </div>
                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontStyle: 'italic' }}>
                      {isAllLcds
                        ? 'Mặc định: mở cho toàn thể sinh viên Học viện. Chọn riêng 1 hoặc nhiều LCĐ để giới hạn chỉ sinh viên thuộc LCĐ đó được đăng ký.'
                        : `Chỉ sinh viên thuộc ${formatLcdsLabel(currentLcds)} được đăng ký (khán giả & CTV). Sinh viên LCĐ khác sẽ bị chặn.`}
                    </span>
                  </>
                );
              })()}
            </div>
          )}

          {event.status === 'active' && (() => {
            const regWindow = isRegistrationWindowOpen(
              event.event_date,
              event.start_time,
              event.status,
              event.is_registration_open
            );
            const isExpired = isEventScheduleExpired(event);

            return (
              <div
                style={{
                  marginTop: '1.25rem',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(300px, 100%), 1fr))',
                  gap: '1.25rem',
                }}
              >
                {/* 1. CỔNG LINK ĐĂNG KÝ KHÁN GIẢ */}
                <div
                  style={{
                    background: 'var(--bg-surface)',
                    border: `1.5px solid ${regWindow.isOpen ? 'var(--tint-blue-border)' : 'var(--border-color)'}`,
                    borderRadius: '16px',
                    padding: '1.5rem',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.04)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '1.25rem',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '4px', background: regWindow.isOpen ? 'linear-gradient(90deg, #2563eb, #3b82f6)' : '#94a3b8' }} />

                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--text-brand-strong)', letterSpacing: '0.02em', textTransform: 'uppercase' }}>
                        Cổng Đăng Ký Khán Giả
                      </span>
                      <span
                        style={{
                          padding: '0.2rem 0.65rem',
                          borderRadius: '12px',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          background: regWindow.isOpen ? 'var(--tint-green-strong)' : 'var(--tint-red-strong)',
                          color: regWindow.isOpen ? 'var(--status-green-text)' : 'var(--status-red-text)',
                          border: `1px solid ${regWindow.isOpen ? 'var(--tint-green-border)' : 'var(--tint-red-border)'}`,
                        }}
                      >
                        {regWindow.isOpen ? '● Đang mở đăng ký' : '● Đã đóng cổng'}
                      </span>
                    </div>

                    <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '0.25rem' }}>
                      {participantRegistrations.length}{' '}
                      <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--text-muted)' }}>sinh viên đăng ký</span>
                    </div>

                    <p style={{ margin: 0, fontSize: '0.825rem', color: 'var(--text-muted)', lineHeight: 1.5, minHeight: '38px' }}>
                      Dành cho sinh viên toàn trường đăng ký tham gia sự kiện nhận điểm rèn luyện.
                    </p>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    {/* Primary Full-width Copy Button */}
                    <button
                      type="button"
                      onClick={handleCopyLink}
                      style={{
                        width: '100%',
                        height: '42px',
                        background: copied ? '#16a34a' : 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '10px',
                        fontWeight: 700,
                        fontSize: '0.875rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.4rem',
                        boxShadow: '0 2px 6px rgba(37, 99, 235, 0.25)',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <span>{copied ? 'Đã sao chép link Khán giả' : 'Sao Chép Link Khán Giả'}</span>
                    </button>

                    {/* Secondary Actions Row */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.4rem' }}>
                      <a
                        href={`/events/${event.event_id}/register`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          height: '36px',
                          background: 'var(--bg-surface)',
                          color: 'var(--text-brand)',
                          border: '1.5px solid var(--tint-blue-border)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.775rem',
                          textDecoration: 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.2rem',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>Mở Trang</span>
                        <span>↗</span>
                      </a>

                      {regWindow.isOpen ? (
                        <button
                          type="button"
                          onClick={handleToggleRegistration}
                          disabled={togglingReg}
                          style={{
                            height: '36px',
                            background: 'var(--tint-amber-bg)',
                            color: 'var(--status-amber-text)',
                            border: '1.5px solid var(--tint-amber-border)',
                            borderRadius: '8px',
                            fontWeight: 700,
                            fontSize: '0.775rem',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {togglingReg ? '...' : 'Tắt Cổng'}
                        </button>
                      ) : (!isExpired || isPrivileged) ? (
                        <button
                          type="button"
                          onClick={handleToggleRegistration}
                          disabled={togglingReg}
                          style={{
                            height: '36px',
                            background: 'var(--tint-green-bg)',
                            color: 'var(--status-green-text)',
                            border: '1.5px solid var(--tint-green-border)',
                            borderRadius: '8px',
                            fontWeight: 700,
                            fontSize: '0.775rem',
                            cursor: 'pointer',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {togglingReg ? '...' : 'Mở Cổng'}
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('registrations');
                          setTimeout(() => {
                            const el = document.getElementById('event-tabs-container');
                            if (el) {
                              el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }
                          }, 50);
                        }}
                        style={{
                          height: '36px',
                          background: 'var(--tint-blue-bg)',
                          color: 'var(--text-brand)',
                          border: '1.5px solid var(--tint-blue-border)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.775rem',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Xem DS ➔
                      </button>
                    </div>
                  </div>
                </div>

                {/* 2. CỔNG LINK TUYỂN DỤNG BAN CHUYÊN TRÁCH & CTV */}
                <div
                  style={{
                    background: 'var(--bg-surface)',
                    border: `1.5px solid ${event.is_recruitment_open !== false ? 'var(--tint-teal-border)' : 'var(--border-color)'}`,
                    borderRadius: '16px',
                    padding: '1.5rem',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.04)',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    gap: '1.25rem',
                    position: 'relative',
                    overflow: 'hidden',
                  }}
                >
                  <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: '4px', background: event.is_recruitment_open !== false ? 'linear-gradient(90deg, #2563eb, #3b82f6)' : '#94a3b8' }} />

                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.85rem', fontWeight: 800, color: 'var(--text-brand-strong)', letterSpacing: '0.02em', textTransform: 'uppercase' }}>
                        Cổng Tuyển Ban Chuyên Trách & CTV
                      </span>
                      <span
                        style={{
                          padding: '0.2rem 0.65rem',
                          borderRadius: '12px',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          background: event.is_recruitment_open !== false ? 'var(--tint-green-strong)' : 'var(--tint-red-strong)',
                          color: event.is_recruitment_open !== false ? 'var(--status-green-text)' : 'var(--status-red-text)',
                          border: `1px solid ${event.is_recruitment_open !== false ? 'var(--tint-green-border)' : 'var(--tint-red-border)'}`,
                        }}
                      >
                        {event.is_recruitment_open !== false ? '● Đang mở tuyển' : '● Đã đóng cổng'}
                      </span>
                    </div>

                    <div style={{ fontSize: '1.25rem', fontWeight: 800, color: 'var(--text-primary)', marginBottom: '0.25rem' }}>
                      {departments.length > 0 ? `${departments.length} Ban Chuyên Trách` : 'Ban Tổ Chức & CTV'}{' '}
                      <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--text-muted)' }}>
                        ({volunteerRegistrations.length} {departments.length > 0 ? 'đơn ứng tuyển' : 'cộng tác viên'})
                      </span>
                    </div>

                    <p style={{ margin: 0, fontSize: '0.825rem', color: 'var(--text-muted)', lineHeight: 1.5, minHeight: '38px' }}>
                      Dành cho sinh viên nộp đơn ứng tuyển vào các Ban theo chỉ tiêu và giới tính.
                    </p>
                  </div>

                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                    {/* Primary Full-width Copy Button */}
                    <button
                      type="button"
                      onClick={handleCopyRecruitmentLink}
                      style={{
                        width: '100%',
                        height: '42px',
                        background: copiedRecruitment ? '#16a34a' : '#2563eb',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '10px',
                        fontWeight: 700,
                        fontSize: '0.875rem',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '0.4rem',
                        boxShadow: '0 2px 6px rgba(37, 99, 235, 0.25)',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      <span>{copiedRecruitment ? 'Đã sao chép link Tuyển CTV' : 'Sao Chép Link Tuyển CTV'}</span>
                    </button>

                    {/* Secondary Actions Row */}
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.4rem' }}>
                      <a
                        href={`/events/${event.event_id}/recruitment`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          height: '36px',
                          background: 'var(--bg-surface)',
                          color: 'var(--text-brand-strong)',
                          border: '1.5px solid var(--tint-blue-border)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.775rem',
                          textDecoration: 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.2rem',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        <span>Mở Trang</span>
                        <span>↗</span>
                      </a>

                      <button
                        type="button"
                        onClick={handleToggleRecruitment}
                        disabled={togglingRecruitment}
                        style={{
                          height: '36px',
                          background: event.is_recruitment_open !== false ? 'var(--tint-amber-bg)' : 'var(--tint-green-bg)',
                          color: event.is_recruitment_open !== false ? 'var(--status-amber-text)' : 'var(--status-green-text)',
                          border: `1.5px solid ${event.is_recruitment_open !== false ? 'var(--tint-amber-border)' : 'var(--tint-green-border)'}`,
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.775rem',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {togglingRecruitment
                          ? '...'
                          : event.is_recruitment_open !== false
                          ? 'Đóng Cổng'
                          : 'Mở Cổng'}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab('recruitment');
                          setTimeout(() => {
                            const el = document.getElementById('event-tabs-container');
                            if (el) {
                              el.scrollIntoView({ behavior: 'smooth', block: 'start' });
                            }
                          }, 50);
                        }}
                        style={{
                          height: '36px',
                          background: 'var(--tint-blue-bg)',
                          color: 'var(--text-brand-strong)',
                          border: '1.5px solid var(--tint-blue-border)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.775rem',
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Duyệt Ban ➔
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          <div style={{ marginTop: '1.25rem', padding: '1.25rem', background: 'var(--bg-subtle)', border: '1px solid var(--border-color)', borderRadius: '16px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <div>
                <h3 style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 0.25rem 0' }}>
                  Màn hình Chiếu Mã QR Động (Máy chiếu / Hội trường)
                </h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', margin: 0 }}>
                  Chọn vai trò trước khi chiếu để phát mã QR tương ứng lên màn hình lớn:
                </p>
              </div>

              <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                <button
                  onClick={() => {
                    setProjectorSessionId(undefined);
                    setProjectorRole('participant');
                    setShowDynamicQR(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.625rem 1.25rem',
                    background: 'linear-gradient(135deg, #16a34a 0%, #15803d 100%)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '10px',
                    fontWeight: 700,
                    fontSize: '0.875rem',
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(22, 163, 74, 0.25)',
                  }}
                >
                  <QrCodeIcon size={16} />
                  Chiếu QR: Người tham gia
                </button>

                <button
                  onClick={() => {
                    setProjectorSessionId(undefined);
                    setProjectorRole('volunteer');
                    setShowDynamicQR(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.625rem 1.25rem',
                    background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '10px',
                    fontWeight: 700,
                    fontSize: '0.875rem',
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(217, 119, 6, 0.25)',
                  }}
                >
                  <QrCodeIcon size={16} />
                  Chiếu QR: Cộng tác viên (CTV)
                </button>

                <button
                  onClick={() => {
                    setProjectorSessionId(undefined);
                    setProjectorRole('organizer');
                    setShowDynamicQR(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.625rem 1.25rem',
                    background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)',
                    color: 'white',
                    border: 'none',
                    borderRadius: '10px',
                    fontWeight: 700,
                    fontSize: '0.875rem',
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(220, 38, 38, 0.25)',
                  }}
                >
                  <QrCodeIcon size={16} />
                  Chiếu QR: Ban tổ chức (BTC)
                </button>
              </div>
            </div>
          </div>
        </div>

        {event.status === 'active' && (
          <DynamicEventQRModal
            eventId={event.event_id}
            eventName={event.event_name}
            targetRole={projectorRole}
            initialSessionId={projectorSessionId}
            isOpen={showDynamicQR}
            onClose={() => setShowDynamicQR(false)}
          />
        )}

        {event && (
          <EventFinalReportPanel
            event={event}
            canReview={Boolean(
              currentUser?.isSuperAdmin ||
                currentUser?.tier === 'super_admin' ||
                currentUser?.tier === 'youth_union'
            )}
            onUpdated={(updatedFields) => {
              setEvent((prev) => (prev ? { ...prev, ...updatedFields } : prev));
            }}
          />
        )}

        {/* Stat Cards (Always visible for grading and fraud verification) */}
        <div className={styles.statsGrid}>
          <StatCard
            title="Người tham gia"
            value={stats.participant}
            color="success"
            icon={<CheckCircleIcon size={20} />}
            subtitle={`Đã điểm danh: ${stats.checkedParticipant}/${stats.participant}`}
          />
          <StatCard
            title="Cộng tác viên"
            value={stats.volunteer}
            color="warning"
            icon={<UsersIcon size={20} />}
            subtitle={`Đã điểm danh: ${stats.checkedVolunteer}/${stats.volunteer}`}
          />
          <StatCard
            title="Ban tổ chức"
            value={stats.organizer}
            color="primary"
            icon={<ShieldCheckIcon size={20} />}
            subtitle={`Đã điểm danh: ${stats.checkedOrganizer}/${stats.organizer}`}
          />
        </div>

        {/* Capacity / Max Participants Banner */}
        {event && (
          <div style={{
            marginTop: '1.25rem',
            padding: '1rem 1.25rem',
            background: 'var(--bg-surface)',
            borderRadius: '16px',
            border: '1.5px solid var(--border-color)',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '1rem',
            boxShadow: '0 1px 3px rgba(0,0,0,0.05)',
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
              <div style={{
                width: '42px',
                height: '42px',
                borderRadius: '12px',
                background: (event.max_participants || 0) > 0 && stats.participant >= (event.max_participants || 0) ? 'var(--tint-red-strong)' : 'var(--tint-blue-bg)',
                color: (event.max_participants || 0) > 0 && stats.participant >= (event.max_participants || 0) ? 'var(--status-red-text)' : 'var(--text-brand)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}>
                <UsersIcon size={22} />
              </div>
              <div>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  Giới Hạn Số Lượng Đăng Ký
                </div>
                <div style={{ fontSize: '1.35rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <span>
                    {(event.max_participants || 0) > 0
                      ? `${event.max_participants} người`
                      : 'Không giới hạn (Tự do)'}
                  </span>
                  {(event.max_participants || 0) > 0 && (
                    <span style={{
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      padding: '0.2rem 0.6rem',
                      borderRadius: '8px',
                      background: stats.participant >= (event.max_participants || 0) ? 'var(--tint-red-strong)' : 'var(--tint-green-bg)',
                      color: stats.participant >= (event.max_participants || 0) ? 'var(--status-red-text)' : 'var(--status-green-text)',
                    }}>
                      {stats.participant >= (event.max_participants || 0)
                        ? `Đã đầy (${stats.participant}/${event.max_participants})`
                        : `Còn ${Math.max(0, (event.max_participants || 0) - stats.participant)} chỗ trống`}
                    </span>
                  )}
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginTop: '0.15rem' }}>
                  Hệ thống tự động chặn đăng ký khi đạt tối đa <strong>{(event.max_participants || 0) > 0 ? `${event.max_participants} người` : 'vô hạn'}</strong>. Đã đăng ký: <strong>{stats.participant}</strong> | Đã điểm danh: <strong>{stats.checkedParticipant}</strong>
                </div>
              </div>
            </div>

            {isSuperAdmin ? (
              <button
                type="button"
                onClick={() => {
                  setNewCapacity(event.max_participants || 0);
                  setShowCapacityModal(true);
                }}
                style={{
                  padding: '0.55rem 1.15rem',
                  borderRadius: '10px',
                  border: '1.5px solid #2563eb',
                  background: 'var(--tint-blue-bg)',
                  color: 'var(--text-brand)',
                  fontWeight: 700,
                  fontSize: '0.85rem',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  boxShadow: '0 1px 3px rgba(37, 99, 235, 0.1)',
                  transition: 'all 0.15s ease',
                }}
              >
                <span>Thay đổi sức chứa</span>
              </button>
            ) : (
              <div style={{
                fontSize: '0.8rem',
                color: 'var(--text-muted)',
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.35rem',
                padding: '0.5rem 0.85rem',
                background: 'var(--bg-subtle)',
                borderRadius: '8px',
                border: '1px dashed var(--border-strong)',
              }}>
                Chỉ Super Admin có quyền sửa sức chứa
              </div>
            )}
          </div>
        )}

        {/* Quản lý CTV Quét Mã (Checker) */}
        {(isPrivileged || isEventCreator) && (
        <section className={styles.section}>
          <details>
            <summary style={{ cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center', gap: '0.5rem', userSelect: 'none' }}>
              <h2 className={styles.sectionTitle} style={{ margin: 0 }}>
                <UsersIcon size={20} color="var(--text-brand)" />
                Quản lý CTV Quét Mã (Checker)
                <span style={{ background: 'var(--tint-blue-strong)', color: 'var(--text-brand-strong)', padding: '2px 10px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: 700, marginLeft: '0.5rem' }}>
                  {roles.filter(r => r.role_type === 'checker').length}
                </span>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-subtle)', marginLeft: '0.4rem' }}>▼</span>
              </h2>
            </summary>
            <div style={{ marginTop: '0.75rem' }}>
              <form onSubmit={addChecker} className={styles.addForm}>
                <input 
                  type="text" 
                  placeholder="Nhập MSSV hoặc email (nhiều cái cách nhau bằng dấu cách)..." 
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  className={styles.input}
                  required
                />
                <button type="submit" className={styles.button}>Thêm CTV Quét Mã</button>
              </form>

              <ul className={styles.roleList}>
                {roles.filter(r => r.role_type === 'checker').length === 0 ? (
                  <li className={styles.emptyList}>Chưa có checker nào được gán cho sự kiện này.</li>
                ) : (
                  roles.filter(r => r.role_type === 'checker').map(role => (
                    <li key={role.id} className={styles.roleItem}>
                      <span className={styles.roleEmail}>{role.email}</span>
                      <button onClick={() => removeRole(role.id)} className={styles.deleteButton} title="Xóa quyền">
                        Xóa quyền
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </details>
        </section>
        )}

        {/* Quản lý Ban Tổ Chức (BTC) */}
        {(isPrivileged || isEventCreator) && (
        <section className={styles.section}>
          <details>
            <summary style={{ cursor: 'pointer', listStyle: 'none', display: 'flex', alignItems: 'center', gap: '0.5rem', userSelect: 'none' }}>
              <h2 className={styles.sectionTitle} style={{ margin: 0 }}>
                <ShieldCheckIcon size={20} color="var(--status-purple-text)" />
                Quản lý Ban Tổ Chức Sự Kiện (BTC)
                <span style={{ background: 'var(--tint-purple-strong)', color: 'var(--status-purple-text)', padding: '2px 10px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: 700, marginLeft: '0.5rem' }}>
                  {roles.filter(r => r.role_type === 'event_admin').length}
                </span>
                <span style={{ fontSize: '0.7rem', color: 'var(--text-subtle)', marginLeft: '0.4rem' }}>▼</span>
              </h2>
            </summary>
            <div style={{ marginTop: '0.75rem' }}>
              <form onSubmit={addBtc} className={styles.addForm}>
                <input 
                  type="text" 
                  placeholder="Nhập MSSV hoặc email (nhiều cái cách nhau bằng dấu cách)..." 
                  value={newBtcEmail}
                  onChange={(e) => setNewBtcEmail(e.target.value)}
                  className={styles.input}
                  required
                />
                <button type="submit" className={styles.button} style={{ background: '#7c3aed' }}>Thêm BTC</button>
              </form>

              <ul className={styles.roleList}>
                {roles.filter(r => r.role_type === 'event_admin').length === 0 ? (
                  <li className={styles.emptyList}>Chưa có BTC nào được gán cho sự kiện này.</li>
                ) : (
                  roles.filter(r => r.role_type === 'event_admin').map(role => (
                    <li key={role.id} className={styles.roleItem}>
                      <span className={styles.roleEmail}>{role.email}</span>
                      <button onClick={() => removeRole(role.id)} className={styles.deleteButton} title="Xóa quyền">
                        Xóa quyền
                      </button>
                    </li>
                  ))
                )}
              </ul>
            </div>
          </details>
        </section>
        )}

        {/* Bổ sung điểm danh thủ công (Đoàn Học Viện & Super Admin) */}
        {isPrivileged && (
          <section className={styles.section}>
            <div className={styles.sectionHeader}>
              <h2 className={styles.sectionTitle}>Bổ sung điểm danh thủ công (Đoàn Học Viện / Super Admin)</h2>
            </div>
            <form onSubmit={handleManualCheckin} className={styles.addForm} style={{ marginBottom: '1rem' }}>
              <input 
                type="text" 
                placeholder="Nhập MSSV cần điểm danh..." 
                value={manualMSSV}
                onChange={(e) => setManualMSSV(e.target.value)}
                className={styles.input}
                required
              />
              <button type="submit" className={styles.button}>Điểm danh</button>
            </form>
            {manualCheckinStatus && (
              <div style={{ color: manualCheckinStatus.startsWith('Lỗi') ? 'var(--status-red-text)' : 'var(--status-green-text)', fontSize: '0.9rem', fontWeight: 600 }}>
                {manualCheckinStatus}
              </div>
            )}
          </section>
        )}

        <section className={styles.section}>
          <div className={styles.sectionHeader}>
            <div className={styles.tabContainer} id="event-tabs-container">
              <button
                type="button"
                onClick={() => setActiveTab('checkins')}
                className={`${styles.tabButton} ${activeTab === 'checkins' ? styles.tabButtonActive : styles.tabButtonInactive}`}
              >
                ✓ Đã Điểm Danh ({checkins.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('sessions')}
                className={`${styles.tabButton} ${activeTab === 'sessions' ? styles.tabButtonActive : styles.tabButtonInactive}`}
              >
                📑 Ca / Buổi Điểm Danh ({sessions.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('registrations')}
                className={`${styles.tabButton} ${activeTab === 'registrations' ? styles.tabButtonActive : styles.tabButtonInactive}`}
              >
                Danh Sách Đăng Ký ({participantRegistrations.length})
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('recruitment')}
                className={`${styles.tabButton} ${activeTab === 'recruitment' ? styles.tabButtonActive : styles.tabButtonInactive}`}
              >
                Tuyển Dụng & CTV ({departments.length} Ban • {volunteerRegistrations.length} đơn)
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('noshow')}
                className={`${styles.tabButton} ${activeTab === 'noshow' ? styles.tabButtonActive : styles.tabButtonInactive}`}
              >
                Chưa Điểm Danh ({unattendedRegistrations.length})
              </button>

              {(isApproverRole || ratings.length > 0) && (
                <button
                  type="button"
                  onClick={() => setActiveTab('ratings')}
                  className={`${styles.tabButton} ${activeTab === 'ratings' ? styles.tabButtonActive : styles.tabButtonInactive}`}
                >
                  {isApproverRole
                    ? `Đánh Giá Sự Kiện (${ratings.length})`
                    : `Nhận Xét Từ Phòng Ban (${ratings.length})`}
                </button>
              )}
            </div>

            {activeTab === 'checkins' && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
                {canBulkImport && (
                  <button
                    type="button"
                    onClick={() => {
                      const now = new Date();
                      const nowDateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                      const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
                      const activeSession = sessions.find((s: any) => {
                        const sDate = s.session_date || '';
                        const sStart = s.start_time || '00:00';
                        const sEnd = s.end_time || '23:59';
                        const endHour = parseInt(sEnd.split(':')[0], 10) + 1;
                        const bufferedEnd = `${String(Math.min(endHour, 23)).padStart(2, '0')}:${sEnd.split(':')[1] || '00'}`;
                        return sDate === nowDateStr && nowHHMM >= sStart && nowHHMM <= bufferedEnd;
                      }) || sessions.find((s: any) => s.session_date === nowDateStr) || sessions[0];

                      setImportRole(activeSession?.session_type === 'internal' ? 'volunteer' : 'participant');
                      setImportMode('checkin');
                      setShowImportModal(true);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      background: '#2563eb',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '0.5rem 0.9rem',
                      fontSize: '0.825rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      transition: 'all 0.15s ease',
                      boxShadow: '0 2px 4px rgba(37, 99, 235, 0.2)',
                    }}
                  >
                    <UploadCloudIcon size={16} />
                    <span>Nạp danh sách MSSV</span>
                  </button>
                )}
                <div className={styles.excelExportWrapper}>
                  <ExcelExportButton
                    fetchUrl={`/api/events/${resolvedParams.id}/checkins`}
                    filename={`DiemDanh_${event.event_name.replace(/\s+/g, '_')}`}
                    label="Xuất File Excel"
                    reportTitle="DANH SÁCH ĐOÀN VIÊN ĐIỂM DANH SỰ KIỆN"
                    reportSubtitle={event.event_name}
                    sheetName="DiemDanh_SuKien"
                  />
                </div>
                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      setSupplementResult(null);
                      setSupplementMssvs('');
                      setSupplementReason('');
                      setShowSupplementModal(true);
                    }}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      background: 'linear-gradient(135deg, #7c3aed, #6d28d9)',
                      color: '#fff',
                      border: 'none',
                      borderRadius: '8px',
                      padding: '0.5rem 0.9rem',
                      fontSize: '0.825rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      boxShadow: '0 2px 8px rgba(124,58,237,0.25)',
                    }}
                  >
                    <PlusIcon size={16} />
                    <span>Bổ Sung Điểm Danh (SA)</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Supplement Attendance Modal (Super Admin Only) */}
          {showSupplementModal && isSuperAdmin && (
            <div style={{
              background: 'var(--tint-purple-bg)',
              border: '2px solid var(--tint-purple-border)',
              borderRadius: '12px',
              padding: '1.25rem',
              marginBottom: '1rem',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--status-purple-text)', fontWeight: 800 }}>
                  Bổ Sung Điểm Danh CTV / BTC (Super Admin)
                </h3>
                <button
                  onClick={() => setShowSupplementModal(false)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: '1.25rem', color: 'var(--text-muted)' }}
                >
                  ✕
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--status-purple-text)', marginBottom: '0.3rem' }}>
                    Vai trò
                  </label>
                  <select
                    value={supplementRole}
                    onChange={(e) => setSupplementRole(e.target.value as any)}
                    style={{
                      width: '100%',
                      maxWidth: '100%',
                      minWidth: 0,
                      padding: '0.5rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--tint-purple-border)',
                      fontSize: '0.85rem',
                    }}
                  >
                    <option value="volunteer">Cộng tác viên (CTV)</option>
                    <option value="organizer">Ban tổ chức (BTC)</option>
                  </select>
                </div>

                <div style={{ minWidth: 0 }}>
                  <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--status-purple-text)', marginBottom: '0.3rem' }}>
                    Ca / Buổi điểm danh
                  </label>
                  <select
                    value={supplementSessionId}
                    onChange={(e) => setSupplementSessionId(e.target.value)}
                    style={{
                      width: '100%',
                      maxWidth: '100%',
                      minWidth: 0,
                      padding: '0.5rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--tint-purple-border)',
                      fontSize: '0.85rem',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    <option value="main">Buổi chính</option>
                    {sessions.map((s: any) => (
                      <option key={s.id} value={s.id}>{s.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div style={{ marginBottom: '0.75rem' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--status-purple-text)', marginBottom: '0.3rem' }}>
                  Danh sách MSSV (mỗi dòng 1 MSSV, hoặc cách nhau bằng dấu phẩy)
                </label>
                <textarea
                  value={supplementMssvs}
                  onChange={(e) => setSupplementMssvs(e.target.value)}
                  placeholder="N21DCCN001&#10;N21DCCN002&#10;N21DCCN003"
                  rows={5}
                  style={{
                    width: '100%',
                    padding: '0.6rem',
                    borderRadius: '8px',
                    border: '1.5px solid var(--tint-purple-border)',
                    fontSize: '0.85rem',
                    fontFamily: 'monospace',
                    resize: 'vertical',
                  }}
                />
              </div>

              <div style={{ marginBottom: '0.75rem' }}>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--status-purple-text)', marginBottom: '0.3rem' }}>
                  Lý do bổ sung (tùy chọn)
                </label>
                <input
                  type="text"
                  value={supplementReason}
                  onChange={(e) => setSupplementReason(e.target.value)}
                  placeholder="VD: Bổ sung cho các bạn CTV trực ca sáng..."
                  style={{
                    width: '100%',
                    padding: '0.5rem',
                    borderRadius: '8px',
                    border: '1.5px solid var(--tint-purple-border)',
                    fontSize: '0.85rem',
                  }}
                />
              </div>

              {supplementResult && (
                <div style={{
                  background: supplementResult.success ? 'var(--tint-green-strong)' : 'var(--tint-red-strong)',
                  color: supplementResult.success ? 'var(--status-green-text)' : 'var(--status-red-text)',
                  padding: '0.75rem',
                  borderRadius: '8px',
                  marginBottom: '0.75rem',
                  fontSize: '0.85rem',
                  fontWeight: 600,
                }}>
                  {supplementResult.message || supplementResult.error}
                  {supplementResult.data?.skipped_list?.length > 0 && (
                    <div style={{ marginTop: '0.3rem', fontSize: '0.8rem', fontWeight: 400 }}>
                      Đã bỏ qua (đã ĐD trước đó): {supplementResult.data.skipped_list.join(', ')}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                disabled={supplementing || !supplementMssvs.trim()}
                onClick={async () => {
                  setSupplementing(true);
                  setSupplementResult(null);
                  try {
                    const mssvList = supplementMssvs
                      .split(/[\n,;\s\t]+/)
                      .map((m) => m.trim().toUpperCase())
                      .filter((m) => m.length >= 4);
                    
                    const res = await fetch(`/api/events/${resolvedParams.id}/supplement-attendance`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify({
                        mssv_list: mssvList,
                        session_id: supplementSessionId,
                        role_type: supplementRole,
                        reason: supplementReason,
                      }),
                    });
                    const data = await res.json();
                    setSupplementResult(data);
                    if (data.success) {
                      fetchData();
                    }
                  } catch (err: any) {
                    setSupplementResult({ success: false, error: err?.message || 'Lỗi hệ thống' });
                  } finally {
                    setSupplementing(false);
                  }
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.5rem',
                  background: supplementing ? '#a78bfa' : 'linear-gradient(135deg, #7c3aed, #6d28d9)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '8px',
                  padding: '0.6rem 1.2rem',
                  fontSize: '0.9rem',
                  fontWeight: 700,
                  cursor: supplementing ? 'not-allowed' : 'pointer',
                  boxShadow: '0 2px 8px rgba(124,58,237,0.25)',
                }}
              >
                {supplementing ? 'Đang xử lý...' : 'Bổ Sung Điểm Danh'}
              </button>

              <p style={{ margin: '0.5rem 0 0', fontSize: '0.75rem', color: 'var(--status-purple-text)', fontStyle: 'italic' }}>
                Chức năng này bypass kiểm tra: trạng thái sự kiện, SĐT, đăng ký. Chỉ dành cho Super Admin. Mọi thao tác đều được ghi log.
              </p>
            </div>
          )}

          {activeTab === 'checkins' ? (
            <DataTable 
              columns={[
                {
                  key: 'stt',
                  label: 'STT',
                  render: (_val: any, _row: any, index?: number) => (
                    <span style={{ color: 'var(--text-muted)', fontWeight: 600, fontSize: '0.85rem' }}>
                      {(index ?? 0) + 1}
                    </span>
                  ),
                },
                {
                  key: 'mssv',
                  label: 'MSSV',
                  render: (val: string) => (
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontWeight: 700,
                        color: 'var(--text-brand-strong)',
                        background: 'var(--tint-blue-bg)',
                        border: '1px solid var(--tint-blue-border)',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        fontSize: '0.85rem',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {val}
                    </span>
                  ),
                },
                {
                  key: 'full_name',
                  label: 'Họ và tên',
                  render: (val: string) => (
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                      {val || '—'}
                    </span>
                  ),
                },
                {
                  key: 'class_id',
                  label: 'Lớp',
                  render: (val: string) => (
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                      {val || '—'}
                    </span>
                  ),
                },
                {
                  key: 'participate_role',
                  label: 'Vai trò',
                  render: (val: string) => {
                    const isVol = val === 'Cộng tác viên' || val === 'volunteer';
                    const isOrg = val === 'Ban tổ chức' || val === 'organizer';
                    const bg = isOrg ? 'var(--tint-amber-bg)' : isVol ? 'var(--tint-purple-bg)' : 'var(--tint-green-bg)';
                    const color = isOrg ? '#b45309' : isVol ? '#6d28d9' : '#047857';
                    const border = isOrg ? 'var(--tint-amber-border)' : isVol ? 'var(--tint-purple-border)' : 'var(--tint-green-border)';
                    const label = isOrg ? 'Ban tổ chức' : isVol ? 'Cộng tác viên' : 'Người tham gia';
                    return (
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '3px 10px',
                          borderRadius: '20px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          background: bg,
                          color,
                          border: `1px solid ${border}`,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {label}
                      </span>
                    );
                  },
                },
                {
                  key: 'checked_by',
                  label: 'Hình thức / Người quét',
                  render: (val: string) => {
                    const raw = String(val || '').trim();
                    const isManual = raw.includes('thủ công') || raw.includes('manual');
                    const isOnlineReg = raw.includes('Đăng Ký Trực Tuyến') || raw.includes('Cổng Đăng Ký');
                    const isSelf = raw.includes('Tự quét') || raw.includes('QR Động') || raw.includes('self');
                    const isEmail = raw.includes('@');

                    if (isManual) {
                      const manualBy = raw.includes('(') ? raw.replace('Điểm danh thủ công', '').replace(/[()]/g, '').trim() : '';
                      return (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            background: 'var(--tint-purple-bg)',
                            border: '1px solid var(--tint-purple-border)',
                            color: '#7e22ce',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                          }}
                          title={raw}
                        >
                          <ShieldCheckIcon size={14} color="#7e22ce" />
                          <span>{manualBy ? `Thủ công: ${manualBy.split('@')[0]}` : 'Điểm danh thủ công'}</span>
                        </span>
                      );
                    }

                    if (isOnlineReg) {
                      return (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            background: 'var(--tint-blue-bg)',
                            border: '1px solid var(--tint-blue-border)',
                            color: 'var(--text-brand)',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                          }}
                          title={raw}
                        >
                          <UsersIcon size={14} color="var(--text-brand)" />
                          <span>Đăng ký trực tuyến</span>
                        </span>
                      );
                    }

                    if (isEmail) {
                      return (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            background: 'var(--tint-green-bg)',
                            border: '1px solid var(--tint-green-border)',
                            color: 'var(--status-green-text)',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                          }}
                          title={raw}
                        >
                          <UserIcon size={14} color="var(--status-green-text)" />
                          <span>{raw}</span>
                        </span>
                      );
                    }

                    if (isSelf) {
                      return (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '5px',
                            background: 'var(--tint-blue-bg)',
                            border: '1px solid var(--tint-blue-border)',
                            color: 'var(--text-brand)',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          <QrCodeIcon size={14} color="var(--text-brand)" />
                          <span>Sinh viên tự quét QR</span>
                        </span>
                      );
                    }

                    return (
                      <span
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '5px',
                          background: 'var(--bg-subtle)',
                          border: '1px solid var(--border-color)',
                          color: 'var(--text-secondary)',
                          padding: '3px 9px',
                          borderRadius: '6px',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {raw || '—'}
                      </span>
                    );
                  },
                },
                {
                  key: 'session_names',
                  label: 'Buổi tham gia',
                  render: (_val: string, row: any) => {
                    const ratio = row.session_ratio || '1/1 buổi';
                    const names = row.session_names || 'Buổi chính';
                    return (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.15rem' }}>
                        <span style={{
                          display: 'inline-block',
                          padding: '2px 8px',
                          borderRadius: '12px',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          background: 'var(--tint-blue-bg)',
                          color: 'var(--text-brand)',
                          border: '1px solid var(--tint-blue-border)',
                          width: 'fit-content',
                        }}>
                          {ratio}
                        </span>
                        <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                          {names}
                        </span>
                      </div>
                    );
                  },
                },
                {
                  key: 'checkin_time',
                  label: 'Thời gian quét',
                  render: (val: string) => {
                    if (!val) return '—';
                    try {
                      const d = new Date(val);
                      return (
                        <span
                          style={{
                            color: 'var(--text-body)',
                            fontWeight: 600,
                            fontSize: '0.85rem',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}{' '}
                          <span style={{ color: 'var(--text-subtle)', fontWeight: 400 }}>•</span>{' '}
                          {d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                        </span>
                      );
                    } catch {
                      return val;
                    }
                  },
                },
              ]}
              data={checkins}
              searchable
              searchPlaceholder="Tìm kiếm theo MSSV, Họ tên, Lớp..."
              emptyMessage="Chưa có lượt điểm danh nào cho sự kiện này."
            />
          ) : activeTab === 'sessions' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              <div style={{
                background: 'var(--bg-surface)',
                border: '1.5px solid var(--border-color)',
                borderRadius: '14px',
                padding: '1.25rem 1.5rem',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '1rem',
              }}>
                <div>
                  <h3 style={{ margin: '0 0 0.35rem', fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                    Quản Lý Các Ca / Buổi Điểm Danh ({sessions.length} ca)
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    Mỗi ca có khung giờ điểm danh độc lập. Sinh viên đăng ký 1 lần, đến ca nào điểm danh ca đó và không thể điểm danh 2 lần trong cùng 1 ca.
                  </p>
                </div>
                {userTier === 'super_admin' && (
                <button
                  type="button"
                  onClick={() => {
                    setNewSessionName(`Buổi ${sessions.length + 1}`);
                    setNewSessionDate(event?.event_date || getVietnamDateString(0));
                    setShowAddSessionModal(true);
                  }}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    padding: '0.6rem 1.2rem',
                    background: '#2563eb',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '10px',
                    fontWeight: 700,
                    fontSize: '0.875rem',
                    cursor: 'pointer',
                    boxShadow: '0 2px 6px rgba(37, 99, 235, 0.25)',
                  }}
                >
                  <span>+ Thêm Ca / Buổi Mới</span>
                </button>
                )}
              </div>

              {/* Sessions Grid */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(300px, 100%), 1fr))', gap: '1rem' }}>
                {sessions.map((s, idx) => (
                  <div
                    key={s.id || idx}
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1.5px solid var(--border-color)',
                      borderRadius: '14px',
                      padding: '1.25rem',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '1rem',
                      boxShadow: '0 2px 6px rgba(15, 23, 42, 0.04)',
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.65rem', flexWrap: 'wrap', gap: '0.4rem' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}>
                          <span style={{
                            fontSize: '0.75rem',
                            fontWeight: 800,
                            background: 'var(--tint-blue-bg)',
                            color: 'var(--text-brand)',
                            padding: '0.2rem 0.6rem',
                            borderRadius: '6px',
                          }}>
                            Ca #{idx + 1}
                          </span>
                          {s.is_main ? (
                            <span style={{
                              fontSize: '0.75rem',
                              fontWeight: 800,
                              background: 'var(--tint-amber-strong)',
                              color: 'var(--status-amber-text)',
                              padding: '0.2rem 0.6rem',
                              borderRadius: '6px',
                              border: '1px solid var(--tint-amber-border)',
                            }}>
                              ⭐ Ca Chính (Khán Giả)
                            </span>
                          ) : s.session_type === 'internal' ? (
                            <span style={{
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              background: 'var(--bg-muted)',
                              color: 'var(--text-muted)',
                              padding: '0.2rem 0.6rem',
                              borderRadius: '6px',
                            }}>
                              🔒 Nội Bộ BTC/CTV
                            </span>
                          ) : (
                            <span style={{
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              background: 'var(--tint-green-bg)',
                              color: 'var(--status-green-text)',
                              padding: '0.2rem 0.6rem',
                              borderRadius: '6px',
                            }}>
                              👥 Mở Cho Khán Giả
                            </span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleDeleteSession(s.id, s.name)}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                            background: 'var(--tint-red-bg)',
                            border: '1px solid var(--tint-red-border)',
                            color: 'var(--status-red-text)',
                            padding: '0.3rem 0.65rem',
                            borderRadius: '8px',
                            fontSize: '0.785rem',
                            fontWeight: 700,
                            cursor: 'pointer',
                            transition: 'all 0.2s ease',
                          }}
                        >
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><TrashIcon size={14} /> Xóa Ca Này</span>
                        </button>
                      </div>

                      <h4 style={{ margin: '0 0 0.5rem', fontSize: '1.05rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        {s.name}
                      </h4>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', fontSize: '0.825rem', color: 'var(--text-secondary)' }}>
                        <div><CalendarIcon size={14} style={{ display: 'inline', verticalAlign: 'middle' }} /> <strong>Ngày:</strong> {s.session_date ? new Date(s.session_date).toLocaleDateString('vi-VN') : 'Mặc định'}</div>
                        <div><ClockIcon size={14} style={{ display: 'inline', verticalAlign: 'middle' }} /> <strong>Giờ:</strong> {s.start_time || '07:30'} - {s.end_time || '11:30'}</div>
                        {s.room_name && s.room_name !== 'Không mượn' && (
                          <div><MapPinIcon size={14} style={{ display: 'inline', verticalAlign: 'middle' }} /> <strong>Địa điểm:</strong> <span style={{ color: 'var(--text-primary)', fontWeight: 700 }}>{s.room_name}</span></div>
                        )}
                        <div><UsersIcon size={14} style={{ display: 'inline', verticalAlign: 'middle' }} /> <strong>Đã điểm danh ca này:</strong> <span style={{ color: 'var(--status-green-text)', fontWeight: 800, fontSize: '0.95rem' }}>{s.checkedInCount || 0}</span> sinh viên</div>
                      </div>
                    </div>

                    <div>
                      {/* Action buttons to customize session */}
                      <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
                        {!s.is_main && (
                          <button
                            type="button"
                            onClick={() => handleSetMainSession(s.id)}
                            style={{
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              padding: '0.35rem 0.65rem',
                              borderRadius: '6px',
                              background: 'var(--tint-amber-bg)',
                              color: 'var(--status-amber-text)',
                              border: '1px solid var(--tint-amber-border)',
                              cursor: 'pointer',
                            }}
                          >
                            ⭐ Đặt Làm Ca Chính
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleSessionType(s.id)}
                          style={{
                            fontSize: '0.75rem',
                            fontWeight: 700,
                            padding: '0.35rem 0.65rem',
                            borderRadius: '6px',
                            background: s.session_type === 'internal' ? 'var(--tint-green-bg)' : 'var(--bg-subtle)',
                            color: s.session_type === 'internal' ? 'var(--status-green-text)' : 'var(--text-secondary)',
                            border: '1px solid var(--border-strong)',
                            cursor: 'pointer',
                          }}
                        >
                          {s.session_type === 'internal' ? '🔓 Đổi Sang Mở Cho SV' : '🔒 Đổi Thành Nội Bộ BTC'}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setProjectorSessionId(s.id);
                          setProjectorRole(s.session_type === 'internal' ? 'volunteer' : 'participant');
                          setShowDynamicQR(true);
                        }}
                        style={{
                          width: '100%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '0.4rem',
                          padding: '0.6rem 1rem',
                          background: 'var(--tint-green-bg)',
                          color: 'var(--status-green-text)',
                          border: '1.5px solid var(--tint-green-border)',
                          borderRadius: '8px',
                          fontWeight: 700,
                          fontSize: '0.825rem',
                          cursor: 'pointer',
                        }}
                      >
                        <QrCodeIcon size={16} color="var(--status-green-text)" />
                        <span>Chiếu Mã QR Cho Ca Này</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : activeTab === 'registrations' ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.65rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  Danh Sách Đăng Ký Khán Giả ({participantRegistrations.length})
                </h3>
                {invalidRegistrationCount > 0 && (
                  <span style={{
                    fontSize: '0.75rem',
                    fontWeight: 600,
                    color: 'var(--status-red-text)',
                    background: 'var(--tint-red-bg)',
                    padding: '0.2rem 0.6rem',
                    borderRadius: '6px',
                    border: '1px solid var(--tint-red-border)',
                  }}>
                    ⚠ {invalidRegistrationCount} dòng MSSV sai format đã bị ẩn
                  </span>
                )}
                {canBulkImport && (
                  <button
                    type="button"
                    onClick={() => {
                      setImportRole('participant');
                      setImportMode('register');
                      setImportDeptId('');
                      setShowImportModal(true);
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      background: '#2563eb',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      boxShadow: '0 2px 4px rgba(37, 99, 235, 0.2)',
                    }}
                  >
                    <UploadCloudIcon size={15} />
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><DownloadIcon size={14} /> Nạp DS Đăng Ký (Khán Giả)</span>
                  </button>
                )}

                {participantRegistrations.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        const cleanRegs = participantRegistrations.filter((r: any) => isValidMSSV(r.mssv || ''));
                        const data = cleanRegs.map((r: any, i: number) => ({
                          stt: i + 1,
                          mssv: r.mssv || '',
                          full_name: r.full_name || '',
                          class_id: r.class_id || '',
                          role_type:
                            r.role_type === 'volunteer'
                              ? 'Cộng tác viên (CTV)'
                              : r.role_type === 'organizer'
                              ? 'Ban tổ chức (BTC)'
                              : 'Người tham gia',
                          status: r.attended ? 'Đã điểm danh' : 'Chưa điểm danh',
                          created_at: r.created_at ? new Date(r.created_at).toLocaleString('vi-VN') : '',
                        }));
                        downloadStyledSheet({
                          filename: `Danh_Sach_Dang_Ky_${event?.event_name?.replace(/[^a-zA-Z0-9]/g, '_') || 'Su_Kien'}.xlsx`,
                          sheetName: 'Danh_Sach_Dang_Ky',
                          reportTitle: 'DANH SÁCH SINH VIÊN ĐĂNG KÝ THAM GIA SỰ KIỆN',
                          reportSubtitle: `${event?.event_name || 'Sự kiện'}  •  Tổng số: ${data.length} sinh viên`,
                          columns: [
                            { key: 'stt', label: 'STT', align: 'center', width: 7, numFmt: 'rawInt' },
                            { key: 'mssv', label: 'MSSV', align: 'center', width: 15, tone: 'code' },
                            { key: 'full_name', label: 'Họ Và Tên', align: 'left', width: 28, tone: 'bold' },
                            { key: 'class_id', label: 'Lớp Niên Chế', align: 'center', width: 16 },
                            { key: 'role_type', label: 'Vai Trò', align: 'center', width: 22 },
                            { key: 'status', label: 'Trạng Thái', align: 'center', width: 18 },
                            { key: 'created_at', label: 'Ngày Đăng Ký', align: 'center', width: 21 },
                          ],
                          rows: data,
                        });
                      } catch { alert('Lỗi xuất file Excel'); }
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      background: '#16a34a',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      boxShadow: '0 2px 4px rgba(22, 163, 74, 0.2)',
                    }}
                  >
                    <DownloadIcon size={15} />
                    <span>Xuất File Excel</span>
                  </button>
                )}
              </div>

              {selectedRegMssvs.length > 0 && (
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  padding: '0.65rem 1rem',
                  background: 'var(--tint-red-bg)',
                  border: '1.5px solid var(--tint-red-border)',
                  borderRadius: '10px',
                  marginBottom: '0.85rem',
                  flexWrap: 'wrap',
                  gap: '0.5rem',
                }}>
                  <div style={{ fontSize: '0.85rem', color: 'var(--status-red-text)', fontWeight: 600 }}>
                    Đã chọn: <strong style={{ color: 'var(--status-red-text)' }}>{selectedRegMssvs.length}</strong> sinh viên đăng ký
                  </div>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      disabled={deletingRegs}
                      onClick={handleDeleteSelectedRegs}
                      style={{
                        padding: '0.4rem 0.9rem',
                        borderRadius: '8px',
                        background: '#dc2626',
                        color: '#ffffff',
                        border: 'none',
                        fontWeight: 700,
                        fontSize: '0.8rem',
                        cursor: deletingRegs ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        boxShadow: '0 2px 4px rgba(220, 38, 38, 0.2)',
                      }}
                    >
                      <TrashIcon size={14} />
                      <span>{deletingRegs ? 'Đang xóa...' : `Xóa ${selectedRegMssvs.length} sinh viên đã chọn`}</span>
                    </button>
                    <button
                      type="button"
                      disabled={deletingRegs}
                      onClick={() => setSelectedRegMssvs([])}
                      style={{
                        padding: '0.4rem 0.75rem',
                        borderRadius: '8px',
                        background: 'var(--bg-surface)',
                        color: 'var(--text-secondary)',
                        border: '1px solid var(--border-strong)',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Bỏ chọn
                    </button>
                  </div>
                </div>
              )}

              <DataTable 
                columns={[
                  ...((isPrivileged || isEventCreator) ? [{
                    key: 'select',
                    label: (
                      <input
                        type="checkbox"
                        checked={
                          participantRegistrations.length > 0 &&
                          selectedRegMssvs.length === participantRegistrations.length
                        }
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedRegMssvs(participantRegistrations.map((r: any) => r.mssv));
                          } else {
                            setSelectedRegMssvs([]);
                          }
                        }}
                      />
                    ),
                    render: (_val: any, row: any) => (
                      <input
                        type="checkbox"
                        checked={selectedRegMssvs.includes(row.mssv)}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedRegMssvs((prev) => [...prev, row.mssv]);
                          } else {
                            setSelectedRegMssvs((prev) => prev.filter((m) => m !== row.mssv));
                          }
                        }}
                      />
                    ),
                  }] : []),
                  {
                    key: 'mssv',
                    label: 'MSSV',
                    render: (val: string) => (
                      <span
                        style={{
                          fontFamily: 'monospace',
                          fontWeight: 700,
                          color: 'var(--text-brand-strong)',
                          background: 'var(--tint-blue-bg)',
                          border: '1px solid var(--tint-blue-border)',
                          padding: '3px 8px',
                          borderRadius: '6px',
                          fontSize: '0.85rem',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {val}
                      </span>
                    ),
                  },
                  {
                    key: 'full_name',
                    label: 'Họ và tên',
                    render: (val: string) => (
                      <span style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                        {val || '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'class_id',
                    label: 'Lớp',
                    render: (val: string) => (
                      <span style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                        {val || '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'role_type',
                    label: 'Vai trò đăng ký',
                    render: (val: string) => {
                      const isVol = val === 'Cộng tác viên' || val === 'volunteer';
                      const isOrg = val === 'Ban tổ chức' || val === 'organizer';
                      const bg = isOrg ? 'var(--tint-amber-bg)' : isVol ? 'var(--tint-purple-bg)' : 'var(--tint-green-bg)';
                      const color = isOrg ? '#b45309' : isVol ? '#6d28d9' : '#047857';
                      const border = isOrg ? 'var(--tint-amber-border)' : isVol ? 'var(--tint-purple-border)' : 'var(--tint-green-border)';
                      const label = isOrg ? 'Ban tổ chức' : isVol ? 'Cộng tác viên' : 'Người tham gia';
                      return (
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '3px 10px',
                            borderRadius: '20px',
                            fontSize: '0.78rem',
                            fontWeight: 700,
                            background: bg,
                            color,
                            border: `1px solid ${border}`,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {label}
                        </span>
                      );
                    },
                  },
                  {
                    key: 'attended',
                    label: 'Trạng thái tham gia',
                    render: (_val: boolean, row: any) =>
                      isStudentAttended(row) ? (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '3px 10px',
                            borderRadius: '20px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            background: 'var(--tint-green-strong)',
                            color: 'var(--status-green-text)',
                            border: '1px solid var(--tint-green-border)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          ✓ Đã tham gia
                        </span>
                      ) : (
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            padding: '3px 10px',
                            borderRadius: '20px',
                            fontSize: '0.8rem',
                            fontWeight: 700,
                            background: 'var(--tint-red-bg)',
                            color: 'var(--status-red-text)',
                            border: '1px solid var(--tint-red-border)',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          ✕ Chưa điểm danh
                        </span>
                      ),
                  },
                  {
                    key: 'created_at',
                    label: 'Ngày đăng ký',
                    render: (val: string) => {
                      if (!val) return '—';
                      const d = new Date(val);
                      return (
                        <span style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                          {d.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}{' '}
                          <span style={{ color: '#cbd5e1' }}>•</span>{' '}
                          {d.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric' })}
                        </span>
                      );
                    },
                  },
                  ...(isPrivileged || isEventCreator ? [{
                    key: 'id',
                    label: '',
                    render: (val: any, row: any) => (
                      <button
                        onClick={async () => {
                          if (!confirm(`Xóa đăng ký của ${row.full_name || row.mssv}?`)) return;
                          try {
                            const getSupabase = typeof window !== 'undefined' ? null : null;
                            const res = await fetch(`/api/events/${resolvedParams.id}/register`, {
                              method: 'DELETE',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({ mssv: row.mssv }),
                            });
                            const data = await res.json().catch(() => ({}));
                            if (res.ok) {
                              alert('Đã xóa đăng ký!');
                              fetchData();
                            } else {
                              alert(data.message || data.error || 'Lỗi xóa đăng ký');
                            }
                          } catch {
                            alert('Lỗi kết nối');
                          }
                        }}
                        style={{
                          padding: '3px 10px',
                          borderRadius: '6px',
                          border: '1px solid var(--tint-red-border)',
                          background: 'var(--tint-red-bg)',
                          color: 'var(--status-red-text)',
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        Xóa
                      </button>
                    ),
                  }] : []),
                ]}
                data={participantRegistrations}
                searchable
                searchPlaceholder="Tìm kiếm trong danh sách đăng ký..."
                emptyMessage="Chưa có sinh viên nào đăng ký sự kiện này."
              />
            </div>
          ) : activeTab === 'recruitment' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
              {/* 1. CẤU HÌNH CÁC BAN CHUYÊN TRÁCH */}
              <div
                style={{
                  background: 'var(--bg-surface)',
                  border: '1.5px solid var(--border-color)',
                  borderRadius: '16px',
                  padding: '1.5rem',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.03)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '1.25rem', flexWrap: 'wrap', gap: '1rem' }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                      <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        Cấu hình Ban Chuyên Trách & Tuyển Dụng CTV
                      </h3>
                      <span
                        style={{
                          fontSize: '0.75rem',
                          fontWeight: 700,
                          padding: '3px 9px',
                          borderRadius: '12px',
                          background: event.is_recruitment_open !== false ? 'var(--tint-green-strong)' : 'var(--tint-red-strong)',
                          color: event.is_recruitment_open !== false ? 'var(--status-green-text)' : 'var(--status-red-text)',
                          border: `1px solid ${event.is_recruitment_open !== false ? 'var(--tint-green-border)' : 'var(--tint-red-border)'}`,
                        }}
                      >
                        {event.is_recruitment_open !== false ? '● Cổng CTV đang mở' : '● Cổng CTV đã đóng'}
                      </span>
                    </div>
                    <p style={{ margin: '0.35rem 0 0', fontSize: '0.825rem', color: 'var(--text-muted)' }}>
                      Thiết lập các Ban, chỉ tiêu số lượng và tiêu chuẩn Nam/Nữ để ứng viên nộp đơn.
                    </p>
                  </div>

                  <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button
                      type="button"
                      onClick={handleToggleRecruitment}
                      disabled={togglingRecruitment}
                      style={{
                        height: '38px',
                        padding: '0 1rem',
                        background: event.is_recruitment_open !== false ? 'var(--tint-amber-bg)' : 'var(--tint-green-bg)',
                        color: event.is_recruitment_open !== false ? 'var(--status-amber-text)' : 'var(--status-green-text)',
                        border: `1.5px solid ${event.is_recruitment_open !== false ? 'var(--tint-amber-border)' : 'var(--tint-green-border)'}`,
                        borderRadius: '10px',
                        fontSize: '0.825rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      {togglingRecruitment
                        ? 'Đang xử lý...'
                        : event.is_recruitment_open !== false
                        ? 'Đóng Cổng Tuyển CTV'
                        : 'Mở Lại Cổng Tuyển CTV'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowAddDeptForm(!showAddDeptForm)}
                      style={{
                        height: '38px',
                        padding: '0 1.25rem',
                        background: showAddDeptForm ? 'var(--bg-muted)' : '#2563eb',
                        color: showAddDeptForm ? 'var(--text-secondary)' : '#ffffff',
                        border: showAddDeptForm ? '1.5px solid var(--border-strong)' : 'none',
                        borderRadius: '10px',
                        fontSize: '0.85rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        boxShadow: showAddDeptForm ? 'none' : '0 2px 6px rgba(37, 99, 235, 0.25)',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                      }}
                    >
                      <span>{showAddDeptForm ? 'Đóng Form' : '+ Thêm Ban Mới'}</span>
                    </button>
                  </div>
                </div>

                {/* Form thêm Ban mới */}
                {showAddDeptForm && (
                  <div
                    style={{
                      background: 'var(--bg-subtle)',
                      border: '1.5px solid var(--border-strong)',
                      borderRadius: '14px',
                      padding: '1.25rem',
                      marginBottom: '1.25rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '1rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <span style={{ fontSize: '0.9rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                        Tạo Ban Chuyên Trách Mới
                      </span>
                      <button
                        type="button"
                        onClick={() => setShowAddDeptForm(false)}
                        style={{ background: 'none', border: 'none', color: 'var(--text-subtle)', cursor: 'pointer', fontSize: '0.9rem', fontWeight: 700 }}
                      >
                        ✕
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.85rem' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                          Tên Ban / Vị trí <span style={{ color: 'var(--status-red-text)' }}>*</span>
                        </label>
                        <input
                          type="text"
                          value={newDeptName}
                          onChange={(e) => setNewDeptName(e.target.value)}
                          placeholder="VD: Ban Hậu Cần, Ban Truyền Thông..."
                          style={{
                            width: '100%',
                            padding: '0.6rem 0.75rem',
                            border: '1.5px solid var(--border-strong)',
                            borderRadius: '8px',
                            boxSizing: 'border-box',
                            fontSize: '0.85rem',
                            background: 'var(--bg-surface)',
                            fontWeight: 600,
                          }}
                        />
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                          Chỉ tiêu (Số người) <span style={{ color: 'var(--status-red-text)' }}>*</span>
                        </label>
                        <input
                          type="number"
                          min={1}
                          value={newDeptQuota}
                          onChange={(e) => setNewDeptQuota(Number(e.target.value) || 1)}
                          style={{
                            width: '100%',
                            padding: '0.6rem 0.75rem',
                            border: '1.5px solid var(--border-strong)',
                            borderRadius: '8px',
                            boxSizing: 'border-box',
                            fontSize: '0.85rem',
                            background: 'var(--bg-surface)',
                            fontWeight: 600,
                          }}
                        />
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                          Yêu cầu Giới tính
                        </label>
                        <select
                          value={newDeptGender}
                          onChange={(e) => setNewDeptGender(e.target.value as any)}
                          style={{
                            width: '100%',
                            padding: '0.6rem 0.75rem',
                            border: '1.5px solid var(--border-strong)',
                            borderRadius: '8px',
                            background: 'var(--bg-surface)',
                            fontSize: '0.85rem',
                            fontWeight: 600,
                          }}
                        >
                          <option value="all">Tất cả (Nam & Nữ)</option>
                          <option value="male">Chỉ tuyển Nam</option>
                          <option value="female">Chỉ tuyển Nữ</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                        Mô tả nhiệm vụ & Tiêu chí tuyển chọn
                      </label>
                      <input
                        type="text"
                        value={newDeptDesc}
                        onChange={(e) => setNewDeptDesc(e.target.value)}
                        placeholder="VD: Phụ trách setup âm thanh, đạo cụ hoặc chụp ảnh sự kiện..."
                        style={{
                          width: '100%',
                          padding: '0.6rem 0.75rem',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          boxSizing: 'border-box',
                          fontSize: '0.85rem',
                          background: 'var(--bg-surface)',
                          fontWeight: 500,
                        }}
                      />
                    </div>

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.25rem' }}>
                      <button
                        type="button"
                        onClick={() => setShowAddDeptForm(false)}
                        style={{
                          padding: '0.5rem 1rem',
                          background: 'var(--bg-surface)',
                          border: '1.5px solid var(--border-strong)',
                          borderRadius: '8px',
                          fontSize: '0.825rem',
                          fontWeight: 700,
                          color: 'var(--text-secondary)',
                          cursor: 'pointer',
                        }}
                      >
                        Hủy
                      </button>
                      <button
                        type="button"
                        onClick={handleAddDepartment}
                        disabled={savingDepts}
                        style={{
                          padding: '0.5rem 1.25rem',
                          background: '#2563eb',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '0.825rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          boxShadow: '0 2px 6px rgba(37, 99, 235, 0.25)',
                        }}
                      >
                        {savingDepts ? 'Đang lưu...' : 'Lưu Ban Mới'}
                      </button>
                    </div>
                  </div>
                )}

                {/* Danh sách các Ban hiện có */}
                {departments.length === 0 ? (
                  <p style={{ textAlign: 'center', color: 'var(--text-subtle)', fontSize: '0.85rem', margin: '1rem 0' }}>
                    Chưa có Ban chuyên trách nào được cấu hình cho sự kiện này.
                  </p>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '0.75rem' }}>
                    {departments.map((dept) => {
                      const count = registrations.filter((r) => r.department_id === dept.id).length;
                      const acceptedCount = registrations.filter((r) => r.department_id === dept.id && r.review_status === 'accepted').length;
                      return (
                        <div
                          key={dept.id}
                          style={{
                            background: 'var(--bg-surface)',
                            border: '1px solid var(--border-color)',
                            borderRadius: '10px',
                            padding: '0.85rem',
                            display: 'flex',
                            flexDirection: 'column',
                            justifyContent: 'space-between',
                            gap: '0.5rem',
                          }}
                        >
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem' }}>
                              <span style={{ fontWeight: 800, color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                                {dept.name}
                              </span>
                              <span
                                style={{
                                  fontSize: '0.7rem',
                                  fontWeight: 800,
                                  padding: '0.15rem 0.45rem',
                                  borderRadius: '10px',
                                  background: dept.gender_req === 'male' ? 'var(--tint-blue-strong)' : dept.gender_req === 'female' ? 'var(--tint-pink-strong)' : 'var(--tint-green-strong)',
                                  color: dept.gender_req === 'male' ? 'var(--text-brand-strong)' : dept.gender_req === 'female' ? '#be185d' : 'var(--status-green-text)',
                                }}
                              >
                                {dept.gender_req === 'male' ? 'Nam' : dept.gender_req === 'female' ? 'Nữ' : 'Nam & Nữ'}
                              </span>
                            </div>
                            <div style={{ fontSize: '0.775rem', color: 'var(--text-muted)', marginBottom: '0.25rem' }}>
                              Chỉ tiêu: <strong>{acceptedCount}/{dept.quota} bạn</strong> ({count} đơn nộp)
                            </div>
                            {dept.description && (
                              <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-subtle)', lineHeight: 1.3 }}>
                                {dept.description}
                              </p>
                            )}
                          </div>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '0.35rem', borderTop: '1px dashed var(--border-color)' }}>
                            <button
                              type="button"
                              onClick={() => handleDeleteDepartment(dept.id)}
                              style={{ background: 'none', border: 'none', color: 'var(--status-red-text)', fontSize: '0.75rem', fontWeight: 700, cursor: 'pointer', padding: 0 }}
                            >
                              Xóa Ban
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* 2. DANH SÁCH ỨNG VIÊN TUYỂN DỤNG & BULK ACTION BAR */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                    Danh Sách Đơn Ứng Tuyển Ban Chuyên Trách ({volunteerRegistrations.length})
                  </h3>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    {canBulkImport && (
                      <button
                        type="button"
                        onClick={() => {
                          setImportRole('volunteer');
                          setImportMode('register');
                          setImportDeptId('');
                          setShowImportModal(true);
                        }}
                        style={{
                          padding: '0.45rem 0.95rem',
                          background: '#2563eb',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '0.4rem',
                          boxShadow: '0 2px 4px rgba(37, 99, 235, 0.2)',
                        }}
                      >
                        <UploadCloudIcon size={15} />
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}><DownloadIcon size={14} /> Nạp Danh Sách CTV</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={handleExportCTVExcel}
                      style={{
                        padding: '0.45rem 0.9rem',
                        background: '#16a34a',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '8px',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        boxShadow: '0 2px 4px rgba(22, 163, 74, 0.2)',
                      }}
                    >
                      <span>Xuất File Excel (DS CTV)</span>
                    </button>
                  </div>
                </div>

                {/* Bulk Action Bar when items are selected */}
                {selectedMssvs.length > 0 && (
                  <div
                    style={{
                      background: 'var(--btn-dark-hover)',
                      color: '#ffffff',
                      padding: '0.75rem 1.25rem',
                      borderRadius: '12px',
                      marginBottom: '0.75rem',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      flexWrap: 'wrap',
                      gap: '0.75rem',
                      boxShadow: '0 4px 12px rgba(0,0,0,0.15)',
                    }}
                  >
                    <span style={{ fontSize: '0.875rem', fontWeight: 700 }}>
                      Đã chọn: <strong style={{ color: '#60a5fa' }}>{selectedMssvs.length}</strong> ứng viên
                    </span>

                    <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                      <button
                        type="button"
                        onClick={() => handleBulkReview('accepted')}
                        disabled={bulkReviewing}
                        style={{
                          padding: '0.4rem 0.85rem',
                          background: '#16a34a',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {bulkReviewing ? 'Đang duyệt...' : `Duyệt Trúng Tuyển (${selectedMssvs.length})`}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleBulkReview('rejected')}
                        disabled={bulkReviewing}
                        style={{
                          padding: '0.4rem 0.85rem',
                          background: '#ef4444',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '0.8rem',
                          fontWeight: 700,
                          cursor: 'pointer',
                        }}
                      >
                        {bulkReviewing ? 'Đang xử lý...' : `Từ Chối (${selectedMssvs.length})`}
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedMssvs([])}
                        style={{
                          padding: '0.4rem 0.65rem',
                          background: '#475569',
                          color: '#ffffff',
                          border: 'none',
                          borderRadius: '8px',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        Bỏ chọn
                      </button>
                    </div>
                  </div>
                )}

                <DataTable
                  columns={[
                    {
                      key: 'select',
                      label: (
                        <input
                          type="checkbox"
                          checked={
                            volunteerRegistrations.length > 0 &&
                            selectedMssvs.length === volunteerRegistrations.length
                          }
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedMssvs(volunteerRegistrations.map((r) => r.mssv));
                            } else {
                              setSelectedMssvs([]);
                            }
                          }}
                        />
                      ),
                      render: (_val: any, row: any) => (
                        <input
                          type="checkbox"
                          checked={selectedMssvs.includes(row.mssv)}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setSelectedMssvs((prev) => [...prev, row.mssv]);
                            } else {
                              setSelectedMssvs((prev) => prev.filter((m) => m !== row.mssv));
                            }
                          }}
                        />
                      ),
                    },
                    {
                      key: 'stt',
                      label: 'STT',
                      render: (_val: any, _row: any, index?: number) => (
                        <span style={{ color: 'var(--text-muted)', fontWeight: 600, fontSize: '0.85rem' }}>
                          {(index ?? 0) + 1}
                        </span>
                      ),
                    },
                    {
                      key: 'mssv',
                      label: 'MSSV',
                      render: (val: string) => (
                        <span style={{ fontFamily: 'monospace', fontWeight: 700, color: 'var(--text-brand-strong)', background: 'var(--tint-blue-bg)', border: '1px solid var(--tint-blue-border)', padding: '3px 8px', borderRadius: '6px', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                          {val}
                        </span>
                      ),
                    },
                    {
                      key: 'full_name',
                      label: 'Họ và tên',
                      render: (val: string) => <span style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>{val || '—'}</span>,
                    },
                    {
                      key: 'class_id',
                      label: 'Lớp',
                      render: (val: string) => <span style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>{val || '—'}</span>,
                    },
                    {
                      key: 'department_name',
                      label: 'Ban Ứng Tuyển',
                      render: (val: string) => (
                        <span style={{ fontWeight: 700, color: 'var(--text-brand)', background: 'var(--tint-blue-bg)', padding: '3px 8px', borderRadius: '6px', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>
                          {val || 'Ban CTV'}
                        </span>
                      ),
                    },
                    {
                      key: 'gender',
                      label: 'Giới tính',
                      render: (val: string) => (
                        <span style={{ fontWeight: 600, color: val === 'Nam' ? 'var(--text-brand)' : '#be185d', whiteSpace: 'nowrap' }}>
                          {val || 'Nam'}
                        </span>
                      ),
                    },
                    {
                      key: 'phone',
                      label: 'SĐT / Zalo',
                      render: (val: string) => (
                        <span style={{ fontFamily: 'monospace', color: 'var(--text-primary)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                          {val || '—'}
                        </span>
                      ),
                    },
                    {
                      key: 'note',
                      label: 'Ghi chú / Kỹ năng',
                      render: (val: string) => (
                        <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', maxWidth: '250px', display: 'inline-block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {val || 'Không có ghi chú'}
                        </span>
                      ),
                    },
                    {
                      key: 'review_status',
                      label: 'Trạng Thái',
                      render: (val: string) => {
                        const status = val || 'pending';
                        const bg = status === 'accepted' ? 'var(--tint-green-strong)' : status === 'rejected' ? 'var(--tint-red-strong)' : 'var(--tint-amber-strong)';
                        const color = status === 'accepted' ? '#15803d' : status === 'rejected' ? '#b91c1c' : '#b45309';
                        const label = status === 'accepted' ? 'Trúng Tuyển' : status === 'rejected' ? 'Từ Chối' : 'Chờ Duyệt';
                        return (
                          <span style={{ padding: '3px 8px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: 800, background: bg, color, whiteSpace: 'nowrap' }}>
                            {label}
                          </span>
                        );
                      },
                    },
                    {
                      key: 'actions',
                      label: 'Phê Duyệt',
                      render: (_val: any, row: any) => (
                        <div style={{ display: 'flex', gap: '0.35rem' }}>
                          <button
                            type="button"
                            onClick={() => handleReviewApplicant(row.mssv, 'accepted')}
                            disabled={reviewingMssv === row.mssv || row.review_status === 'accepted'}
                            style={{
                              padding: '0.25rem 0.5rem',
                              background: row.review_status === 'accepted' ? 'var(--border-color)' : '#16a34a',
                              color: row.review_status === 'accepted' ? 'var(--text-subtle)' : '#ffffff',
                              border: 'none',
                              borderRadius: '6px',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              cursor: row.review_status === 'accepted' ? 'default' : 'pointer',
                            }}
                          >
                            Duyệt
                          </button>
                          <button
                            type="button"
                            onClick={() => handleReviewApplicant(row.mssv, 'rejected')}
                            disabled={reviewingMssv === row.mssv || row.review_status === 'rejected'}
                            style={{
                              padding: '0.25rem 0.5rem',
                              background: row.review_status === 'rejected' ? 'var(--border-color)' : '#ef4444',
                              color: row.review_status === 'rejected' ? 'var(--text-subtle)' : '#ffffff',
                              border: 'none',
                              borderRadius: '6px',
                              fontSize: '0.75rem',
                              fontWeight: 700,
                              cursor: row.review_status === 'rejected' ? 'default' : 'pointer',
                            }}
                          >
                            Từ chối
                          </button>
                        </div>
                      ),
                    },
                  ]}
                  data={volunteerRegistrations}
                  searchable
                  searchPlaceholder="Tìm kiếm ứng viên, MSSV, SĐT..."
                  emptyMessage="Chưa có ứng viên nào nộp đơn ứng tuyển."
                />
              </div>
            </div>
          ) : activeTab === 'noshow' ? (
            <div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem', flexWrap: 'wrap', gap: '0.65rem' }}>
                <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  Chưa Điểm Danh ({unattendedRegistrations.length})
                </h3>
                {unattendedRegistrations.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        const noshowList = unattendedRegistrations;
                        const data = noshowList.map((r: any, i: number) => ({
                          stt: i + 1,
                          mssv: r.mssv || '',
                          full_name: r.full_name || '',
                          class_id: r.class_id || '',
                          role_type:
                            r.role_type === 'volunteer'
                              ? 'Cộng tác viên (CTV)'
                              : r.role_type === 'organizer'
                              ? 'Ban tổ chức (BTC)'
                              : 'Người tham gia',
                          status: 'Vắng / Chưa điểm danh',
                          created_at: r.created_at ? new Date(r.created_at).toLocaleString('vi-VN') : '',
                        }));
                        downloadStyledSheet({
                          filename: `Chua_Diem_Danh_${event?.event_name?.replace(/[^a-zA-Z0-9]/g, '_') || 'Su_Kien'}.xlsx`,
                          sheetName: 'Chua_Diem_Danh',
                          reportTitle: 'DANH SÁCH ĐĂNG KÝ CHƯA ĐIỂM DANH (VẮNG MẶT)',
                          reportSubtitle: `${event?.event_name || 'Sự kiện'}  •  Tổng số: ${data.length} sinh viên chưa điểm danh`,
                          columns: [
                            { key: 'stt', label: 'STT', align: 'center', width: 7, numFmt: 'rawInt' },
                            { key: 'mssv', label: 'MSSV', align: 'center', width: 15, tone: 'code' },
                            { key: 'full_name', label: 'Họ Và Tên', align: 'left', width: 28, tone: 'bold' },
                            { key: 'class_id', label: 'Lớp Niên Chế', align: 'center', width: 16 },
                            { key: 'role_type', label: 'Vai Trò', align: 'center', width: 22 },
                            { key: 'status', label: 'Trạng Thái', align: 'center', width: 22 },
                            { key: 'created_at', label: 'Ngày Đăng Ký', align: 'center', width: 21 },
                          ],
                          rows: data,
                        });
                      } catch { alert('Lỗi xuất file Excel'); }
                    }}
                    style={{
                      padding: '0.45rem 0.95rem',
                      background: '#16a34a',
                      color: '#ffffff',
                      border: 'none',
                      borderRadius: '8px',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      boxShadow: '0 2px 4px rgba(22, 163, 74, 0.2)',
                    }}
                  >
                    <DownloadIcon size={15} />
                    <span>Xuất File Excel</span>
                  </button>
                )}
              </div>
              <DataTable
              columns={[
                {
                  key: 'stt',
                  label: 'STT',
                  render: (_val: any, _row: any, index?: number) => (
                    <span style={{ color: 'var(--text-muted)', fontWeight: 600, fontSize: '0.85rem' }}>
                      {(index ?? 0) + 1}
                    </span>
                  ),
                },
                {
                  key: 'mssv',
                  label: 'MSSV',
                  render: (val: string) => (
                    <span
                      style={{
                        fontFamily: 'monospace',
                        fontWeight: 700,
                        color: 'var(--text-brand-strong)',
                        background: 'var(--tint-blue-bg)',
                        border: '1px solid var(--tint-blue-border)',
                        padding: '3px 8px',
                        borderRadius: '6px',
                        fontSize: '0.85rem',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {val}
                    </span>
                  ),
                },
                {
                  key: 'full_name',
                  label: 'Họ và tên',
                  render: (val: string) => (
                    <span style={{ fontWeight: 600, color: 'var(--text-primary)', whiteSpace: 'nowrap' }}>
                      {val || '—'}
                    </span>
                  ),
                },
                {
                  key: 'class_id',
                  label: 'Lớp',
                  render: (val: string) => (
                    <span style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                      {val || '—'}
                    </span>
                  ),
                },
                {
                  key: 'role_type',
                  label: 'Vai trò đăng ký',
                  render: (val: string) => {
                    const isVol = val === 'Cộng tác viên' || val === 'volunteer';
                    const isOrg = val === 'Ban tổ chức' || val === 'organizer';
                    const bg = isOrg ? 'var(--tint-amber-bg)' : isVol ? 'var(--tint-purple-bg)' : 'var(--tint-green-bg)';
                    const color = isOrg ? '#b45309' : isVol ? '#6d28d9' : '#047857';
                    const border = isOrg ? 'var(--tint-amber-border)' : isVol ? 'var(--tint-purple-border)' : 'var(--tint-green-border)';
                    const label = isOrg ? 'Ban tổ chức' : isVol ? 'Cộng tác viên' : 'Người tham gia';
                    return (
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '3px 10px',
                          borderRadius: '20px',
                          fontSize: '0.78rem',
                          fontWeight: 700,
                          background: bg,
                          color,
                          border: `1px solid ${border}`,
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {label}
                      </span>
                    );
                  },
                },
              ]}
              data={unattendedRegistrations}
              searchable
              searchPlaceholder="Tìm kiếm MSSV, Họ tên..."
              emptyMessage="Không có sinh viên nào vắng mặt."
            />
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {isApproverRole && (
                <div
                  style={{
                    background: 'var(--bg-subtle)',
                    border: '1.5px solid var(--border-strong)',
                    borderRadius: '12px',
                    padding: '1.25rem',
                  }}
                >
                  <h4 style={{ margin: '0 0 0.5rem 0', fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                    <StarIcon size={18} color="#f59e0b" fill="#f59e0b" />
                    <span>Gửi Đánh Giá Chất Lượng Tổ Chức (Dành cho 4 cấp Ban ngành)</span>
                  </h4>
                  <p style={{ margin: '0 0 0.75rem 0', fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                    Nếu đơn vị bị đánh giá 1, 2 hoặc 3 sao, hệ thống sẽ tự động gắn cờ cảnh báo chú ý trong các lần trình kế hoạch tiếp theo.
                  </p>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: 600, color: 'var(--text-body)' }}>Chọn số sao:</span>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      {[1, 2, 3, 4, 5].map((s) => (
                        <button
                          key={s}
                          type="button"
                          onClick={() => setRatingStars(s)}
                          style={{
                            background: 'none',
                            border: 'none',
                            cursor: 'pointer',
                            padding: '0.15rem',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <StarIcon
                            size={22}
                            color="#f59e0b"
                            fill={s <= ratingStars ? '#f59e0b' : 'none'}
                          />
                        </button>
                      ))}
                    </div>
                    <span style={{ fontSize: '0.85rem', fontWeight: 700, color: ratingStars <= 3 ? 'var(--status-amber-text)' : 'var(--status-green-text)', marginLeft: '0.5rem' }}>
                      {ratingStars} Sao {ratingStars <= 3 ? '(Kích hoạt cảnh báo lưu ý)' : '(Đạt chuẩn)'}
                    </span>
                  </div>

                  <textarea
                    rows={3}
                    placeholder="Nhập nhận xét chi tiết (về kỷ luật, vệ sinh hội trường, chuẩn bị, đúng giờ,...)"
                    value={ratingFeedback}
                    onChange={(e) => setRatingFeedback(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.75rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.875rem',
                      fontFamily: 'inherit',
                      boxSizing: 'border-box',
                    }}
                  />

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
                    <button
                      type="button"
                      onClick={handleSubmitEventRating}
                      disabled={submittingRating}
                      style={{
                        padding: '0.55rem 1.25rem',
                        background: '#2563eb',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '8px',
                        fontWeight: 700,
                        fontSize: '0.875rem',
                        cursor: 'pointer',
                      }}
                    >
                      {submittingRating ? 'Đang gửi...' : 'Gửi Đánh Giá Sau Sự Kiện'}
                    </button>
                  </div>
                </div>
              )}

              {ratings.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                  {ratings.map((r: any) => (
                    <div
                      key={r.id}
                      style={{
                        background: 'var(--bg-surface)',
                        borderRadius: '10px',
                        padding: '1rem',
                        border: '1px solid var(--border-color)',
                        borderLeft: r.stars <= 3 ? '4px solid #f59e0b' : '4px solid #10b981',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.35rem' }}>
                        <div>
                          <strong style={{ color: 'var(--text-primary)', fontSize: '0.9rem' }}>
                            {r.rater_tier === 'youth_union'
                              ? 'Đoàn Học Viện'
                              : r.rater_tier === 'ctsv'
                              ? 'Phòng CTSV'
                              : r.rater_tier === 'facility'
                              ? 'Phòng. TC-HC-QT'
                              : 'Super Admin'}
                          </strong>
                          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)', marginLeft: '0.5rem' }}>({r.rater_email})</span>
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem', color: 'var(--status-amber-text)', fontWeight: 800 }}>
                          <StarIcon size={14} color="#f59e0b" fill="#f59e0b" />
                          <span>{r.stars} / 5 sao</span>
                        </div>
                      </div>
                      <p style={{ margin: 0, fontSize: '0.85rem', color: 'var(--text-body)', lineHeight: 1.4 }}>
                        {r.feedback || 'Không có nhận xét chi tiết.'}
                      </p>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-subtle)', marginTop: '0.3rem', display: 'block' }}>
                        Ngày đánh giá: {new Date(r.created_at).toLocaleString('vi-VN')}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p style={{ color: 'var(--text-muted)', fontSize: '0.875rem', textAlign: 'center', padding: '2rem 0' }}>
                  Chưa có đánh giá nào cho sự kiện này.
                </p>
              )}
            </div>
          )}
        </section>
      </main>

      {/* Add Session Modal */}
      {showAddSessionModal && (
        <div style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '1rem',
        }} onClick={() => setShowAddSessionModal(false)}>
          <div style={{
            background: 'var(--bg-surface)',
            borderRadius: '16px',
            maxWidth: '480px',
            width: '100%',
            padding: '1.5rem',
            boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
          }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ margin: '0 0 1rem', fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-primary)' }}>
              ➕ Thêm Ca / Buổi Điểm Danh Mới
            </h3>

            <form onSubmit={handleAddSession} style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem' }}>
                  Tên Ca / Buổi Điểm Danh: *
                </label>
                <input
                  type="text"
                  placeholder="Ví dụ: Buổi Sáng - Khai Mạc, Buổi Chiều, Ca 2..."
                  value={newSessionName}
                  onChange={(e) => setNewSessionName(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '0.6rem 0.85rem',
                    borderRadius: '8px',
                    border: '1.5px solid var(--border-strong)',
                    fontSize: '0.9rem',
                    boxSizing: 'border-box',
                  }}
                  required
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem' }}>
                  Ngày Diễn Ra: *
                </label>
                <input
                  type="date"
                  value={newSessionDate}
                  onChange={(e) => setNewSessionDate(e.target.value)}
                  style={{
                    width: '100%',
                    padding: '0.6rem 0.85rem',
                    borderRadius: '8px',
                    border: '1.5px solid var(--border-strong)',
                    fontSize: '0.9rem',
                    boxSizing: 'border-box',
                  }}
                  required
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem' }}>
                    Giờ Bắt Đầu: *
                  </label>
                  <input
                    type="time"
                    value={newSessionStartTime}
                    onChange={(e) => setNewSessionStartTime(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.85rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.9rem',
                      boxSizing: 'border-box',
                    }}
                    required
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem' }}>
                    Giờ Kết Thúc: *
                  </label>
                  <input
                    type="time"
                    value={newSessionEndTime}
                    onChange={(e) => setNewSessionEndTime(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '0.6rem 0.85rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '0.9rem',
                      boxSizing: 'border-box',
                    }}
                    required
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.3rem' }}>
                  Loại Ca / Đối Tượng:
                </label>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                  <button
                    type="button"
                    onClick={() => setNewSessionType('participant')}
                    style={{
                      padding: '0.55rem',
                      borderRadius: '8px',
                      border: newSessionType === 'participant' ? '2px solid #2563eb' : '1.5px solid var(--border-strong)',
                      background: newSessionType === 'participant' ? 'var(--tint-blue-bg)' : 'var(--bg-surface)',
                      color: newSessionType === 'participant' ? 'var(--text-brand)' : 'var(--text-secondary)',
                      fontSize: '0.825rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    👥 Mở Cho Khán Giả & SV
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setNewSessionType('internal');
                      setNewSessionIsMain(false);
                    }}
                    style={{
                      padding: '0.55rem',
                      borderRadius: '8px',
                      border: newSessionType === 'internal' ? '2px solid #7c3aed' : '1.5px solid var(--border-strong)',
                      background: newSessionType === 'internal' ? 'var(--tint-purple-bg)' : 'var(--bg-surface)',
                      color: newSessionType === 'internal' ? 'var(--status-purple-text)' : 'var(--text-secondary)',
                      fontSize: '0.825rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    🔒 Nội Bộ BTC & CTV
                  </button>
                </div>
              </div>

              {newSessionType === 'participant' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', background: 'var(--tint-amber-bg)', padding: '0.6rem 0.85rem', borderRadius: '8px', border: '1px solid var(--tint-amber-border)' }}>
                  <input
                    type="checkbox"
                    id="newSessionIsMain"
                    checked={newSessionIsMain}
                    onChange={(e) => setNewSessionIsMain(e.target.checked)}
                    style={{ width: '16px', height: '16px', accentColor: '#d97706' }}
                  />
                  <label htmlFor="newSessionIsMain" style={{ fontSize: '0.825rem', fontWeight: 700, color: 'var(--status-amber-text)', cursor: 'pointer' }}>
                    ⭐ Đặt làm Ca Chính (Hiển thị ngày giờ trên trang Đăng ký)
                  </label>
                </div>
              )}

              <p style={{ margin: '0.2rem 0 0', fontSize: '0.775rem', color: 'var(--text-muted)' }}>
                <LightbulbIcon size={14} style={{ display: 'inline', verticalAlign: 'middle' }} /> <em>Điểm danh sẽ tự động mở trước giờ bắt đầu 15 phút và đóng sau giờ kết thúc 1 tiếng.</em>
              </p>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setShowAddSessionModal(false)}
                  style={{
                    padding: '0.55rem 1rem',
                    background: 'var(--bg-muted)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  disabled={savingSession}
                  style={{
                    padding: '0.55rem 1.25rem',
                    background: '#2563eb',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  {savingSession ? 'Đang lưu...' : 'Lưu Ca Điểm Danh'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCapacityModal && isSuperAdmin && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            background: 'rgba(15, 23, 42, 0.65)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: '1rem',
          }}
          onClick={() => setShowCapacityModal(false)}
        >
          <div
            style={{
              background: 'var(--bg-surface)',
              borderRadius: '16px',
              maxWidth: '460px',
              width: '100%',
              padding: '1.5rem',
              boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                Chỉnh Sửa Sức Chứa Sự Kiện
              </h3>
              <button
                type="button"
                onClick={() => setShowCapacityModal(false)}
                style={{
                  background: 'transparent',
                  border: 'none',
                  fontSize: '1.25rem',
                  color: 'var(--text-subtle)',
                  cursor: 'pointer',
                  padding: '4px',
                  lineHeight: 1,
                }}
              >
                ✕
              </button>
            </div>

            <p style={{ margin: '0 0 1.25rem', fontSize: '0.85rem', color: 'var(--text-muted)', lineHeight: 1.5 }}>
              Điều chỉnh giới hạn số lượng sinh viên tham gia tối đa được phép điểm danh vào sự kiện.
              Điểm danh sẽ bị hệ thống tự động khóa khi chạm ngưỡng này để đảm bảo sức chứa hội trường.
            </p>

            <form onSubmit={handleUpdateCapacity} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
              <div>
                <label style={{ display: 'block', fontSize: '0.825rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: '0.35rem' }}>
                  Số người tham gia tối đa (0 = Không giới hạn):
                </label>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={newCapacity}
                    onChange={(e) => setNewCapacity(Math.max(0, parseInt(e.target.value, 10) || 0))}
                    style={{
                      width: '100%',
                      padding: '0.65rem 0.85rem',
                      borderRadius: '8px',
                      border: '1.5px solid var(--border-strong)',
                      fontSize: '1rem',
                      fontWeight: 700,
                      color: 'var(--text-primary)',
                      boxSizing: 'border-box',
                    }}
                    required
                  />
                  <span style={{ fontSize: '0.9rem', color: 'var(--text-muted)', fontWeight: 600, whiteSpace: 'nowrap' }}>
                    người
                  </span>
                </div>
              </div>

              <div>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-muted)', marginBottom: '0.4rem', textTransform: 'uppercase' }}>
                  Chọn nhanh:
                </div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                  {[130, 200, 230, 250, 300, 500, 0].map((cap) => (
                    <button
                      key={cap}
                      type="button"
                      onClick={() => setNewCapacity(cap)}
                      style={{
                        padding: '0.35rem 0.75rem',
                        borderRadius: '6px',
                        border: newCapacity === cap ? '1.5px solid #2563eb' : '1px solid var(--border-color)',
                        background: newCapacity === cap ? 'var(--tint-blue-bg)' : 'var(--bg-subtle)',
                        color: newCapacity === cap ? 'var(--text-brand)' : 'var(--text-secondary)',
                        fontWeight: newCapacity === cap ? 700 : 500,
                        fontSize: '0.8rem',
                        cursor: 'pointer',
                        transition: 'all 0.15s ease',
                      }}
                    >
                      {cap === 0 ? 'Vô hạn (0)' : `${cap} người`}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{
                background: 'var(--bg-subtle)',
                border: '1px solid var(--border-color)',
                borderRadius: '8px',
                padding: '0.65rem 0.85rem',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
              }}>
                Hiện tại đã có <strong>{stats.checkedParticipant}</strong> người tham gia điểm danh thực tế.
                {newCapacity > 0 && stats.checkedParticipant >= newCapacity && (
                  <div style={{ color: 'var(--status-red-text)', fontWeight: 700, marginTop: '0.25rem' }}>
                    Lưu ý: Với sức chứa {newCapacity}, hệ thống sẽ khóa điểm danh vì đã đạt/vượt số lượng!
                  </div>
                )}
                {newCapacity > 0 && stats.checkedParticipant < newCapacity && (
                  <div style={{ color: 'var(--status-green-text)', fontWeight: 600, marginTop: '0.25rem' }}>
                    Còn trống {newCapacity - stats.checkedParticipant} chỗ điểm danh.
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                <button
                  type="button"
                  onClick={() => setShowCapacityModal(false)}
                  style={{
                    padding: '0.55rem 1rem',
                    background: 'var(--bg-muted)',
                    color: 'var(--text-secondary)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: 'pointer',
                  }}
                >
                  Hủy Bỏ
                </button>
                <button
                  type="submit"
                  disabled={savingCapacity}
                  style={{
                    padding: '0.55rem 1.25rem',
                    background: '#2563eb',
                    color: '#ffffff',
                    border: 'none',
                    borderRadius: '8px',
                    fontWeight: 700,
                    fontSize: '0.85rem',
                    cursor: savingCapacity ? 'not-allowed' : 'pointer',
                  }}
                >
                  {savingCapacity ? 'Đang lưu...' : 'Lưu Thay Đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showEditMetaModal && event && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(3px)',
            zIndex: 9999,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '1rem',
          }}
          onClick={() => !savingEventMeta && setShowEditMetaModal(false)}
        >
          <div
            style={{
              background: 'var(--bg-surface)',
              borderRadius: '16px',
              maxWidth: '520px',
              width: '100%',
              border: '1px solid var(--border-color)',
              boxShadow: '0 20px 40px -10px rgba(15, 23, 42, 0.25)',
              overflow: 'hidden',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              style={{
                padding: '1rem 1.35rem',
                borderBottom: '1px solid var(--border-color)',
                borderLeft: '3px solid var(--brand-accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--text-brand)' }}>
                  Điều chỉnh thông tin sự kiện
                </div>
                <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text-primary)' }}>
                  Thời gian kết thúc &amp; Địa điểm
                </div>
              </div>
              <button
                type="button"
                onClick={() => !savingEventMeta && setShowEditMetaModal(false)}
                style={{
                  background: 'var(--bg-muted)',
                  border: 'none',
                  borderRadius: '50%',
                  width: 30,
                  height: 30,
                  fontWeight: 700,
                  cursor: 'pointer',
                  color: 'var(--text-secondary)',
                }}
              >
                ×
              </button>
            </div>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!editEventForm.event_name.trim()) {
                  alert('Tên sự kiện không được để trống');
                  return;
                }
                if (editEventForm.end_date && editEventForm.event_date && editEventForm.end_date < editEventForm.event_date) {
                  alert('Ngày kết thúc không được nhỏ hơn ngày bắt đầu');
                  return;
                }
                setSavingEventMeta(true);
                try {
                  const res = await fetch(`/api/events/${resolvedParams.id}`, {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                      event_name: editEventForm.event_name.trim(),
                      event_date: editEventForm.event_date || undefined,
                      end_date: editEventForm.end_date || '',
                      start_time: editEventForm.start_time || undefined,
                      end_time: editEventForm.end_time || undefined,
                      location: editEventForm.location.trim(),
                    }),
                  });
                  const json = await res.json().catch(() => ({}));
                  if (!res.ok || !json.success) {
                    alert(json?.error || 'Không thể cập nhật thông tin sự kiện');
                    return;
                  }
                  setEvent((prev) =>
                    prev
                      ? {
                          ...prev,
                          event_name: editEventForm.event_name.trim(),
                          event_date: editEventForm.event_date || prev.event_date,
                          end_date: json.data?.end_date ?? (editEventForm.end_date || null),
                          start_time: editEventForm.start_time || prev.start_time,
                          end_time: editEventForm.end_time || prev.end_time,
                          location: json.data?.location ?? (editEventForm.location.trim() || null),
                          room_name: json.data?.room_name ?? (editEventForm.location.trim() || null),
                        }
                      : prev
                  );
                  notifyEventSync(resolvedParams.id);
                  setShowEditMetaModal(false);
                  fetchData();
                } catch {
                  alert('Lỗi kết nối khi cập nhật thông tin sự kiện');
                } finally {
                  setSavingEventMeta(false);
                }
              }}
              style={{ padding: '1.25rem 1.35rem', display: 'flex', flexDirection: 'column', gap: '0.85rem' }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                  Tên sự kiện *
                </label>
                <input
                  type="text"
                  required
                  value={editEventForm.event_name}
                  onChange={(e) => setEditEventForm({ ...editEventForm, event_name: e.target.value })}
                  style={{ width: '100%', height: 38, padding: '0 0.7rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.88rem' }}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.7rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                    Ngày bắt đầu
                  </label>
                  <input
                    type="date"
                    value={editEventForm.event_date}
                    onChange={(e) => setEditEventForm({ ...editEventForm, event_date: e.target.value })}
                    style={{ width: '100%', height: 38, padding: '0 0.65rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.86rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                    Giờ bắt đầu
                  </label>
                  <input
                    type="time"
                    value={editEventForm.start_time}
                    onChange={(e) => setEditEventForm({ ...editEventForm, start_time: e.target.value })}
                    style={{ width: '100%', height: 38, padding: '0 0.65rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.86rem' }}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.7rem' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                    Ngày kết thúc
                  </label>
                  <input
                    type="date"
                    value={editEventForm.end_date}
                    min={editEventForm.event_date || undefined}
                    onChange={(e) => setEditEventForm({ ...editEventForm, end_date: e.target.value })}
                    style={{ width: '100%', height: 38, padding: '0 0.65rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.86rem' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                    Giờ kết thúc
                  </label>
                  <input
                    type="time"
                    value={editEventForm.end_time}
                    onChange={(e) => setEditEventForm({ ...editEventForm, end_time: e.target.value })}
                    style={{ width: '100%', height: 38, padding: '0 0.65rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.86rem' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: 'var(--text-body)', marginBottom: 4 }}>
                  Địa điểm tổ chức
                </label>
                <input
                  type="text"
                  value={editEventForm.location}
                  onChange={(e) => setEditEventForm({ ...editEventForm, location: e.target.value })}
                  placeholder="VD: Hội trường A, Sân bóng PTIT..."
                  style={{ width: '100%', height: 38, padding: '0 0.7rem', borderRadius: 8, border: '1.5px solid var(--border-strong)', fontSize: '0.88rem' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.35rem' }}>
                <button
                  type="button"
                  disabled={savingEventMeta}
                  onClick={() => setShowEditMetaModal(false)}
                  style={{ padding: '0.5rem 0.95rem', background: 'var(--bg-muted)', color: 'var(--text-secondary)', border: '1px solid var(--border-strong)', borderRadius: 8, fontWeight: 700, fontSize: '0.84rem', cursor: 'pointer' }}
                >
                  Hủy
                </button>
                <button
                  type="submit"
                  disabled={savingEventMeta}
                  style={{ padding: '0.5rem 1.15rem', background: '#1d4ed8', color: '#ffffff', border: 'none', borderRadius: 8, fontWeight: 700, fontSize: '0.84rem', cursor: savingEventMeta ? 'not-allowed' : 'pointer' }}
                >
                  {savingEventMeta ? 'Đang lưu...' : 'Lưu thay đổi'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {event && (
        <EventBulkImportModal
          eventId={resolvedParams.id}
          eventName={event.event_name}
          isOpen={showImportModal}
          onClose={() => setShowImportModal(false)}
          onSuccess={() => {
            fetchData();
          }}
          initialRole={importRole}
          initialMode={importMode}
          initialDepartmentId={importDeptId}
          departments={departments}
          sessions={sessions}
        />
      )}
    </div>
  );
}
