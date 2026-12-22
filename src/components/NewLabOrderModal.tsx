import React, { useState, useEffect } from 'react';
import { addDoc, collection, getDocs, query, serverTimestamp, where } from 'firebase/firestore';
import { AlertTriangle, CheckCircle2, FlaskConical, Loader2, Plus, Send, X } from 'lucide-react';
import { db } from '../lib/firebase';
import { describeWriteError } from '../lib/writeDiagnostics';

interface PatientOption {
  id: string;
  name: string;
  clinicCode?: string;
  staffUids?: string[];
  doctorId?: string;
}

interface NewLabOrderModalProps {
  onClose: () => void;
  doctorId: string;
  doctorName?: string;
  clinicCode?: string;
  staffUids?: string[];
  preselectedPatient?: PatientOption | null;
  onSuccess?: (message: string) => void;
}

const COMMON_CARDIOLOGY_TESTS = [
  { id: 'lipid', label: 'صورة دهون كاملة (Lipid Profile: LDL, HDL, TG)' },
  { id: 'renal', label: 'وظائف كلى (Creatinine & eGFR)' },
  { id: 'potassium', label: 'أملاح الدم (Serum K+ & Na+)' },
  { id: 'hba1c', label: 'السكر التراكمي (HbA1c)' },
  { id: 'troponin', label: 'إنزيم القلب (hs-Troponin I)' },
  { id: 'bnp', label: 'مؤشر كفاءة القلب (BNP / NT-proBNP)' },
  { id: 'cbc', label: 'صورة دم كاملة (CBC / Hb)' },
  { id: 'inr', label: 'سيولة الدم (PT / INR)' },
  { id: 'tsh', label: 'وظائف الغدة الدرقية (TSH)' },
  { id: 'lft', label: 'وظائف كبد (ALT / AST)' },
  { id: 'uric', label: 'حمض البوليك (Uric Acid)' }
];

