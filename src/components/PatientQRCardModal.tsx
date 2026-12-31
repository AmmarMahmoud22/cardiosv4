import React, {useEffect, useState} from 'react';
import {X, Printer, Share2, QrCode, Smartphone, CheckCircle, ShieldCheck, Copy, RefreshCw, ShieldOff, AlertTriangle} from 'lucide-react';
import {doc, getDoc, setDoc} from 'firebase/firestore';
import {db, patientDb} from '../lib/firebase';
import {generatePatientToken, isStrongPatientToken} from '../lib/patientAuth';

interface Props {
  patientName: string;
  patientId: string;
  doctorName?: string;
  clinicName?: string;
  clinicPhone?: string;
  onClose: () => void;
  /** Use the patient card session's own Firebase app instead of the clinic sign-in. */
  usePatientSession?: boolean;
}

export default function PatientQRCardModal({
  patientName,
  patientId,
  doctorName = '',
  clinicName = '',
  clinicPhone = '',
  onClose,
  usePatientSession = false
}: Props) {
  const fdb = usePatientSession ? patientDb : db;
  // The clinic's own settings (لوحة الإعدادات) are the source of truth for the
  // names printed on the card and in the WhatsApp message.
  const [settingsNames, setSettingsNames] = useState<{doctorName: string; clinicName: string}>({
    doctorName: '',
    clinicName: ''
  });
  const resolvedDoctorName = settingsNames.doctorName || (doctorName || '').trim() || 'الطبيب المعالج';
  const resolvedClinicName = settingsNames.clinicName || (clinicName || '').trim() || 'عيادة أمراض القلب والأوعية الدموية';

  // Generate secure token and portal access URL
  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://cardios-clinic.app';
  const [patientToken, setPatientToken] = useState<string>('');
  const [tokenError, setTokenError] = useState<string>('');
  const [cardRevoked, setCardRevoked] = useState<boolean>(false);
  const [tokenBusy, setTokenBusy] = useState<boolean>(false);
  const [confirmRevoke, setConfirmRevoke] = useState<boolean>(false);
  const portalUrl = `${currentOrigin}/?patientId=${patientId}&portal=true&token=${patientToken}`;
  const qrImageUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(portalUrl)}&color=1e3a8a&bgcolor=ffffff`;

  // Use the token already stored on the patient record. If there is none (or it is an
  // old short token), a clinician issues a new random one and stores it.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const pRef = doc(fdb, 'patients', patientId);
        const snap = await getDoc(pRef);
        const data = snap.exists() ? snap.data() : {};
        // Read the clinic's settings so the card never falls back to a name the
        // patient record carried from an older account.
        const patientDoctorId = typeof (data as any).doctorId === 'string' ? (data as any).doctorId : '';
        if (patientDoctorId) {
          try {
            const schedSnap = await getDoc(doc(fdb, 'doctor_schedules', patientDoctorId));
            if (schedSnap.exists() && !cancelled) {
              const sched = schedSnap.data() as any;
              setSettingsNames({
                doctorName: typeof sched.doctorName === 'string' ? sched.doctorName.trim() : '',
                clinicName: typeof sched.clinicName === 'string' ? sched.clinicName.trim() : ''
              });
            }
          } catch (settingsError) {
            console.warn('Failed to read the clinic settings for the card:', settingsError);
          }
        }
        const stored = data.accessToken || data.securityToken || '';
        // A revoked card must stay revoked until a clinician issues a new token.
        if (data.cardRevoked === true) {
          if (!cancelled) {
            setCardRevoked(true);
            setPatientToken('');
          }
          return;
        }
        if (isStrongPatientToken(stored)) {
          if (!cancelled) setPatientToken(stored);
          return;
        }
        const fresh = generatePatientToken();
        await setDoc(pRef, {accessToken: fresh, securityToken: fresh, cardRevoked: false}, {merge: true});
        if (!cancelled) setPatientToken(fresh);
      } catch (e) {
        console.warn('Failed to load or issue the patient card token:', e);
        if (!cancelled) setTokenError('تعذر إصدار الكارت. اطلب من العيادة إصدار كارت جديد.');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [patientId]);

  const rotateCardToken = async () => {
    if (tokenBusy) return;
    setTokenBusy(true);
    setTokenError('');
    try {
      const fresh = generatePatientToken();
      await setDoc(
        doc(fdb, 'patients', patientId),
        {
          accessToken: fresh,
          securityToken: fresh,
          cardRevoked: false,
          cardRevokedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        {merge: true}
      );
      setPatientToken(fresh);
      setCardRevoked(false);
      setConfirmRevoke(false);
    } catch (e) {
      console.warn('Failed to rotate the patient card token:', e);
      setTokenError('تعذر إصدار رمز جديد. تأكد من تسجيل الدخول بحساب الطبيب صاحب العيادة.');
    } finally {
      setTokenBusy(false);
    }
  };

  const revokeCardToken = async () => {
    if (tokenBusy) return;
    setTokenBusy(true);
    setTokenError('');
    try {
      await setDoc(
        doc(fdb, 'patients', patientId),
        {
          accessToken: '',
          securityToken: '',
          cardRevoked: true,
          cardRevokedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        },
        {merge: true}
      );
      setPatientToken('');
      setCardRevoked(true);
      setConfirmRevoke(false);
    } catch (e) {
      console.warn('Failed to revoke the patient card token:', e);
      setTokenError('تعذر إلغاء الرمز. تأكد من تسجيل الدخول بحساب الطبيب صاحب العيادة.');
    } finally {
      setTokenBusy(false);
    }
  };

  const whatsappText = `*كارت المتابعة الذكية - ${resolvedClinicName}* 🫀
