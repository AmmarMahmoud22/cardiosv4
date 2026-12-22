import React, {useState, useEffect} from 'react';
import {X, Plus, Trash2, Printer, Share2, Pill, Check, UserCheck} from 'lucide-react';
import {collection, getDocs, addDoc, query, where} from 'firebase/firestore';
import {db} from '../lib/firebase';
import {describeWriteError} from '../lib/writeDiagnostics';
import PrintableMedicalDocument from './PrintableMedicalDocument';

interface Props {
  onClose: () => void;
  doctorId?: string;
  doctorName?: string;
  clinicName?: string;
}

interface Medication {
  name: string;
  dosage: string;
  instructions: string;
  duration: string;
  reminderTime?: string;
}

const CARDIOLOGY_DRUGS = [
  {name: 'Atorvastatin (Lipitor / Ator)', dosage: '20 mg', instructions: 'Take 1 tablet daily at bedtime', duration: '3 months'},
  {name: 'Atorvastatin (Lipitor / Ator)', dosage: '40 mg', instructions: 'Take 1 tablet daily at bedtime', duration: '3 months'},
  {name: 'Rosuvastatin (Crestor / Rosuvastat)', dosage: '10 mg', instructions: 'Take 1 tablet daily at bedtime', duration: '3 months'},
  {name: 'Bisoprolol (Concor / Bisocor)', dosage: '2.5 mg', instructions: 'Take 1 tablet once daily in the morning', duration: '3 months'},
  {name: 'Bisoprolol (Concor / Bisocor)', dosage: '5 mg', instructions: 'Take 1 tablet once daily in the morning', duration: '3 months'},
  {name: 'Ramipril (Tritace)', dosage: '5 mg', instructions: 'Take 1 capsule once daily', duration: '3 months'},
  {name: 'Ramipril (Tritace)', dosage: '10 mg', instructions: 'Take 1 capsule once daily', duration: '3 months'},
  {name: 'Valsartan (Diovan)', dosage: '80 mg', instructions: 'Take 1 tablet once daily', duration: '3 months'},
  {name: 'Sacubitril/Valsartan (Entresto)', dosage: '49/51 mg', instructions: 'Take 1 tablet twice daily', duration: '3 months'},
  {name: 'Empagliflozin (Jardiance)', dosage: '10 mg', instructions: 'Take 1 tablet once daily in the morning', duration: '3 months'},
  {name: 'Dapagliflozin (Forxiga)', dosage: '10 mg', instructions: 'Take 1 tablet once daily in the morning', duration: '3 months'},
  {name: 'Aspirin Protect', dosage: '100 mg', instructions: 'Take 1 tablet once daily after lunch', duration: 'Ongoing'},
  {name: 'Clopidogrel (Plavix / Clovas)', dosage: '75 mg', instructions: 'Take 1 tablet once daily', duration: '12 months'},
  {name: 'Rivaroxaban (Xarelto)', dosage: '20 mg', instructions: 'Take 1 tablet daily with dinner', duration: 'Ongoing'},
  {name: 'Spironolactone (Aldactone)', dosage: '25 mg', instructions: 'Take 1 tablet daily in the morning', duration: '3 months'},
  {name: 'Amiodarone (Cordarone)', dosage: '200 mg', instructions: 'Take 1 tablet daily after meals', duration: '1 month'}
];

