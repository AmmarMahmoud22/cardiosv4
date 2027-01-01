import React, {useState, useEffect, useRef} from 'react';
import {addDoc, collection, query, orderBy, onSnapshot, doc, getDoc, updateDoc} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {isAbnormalBp} from '../lib/vitalsAlerts';
import {isNoteShortcut, isTypingTarget, SHORTCUT_EVENTS} from '../lib/shortcuts';
import {describeWriteError} from '../lib/writeDiagnostics';
import {LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer} from 'recharts';
import {
  QrCode,
  Sparkles,
  HeartPulse,
  Activity,
  Pill,
  Printer,
  ShieldCheck,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Phone,
  FileSpreadsheet,
  Check,
  Plus,
  Trash2,
  Stethoscope,
  Info,
  Lock,
  ShieldAlert,
  Calculator,
  FlaskConical
} from 'lucide-react';
import NewLabOrderModal from './NewLabOrderModal';
import LabResultsModal from './LabResultsModal';
import CardiologyReport from './CardiologyReport';
import GeminiChat from './GeminiChat';
import Chat from './Chat';
import ReferralModal from './ReferralModal';
import BillingModal from './BillingModal';
import PatientQRCardModal from './PatientQRCardModal';
import ClinicalCalculatorsModal from './ClinicalCalculatorsModal';
import PatientAttachmentsPanel from './PatientAttachmentsPanel';
import { useLanguage, LanguageSwitcher } from '../context/LanguageContext';
import { StaffRole } from '../types/clinic';

const COMMON_CARDIOLOGY_MEDS = [
  {name: 'Bisoprolol (Concor)', dose: '5 mg', timing: 'صباحاً بعد الإفطار'},
  {name: 'Atorvastatin (Lipitor)', dose: '40 mg', timing: 'مساءً قبل النوم'},
  {name: 'Aspirin Protect', dose: '81 mg', timing: 'بعد وجبة الغداء'},
  {name: 'Perindopril (Coversyl)', dose: '5 mg', timing: 'صباحاً'},
  {name: 'Amlodipine (Norvasc)', dose: '5 mg', timing: 'ظهراً'},
  {name: 'Valsartan (Tareg)', dose: '160 mg', timing: 'صباحاً'},
  {name: 'Apixaban (Eliquis)', dose: '5 mg', timing: 'كل 12 ساعة'},
  {name: 'Sacubitril/Valsartan (Entresto)', dose: '49/51 mg', timing: 'مرتين يومياً'},
  {name: 'Empagliflozin (Jardiance)', dose: '10 mg', timing: 'صباحاً'},
  {name: 'Spironolactone (Aldactone)', dose: '25 mg', timing: 'بعد الإفطار'},
  {name: 'Clopidogrel (Plavix)', dose: '75 mg', timing: 'يومياً'}
];

