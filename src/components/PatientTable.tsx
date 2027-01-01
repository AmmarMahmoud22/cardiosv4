import React, {useEffect, useRef, useState, useMemo} from 'react';
import {collection, getDocs, deleteDoc, doc, query, where, limit, startAfter, QueryDocumentSnapshot, DocumentData} from 'firebase/firestore';
import {onAuthStateChanged} from 'firebase/auth';
import {db, auth} from '../lib/firebase';
import {Search, User, AlertTriangle, CheckCircle2, ChevronRight, Stethoscope, Sparkles, Filter, Trash2} from 'lucide-react';
import {useLanguage} from '../context/LanguageContext';
import {useDebouncedValue} from '../hooks/useDebouncedValue';
import {PaginationControls} from './PaginationControls';
import {StaffRole} from '../types/clinic';
import {SHORTCUT_EVENTS} from '../lib/shortcuts';

const SERVER_BATCH_SIZE = 100;

interface Patient {
  id: string;
  doctorId?: string;
  clinicCode?: string;
  name: string;
  nameEn?: string;
  dob: string;
  age?: number;
  gender?: string;
  phone?: string;
  status: string;
  diagnosis?: string;
  riskTier?: string;
  ef?: number;
}

function formatDoctorGreeting(name?: string): string {
  if (!name) return '';
  const cleaned = name.trim().replace(/^(?:د\/|د\.|دكتور\s+|dr\.?\s+)/i, '').trim();
  return cleaned ? `أهلاً بك يا د/ ${cleaned}` : 'أهلاً بك';
}