export default function NewLabOrderModal({
  onClose,
  doctorId,
  doctorName = 'الطبيب المعالج',
  clinicCode = '',
  staffUids = [],
  preselectedPatient = null,
  onSuccess
}: NewLabOrderModalProps) {
  const [patients, setPatients] = useState<PatientOption[]>(preselectedPatient ? [preselectedPatient] : []);
  const [selectedPatientId, setSelectedPatientId] = useState<string>(preselectedPatient?.id || '');
  const [selectedTests, setSelectedTests] = useState<string[]>([
    'صورة دهون كاملة (Lipid Profile: LDL, HDL, TG)',
    'وظائف كلى (Creatinine & eGFR)'
  ]);
  const [customTest, setCustomTest] = useState('');
  const [priority, setPriority] = useState<'routine' | 'urgent'>('routine');
  const [instructions, setInstructions] = useState('');
  const [loadingPatients, setLoadingPatients] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  useEffect(() => {
    if (preselectedPatient) {
      setPatients([preselectedPatient]);
      setSelectedPatientId(preselectedPatient.id);
      return;
    }
    if (!doctorId) return;
    setLoadingPatients(true);
    getDocs(query(collection(db, 'patients'), where('doctorId', '==', doctorId)))
      .then((snap) => {
        const list: PatientOption[] = snap.docs.map((d) => ({
          id: d.id,
          name: d.data().name || `مريض ${d.id}`,
          clinicCode: d.data().clinicCode || clinicCode,
          staffUids: Array.isArray(d.data().staffUids) ? d.data().staffUids : staffUids,
          doctorId: d.data().doctorId || doctorId
        }));
        setPatients(list);
        if (list.length > 0 && !selectedPatientId) {
          setSelectedPatientId(list[0].id);
        }
      })
      .catch((e) => {
        console.warn('Error loading patients for lab order:', e);
        setError('تعذر تحميل قائمة المرضى.');
      })
      .finally(() => setLoadingPatients(false));
  }, [doctorId, preselectedPatient]);

  const toggleTest = (label: string) => {
    setSelectedTests((prev) =>
      prev.includes(label) ? prev.filter((t) => t !== label) : [...prev, label]
    );
  };

  const handleAddCustomTest = () => {
    const clean = customTest.trim();
    if (!clean) return;
    if (!selectedTests.includes(clean)) {
      setSelectedTests((prev) => [...prev, clean]);
    }
    setCustomTest('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');

    const targetPatient = patients.find((p) => p.id === selectedPatientId) || preselectedPatient;
    if (!targetPatient) {
      setError('يرجى اختيار المريض أولاً.');
      return;
    }
    if (selectedTests.length === 0) {
      setError('يرجى اختيار تحليل واحد على الأقل.');
      return;
    }
    const resolvedClinicCode = (targetPatient.clinicCode || clinicCode || '').trim();
    if (!resolvedClinicCode) {
      setError('كود العيادة غير متوفر لهذا الحساب، يرجى مراجعة إعدادات العيادة.');
      return;
    }

    setSubmitting(true);
    try {
      const createdAt = new Date().toISOString();
      await addDoc(collection(db, 'lab_orders'), {
        patientId: targetPatient.id,
        patientName: targetPatient.name,
        doctorId: targetPatient.doctorId || doctorId,
        staffUids: Array.isArray(targetPatient.staffUids) ? targetPatient.staffUids : staffUids,
        doctorName: doctorName || 'الطبيب المعالج',
        clinicCode: resolvedClinicCode,
        tests: selectedTests,
        priority,
        instructions: instructions.trim(),
        status: 'pending',
        createdAt
      });

      // Best-effort patient portal notification
      try {
        await addDoc(collection(db, `patients/${targetPatient.id}/notifications`), {
          type: 'lab_order',
          title: `طلب تحاليل جديدة من ${doctorName || 'الطبيب المعالج'}`,
          message: `تم إرسال طلب تحاليل (${priority === 'urgent' ? 'عاجل' : 'روتيني'}) إلى المعمل: ${selectedTests.slice(0, 4).join('، ')}${selectedTests.length > 4 ? ' ...' : ''}.`,
          createdAt,
          timestamp: serverTimestamp(),
          read: false
        });
      } catch (notifErr) {
        console.warn('Patient notification notice:', notifErr);
      }

      const msg = `تم إرسال طلب التحاليل (${selectedTests.length} فحص) للمعمل بنجاح للمريض ${targetPatient.name}.`;
      setSuccess(msg);
      if (onSuccess) onSuccess(msg);
      setTimeout(() => {
        onClose();
      }, 950);
    } catch (err) {
      console.error('Error creating lab order:', err);
      const detail = await describeWriteError(err, targetPatient.id).catch(() => '');
      setError(
        detail
          ? `تعذر إرسال طلب التحليل للمعمل. (${detail})`
          : 'تعذر إرسال طلب التحليل للمعمل، يرجى المحاولة مرة أخرى.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 font-sans" dir="rtl">
      <div className="bg-white rounded-3xl shadow-2xl border border-slate-200 max-w-xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="bg-gradient-to-l from-teal-700 via-cyan-700 to-slate-900 text-white p-5 flex items-center justify-between shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-white/15 border border-white/20 flex items-center justify-center">
              <FlaskConical size={20} className="text-teal-200" />
            </div>
            <div>
              <h3 className="font-black text-base">إنشاء طلب تحليل للمعمل (Lab Order)</h3>
              <p className="text-xs text-teal-100 mt-0.5">يظهر الطلب فوراً في طابور المعمل المرتبط بالعيادة</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-teal-100 hover:text-white hover:bg-white/10 rounded-xl transition-colors cursor-pointer"
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-5 overflow-y-auto flex-1">
          {/* Patient Selector */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">المريض *</label>
            {preselectedPatient ? (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-sm font-bold text-slate-900">
                {preselectedPatient.name}
                <span className="text-xs font-mono text-slate-500 mr-2">({preselectedPatient.id})</span>
              </div>
            ) : loadingPatients ? (
              <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-500 flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" />
                <span>جاري تحميل قائمة المرضى...</span>
              </div>
            ) : (
              <select
                value={selectedPatientId}
                onChange={(e) => setSelectedPatientId(e.target.value)}
                required
                className="w-full p-3 text-sm bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:bg-white focus:outline-none font-medium"
              >
                {patients.length === 0 && <option value="">-- لا يوجد مرضى مسجلين بالعيادة --</option>}
                {patients.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.id})
                  </option>
                ))}
              </select>
            )}
          </div>

          {/* Priority */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">أولوية الطلب</label>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={() => setPriority('routine')}
                className={`p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                  priority === 'routine'
                    ? 'bg-teal-50 border-teal-500 text-teal-800 shadow-2xs'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                روتيني (Routine)
              </button>
              <button
                type="button"
                onClick={() => setPriority('urgent')}
                className={`p-2.5 rounded-xl border text-xs font-bold transition-all cursor-pointer ${
                  priority === 'urgent'
                    ? 'bg-rose-50 border-rose-500 text-rose-800 shadow-2xs'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                عاجل (Urgent / STAT)
              </button>
            </div>
          </div>

          {/* Common Tests Checklist */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="text-xs font-bold text-slate-700">الفحوصات والتحاليل المطلوبة *</label>
              <span className="text-[11px] font-bold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-lg border border-teal-200">
                المحدد: {selectedTests.length}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {COMMON_CARDIOLOGY_TESTS.map((t) => {
                const checked = selectedTests.includes(t.label);
                return (
                  <label
                    key={t.id}
                    className={`flex items-center gap-2 p-2.5 rounded-xl border text-xs cursor-pointer transition-all ${
                      checked
                        ? 'bg-teal-50/80 border-teal-400 text-teal-950 font-bold'
                        : 'bg-slate-50/60 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleTest(t.label)}
                      className="w-4 h-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                    />
                    <span>{t.label}</span>
                  </label>
                );
              })}
            </div>

            {/* Add custom test */}
            <div className="flex gap-2 mt-3">
              <input
                type="text"
                value={customTest}
                onChange={(e) => setCustomTest(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddCustomTest();
                  }
                }}
                placeholder="إضافة تحليل آخر (مثال: D-Dimer أو Iron Profile)..."
                className="flex-1 text-xs p-2.5 bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-teal-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={handleAddCustomTest}
                className="px-3.5 py-2.5 bg-slate-800 hover:bg-slate-900 text-white rounded-xl text-xs font-bold flex items-center gap-1 cursor-pointer"
              >
                <Plus size={14} />
                <span>إضافة</span>
              </button>
            </div>

            {/* Display custom added tests */}
            {selectedTests.filter((s) => !COMMON_CARDIOLOGY_TESTS.some((c) => c.label === s)).length > 0 && (
              <div className="flex flex-wrap gap-1.5 mt-2">
                {selectedTests
                  .filter((s) => !COMMON_CARDIOLOGY_TESTS.some((c) => c.label === s))
                  .map((custom) => (
                    <span
                      key={custom}
                      className="inline-flex items-center gap-1 text-[11px] bg-indigo-50 text-indigo-800 border border-indigo-200 px-2.5 py-1 rounded-lg font-bold"
                    >
                      <span>{custom}</span>
                      <button
                        type="button"
                        onClick={() => toggleTest(custom)}
                        className="text-indigo-500 hover:text-rose-600 cursor-pointer"
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
              </div>
            )}
          </div>

          {/* Instructions */}
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">تعليمات وملاحظات سريرية للمعمل (اختياري)</label>
            <textarea
              rows={2}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="مثال: صيام 12 ساعة قبل سحب عينة الدهون، إبلاغ الطبيب فوراً عند ارتفاع البوتاسيوم أو التروبونين..."
              className="w-full text-xs p-3 bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:ring-2 focus:ring-teal-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl text-xs font-bold flex items-center gap-2">
              <AlertTriangle size={16} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl text-xs font-bold flex items-center gap-2">
              <CheckCircle2 size={16} className="shrink-0" />
              <span>{success}</span>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors cursor-pointer"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={submitting || selectedTests.length === 0 || !selectedPatientId}
              className="px-5 py-2.5 bg-teal-600 hover:bg-teal-700 disabled:opacity-50 text-white text-xs font-bold rounded-xl shadow-sm transition-all flex items-center gap-2 cursor-pointer"
            >
              {submitting ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              <span>{submitting ? 'جاري الإرسال...' : 'إرسال طلب التحليل للمعمل'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