const checkDrugInteractions = (meds: Medication[]) => {
  const names = meds.map(m => m.name.toLowerCase());
  const warnings: string[] = [];

  const hasAspirin = names.some(n => n.includes('aspirin'));
  const hasClopidogrel = names.some(n => n.includes('clopidogrel') || n.includes('plavix') || n.includes('clovas'));
  const hasAnticoagulant = names.some(n => n.includes('rivaroxaban') || n.includes('xarelto') || n.includes('warfarin') || n.includes('apixaban'));
  const hasAceArb = names.some(n => n.includes('ramipril') || n.includes('tritace') || n.includes('valsartan') || n.includes('entresto') || n.includes('perindopril') || n.includes('candesartan'));
  const hasKSparing = names.some(n => n.includes('spironolactone') || n.includes('aldactone'));
  const hasBetaBlocker = names.some(n => n.includes('bisoprolol') || n.includes('concor') || n.includes('bisocor') || n.includes('carvedilol') || n.includes('metoprolol'));
  const hasNonDHPCCB = names.some(n => n.includes('verapamil') || n.includes('diltiazem'));

  if ((hasAspirin && hasClopidogrel) && hasAnticoagulant) {
    warnings.push('⚠️ تنبيه دوائي حرج (Triple Therapy): الجمع بين مسيل الدم (مثل Xarelto) ومضادات الصفائح المزدوجة (Aspirin + Plavix) يضاعف خطر النزيف الحاد ويستوجب المتابعة الحثيثة.');
  } else if (hasAspirin && hasClopidogrel) {
    warnings.push('ℹ️ تنبيه إكلينيكي (DAPT): تم وصف مضادات الصفائح المزدوجة (مثبت للدعامات)، يرجى متابعة حالة التخثر وأعراض النزيف.');
  }

  if (hasAceArb && hasKSparing) {
    warnings.push('⚠️ تنبيه تعارض كلوي وكيماوي: الجمع بين مثبطات ACE/ARBs ومدر البول الحافظ للبوتاسيوم (Aldactone) يعرض المريض لارتفاع خطير في بوتاسيوم الدم (Hyperkalemia) ويستوجب فحص وظائف الكلى والبوتاسيوم دورياً.');
  }

  if (hasBetaBlocker && hasNonDHPCCB) {
    warnings.push('⚠️ تنبيه بطء القلب الخطير: الجمع بين حاصرات بيتا (Concor) ومضادات قنوات الكالسيوم غير ثنائية الهيدروبيريدين (Verapamil / Diltiazem) قد يسبب هبوطاً حاداً في النبض أو إحصاراً قلبياً (Heart Block).');
  }

  return warnings;
};