export default function PatientTable({
  onSelectPatient,
  doctorId = '',
  doctorName,
  staffRole = 'doctor',
  staffName = '',
  activeAlertPatientIds = [],
  onOpenNewPatientModal,
  onPatientDeleted,
  refreshKey = 0
}: {
  onSelectPatient: (id: string) => void;
  doctorId?: string;
  doctorName?: string;
  staffRole?: StaffRole;
  staffName?: string;
  activeAlertPatientIds?: string[];
  onOpenNewPatientModal?: () => void;
  onPatientDeleted?: (id: string) => void;
  refreshKey?: number;
}) {
  const alertPatientSet = useMemo(() => new Set(activeAlertPatientIds), [activeAlertPatientIds]);
  const { language, direction, isRTL } = useLanguage();
  const isReceptionist = staffRole === 'receptionist';
  const [patients, setPatients] = useState<Patient[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Ctrl+K lands here: focus the search box wherever the doctor is.
  useEffect(() => {
    const focusSearch = () => {
      const el = searchInputRef.current;
      if (!el) return;
      el.scrollIntoView({block: 'center'});
      el.focus();
      el.select();
    };
    window.addEventListener(SHORTCUT_EVENTS.focusPatientSearch, focusSearch);
    return () => window.removeEventListener(SHORTCUT_EVENTS.focusPatientSearch, focusSearch);
  }, []);
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 250);
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreServer, setHasMoreServer] = useState(false);
  const [lastDocCursor, setLastDocCursor] = useState<QueryDocumentSnapshot<DocumentData> | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);
  const [deleteTarget, setDeleteTarget] = useState<Patient | null>(null);
  const [authUid, setAuthUid] = useState<string>(() => auth.currentUser?.uid || '');

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setAuthUid(u?.uid || ''));
    return () => unsub();
  }, []);

  useEffect(() => {
    let isCancelled = false;
    const fetchPatients = async () => {
      if (!doctorId || !authUid) {
        setPatients([]);
        setLastDocCursor(null);
        setHasMoreServer(false);
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const clinicQuery = query(
          collection(db, 'patients'),
          where('doctorId', '==', doctorId),
          limit(SERVER_BATCH_SIZE)
        );
        const staffQuery = query(
          collection(db, 'patients'),
          where('staffUids', 'array-contains', authUid),
          limit(SERVER_BATCH_SIZE)
        );
        let querySnapshot;
        try {
          querySnapshot = await getDocs(clinicQuery);
        } catch (err) {
          if (!isReceptionist) throw err;
          // Older patient records may predate the staff link; fall back to the
          // per-document staff list.
          querySnapshot = await getDocs(staffQuery);
        }
        if (isCancelled) return;
        const patientsData = (querySnapshot.docs.map(d => ({id: d.id, ...d.data()})) as Patient[])
          .filter((p) => !isReceptionist || p.doctorId === doctorId);
        setPatients(patientsData);
        const lastVisible = querySnapshot.docs[querySnapshot.docs.length - 1] || null;
        setLastDocCursor(lastVisible);
        setHasMoreServer(querySnapshot.docs.length === SERVER_BATCH_SIZE);
        setCurrentPage(1);
      } catch (err) {
        console.error('Error loading doctor patients:', err);
      } finally {
        if (!isCancelled) setLoading(false);
      }
    };
    fetchPatients();
    return () => {
      isCancelled = true;
    };
  }, [doctorId, refreshKey, isReceptionist, authUid]);

  const handleLoadMoreServer = async () => {
    if (!doctorId || !authUid || !lastDocCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const nextQ = query(
        collection(db, 'patients'),
        where('doctorId', '==', doctorId),
        startAfter(lastDocCursor),
        limit(SERVER_BATCH_SIZE)
      );
      const snap = await getDocs(nextQ);
      const moreData = (snap.docs.map(d => ({id: d.id, ...d.data()})) as Patient[])
        .filter((p) => !isReceptionist || p.doctorId === doctorId);
      setPatients(prev => {
        const existingIds = new Set(prev.map(p => p.id));
        const uniqueNew = moreData.filter(p => !existingIds.has(p.id));
        return [...prev, ...uniqueNew];
      });
      const lastVisible = snap.docs[snap.docs.length - 1] || null;
      setLastDocCursor(lastVisible);
      setHasMoreServer(snap.docs.length === SERVER_BATCH_SIZE);
    } catch (err) {
      console.error('Error loading more patients:', err);
    } finally {
      setLoadingMore(false);
    }
  };

  const handleConfirmDeletePatient = async () => {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    setPatients((prev) => prev.filter((p) => p.id !== target.id));
    try {
      await deleteDoc(doc(db, 'patients', target.id));
      onPatientDeleted?.(target.id);
    } catch (err) {
      console.error('Error deleting patient:', err);
    }
  };

  // Filter patients by Doctor to ensure strict clinical isolation
  const doctorIsolatedPatients = useMemo(
    () => patients.filter(patient => Boolean(doctorId && patient.doctorId === doctorId)),
    [patients, doctorId]
  );

  const filteredPatients = useMemo(() => {
    const q = debouncedSearchTerm.trim().toLowerCase();
    return doctorIsolatedPatients.filter(patient => {
      const matchesSearch =
        !q ||
        patient.name?.toLowerCase().includes(q) ||
        (patient.nameEn && patient.nameEn.toLowerCase().includes(q)) ||
        patient.diagnosis?.toLowerCase().includes(q) ||
        patient.phone?.includes(debouncedSearchTerm.trim()) ||
        patient.id?.toLowerCase().includes(q);

      if (!matchesSearch) return false;

      if (filterStatus === 'alerts') {
        return alertPatientSet.has(patient.id) || patient.status?.includes('تنبيه') || patient.status?.includes('Alert');
      }
      if (filterStatus === 'stable') {
        return patient.status?.includes('مستقر') || patient.status?.includes('Stable');
      }
      if (filterStatus === 'heart-failure') {
        return typeof patient.ef === 'number' && patient.ef > 0 && patient.ef <= 40;
      }

      return true;
    });
  }, [doctorIsolatedPatients, debouncedSearchTerm, filterStatus, alertPatientSet]);

  useEffect(() => {
    setCurrentPage(1);
  }, [debouncedSearchTerm, filterStatus, pageSize]);

  const paginatedPatients = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredPatients.slice(start, start + pageSize);
  }, [filteredPatients, currentPage, pageSize]);

  // A clinic that has never had a patient gets an invitation, not an empty table with a
  // search box and filter chips that can only return nothing.
  const showEmptyClinic = !loading && doctorIsolatedPatients.length === 0;

  return (
    <div className="bg-white p-5 sm:p-6 rounded-2xl border border-slate-200 mt-6 font-sans" dir={direction}>
      {/* Table Header & Search */}
      <div className={`${showEmptyClinic ? 'hidden' : 'flex'} flex-col sm:flex-row sm:items-center justify-between gap-4 mb-5`}>
        <div>
          <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
            <Stethoscope size={18} className="text-slate-400" />
            <span>{isRTL ? 'سجل مرضى عيادة القلب (Active Cardiology Patients)' : 'Cardiology Patient Directory & EHR Records'}</span>
          </h2>
          <p className="text-xs text-slate-400 mt-0.5">
            {isRTL ? 'إدارة السجلات السريرية ومتابعة قراءات الضغط والروشتات الذكية' : 'Clinical records management, BP monitoring, and smart prescriptions'}
          </p>
        </div>

        {/* Search Bar */}
        <div className="relative min-w-[260px]">
          <Search size={16} className={`absolute ${isRTL ? 'right-3.5' : 'left-3.5'} top-3 text-slate-400`} />
          <input
            ref={searchInputRef}
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder={isRTL ? 'بحث بالاسم أو التشخيص أو الهاتف...' : 'Search by name, diagnosis or phone...'}
            className={`w-full ${isRTL ? 'pr-10 pl-14' : 'pl-10 pr-14'} py-2 text-xs bg-white border border-slate-200 rounded-lg focus:ring-1 focus:ring-emerald-600 focus:border-emerald-600 transition-colors`}
          />
          <kbd
            className={`absolute ${isRTL ? 'left-2' : 'right-2'} top-2 hidden sm:flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-mono text-slate-400 bg-slate-50 border border-slate-200 rounded`}
            title={isRTL ? 'Ctrl+K لفتح البحث' : 'Ctrl+K to focus search'}
          >
            Ctrl K
          </kbd>
        </div>
      </div>

      {/* Filter Chips */}
      <div className={`${showEmptyClinic ? 'hidden' : 'flex'} flex-wrap items-center gap-1.5 mb-4`}>
        {[
          {key: 'all', label: isRTL ? 'كل المرضى' : 'All Patients', count: doctorIsolatedPatients.length},
          {key: 'alerts', label: isRTL ? 'تنبيهات الضغط' : 'BP Alerts', count: doctorIsolatedPatients.filter(p => alertPatientSet.has(p.id) || p.status?.includes('تنبيه') || p.status?.includes('Alert')).length},
          {key: 'stable', label: isRTL ? 'الحالات المستقرة' : 'Stable', count: null},
          {key: 'heart-failure', label: isRTL ? 'قصور عضلة القلب (HFrEF)' : 'Heart Failure', count: null}
        ].map(chip => (
          <button
            key={chip.key}
            onClick={() => setFilterStatus(chip.key)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
              filterStatus === chip.key
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            {chip.label}{chip.count !== null ? ` (${chip.count})` : ''}
          </button>
        ))}
      </div>

      {/* First-patient invitation: the only thing a brand-new clinic needs to see */}
      {showEmptyClinic && (
        <div className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/70 px-6 py-12 text-center">
          <div className="w-14 h-14 rounded-2xl bg-white border border-slate-200 text-teal-600 flex items-center justify-center mx-auto mb-4">
            <Stethoscope size={26} />
          </div>
          <h3 className="text-lg font-black text-slate-900">
            {isReceptionist
              ? `أهلاً بك يا ${staffName || 'طاقم العيادة'}`
              : doctorName
              ? formatDoctorGreeting(doctorName)
              : isRTL
              ? 'سجل عيادتك جاهز'
              : 'Your clinic record is ready'}
          </h3>
          <p className="text-sm text-slate-500 leading-relaxed max-w-md mx-auto mt-2">
            {isReceptionist
              ? 'لا يوجد مرضى مسجلين في عيادة الطبيب بعد. أضف أول مريض من زر «مريض جديد» وكل مرضى العيادة بيظهروا هنا.'
              : 'عيادتك لسه فاضية وكل حاجة جاهزة لأول مريض. أول ملف تفتحه هتلاقي فيه السجل القلبي وقراءات الضغط والروشتة والتحاليل.'}
          </p>
          {onOpenNewPatientModal && (
            <button
              onClick={onOpenNewPatientModal}
              className="mt-6 px-5 py-3 bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold rounded-xl inline-flex items-center gap-2 shadow-xs transition-colors cursor-pointer"
            >
              <Sparkles size={16} />
              <span>أضف أول مريض</span>
            </button>
          )}
          <p className="text-[11px] text-slate-400 mt-4">
            بعد الإضافة هيظهر هنا كارت المريض ورقم ملفه ومتابعة قراءات الضغط.
          </p>
        </div>
      )}

      {/* Desktop / Tablet Table View (hidden on mobile) */}
      <div className={`${showEmptyClinic ? 'hidden' : 'hidden md:block'} overflow-x-auto`}>
        <table className={`w-full ${isRTL ? 'text-right' : 'text-left'} text-xs`}>
          <thead>
            <tr className="text-slate-500 border-b border-slate-200 text-[11px] font-medium">
              <th className={`pb-3 ${isRTL ? 'pr-2' : 'pl-2'}`}>{isRTL ? 'المريض والسن' : 'Patient & Age'}</th>
              <th className="pb-3">{isRTL ? 'التشخيص القلبي' : 'Cardiovascular Diagnosis'}</th>
              <th className="pb-3 text-center">{isRTL ? 'كفاءة القلب (EF%)' : 'Cardiac EF%'}</th>
              <th className="pb-3">{isRTL ? 'الحالة والمتابعة' : 'Status & Follow-up'}</th>
              <th className={`pb-3 ${isRTL ? 'text-left pl-2' : 'text-right pr-2'}`}>{isRTL ? 'الإجراء السريري' : 'Action'}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {paginatedPatients.map((patient) => {
              const isAlert = alertPatientSet.has(patient.id) || patient.status?.includes('تنبيه') || patient.status?.includes('Alert');
              const displayName = (language === 'en' && patient.nameEn) ? patient.nameEn : patient.name;
              return (
                <tr key={patient.id} className="hover:bg-slate-50/80 transition-colors group">
                  <td className={`py-3.5 ${isRTL ? 'pr-2' : 'pl-2'}`}>
                    <div className="flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center">
                        <User size={16} />
                      </div>
                      <div>
                        <div className="font-medium text-slate-900">
                          {displayName}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {patient.dob} {patient.gender ? `• ${patient.gender}` : ''}
                        </div>
                      </div>
                    </div>
                  </td>
                  <td className="py-3.5 max-w-xs text-slate-600">
                    <span className="line-clamp-1 font-medium">
                      {patient.diagnosis || (isRTL ? 'فحص دوري ومتابعة ضغط' : 'Routine exam & BP monitoring')}
                    </span>
                    {patient.riskTier && (
                      <span className="text-[10px] text-red-600 font-bold block mt-0.5">
                        {patient.riskTier}
                      </span>
                    )}
                  </td>
                  <td className="py-3.5 text-center font-mono font-bold">
                    {patient.ef ? (
                      <span
                        className={`font-mono text-xs font-medium ${
                          patient.ef <= 40
                            ? 'text-red-600'
                            : patient.ef < 50
                            ? 'text-amber-600'
                            : 'text-slate-700'
                        }`}
                        title={patient.ef <= 40 ? 'HFrEF' : patient.ef < 50 ? 'HFmrEF' : 'HFpEF / Normal'}
                      >
                        {patient.ef}%
                      </span>
                    ) : (
                      <span className="text-slate-300">-</span>
                    )}
                  </td>
                  <td className="py-3.5">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600">
                      <span className={`w-1.5 h-1.5 rounded-full ${isAlert ? 'bg-red-500' : 'bg-emerald-500'}`} />
                      <span>{patient.status}</span>
                    </span>
                  </td>
                  <td className={`py-3.5 ${isRTL ? 'text-left pl-2' : 'text-right pr-2'}`}>
                    <div className="inline-flex items-center gap-1.5">
                      <button
                        onClick={() => onSelectPatient(patient.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-700 font-medium rounded-lg transition-colors text-xs border border-slate-200 cursor-pointer"
                      >
                        <span>{isRTL ? 'الملف السريري' : 'Clinical Profile'}</span>
                        <ChevronRight size={14} className={isRTL ? 'transform -scale-x-100' : ''} />
                      </button>
                      {!isReceptionist && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(patient)}
                          className="p-1.5 text-slate-300 hover:text-rose-600 transition-colors cursor-pointer"
                          title={isRTL ? 'حذف ملف المريض' : 'Delete patient'}
                        >
                          <Trash2 size={15} />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {filteredPatients.length === 0 && !loading && (
              <tr>
                <td colSpan={5} className="py-12 text-center">
                  {doctorIsolatedPatients.length > 0 ? (
                    <div className="max-w-md mx-auto space-y-3 p-5 bg-white border border-dashed border-slate-200 rounded-xl">
                      <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                        <Filter size={22} />
                      </div>
                      <h3 className="font-semibold text-sm text-slate-900">
                        {isRTL ? 'لا توجد حالات مطابقة للتصفية أو البحث الحالي' : 'No matching patients for current filter'}
                      </h3>
                      <p className="text-xs text-slate-500 leading-relaxed max-w-sm mx-auto">
                        {isRTL
                          ? `يوجد ${doctorIsolatedPatients.length} مريض في سجل عيادتك، لكن لا توجد نتائج مطابقة لهذا الفلتر.`
                          : `You have ${doctorIsolatedPatients.length} patients in your clinic, but none match this filter.`}
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          setFilterStatus('all');
                          setSearchTerm('');
                        }}
                        className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
                      >
                        {isRTL ? 'عرض كل المرضى' : 'Show All Patients'}
                      </button>
                    </div>
                  ) : (
                    <div className="max-w-md mx-auto space-y-3 p-4 bg-white border border-dashed border-slate-200 rounded-xl">
                      <div className="w-10 h-10 rounded-full bg-slate-100 text-slate-500 flex items-center justify-center mx-auto">
                        <Stethoscope size={24} />
                      </div>
                      <h3 className="font-semibold text-sm text-slate-900">
                        {isReceptionist
                          ? `أهلاً بك يا ${staffName || 'طاقم العيادة'}`
                          : doctorName
                          ? formatDoctorGreeting(doctorName)
                          : 'سجل عيادتك الطبية المعزولة'}
                      </h3>
                      <p className="text-xs text-slate-500 leading-relaxed max-w-sm mx-auto">
                        {isReceptionist
                          ? 'لا يوجد مرضى مسجلين في عيادة الطبيب بعد. تقدر تضيف مريض جديد من زر «مريض جديد»، وكل مرضى العيادة بيظهروا هنا.'
                          : 'لا يوجد مرضى مسجلين في حسابك السريري بعد. سجل عيادتك معزول تماماً ومحمي ولا يستطيع أي طبيب آخر بالمنصة الإطلاع عليه.'}
                      </p>
                      {onOpenNewPatientModal && (
                        <button
                          onClick={onOpenNewPatientModal}
                          className="px-4 py-2 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Sparkles size={14} className="text-blue-200" />
                          <span>فتح أول ملف مريض في عيادتك الآن</span>
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Mobile Card View (< md) */}
      <div className={`${showEmptyClinic ? 'hidden' : 'block'} md:hidden divide-y divide-slate-100`}>
        {paginatedPatients.map((patient) => {
          const isAlert = alertPatientSet.has(patient.id) || patient.status?.includes('تنبيه') || patient.status?.includes('Alert');
          return (
            <div key={patient.id} className="py-4 first:pt-0 last:pb-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="font-semibold text-sm text-slate-900 truncate">
                    {patient.name}
                  </h3>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {patient.dob}{patient.gender ? ` • ${patient.gender}` : ''}{patient.phone ? ` • ${patient.phone}` : ''}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 shrink-0 pt-0.5">
                  <span className={`w-1.5 h-1.5 rounded-full ${isAlert ? 'bg-red-500' : 'bg-emerald-500'}`} />
                  {isAlert ? 'تنبيه ضغط' : 'مستقر'}
                </span>
              </div>

              <div className="flex items-start justify-between gap-3 mt-2">
                <div className="min-w-0">
                  <p className="text-xs text-slate-700 leading-relaxed">
                    {patient.diagnosis || 'فحص دوري ومتابعة ضغط'}
                  </p>
                  {patient.riskTier && (
                    <p className="text-[11px] text-red-600 mt-0.5">{patient.riskTier}</p>
                  )}
                </div>
                {patient.ef && (
                  <span
                    className={`text-xs font-mono font-medium shrink-0 ${
                      patient.ef <= 40
                        ? 'text-red-600'
                        : patient.ef < 50
                        ? 'text-amber-600'
                        : 'text-slate-600'
                    }`}
                  >
                    EF {patient.ef}%
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-2 mt-2">
                <button
                  onClick={() => onSelectPatient(patient.id)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:text-emerald-800 py-1"
                >
                  <span>فتح الملف السريري</span>
                  <ChevronRight size={14} className="transform -scale-x-100" />
                </button>
                {!isReceptionist && (
                  <button
                    type="button"
                    onClick={() => setDeleteTarget(patient)}
                    className="p-1.5 text-slate-300 hover:text-rose-600 transition-colors"
                    title="حذف ملف المريض"
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
            </div>
          );
        })}

        {filteredPatients.length === 0 && !loading && (
          doctorIsolatedPatients.length > 0 ? (
            <div className="py-6 text-center space-y-2">
              <h3 className="font-semibold text-sm text-slate-900">
                {isRTL ? 'لا توجد حالات مطابقة للتصفية الحالية' : 'No matching patients'}
              </h3>
              <p className="text-xs text-slate-500">
                {isRTL
                  ? `يوجد ${doctorIsolatedPatients.length} مريض بالعيادة، لكن لا توجد نتائج لهذا الفلتر.`
                  : `${doctorIsolatedPatients.length} patients exist in your clinic.`}
              </p>
              <button
                type="button"
                onClick={() => {
                  setFilterStatus('all');
                  setSearchTerm('');
                }}
                className="px-3 py-1.5 border border-slate-200 text-slate-700 text-xs font-medium rounded-lg cursor-pointer"
              >
                {isRTL ? 'عرض كل المرضى' : 'Show All Patients'}
              </button>
            </div>
          ) : (
            <div className="py-6 text-center space-y-2">
              <h3 className="font-semibold text-sm text-slate-900">
                {isReceptionist
                  ? `أهلاً بك يا ${staffName || 'طاقم العيادة'}`
                  : doctorName
                  ? formatDoctorGreeting(doctorName)
                  : 'سجل عيادتك الطبية المعزولة'}
              </h3>
              <p className="text-xs text-slate-500 leading-relaxed">
                {isReceptionist
                  ? 'لا يوجد مرضى مسجلين في عيادة الطبيب بعد. يمكنك إضافة مريض جديد للبدء.'
                  : 'لا يوجد مرضى مسجلين في حسابك السريري بعد. يمكنك إضافة مريض جديد للبدء.'}
              </p>
              {onOpenNewPatientModal && (
                <button
                  onClick={onOpenNewPatientModal}
                  className="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white text-xs font-medium rounded-lg transition-colors cursor-pointer"
                >
                  إضافة أول مريض الآن
                </button>
              )}
            </div>
          )
        )}
      </div>

      {/* Pagination Controls */}
      {!showEmptyClinic && (
      <PaginationControls
        currentPage={currentPage}
        totalItems={filteredPatients.length}
        pageSize={pageSize}
        onPageChange={setCurrentPage}
        onPageSizeChange={setPageSize}
        hasMoreServer={hasMoreServer}
        loadingMoreServer={loadingMore}
        onLoadMoreServer={handleLoadMoreServer}
        itemLabelAr="مريض"
        itemLabelEn="patients"
      />
      )}

      {/* Delete Patient Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4">
            <div className="flex items-center gap-3 text-rose-600">
              <div className="w-10 h-10 rounded-xl bg-rose-100 flex items-center justify-center">
                <AlertTriangle size={20} />
              </div>
              <h3 className="text-base font-black text-slate-900">
                {isRTL ? 'تأكيد حذف ملف المريض' : 'Confirm Delete Patient'}
              </h3>
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              {isRTL
                ? `هل أنت متأكد من حذف ملف المريض "${deleteTarget.name}" نهائياً من سجل عيادتك؟`
                : `Are you sure you want to delete "${deleteTarget.name}"?`}
            </p>
            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold cursor-pointer"
              >
                {isRTL ? 'إلغاء' : 'Cancel'}
              </button>
              <button
                type="button"
                onClick={handleConfirmDeletePatient}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
              >
                {isRTL ? 'تأكيد الحذف' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