عزيزي المريض: *${patientName}*
رقم الملف: #${patientId}
رمز التحقق الأمني: ${patientToken}

حرصاً على سلامة قلبك واستقرار ضغط الدم، تم تفعيل بوابة المتابعة المنزلية الخاصة بك.
📱 *رابط الدخول المباشر لحسابك:*
${portalUrl}

*من خلال الرابط يمكنك:*
✅ تسجيل قياسات الضغط والنبض يومياً لتصل لطبيبك لحظياً.
✅ متابعة مواعيد أخذ الأدوية والجرعات اليومية.
✅ تحميل أحدث روشتة ونتائج التحاليل الطبية المعتمدة.
✅ مراسلة طبيبك المعالج مباشرة عبر البوابة.
${clinicPhone ? `\n📞 *هاتف العيادة:* ${clinicPhone}` : ''}
👨‍⚕️ ${resolvedDoctorName} - Cardios`;

  const whatsappUrl = `https://wa.me/?text=${encodeURIComponent(whatsappText)}`;

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-xs flex items-center justify-center z-50 p-4 overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden animate-in fade-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="p-4 bg-gradient-to-r from-blue-900 via-indigo-900 to-blue-950 text-white flex items-center justify-between no-print">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-600/30 rounded-xl border border-blue-400/20">
              <QrCode size={20} className="text-blue-300" />
            </div>
            <div>
              <h3 className="font-bold text-sm">Patient Smart QR Access Card</h3>
              <p className="text-[11px] text-blue-200/80">كارت الوصول الذكي - {resolvedClinicName}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
          >
            <X size={20} />
          </button>
        </div>

        {/* Printable Card Area */}
        <div className="p-6 bg-gray-50 flex flex-col items-center">
          <div id="qr-printable-card" className="printable bg-white p-6 rounded-2xl border-2 border-blue-200 shadow-sm max-w-sm w-full text-center relative overflow-hidden">
            <div className="absolute top-0 left-0 right-0 h-2 bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-800" />

            {/* Clinic Info */}
            <div className="mb-4">
              <img src="/assets/aistudio/image_54a63720.png" alt={resolvedClinicName} className="h-14 w-auto object-contain mx-auto mb-2" />
              <span className="text-[10px] font-bold text-blue-900 tracking-widest uppercase bg-blue-50 px-2.5 py-0.5 rounded-full border border-blue-200">
                Cardios Clinical Care
              </span>
              <h2 className="text-lg font-black text-gray-900 mt-1">{resolvedClinicName}</h2>
              <p className="text-[11px] text-gray-500">{resolvedDoctorName}</p>
            </div>

            {/* Patient Name badge */}
            <div className="p-2.5 bg-blue-50/70 rounded-xl border border-blue-100 mb-4">
              <span className="text-[11px] text-gray-500 block">اسم المريض (Patient Name)</span>
              <p className="font-bold text-blue-900 text-base">{patientName}</p>
              <div className="flex items-center justify-center gap-3 mt-1 text-[10px] text-gray-500">
                <span>File ID: #{patientId}</span>
                <span>•</span>
                <span className="font-mono bg-white px-2 py-0.5 rounded border border-blue-200 text-blue-700 font-bold">
                  رمز الأمان: {patientToken}
                </span>
              </div>
            </div>

            {/* QR Code Container */}
            {cardRevoked ? (
              <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl mb-4 text-center" dir="rtl">
                <ShieldOff size={28} className="mx-auto text-rose-600 mb-1" />
                <p className="text-xs font-bold text-rose-800">رمز الكارت ملغي</p>
                <p className="text-[11px] text-rose-700 mt-1 leading-relaxed">
                  الرابط والـQR القديم لم يعودا يفتحان ملف المريض. اضغط «إصدار رمز جديد» لعمل كارت جديد.
                </p>
              </div>
            ) : (
              <div className="p-3 bg-white rounded-xl border border-gray-200 shadow-2xs inline-block mb-4">
                <img
                  src={qrImageUrl}
                  alt={`QR Access code for ${patientName}`}
                  className="w-48 h-48 mx-auto"
                />
              </div>
            )}

            {/* Scan Instructions */}
            <div className="text-left text-xs text-gray-600 space-y-1.5 bg-gray-50 p-3 rounded-xl border border-gray-200 mb-2" dir="rtl">
              <p className="font-bold text-gray-800 text-[11px] mb-1">تعليمات المريض:</p>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-[10px]">١</span>
                <span>امسح الرمز بكاميرا هاتفك المحمول.</span>
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-[10px]">٢</span>
                <span>افتح البوابة فوراً دون الحاجة لتحميل تطبيقات.</span>
              </div>
              <div className="flex items-center gap-2 text-[11px]">
                <span className="w-4 h-4 rounded-full bg-blue-100 text-blue-700 font-bold flex items-center justify-center text-[10px]">٣</span>
                <span>سجّل قراءات ضغطك يومياً لتصل لطبيبك مباشرة.</span>
              </div>
            </div>

            <p className="text-[10px] text-gray-400 mt-2">
              🔒 اتصال مشفر وآمن مع {resolvedClinicName}
            </p>
          </div>
        </div>

        {/* Modal Actions Footer */}
        {tokenError && (
          <div className="px-4 pb-2 no-print">
            <p className="text-[11px] font-semibold text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2" dir="rtl">
              {tokenError}
            </p>
          </div>
        )}
        <div className="p-4 bg-white border-t border-gray-200 flex items-center justify-end gap-2 no-print flex-wrap">
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white shadow-xs transition-all active:scale-95"
          >
            <Share2 size={15} />
            <span>Send to Patient (WhatsApp)</span>
          </a>
          <button
            onClick={() => window.print()}
            className="flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-xl bg-blue-600 hover:bg-blue-700 text-white shadow-xs transition-all active:scale-95"
          >
            <Printer size={15} />
            <span>Print Access Card</span>
          </button>
          <button
            onClick={rotateCardToken}
            disabled={tokenBusy}
            title="يصدر رمزاً جديداً ويلغي كل الروابط القديمة"
            className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-slate-700 hover:bg-slate-800 disabled:opacity-50 text-white shadow-xs transition-all active:scale-95"
          >
            <RefreshCw size={14} />
            <span>{tokenBusy ? 'جارٍ التنفيذ…' : 'إصدار رمز جديد'}</span>
          </button>
          {confirmRevoke ? (
            <button
              onClick={revokeCardToken}
              disabled={tokenBusy}
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl bg-rose-700 hover:bg-rose-800 disabled:opacity-50 text-white shadow-xs transition-all active:scale-95"
            >
              <AlertTriangle size={14} />
              <span>تأكيد الإلغاء</span>
            </button>
          ) : (
            <button
              onClick={() => setConfirmRevoke(true)}
              disabled={tokenBusy || cardRevoked}
              title="يلغي رمز الكارت الحالي فوراً"
              className="flex items-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-xl border border-rose-300 text-rose-700 hover:bg-rose-50 disabled:opacity-40 shadow-xs transition-all active:scale-95"
            >
              <ShieldOff size={14} />
              <span>إلغاء الرمز</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