export default function PrescriptionModal({
  onClose,
  doctorId = '',
  doctorName = '',
  clinicName = 'عيادة أمراض القلب والأوعية الدموية'
}: Props) {
  const [patients, setPatients] = useState<{id: string; name: string}[]>([]);
  const [selectedPatient, setSelectedPatient] = useState<{id: string; name: string} | null>(null);
  const [medications, setMedications] = useState<Medication[]>([]);

  const [searchDrug, setSearchDrug] = useState('');
  const [dosage, setDosage] = useState('');
  const [instructions, setInstructions] = useState('');
  const [duration, setDuration] = useState('3 months');
  const [reminderTime, setReminderTime] = useState('');
  const [doctorNotes, setDoctorNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [quickAddFeedback, setQuickAddFeedback] = useState('');
  const [showPrintModal, setShowPrintModal] = useState(false);

  useEffect(() => {
    const fetchPatients = async () => {
      if (!doctorId) {
        setPatients([]);
        setSelectedPatient(null);
        return;
      }
      try {
        const snap = await getDocs(query(collection(db, 'patients'), where('doctorId', '==', doctorId)));
        const list = snap.docs
          .map(d => ({id: d.id, name: d.data().name || 'Patient ' + d.id}));
        setPatients(list);
        if (list.length > 0) setSelectedPatient(list[0]);
        else setSelectedPatient(null);
      } catch (e) {
        setPatients([]);
        setSelectedPatient(null);
      }
    };
    fetchPatients();
  }, [doctorId]);

  const handleSelectDrugSuggestion = (drug: typeof CARDIOLOGY_DRUGS[0]) => {
    const exists = medications.some(
      (m) => m.name.toLowerCase() === drug.name.toLowerCase() && m.dosage.toLowerCase() === drug.dosage.toLowerCase()
    );
    if (exists) {
      setQuickAddFeedback(`الدواء ${drug.name} (${drug.dosage}) مضاف بالفعل.`);
      setTimeout(() => setQuickAddFeedback(''), 2500);
      return;
    }
    setMedications((prev) => [...prev, { ...drug }]);
    setQuickAddFeedback(`تمت إضافة ${drug.name} (${drug.dosage}) مباشرة.`);
    setTimeout(() => setQuickAddFeedback(''), 2500);
  };

  const handleAddMedication = () => {
    if (!searchDrug.trim()) return;
    setMedications([
      ...medications,
      {
        name: searchDrug.trim(),
        dosage: dosage || 'As directed',
        instructions: instructions || 'Follow doctor instructions',
        duration: duration || '1 month',
        ...(reminderTime ? {reminderTime} : {})
      }
    ]);
    setReminderTime('');
    setSearchDrug('');
    setDosage('');
    setInstructions('');
  };

  const handleRemoveMedication = (index: number) => {
    setMedications(medications.filter((_, i) => i !== index));
  };

  const handleSaveToEHR = async () => {
    if (!selectedPatient) return;
    setSaving(true);
    setSaveError('');
    try {
      await addDoc(collection(db, 'patients', selectedPatient.id, 'prescriptions'), {
        medications,
        notes: doctorNotes,
        patientName: selectedPatient.name,
        doctorName,
        createdAt: new Date().toISOString()
      });
      setSavedSuccess(true);
      setTimeout(() => setSavedSuccess(false), 3000);
    } catch (err) {
      setSaveError('تعذر حفظ الروشتة، يرجى المحاولة مرة أخرى. [' + (await describeWriteError(err, selectedPatient.id)) + ']');
    } finally {
      setSaving(false);
    }
  };

  const whatsappUrl = selectedPatient
    ? `https://wa.me/?text=${encodeURIComponent(`*روشتة علاجية إلكترونية - ${clinicName}* 🫀
👤 *المريض:* ${selectedPatient.name}
📅 *التاريخ:* ${new Date().toLocaleDateString('ar-EG')}

💊 *الأدوية المقررة:*
${medications.map((m, idx) => `${idx + 1}. *${m.name}* (${m.dosage})\n   └ ${m.instructions} [لمدة: ${m.duration}]`).join('\n\n')}

📝 *ملاحظات الطبيب:*
${doctorNotes}

⚠️ برجاء الالتزام بالمواعيد المحددة والجرعات وعدم إيقاف أي علاج دون الرجوع للطبيب المعالج.
👨‍⚕️ *${doctorName} - Cardios*`)}`
    : '#';

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Modal Top Header (no-print) */}
        <div className="p-4 bg-gray-900 text-white flex items-center justify-between no-print shrink-0">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <UserCheck size={18} className="text-emerald-400" />
              <label className="text-xs font-semibold text-gray-300">Prescription for:</label>
            </div>
            <select
              value={selectedPatient?.id || ''}
              onChange={(e) => {
                const found = patients.find(p => p.id === e.target.value);
                if (found) setSelectedPatient(found);
              }}
              className="bg-gray-800 text-white text-xs px-3 py-1.5 rounded-lg border border-gray-700 focus:outline-hidden focus:ring-2 focus:ring-blue-500 font-medium"
            >
              {patients.length === 0 ? (
                <option value="">-- لا يوجد مرضى مسجلين --</option>
              ) : (
                patients.map(p => (
                  <option key={p.id} value={p.id}>
                    {p.name} (ID: {p.id})
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSaveToEHR}
              disabled={saving || !selectedPatient}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-lg transition-all"
            >
              <Check size={14} />
              <span>{savedSuccess ? 'Saved!' : saving ? 'Saving...' : 'Save to Record'}</span>
            </button>
            <a
              href={whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-green-600 hover:bg-green-700 text-white rounded-lg transition-all ${!selectedPatient ? 'pointer-events-none opacity-50' : ''}`}
            >
              <Share2 size={14} />
              <span>Send WhatsApp</span>
            </a>
            <button
              onClick={() => setShowPrintModal(true)}
              disabled={!selectedPatient}
              className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg transition-all shadow-xs cursor-pointer"
            >
              <Printer size={14} />
              <span>معاينة وطباعة الروشتة المعتمدة (A4 / PDF)</span>
            </button>
            <button
              onClick={onClose}
              className="p-1.5 hover:bg-gray-800 text-gray-400 hover:text-white rounded-lg transition-colors ml-2"
            >
              <X size={20} />
            </button>
          </div>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-gray-50/70 space-y-6">
          {savedSuccess && (
            <div className="p-3.5 bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-bold rounded-xl flex items-center gap-2" dir="rtl">
              <Check size={16} className="text-emerald-600 shrink-0" />
              <span>تم حفظ الروشتة بنجاح في ملف المريض ({selectedPatient?.name})!</span>
            </div>
          )}
          {saveError && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold rounded-xl">
              {saveError}
            </div>
          )}
          {/* Quick Drug Search & Add Box (no-print) */}
          <div className="bg-white p-4 rounded-xl border border-gray-200 shadow-2xs space-y-3 no-print">
            <h3 className="text-xs font-bold text-gray-800 uppercase tracking-wide flex items-center gap-2">
              <Pill size={16} className="text-blue-600" />
              Add Medication (with Cardiology Auto-Complete)
            </h3>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <div className="sm:col-span-2">
                <input
                  type="text"
                  list="cardio-drugs-list"
                  value={searchDrug}
                  onChange={(e) => setSearchDrug(e.target.value)}
                  placeholder="Medication name (e.g. Bisoprolol, Atorvastatin...)"
                  className="w-full text-xs p-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500"
                />
                <datalist id="cardio-drugs-list">
                  {CARDIOLOGY_DRUGS.map((d, i) => (
                    <option key={i} value={d.name} />
                  ))}
                </datalist>
              </div>

              <div>
                <input
                  type="text"
                  value={dosage}
                  onChange={(e) => setDosage(e.target.value)}
                  placeholder="Dosage (e.g. 5 mg)"
                  className="w-full text-xs p-2.5 border border-gray-300 rounded-lg"
                />
              </div>

              <div>
                <input
                  type="text"
                  value={duration}
                  onChange={(e) => setDuration(e.target.value)}
                  placeholder="Duration (e.g. 3 months)"
                  className="w-full text-xs p-2.5 border border-gray-300 rounded-lg"
                />
              </div>

              <div>
                <input
                  type="time"
                  value={reminderTime}
                  onChange={(e) => setReminderTime(e.target.value)}
                  title="ميعاد الجرعة (تذكير المريض وتنبيه الطبيب عند التأخر)"
                  className="w-full text-xs p-2.5 border border-gray-300 rounded-lg"
                />
              </div>
            </div>

            <div className="flex gap-2 items-center">
              <input
                type="text"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Instructions (e.g. Take 1 tablet once daily in the morning)"
                className="flex-1 text-xs p-2.5 border border-gray-300 rounded-lg"
              />
              <button
                onClick={handleAddMedication}
                className="flex items-center gap-1.5 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-semibold shrink-0"
              >
                <Plus size={15} />
                <span>Add Drug</span>
              </button>
            </div>

            {/* Quick Suggestions Chips */}
            <div className="pt-1 flex flex-wrap gap-1.5 items-center">
              <span className="text-[11px] text-gray-400 font-medium mr-1">Frequent (اضغط للإضافة المباشرة):</span>
              {CARDIOLOGY_DRUGS.slice(0, 5).map((d, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => handleSelectDrugSuggestion(d)}
                  className="text-[11px] px-2.5 py-1 bg-gray-100 hover:bg-emerald-50 hover:text-emerald-700 hover:border-emerald-300 rounded-md text-gray-600 border border-gray-200 transition-colors cursor-pointer"
                >
                  + {d.name} ({d.dosage})
                </button>
              ))}
            </div>
            {quickAddFeedback && (
              <p className="text-[11px] text-emerald-700 font-bold flex items-center gap-1" dir="rtl">
                <Check size={13} />
                <span>{quickAddFeedback}</span>
              </p>
            )}
          </div>

          {/* Automated Drug Interaction Warnings */}
          {(() => {
            const interactions = checkDrugInteractions(medications);
            if (interactions.length === 0) return null;
            return (
              <div className="bg-amber-50 border-2 border-amber-300 rounded-xl p-4 space-y-2 no-print shadow-xs animate-in fade-in" dir="rtl">
                <div className="flex items-center gap-2 text-amber-900 font-black text-xs">
                  <span>🚨 تنبيه فحص التفاعلات الدوائية (Cardiology Drug Interaction Alert)</span>
                </div>
                <div className="space-y-1">
                  {interactions.map((warn, idx) => (
                    <p key={idx} className="text-xs text-amber-900 font-bold leading-relaxed">
                      {warn}
                    </p>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Printable Official Prescription Document */}
          <div id="prescription-content" className="printable bg-white p-8 rounded-xl border border-gray-200 shadow-sm text-gray-900">
            {/* Prescription Header */}
            <div className="border-b-2 border-blue-900 pb-4 mb-6 print-header">
              <div className="flex justify-between items-start">
                <div className="flex items-center gap-3">
                  <img src="/assets/aistudio/image_54a63720.png" alt={doctorName} className="h-14 w-auto object-contain" />
                  <div>
                    <h1 className="text-xl font-black text-blue-900 tracking-tight">{clinicName}</h1>
                    <p className="text-xs font-bold text-gray-700 uppercase tracking-widest mt-0.5">
                      {doctorName} • Cardiology & Interventional Angiography
                    </p>
                    <p className="text-[11px] text-gray-500">M.D. Cardiology • Egypt</p>
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-xs font-bold text-blue-900 px-3 py-1 bg-blue-50 border border-blue-200 rounded uppercase">
                    Medical Prescription (روشتة علاجية)
                  </span>
                  <p className="text-xs text-gray-500 mt-2 font-mono">Date: {new Date().toLocaleDateString('en-GB')}</p>
                </div>
              </div>
            </div>

            {/* Patient Info Bar */}
            <div className="p-3 bg-gray-50 rounded-lg border border-gray-200 mb-6 flex justify-between text-xs">
              <div>
                <span className="text-gray-500 font-medium">Patient Name (اسم المريض):</span>
                <p className="font-bold text-gray-900 text-sm mt-0.5">{selectedPatient?.name || '—'}</p>
              </div>
              <div>
                <span className="text-gray-500 font-medium">Patient ID:</span>
                <p className="font-semibold text-gray-700 mt-0.5">{selectedPatient?.id || '—'}</p>
              </div>
              <div>
                <span className="text-gray-500 font-medium">Specialty:</span>
                <p className="font-semibold text-gray-700 mt-0.5">Cardiology & Interventional Angiography</p>
              </div>
            </div>

            {/* Symbol ℞ */}
            <div className="text-2xl font-serif font-black text-blue-900 mb-3 select-none">
              ℞
            </div>

            {/* Medications Table / List */}
            <div className="space-y-3 mb-6">
              {medications.map((m, i) => (
                <div key={i} className="p-3.5 rounded-lg border border-gray-200 bg-gray-50/40 flex items-center justify-between">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="w-5 h-5 rounded-full bg-blue-100 text-blue-800 text-[11px] font-bold flex items-center justify-center">
                        {i + 1}
                      </span>
                      <h4 className="font-bold text-gray-900 text-sm">{m.name}</h4>
                      <span className="text-xs px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold border border-blue-200">
                        {m.dosage}
                      </span>
                    </div>
                    <p className="text-xs text-gray-600 pl-7">{m.instructions}</p>
                    <p className="text-[11px] text-gray-400 pl-7">Duration: {m.duration}{m.reminderTime ? ` • ميعاد الجرعة: ${m.reminderTime}` : ''}</p>
                  </div>
                  <button
                    onClick={() => handleRemoveMedication(i)}
                    className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors no-print"
                    title="Remove medication"
                  >
                    <Trash2 size={16} />
                  </button>
                </div>
              ))}

              {medications.length === 0 && (
                <div className="p-6 text-center text-gray-400 border border-dashed border-gray-200 rounded-xl text-xs">
                  No medications added yet. Use the drug adder above.
                </div>
              )}
            </div>

            {/* Doctor Advice & Lifestyle notes */}
            <div className="p-4 bg-gray-50/70 rounded-xl border border-gray-200 text-xs mb-8">
              <label className="font-bold text-gray-700 block mb-1.5">Doctor Advice & Lifestyle Instructions:</label>
              <textarea
                rows={2}
                value={doctorNotes}
                onChange={(e) => setDoctorNotes(e.target.value)}
                placeholder="أضف تعليمات الطبيب أو النظام الغذائي وموعد المتابعة..."
                className="w-full text-xs p-2 bg-white border border-gray-200 rounded-lg text-gray-800 focus:ring-2 focus:ring-blue-500"
              />
            </div>

            {/* Official Signature Footer */}
            <div className="pt-6 border-t border-gray-300 flex justify-between items-end text-xs text-gray-600 print-footer">
              <div>
                <p className="font-bold text-gray-800">{clinicName} - روشتة إلكترونية معتمدة</p>
                <p className="text-[11px] text-gray-400">Cardios Clinical EHR System</p>
              </div>
              <div className="text-right">
                <p className="text-xs text-gray-400 mb-6">Physician Signature & Stamp:</p>
                <div className="w-52 border-b-2 border-gray-800 pb-1 text-center font-bold text-gray-900">
                  {doctorName || 'الطبيب المعالج'}
                </div>
                <p className="text-[10px] text-gray-500 mt-1">استشاري أمراض القلب والقسطرة</p>
              </div>
            </div>
          </div>
        </div>
      </div>

      {showPrintModal && selectedPatient && (
        <PrintableMedicalDocument
          type="prescription"
          data={{
            patientName: selectedPatient.name,
            patientId: selectedPatient.id,
            date: new Date().toLocaleDateString('ar-EG'),
            diagnosis: 'متابعة أمراض القلب والأوعية الدموية',
            medications: medications,
            doctorNotes: doctorNotes,
            doctorName: doctorName || 'الطبيب المعالج',
            doctorSpecialty: 'استشاري أمراض القلب والأوعية الدموية والقسطرة التداخلية',
            clinicName: clinicName,
            licenseNumber: 'ترخيص نقابة الأطباء المعتمد / ج.م.ع'
          }}
          onClose={() => setShowPrintModal(false)}
        />
      )}
    </div>
  );
}