export default function PatientProfile({
  patientId,
  onBack,
  isAiBlocked = false,
  aiBlockedReason,
  doctorId = '',
  doctorName = '',
  clinicName = '',
  clinicPhone = '',
  specialty = '',
  staffRole = 'doctor',
  staffName = '',
  staffUids = [],
  dashboardAlert = null
}: {
  patientId: string;
  onBack: () => void;
  isAiBlocked?: boolean;
  aiBlockedReason?: string;
  doctorId?: string;
  doctorName?: string;
  clinicName?: string;
  clinicPhone?: string;
  specialty?: string;
  staffRole?: StaffRole;
  staffName?: string;
  staffUids?: string[];
  /** The dashboard's newest unacknowledged alert for this patient, if it has one. */
  dashboardAlert?: any;
}) {
  const { language, direction, isRTL, t } = useLanguage();
  const isReceptionist = staffRole === 'receptionist';
  const [patient, setPatient] = useState<any>(null);
  const [medications, setMedications] = useState<{name: string, dosage: string, instructions?: string, reminderTime?: string}[]>([]);
  const [medTime, setMedTime] = useState('');
  const [vitals, setVitals] = useState<{timestamp: string, systolic: number, diastolic: number, heartRate?: number}[]>([]);
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [heartRate, setHeartRate] = useState('');
  const [savingRx, setSavingRx] = useState(false);
  const [rxSyncSuccess, setRxSyncSuccess] = useState(false);
  const [rxError, setRxError] = useState('');
  const [diagText, setDiagText] = useState('');

  // New med inputs
  const [medName, setMedName] = useState('');
  const [medDosage, setMedDosage] = useState('');
  const [medInstructions, setMedInstructions] = useState('');

  // Modals & triggers
  const [showLabModal, setShowLabModal] = useState(false);
  const [showNewLabOrderModal, setShowNewLabOrderModal] = useState(false);
  const [labOrderToast, setLabOrderToast] = useState('');
  const [showReferralModal, setShowReferralModal] = useState(false);
  const [showBillingModal, setShowBillingModal] = useState(false);
  const [showQRCard, setShowQRCard] = useState(false);
  const [showCalcModal, setShowCalcModal] = useState(false);
  const [aiTrigger, setAiTrigger] = useState(0);
  const [aiAutoSend, setAiAutoSend] = useState<{ id: number; text: string } | null>(null);
  const [quickMedFeedback, setQuickMedFeedback] = useState('');
  // A reading the doctor typed in this file has no dashboard alert behind it, so the
  // acknowledge button hides the banner for that reading instead of writing to a doc
  // that does not exist.
  const [ackedReadingAt, setAckedReadingAt] = useState('');
  // While the red alert is on screen the floating AI button steps aside, so neither
  // covers the other on a phone.
  const alertBannerRef = useRef<HTMLDivElement | null>(null);
  const [alertBannerOnScreen, setAlertBannerOnScreen] = useState(false);

  // Load Patient Document
  useEffect(() => {
    const fetchPatient = async () => {
      const docRef = doc(db, 'patients', patientId);
      const docSnap = await getDoc(docRef);
      if (docSnap.exists()) {
        setPatient({id: docSnap.id, ...docSnap.data()});
      }
    };
    fetchPatient();
  }, [patientId]);

  // Real-time Vitals
  useEffect(() => {
    const q = query(collection(db, 'patients', patientId, 'vitals'), orderBy('timestamp', 'asc'));
    return onSnapshot(q, (snapshot) => {
      setVitals(snapshot.docs.map(d => ({...d.data()})) as any);
    });
  }, [patientId]);

  // Real-time synchronization of prescribed medications
  useEffect(() => {
    const qRx = query(
      collection(db, 'patients', patientId, 'prescriptions'),
      orderBy('createdAt', 'desc')
    );
    const unsub = onSnapshot(qRx, (snap) => {
      if (!snap.empty) {
        const latest = snap.docs[0].data();
        if (latest.medications && Array.isArray(latest.medications) && latest.medications.length > 0) {
          setMedications(latest.medications);
        }
      }
    });
    return unsub;
  }, [patientId]);

  // Keep the floating AI button off the red alert while the alert is visible.
  // Declared before the early return so the hook order never changes.
  useEffect(() => {
    const el = alertBannerRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setAlertBannerOnScreen(false);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => setAlertBannerOnScreen(entries.some((entry) => entry.isIntersecting)),
      {threshold: 0.15}
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [vitals, dashboardAlert, ackedReadingAt]);

  // Ctrl+N writes a new clinical note for the patient whose file is open.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) return;
      if (isNoteShortcut(event)) {
        event.preventDefault();
        window.dispatchEvent(new Event(SHORTCUT_EVENTS.newClinicalNote));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const saveVital = async () => {
    if (systolic && diastolic) {
      await addDoc(collection(db, 'patients', patientId, 'vitals'), {
        systolic: Number(systolic),
        diastolic: Number(diastolic),
        heartRate: heartRate ? Number(heartRate) : 72,
        timestamp: new Date().toISOString()
      });
      setSystolic('');
      setDiastolic('');
      setHeartRate('');
    }
  };

  const addMedication = () => {
    if (medName.trim() && medDosage.trim()) {
      const newMed = {
        name: medName.trim(),
        dosage: medDosage.trim(),
        instructions: medInstructions.trim() || 'قرص يومياً حسب الإرشاد الطبي',
        ...(medTime ? {reminderTime: medTime} : {})
      };
      setMedications([...medications, newMed]);
      setMedName('');
      setMedDosage('');
      setMedInstructions('');
      setMedTime('');
    }
  };

  const removeMedication = (idx: number) => {
    setMedications(medications.filter((_, i) => i !== idx));
  };

  const selectPresetMed = (med: typeof COMMON_CARDIOLOGY_MEDS[0]) => {
    const alreadyAdded = medications.some(
      (m) => m.name.toLowerCase() === med.name.toLowerCase() && m.dosage.toLowerCase() === med.dose.toLowerCase()
    );
    if (alreadyAdded) {
      setQuickMedFeedback(`الدواء ${med.name} (${med.dose}) مضاف بالفعل في الروشتة.`);
      setTimeout(() => setQuickMedFeedback(''), 2500);
      return;
    }
    setMedications((prev) => [
      ...prev,
      {
        name: med.name,
        dosage: med.dose,
        instructions: med.timing
      }
    ]);
    setQuickMedFeedback(`تمت إضافة ${med.name} (${med.dose}) إلى الروشتة مباشرة.`);
    setTimeout(() => setQuickMedFeedback(''), 2500);
  };

  const savePrescription = async () => {
    setSavingRx(true);
    setRxError('');
    try {
      await addDoc(collection(db, 'patients', patientId, 'prescriptions'), {
        medications,
        createdAt: new Date().toISOString()
      });
      setRxSyncSuccess(true);
      setTimeout(() => setRxSyncSuccess(false), 3000);
    } catch (error) {
      console.error('Error saving prescription:', error);
      setRxError('تعذر حفظ الروشتة، يرجى المحاولة ثانية. [' + (await describeWriteError(error, patientId)) + ']');
    } finally {
      setSavingRx(false);
    }
  };

  if (!patient) {
    return (
      <div className="min-h-[500px] flex items-center justify-center p-8">
        <div className="flex items-center gap-3 text-slate-500 text-sm font-semibold">
          <Activity size={24} className="text-blue-600 animate-spin" />
          <span>جاري تحميل السجل الطبي للقلب...</span>
        </div>
      </div>
    );
  }

  const latestVital = vitals.length > 0 ? vitals[vitals.length - 1] : null;
  const isHighBP = latestVital && (latestVital.systolic >= 140 || latestVital.diastolic >= 90);

  // Red alert inside the patient file. The dashboard's live alert (same rule, same
  // records) wins; the file's own latest reading is the fallback so a reading logged
  // here is never silently in range.
  const localAlertActive =
    Boolean(latestVital) &&
    isAbnormalBp(latestVital) &&
    String((latestVital as any).timestamp || '') !== ackedReadingAt;
  const activeAlert = dashboardAlert || (localAlertActive ? latestVital : null);
  const alertSystolic = activeAlert ? Number(activeAlert.systolic) : 0;
  const alertDiastolic = activeAlert ? Number(activeAlert.diastolic) : 0;
  const alertIsLow = activeAlert ? alertSystolic < 90 || alertDiastolic < 60 : false;

  const displaySystolic = activeAlert ? alertSystolic : latestVital ? Number(latestVital.systolic) : 0;
  const displayDiastolic = activeAlert ? alertDiastolic : latestVital ? Number(latestVital.diastolic) : 0;
  const displayHeartRate = latestVital?.heartRate ? Number(latestVital.heartRate) : null;
  const displayReadingAt = activeAlert?.timestamp || (latestVital as any)?.timestamp || '';

  const acknowledgeInFile = async () => {
    if (dashboardAlert?.id) {
      try {
        await updateDoc(doc(db, 'vitals', String(dashboardAlert.id)), {status: 'acknowledged'});
      } catch {
        /* the dashboard listener will drop it once the write lands */
      }
      return;
    }
    setAckedReadingAt(String((latestVital as any)?.timestamp || ''));
  };

  const readingAgeText = (() => {
    if (!displayReadingAt) return '';
    const when = new Date(String(displayReadingAt));
    if (isNaN(when.getTime())) return '';
    const minutes = Math.max(0, Math.round((Date.now() - when.getTime()) / 60000));
    if (minutes < 60) return isRTL ? `منذ ${minutes} دقيقة` : `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return isRTL ? `منذ ${hours} ساعة` : `${hours} h ago`;
    const days = Math.round(hours / 24);
    return isRTL ? `منذ ${days} يوم` : `${days} d ago`;
  })();

  const patientDisplayName = (language === 'en' && patient.nameEn) ? patient.nameEn : patient.name;

  return (
    <div className="p-4 sm:p-6 pb-24 space-y-6 max-w-7xl mx-auto font-sans" dir={direction}>
      {/* Top Clinical Header & Actions */}
      <div className="bg-white rounded-3xl p-5 shadow-sm border border-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div className="flex items-center gap-3">
            <button
              onClick={onBack}
              className="p-2 bg-slate-100 hover:bg-slate-200 rounded-2xl text-slate-700 transition-colors cursor-pointer"
              title={t('backToDashboard')}
            >
              <ArrowLeft size={18} className={isRTL ? 'transform -scale-x-100' : ''} />
            </button>
            <div>
              <div className="flex items-center gap-2.5">
                <h1 className="text-xl sm:text-2xl font-black text-slate-900">
                  {(language === 'en' && patient.nameEn) ? patient.nameEn : patient.name}
                </h1>
                <span className={`text-[11px] font-bold px-2.5 py-0.5 rounded-full ${
                  patient.status?.includes('تنبيه') || patient.status?.includes('Alert')
                    ? 'bg-red-100 text-red-800 border border-red-200'
                    : 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                }`}>
                  {patient.status || t('active')}
                </span>
              </div>
              <p className="text-xs text-slate-500 mt-1 flex items-center gap-3">
                <span>{isRTL ? `تاريخ الميلاد: ${patient.dob || '—'} (${patient.age || '—'} سنة)` : `DOB: ${patient.dob || '—'} (${patient.age || '—'} yo)`}</span>
                <span>• {t('phone')}: {patient.phone || 'غير مسجل'}</span>
                {(clinicPhone || patient.doctorPhone || patient.clinicPhone) && (
                  <span>• {isRTL ? 'خط العيادة:' : 'Clinic Hotline:'} <strong className="text-blue-600 font-mono">{clinicPhone || patient.doctorPhone || patient.clinicPhone}</strong></span>
                )}
              </p>
            </div>
          </div>

          {/* Action Buttons */}
          <div className="flex flex-wrap items-center gap-2.5">
            <LanguageSwitcher />

            {!isReceptionist && (
              <>
                <button
                  onClick={() => setAiTrigger(prev => prev + 1)}
                  className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl shadow-sm text-xs font-bold transition-all active:scale-95 cursor-pointer ${
                    isAiBlocked
                      ? 'bg-red-900/80 hover:bg-red-900 text-red-200 border border-red-500/50'
                      : 'bg-gradient-to-r from-emerald-600 via-teal-600 to-blue-700 hover:from-emerald-700 hover:to-blue-800 text-white'
                  }`}
                >
                  <Sparkles size={16} className={isAiBlocked ? 'text-red-300' : 'text-amber-300 animate-pulse'} />
                  <span>{isAiBlocked ? (isRTL ? 'مستشار الذكاء الاصطناعي (مغلق إدارياً)' : 'Cardio AI (Blocked)') : (isRTL ? 'مستشار الذكاء الاصطناعي للحالة (Cardio AI)' : 'Cardio AI Case Assistant')}</span>
                </button>

                <button
                  onClick={() => setShowCalcModal(true)}
                  className="flex items-center gap-2 px-4 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-900 border border-blue-200 rounded-2xl shadow-xs text-xs font-bold transition-all active:scale-95 cursor-pointer"
                >
                  <Calculator size={16} className="text-blue-600" />
                  <span>{t('clinicalCalculators')}</span>
                </button>

                <button
                  onClick={() => setShowNewLabOrderModal(true)}
                  className="flex items-center gap-2 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white rounded-2xl shadow-sm text-xs font-bold transition-all active:scale-95 cursor-pointer"
                >
                  <FlaskConical size={16} />
                  <span>طلب تحليل للمعمل</span>
                </button>
              </>
            )}

            {/* Smart QR Card */}
            <button
              onClick={() => setShowQRCard(true)}
              className="flex items-center gap-2 px-4 py-2.5 bg-gradient-to-r from-blue-700 to-indigo-700 hover:from-blue-800 hover:to-indigo-800 text-white rounded-2xl shadow-sm text-xs font-bold transition-all active:scale-95 cursor-pointer"
            >
              <QrCode size={16} />
              <span>كارت المريض الذكي (QR Portal)</span>
            </button>
          </div>
        </div>

        {/* Clinical Dossier Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 border-t border-slate-100 text-xs">
          <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block mb-1">التشخيص القلبي الأساسي:</span>
            <span className="font-bold text-slate-800 leading-snug block">
              {patient.diagnosis || 'ارتفاع ضغط الدم ومتابعة القلب والشرايين'}
            </span>
          </div>

          <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block mb-1">فئة الخطورة القلبية (CV Risk):</span>
            <span className="font-bold text-red-700 leading-snug block">
              {patient.riskTier || 'عالي الخطورة (Very High Risk)'}
            </span>
          </div>

          <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block mb-1">كفاءة عضلة القلب (LVEF):</span>
            <span className="font-bold text-blue-700 text-base font-mono block">
              {patient.ef || 55}%
              <span className="text-[11px] font-normal text-slate-500 mr-1.5">
                {patient.ef && patient.ef < 40 ? '(قصور HFrEF)' : '(كفاءة مقبولة)'}
              </span>
            </span>
          </div>

          <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200/80">
            <span className="text-slate-400 block mb-1">الضغط المستهدف (Target BP):</span>
            <span className="font-bold text-emerald-700 font-mono text-base block">
              {patient.targetBP || '< 130/80 mmHg'}
            </span>
          </div>
        </div>
      </div>

      {/* Sticky identity bar: the patient's name and latest blood pressure stay on
          screen while the doctor scrolls the file. */}
      <div className="sticky top-0 z-30 bg-white/95 backdrop-blur border border-slate-200 rounded-2xl shadow-sm px-3 sm:px-4 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] sm:text-xs">
          <button
            onClick={onBack}
            className="p-1.5 bg-slate-100 hover:bg-slate-200 rounded-xl text-slate-700 transition-colors shrink-0 cursor-pointer"
            title={t('backToDashboard')}
          >
            <ArrowLeft size={14} className={isRTL ? 'transform -scale-x-100' : ''} />
          </button>
          <span className="font-black text-slate-900 truncate max-w-[45vw]">{patientDisplayName}</span>
          {patient.age ? (
            <span className="text-slate-500">{`${patient.age} ${isRTL ? 'سنة' : 'yo'}`}</span>
          ) : null}
          <span
            className={`inline-flex items-center gap-1.5 font-bold px-2 py-0.5 rounded-full border ${
              activeAlert
                ? 'bg-red-50 text-red-700 border-red-200'
                : latestVital
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                : 'bg-slate-50 text-slate-600 border-slate-200'
            }`}
          >
            <HeartPulse size={12} />
            {latestVital || activeAlert ? (
              <span className="font-mono">{displaySystolic}/{displayDiastolic}</span>
            ) : (
              <span>{isRTL ? 'لا قراءات' : 'No readings'}</span>
            )}
            <span className="font-normal">mmHg</span>
          </span>
          {displayHeartRate ? (
            <span className="text-slate-500">
              {isRTL ? 'النبض' : 'HR'} <b className="font-mono text-slate-700">{displayHeartRate}</b>
            </span>
          ) : null}
          {readingAgeText && <span className="text-slate-400">{readingAgeText}</span>}
          {patient.diagnosis && (
            <span className="ms-auto hidden sm:inline text-slate-400 truncate max-w-[32vw]">{patient.diagnosis}</span>
          )}
        </div>
      </div>

      {/* Last reading out of range: the same alert the dashboard counts, shown here */}
      {activeAlert && (
        <div
          ref={alertBannerRef}
          role="alert"
          className="bg-red-600 text-white rounded-3xl p-4 sm:p-5 shadow-lg flex flex-wrap items-center justify-between gap-3"
        >
          <div className="flex items-start gap-3">
            <span className="w-10 h-10 rounded-2xl bg-white/15 flex items-center justify-center shrink-0">
              <AlertTriangle size={20} />
            </span>
            <div>
              <p className="text-sm font-black">
                {alertIsLow ? 'آخر قراءة ضغط منخفضة' : 'آخر قراءة ضغط مرتفعة'}:{' '}
                <span className="font-mono">{alertSystolic}/{alertDiastolic}</span> mmHg
              </p>
              <p className="text-[11px] text-red-100 mt-0.5 leading-relaxed">
                {readingAgeText ? `${readingAgeText} • ` : ''}
                {isRTL ? 'القراءة خارج النطاق المستهدف' : 'Outside the target range'}
                {patient.targetBP ? ` (${patient.targetBP})` : ''}
                {isRTL ? ' — تحتاج مراجعة' : ' — needs review'}
              </p>
            </div>
          </div>
          <button
            onClick={acknowledgeInFile}
            className="px-3.5 py-2 bg-white text-red-700 rounded-xl text-xs font-black hover:bg-red-50 transition-colors shrink-0 cursor-pointer"
          >
            {isRTL ? 'تأكيد المراجعة' : 'Acknowledge'}
          </button>
        </div>
      )}

      {/* AI Blocked Governance Warning Banner in Patient File */}
      {isAiBlocked && (
        <div className="bg-red-50 border-2 border-red-300 rounded-3xl p-4 sm:p-5 shadow-xs flex items-center justify-between gap-3 text-red-900 animate-in fade-in">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-red-100 text-red-600 flex items-center justify-center shrink-0 border border-red-200 shadow-xs">
              <ShieldAlert size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-black text-red-950">خدمة الذكاء الاصطناعي موقوفة للعيادة</h3>
                <span className="text-[10px] bg-red-200 text-red-800 font-mono font-bold px-2 py-0.5 rounded-full">AI Blocked</span>
              </div>
              <p className="text-xs text-red-700 mt-0.5 leading-relaxed">
                {aiBlockedReason || 'تم إيقاف صلاحية الاستعلامات الذكية وفحص التعارضات لهذه العيادة من قِبل المشرف العام (Super Admin).'}
              </p>
            </div>
          </div>
          <span className="text-xs bg-red-600 text-white font-bold px-3 py-1.5 rounded-xl shrink-0">
            مغلق إدارياً
          </span>
        </div>
      )}

      {showLabModal && <LabResultsModal patientId={patientId} onClose={() => setShowLabModal(false)} />}

      {labOrderToast && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl p-3.5 text-xs font-bold flex items-center gap-2 shadow-2xs">
          <Check size={16} className="text-emerald-600 shrink-0" />
          <span>{labOrderToast}</span>
        </div>
      )}

      {/* Post-PCI Follow-up Protocol Card — shown ONLY when the record itself says the patient has a stent */}
      {(() => {
        const diagLower = `${patient.diagnosis || ''} ${patient.status || ''}`.toLowerCase();
        // A stent has to be written in the record. A coronary diagnosis, a catheterisation
        // or antiplatelet medication on its own does not put a stent in the patient.
        const hasStent = /stent|دعام/.test(diagLower);
        if (!hasStent) return null;
        return (
          <div className="bg-gradient-to-br from-indigo-900 via-blue-900 to-slate-900 rounded-3xl p-6 text-white shadow-lg space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/10 flex items-center justify-center text-teal-400">
              <HeartPulse size={22} />
            </div>
            <div>
              <h3 className="text-sm font-black text-white">بروتوكول متابعة ما بعد القسطرة والدعامات (Post-PCI Protocol)</h3>
              <p className="text-xs text-indigo-200 mt-0.5">خطة المتابعة الدورية للالتزام بمضادات الصفائح وتحاليل الدهون والسيولة</p>
            </div>
          </div>
          <span className="px-3 py-1 bg-teal-500/20 border border-teal-400/30 text-teal-300 rounded-full text-xs font-bold font-mono">
            DAPT Active • Stent Care
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl border border-white/10 space-y-2">
            <div className="font-bold text-teal-300 flex items-center gap-1.5">
              <span>💊 الالتزام بالعلاج المزدوج (DAPT)</span>
            </div>
            <p className="text-indigo-100 leading-relaxed">
              استمرار تناول Aspirin (100mg) مدى الحياة + Clopidogrel / Ticagrelor لمدة لا تقل عن 12 شهراً بعد الدعامات الدوائية (DES). ممنوع إيقاف الدواء دون استشارة الطبيب.
            </p>
          </div>

          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl border border-white/10 space-y-2">
            <div className="font-bold text-teal-300 flex items-center gap-1.5">
              <span>🧪 التحاليل الدورية المطلوبة</span>
            </div>
            <p className="text-indigo-100 leading-relaxed">
              فحص الدهون الشامل (Lipid Profile: LDL &lt; 55 mg/dL)، وظائف الكلى والبوتاسيوم، وصورة الدم الكاملة (CBC) في الأسبوع الأول، ثم شهرياً لمدة 3 أشهر.
            </p>
          </div>

          <div className="bg-white/10 backdrop-blur-md p-4 rounded-2xl border border-white/10 space-y-2">
            <div className="font-bold text-amber-300 flex items-center gap-1.5">
              <span>🚨 علامات الإنذار المبكر (Red Flags)</span>
            </div>
            <p className="text-indigo-100 leading-relaxed">
              الراجِع الطوارئ فوراً في حال حدوث: عودة ألم الصدر الذبحي، ضيق مفاجئ بالتنفس، ظهور كدمات جلدية واسعة أو نزيف لثوي مستمر، أو تورم بالساقين.
            </p>
          </div>
        </div>
      </div>
        );
      })()}

      {/* Main Grid: Vitals & Logging */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Blood Pressure Trends Chart */}
        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 lg:col-span-2">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <Activity size={18} className="text-blue-600" />
                <span>مخطط ضغط الدم ومعدل النبض (BP & HR Trends)</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                تتبع القراءات المسجلة من العيادة أو المرسلة عبر كارت المريض الذكي
              </p>
            </div>
            {latestVital && (
              <div className="text-left font-mono" dir="ltr">
                <span className="text-xs text-slate-400 block">Latest Reading</span>
                <span className={`text-base font-bold ${isHighBP ? 'text-red-600' : 'text-emerald-600'}`}>
                  {latestVital.systolic}/{latestVital.diastolic} mmHg
                </span>
              </div>
            )}
          </div>

          <div className="h-64" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={vitals}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" />
                <XAxis
                  dataKey="timestamp"
                  tickFormatter={(val) => {
                    try {
                      return new Date(val).toLocaleDateString([], {month: 'numeric', day: 'numeric'});
                    } catch {
                      return val;
                    }
                  }}
                  stroke="#94a3b8"
                  fontSize={11}
                />
                <YAxis domain={[50, 190]} stroke="#94a3b8" fontSize={11} />
                <Tooltip
                  formatter={(val: any, name: any) => [
                    `${val} ${name === 'heartRate' ? 'bpm' : 'mmHg'}`,
                    name === 'systolic' ? 'الانقباضي (Systolic)' : name === 'diastolic' ? 'الانبساطي (Diastolic)' : 'النبض (Pulse)'
                  ]}
                  labelFormatter={(lbl) => (lbl ? new Date(String(lbl)).toLocaleString('ar-EG') : '')}
                />
                <Line
                  type="monotone"
                  dataKey="systolic"
                  stroke="#ef4444"
                  strokeWidth={2.5}
                  dot={{r: 4, fill: '#ef4444'}}
                  name="systolic"
                />
                <Line
                  type="monotone"
                  dataKey="diastolic"
                  stroke="#3b82f6"
                  strokeWidth={2.5}
                  dot={{r: 4, fill: '#3b82f6'}}
                  name="diastolic"
                />
              </LineChart>
            </ResponsiveContainer>
          </div>

          <div className="flex flex-wrap items-center justify-between text-xs text-slate-500 pt-3 border-t border-slate-100 gap-2">
            <div className="flex items-center gap-4">
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-full bg-red-500 inline-block" />
                الانقباضي (Systolic)
              </span>
              <span className="flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-full bg-blue-500 inline-block" />
                الانبساطي (Diastolic)
              </span>
            </div>
            <span className="text-[11px] text-slate-400">
              المعدل المستهدف: أقل من 130/80 mmHg وفق إرشادات ESC 2024
            </span>
          </div>
        </div>

        {/* Quick Log Vitals Box */}
        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-bold text-slate-800 mb-1 flex items-center gap-2">
              <HeartPulse size={18} className="text-red-500" />
              <span>تسجيل قياس جديد في العيادة</span>
            </h2>
            <p className="text-xs text-slate-400 mb-4">
              إضافة قراءة حية لملف المريض وتحديث الرسم البياني
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  الضغط الانقباضي (Systolic mmHg)
                </label>
                <input
                  type="number"
                  value={systolic}
                  onChange={(e) => setSystolic(e.target.value)}
                  placeholder="مثال: 125"
                  className="w-full p-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  الضغط الانبساطي (Diastolic mmHg)
                </label>
                <input
                  type="number"
                  value={diastolic}
                  onChange={(e) => setDiastolic(e.target.value)}
                  placeholder="مثال: 80"
                  className="w-full p-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 font-mono"
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-500 mb-1">
                  معدل نبض القلب (Heart Rate bpm - اختياري)
                </label>
                <input
                  type="number"
                  value={heartRate}
                  onChange={(e) => setHeartRate(e.target.value)}
                  placeholder="مثال: 72"
                  className="w-full p-2.5 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500 font-mono"
                />
              </div>
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-100">
            <button
              onClick={saveVital}
              disabled={!systolic || !diastolic}
              className="w-full py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-xs transition-all active:scale-98"
            >
              حفظ القياس في الملف السريري
            </button>

            {isHighBP && (
              <div className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 flex items-center gap-2">
                <AlertTriangle size={16} className="shrink-0 text-red-500" />
                <span>تنبيه: آخر قراءة تشير لارتفاع الضغط (&gt;140/90).</span>
              </div>
            )}
          </div>
        </div>

        {/* Smart Prescription & Medication Sync (Doctor full access; Receptionist view-only) */}
        <div className="bg-white p-6 rounded-3xl shadow-sm border border-slate-200 lg:col-span-3">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
                <Pill size={18} className="text-emerald-600" />
                <span>الروشتة العلاجية الذكية والمزامنة الفورية (Smart Prescription)</span>
              </h2>
              <p className="text-xs text-slate-400 mt-0.5">
                {isReceptionist
                  ? 'عرض وطباعة الروشتة المعتمدة من الطبيب فقط (التعديل متاح للطبيب المعالج)'
                  : 'تزامن الروشتة تلقائياً وتظهر في تطبيق هاتف المريض عند مسح رمز QR'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              {!isReceptionist && (
                <button
                  onClick={() => {
                    if (isAiBlocked) return;
                    const medsList = medications.length > 0
                      ? medications.map((m) => `${m.name} (${m.dosage})`).join('، ')
                      : 'لا توجد أدوية مسجلة حالياً';
                    const prompt = `افحص التفاعلات والتعارضات الدوائية المحتملة بين أدوية المريض الحالية (${medsList}) مع مراعاة التشخيص (${patient.diagnosis || 'أمراض قلب'}) ووظائف الكلى إن وجدت وفق المراجع المعتمدة.`;
                    setAiAutoSend({ id: Date.now(), text: prompt });
                  }}
                  disabled={isAiBlocked}
                  className={`flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-colors cursor-pointer ${
                    isAiBlocked
                      ? 'bg-red-50 text-red-700 border-red-200 cursor-not-allowed opacity-75'
                      : 'bg-purple-50 hover:bg-purple-100 text-purple-700 border-purple-200'
                  }`}
                  title={isAiBlocked ? 'الذكاء الاصطناعي موقوف إدارياً' : 'فحص التعارضات بالذكاء الاصطناعي'}
                >
                  {isAiBlocked ? <Lock size={14} className="text-red-500" /> : <Sparkles size={14} className="text-purple-600" />}
                  <span>{isAiBlocked ? 'فحص التعارضات (الـ AI موقف إدارياً)' : 'فحص التعارضات بالذكاء الاصطناعي'}</span>
                </button>
              )}
              <button
                onClick={() => window.print()}
                className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl text-xs font-bold transition-colors cursor-pointer"
              >
                <Printer size={14} />
                <span>طباعة الروشتة (PDF)</span>
              </button>
            </div>
          </div>

          <div id="prescription-content" className="p-5 bg-slate-50 border border-slate-200 rounded-2xl mb-4 print:border-0 print:bg-white">
            <div className="border-b border-slate-200 pb-3 mb-3 flex items-center justify-between">
              <div>
                <h3 className="font-bold text-slate-900 text-sm">
                  عيادة القلب والأوعية الدموية • روشتة علاجية رسمية
                </h3>
                <p className="text-xs text-slate-500">اسم المريض: {patient.name} | التاريخ: {new Date().toLocaleDateString('ar-EG')}</p>
              </div>
              <div className="text-left text-xs text-slate-500 font-mono">
                {(clinicPhone || patient.doctorPhone || patient.clinicPhone) && (
                  <div>خط العيادة: {clinicPhone || patient.doctorPhone || patient.clinicPhone}</div>
                )}
                <div className="text-[11px] text-emerald-600 font-semibold">مفعلة بالمزامنة السحابية</div>
              </div>
            </div>

            <div className="space-y-2">
              {medications.map((m, i) => (
                <div key={i} className="flex items-center justify-between bg-white p-3 rounded-xl border border-slate-200 text-xs">
                  <div className="flex items-center gap-3">
                    <span className="w-6 h-6 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center shrink-0">
                      {i + 1}
                    </span>
                    <div>
                      <strong className="font-bold text-slate-900 text-sm">{m.name}</strong>
                      <span className="text-blue-700 font-mono font-bold mr-2">[{m.dosage}]</span>
                      {m.instructions && <p className="text-slate-500 mt-0.5">{m.instructions}</p>}
                      {m.reminderTime && <p className="text-amber-700 mt-0.5">⏰ ميعاد الجرعة: {m.reminderTime}</p>}
                    </div>
                  </div>
                  {!isReceptionist && (
                    <button
                      onClick={() => removeMedication(i)}
                      className="p-1.5 text-slate-400 hover:text-red-600 rounded-lg transition-colors print:hidden cursor-pointer"
                      title="حذف الدواء"
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>
              ))}
              {medications.length === 0 && (
                <p className="italic text-slate-400 text-xs text-center py-4">
                  لم يتم إضافة أدوية حتى الآن.
                </p>
              )}
            </div>
          </div>

          {!isReceptionist && (
            <>
              <div className="mb-4">
                <span className="text-[11px] font-bold text-slate-500 block mb-2">
                  إضافة سريعة لأشهر أدوية القلب وضغط الدم في مصر:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {COMMON_CARDIOLOGY_MEDS.map((med, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => selectPresetMed(med)}
                      className="px-2.5 py-1 bg-white hover:bg-emerald-50 hover:border-emerald-300 hover:text-emerald-800 border border-slate-200 rounded-xl text-[11px] text-slate-700 font-medium transition-all cursor-pointer"
                    >
                      + {med.name}
                    </button>
                  ))}
                </div>
                {quickMedFeedback && (
                  <p className="mt-2 text-[11px] font-bold text-emerald-700 flex items-center gap-1">
                    <Check size={13} />
                    <span>{quickMedFeedback}</span>
                  </p>
                )}
              </div>

              <div className="bg-slate-100/80 p-4 rounded-2xl mb-4 border border-slate-200">
                <h4 className="text-xs font-bold text-slate-700 mb-2">إضافة دواء مخصص للروشتة:</h4>
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                  <input
                    type="text"
                    value={medName}
                    onChange={(e) => setMedName(e.target.value)}
                    placeholder="اسم الدواء (مثال: Bisoprolol / Concor)"
                    className="sm:col-span-5 p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500"
                  />
                  <input
                    type="text"
                    value={medDosage}
                    onChange={(e) => setMedDosage(e.target.value)}
                    placeholder="الجرعة (مثال: 5 mg)"
                    className="sm:col-span-3 p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500"
                  />
                  <input
                    type="text"
                    value={medInstructions}
                    onChange={(e) => setMedInstructions(e.target.value)}
                    placeholder="تعليمات التناول (مثال: قرص صباحاً)"
                    className="sm:col-span-3 p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500"
                  />
                  <input
                    type="time"
                    value={medTime}
                    onChange={(e) => setMedTime(e.target.value)}
                    title="ميعاد الجرعة (تذكير المريض وتنبيه الطبيب عند التأخر)"
                    aria-label="ميعاد الجرعة"
                    className="sm:col-span-3 p-2.5 text-xs bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-blue-500"
                  />
                  <button
                    type="button"
                    onClick={addMedication}
                    className="sm:col-span-2 py-2.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-xs transition-all flex items-center justify-center gap-1 cursor-pointer"
                    title="إضافة للقائمة"
                  >
                    <Plus size={16} />
                    <span>إضافة للروشتة</span>
                  </button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                <button
                  onClick={savePrescription}
                  disabled={savingRx || medications.length === 0}
                  className="flex items-center gap-2 px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-700 hover:from-blue-700 hover:to-indigo-800 disabled:opacity-40 text-white font-bold text-xs rounded-xl shadow-sm transition-all active:scale-95 cursor-pointer"
                >
                  <ShieldCheck size={16} />
                  <span>{savingRx ? 'جاري المزامنة...' : 'حفظ الروشتة ومزامنتها فوراً مع هاتف المريض'}</span>
                </button>

                {rxSyncSuccess && (
                  <div className="flex items-center gap-1.5 text-xs text-emerald-700 font-bold bg-emerald-100 px-3 py-1.5 rounded-xl border border-emerald-200">
                    <Check size={14} />
                    <span>تمت المزامنة بنجاح! ستظهر الروشتة للمريض عند مسح الكود.</span>
                  </div>
                )}

                {rxError && (
                  <div className="flex items-center gap-1.5 text-xs text-rose-700 font-bold bg-rose-100 px-3 py-1.5 rounded-xl border border-rose-200">
                    <AlertTriangle size={14} />
                    <span>{rxError}</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={async () => { setDiagText('جاري الفحص...'); setDiagText(await describeWriteError({ code: 'فحص بدون حفظ' }, patientId)); }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 bg-slate-50 hover:bg-slate-100 text-slate-700 font-bold text-xs rounded-xl border border-slate-200 cursor-pointer"
                >
                  <span>فحص الصلاحيات (قراءة فقط، بدون حفظ)</span>
                </button>
                {diagText && (
                  <div className="text-xs text-slate-700 font-bold bg-slate-100 px-3 py-1.5 rounded-xl border border-slate-200 break-all" dir="rtl">{diagText}</div>
                )}

                <button
                  onClick={() => setShowLabModal(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-bold text-xs rounded-xl border border-blue-200 transition-all shadow-2xs hover:border-blue-300 active:scale-95 cursor-pointer"
                >
                  <FileSpreadsheet size={15} className="text-blue-600" />
                  <span>مراجعة التحاليل والدهون المرتبطة بالعلاج</span>
                  <span className="text-xs">&larr;</span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* ECG & Cardiac Imaging Attachments (Available for Doctor & Nurse/Receptionist) */}
        <div className="lg:col-span-3">
          <PatientAttachmentsPanel
            patientId={patientId}
            doctorId={doctorId || patient.doctorId || ''}
            staffUids={staffUids.length > 0 ? staffUids : patient.staffUids || []}
            staffRole={staffRole}
            staffName={staffName || doctorName || 'طاقم العيادة'}
          />
        </div>

        {/* Diagnostic Cardiology Report (Echo & ECG) — Doctor Only */}
        {!isReceptionist && (
          <div className="lg:col-span-3">
            <CardiologyReport
              patientName={patient.name}
              patientId={patient.id || patientId}
              initialEf={typeof patient.ef === 'number' && patient.ef > 0 ? patient.ef : undefined}
              doctorName={doctorName || patient.doctorName || ''}
              clinicName={clinicName || patient.clinicName || ''}
              specialty={specialty || patient.specialty || ''}
            />
          </div>
        )}

        {/* Direct Doctor-Patient Clinic Chat */}
        <div className="lg:col-span-3">
          <Chat
            patientId={patientId}
            patientName={patient.name}
            doctorId={doctorId || patient.doctorId || ''}
          />
        </div>

        {/* Administrative Quick Actions */}
        <div className="lg:col-span-3 flex flex-wrap gap-2.5 pt-2">
          {!isReceptionist && (
            <button
              onClick={() => setShowReferralModal(true)}
              className="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer"
            >
              تحويل لمستشفى / قسطرة (Referral)
            </button>
          )}
          <button
            onClick={() => setShowBillingModal(true)}
            className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs cursor-pointer"
          >
            فاتورة كشف واستشارة (Invoice)
          </button>
        </div>
      </div>

      {/* Floating AI Assistant with Full Patient Clinical Context (Doctor Only) */}
      {!isReceptionist && (
        <GeminiChat
          patientContext={{
            id: patientId,
            name: patient.name,
            nameEn: patient.nameEn,
            dob: patient.dob,
            age: patient.age,
            gender: patient.gender,
            status: patient.status,
            diagnosis: patient.diagnosis,
            riskTier: patient.riskTier,
            ef: patient.ef,
            vitals: vitals,
            medications: medications,
            labs: patient.labs,
            echo: patient.echo
          }}
          externalOpenTrigger={aiTrigger}
          externalAutoSend={aiAutoSend}
          isAiBlocked={isAiBlocked}
          aiBlockedReason={aiBlockedReason}
          hideLauncher={alertBannerOnScreen || Boolean(activeAlert)}
        />
      )}

      {showNewLabOrderModal && !isReceptionist && (
        <NewLabOrderModal
          doctorId={doctorId || patient.doctorId || ''}
          doctorName={doctorName || patient.doctorName || ''}
          clinicCode={patient.clinicCode || ''}
          staffUids={staffUids.length > 0 ? staffUids : patient.staffUids || []}
          preselectedPatient={{
            id: patientId,
            name: patient.name,
            clinicCode: patient.clinicCode || '',
            staffUids: staffUids.length > 0 ? staffUids : patient.staffUids || [],
            doctorId: doctorId || patient.doctorId || ''
          }}
          onSuccess={(msg) => {
            setLabOrderToast(msg);
            setTimeout(() => setLabOrderToast(''), 5000);
          }}
          onClose={() => setShowNewLabOrderModal(false)}
        />
      )}

      {showReferralModal && !isReceptionist && <ReferralModal patientId={patientId} onClose={() => setShowReferralModal(false)} />}
      {showBillingModal && (
        <BillingModal
          patientId={patientId}
          patientName={patient.name}
          patientPhone={patient.phone}
          doctorId={doctorId || patient.doctorId || ''}
          staffUids={staffUids.length > 0 ? staffUids : patient.staffUids || []}
          staffRole={staffRole}
          staffName={staffName || doctorName || 'طاقم العيادة'}
          onClose={() => setShowBillingModal(false)}
        />
      )}
      {showQRCard && (
        <PatientQRCardModal
          patientName={patient.name}
          patientId={patient.id || patientId}
          doctorName={doctorName || patient.doctorName || ''}
          clinicName={clinicName || patient.clinicName || ''}
          clinicPhone={clinicPhone || patient.doctorPhone || patient.clinicPhone || ''}
          onClose={() => setShowQRCard(false)}
        />
      )}

      {showCalcModal && !isReceptionist && (
        <ClinicalCalculatorsModal
          patientName={patient.name}
          patientAge={patient.age || 52}
          gender={patient.gender === 'female' ? 'female' : 'male'}
          systolicBp={latestVital?.systolic || 140}
          onClose={() => setShowCalcModal(false)}
        />
      )}
    </div>
  );
}
