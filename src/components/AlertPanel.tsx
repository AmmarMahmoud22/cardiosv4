import React, {useState, useEffect} from 'react';
import {collection, query, where, orderBy, limit, onSnapshot, updateDoc, doc} from 'firebase/firestore';
import {onAuthStateChanged} from 'firebase/auth';
import {db, auth} from '../lib/firebase';
import {StaffRole} from '../types/clinic';
import {isAbnormalBp} from '../lib/vitalsAlerts';
import {doseDueMinutes, doseSlotText} from '../lib/medicationSchedule';
import {AlertCircle, CheckCircle, ShieldCheck, MessageCircle, Clock} from 'lucide-react';

// Vitals timestamps arrive as an ISO string, a Firestore Timestamp, or an older value
// such as "13T13:14:01.181Z-12-2026" (an ISO string split on "-" and reversed).
// Normalise all of them to one readable local date and time.
const formatAlertTime = (value: any): string => {
  const pad = (n: number) => String(n).padStart(2, '0');
  const render = (d: Date) => {
    if (!d || isNaN(d.getTime())) return '';
    return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} • ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  if (value === null || value === undefined || value === '') return 'اليوم';
  if (value instanceof Date) return render(value) || 'اليوم';
  if (typeof value?.toDate === 'function') return render(value.toDate()) || 'اليوم';
  const raw = String(value).trim();
  const legacy = raw.match(/^(\d{1,2})T(\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?Z?)-(\d{1,2})-(\d{4})$/);
  if (legacy) {
    const repaired = render(new Date(`${legacy[4]}-${pad(Number(legacy[3]))}-${pad(Number(legacy[1]))}T${legacy[2]}`));
    if (repaired) return repaired;
  }
  return render(new Date(raw)) || raw;
};

export default function AlertPanel({
  doctorId = '',
  staffRole = 'doctor'
}: {
  doctorId?: string;
  staffRole?: StaffRole;
}) {
  const [authUid, setAuthUid] = useState<string>(() => auth.currentUser?.uid || '');
  const [alerts, setAlerts] = useState<any[]>([]);

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setAuthUid(u?.uid || ''));
    return () => unsub();
  }, []);

  useEffect(() => {
    if (!doctorId || !authUid) {
      setAlerts([]);
      return;
    }
    const isRec = staffRole === 'receptionist';
    const q = isRec
      ? query(collection(db, 'vitals'), where('staffUids', 'array-contains', authUid))
      : query(collection(db, 'vitals'), where('doctorId', '==', doctorId));
    return onSnapshot(q, (snapshot) => {
      const allAlerts = snapshot.docs
        .map(d => ({id: d.id, ...d.data()}))
        .filter((a: any) => isAbnormalBp(a) && a.doctorId === doctorId);
      setAlerts(allAlerts);
    });
  }, [doctorId, staffRole, authUid]);

  // Unread patient messages (seen state is kept in this browser only)
  const [patientMsgs, setPatientMsgs] = useState<any[]>([]);
  const [seenMsgs, setSeenMsgs] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('cardios_seen_msgs') || '{}'); } catch { return {}; }
  });

  useEffect(() => {
    if (!doctorId || !authUid || staffRole === 'receptionist') {
      setPatientMsgs([]);
      return;
    }
    const q = query(collection(db, 'messages'), where('doctorId', '==', doctorId));
    return onSnapshot(q, (snapshot) => {
      setPatientMsgs(snapshot.docs.map(d => ({id: d.id, ...d.data()})).filter((m: any) => m.sender === 'patient'));
    }, (err) => console.warn('Patient messages listener error:', err));
  }, [doctorId, staffRole, authUid]);

  // Missed doses: latest prescription per patient, reminder time passed (10 min grace) and no "taken" message today
  const [patientList, setPatientList] = useState<any[]>([]);
  const [rxByPatient, setRxByPatient] = useState<Record<string, any[]>>({});
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  useEffect(() => {
    const t = setInterval(() => setNowTick(Date.now()), 30000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    if (!doctorId || !authUid || staffRole === 'receptionist') {
      setPatientList([]);
      return;
    }
    const q = query(collection(db, 'patients'), where('doctorId', '==', doctorId));
    return onSnapshot(q, (snapshot) => {
      setPatientList(snapshot.docs.map(d => ({id: d.id, name: (d.data() as any).name})));
    }, (err) => console.warn('Patients listener error:', err));
  }, [doctorId, staffRole, authUid]);

  const patientIdsKey = patientList.map(p => p.id).join(',');
  useEffect(() => {
    if (!patientIdsKey) {
      setRxByPatient({});
      return;
    }
    const unsubs = patientIdsKey.split(',').map(pid =>
      onSnapshot(
        query(collection(db, 'patients', pid, 'prescriptions'), orderBy('createdAt', 'desc'), limit(1)),
        (snap) => {
          const meds = snap.empty ? [] : ((snap.docs[0].data() as any).medications || []);
          setRxByPatient(prev => ({...prev, [pid]: Array.isArray(meds) ? meds : []}));
        },
        (err) => console.warn('Prescription listener error:', err)
      )
    );
    return () => unsubs.forEach(u => u());
  }, [patientIdsKey]);

  const TAKEN_PREFIX = '💊 تم أخذ الدواء: ';
  const nowD = new Date(nowTick);
  const nowMin = nowD.getHours() * 60 + nowD.getMinutes();
  const missedDoses: any[] = [];
  patientList.forEach(p => {
    (rxByPatient[p.id] || []).forEach((m: any) => {
      const due = doseDueMinutes(m?.instructions, m?.reminderTime);
      if (due === null) return;
      if (nowMin < due + 10) return;
      const taken = patientMsgs.some((x: any) =>
        x.patientId === p.id && typeof x.text === 'string' && x.text.startsWith(TAKEN_PREFIX + m.name + ' (') &&
        x.timestamp && new Date(x.timestamp).toDateString() === nowD.toDateString()
      );
      if (!taken) missedDoses.push({key: p.id + m.name, patientName: p.name || p.id, med: m.name, time: doseSlotText(m?.instructions, m?.reminderTime)});
    });
  });

  const unreadByPatient = Object.values(
    patientMsgs.reduce((acc: Record<string, any>, m: any) => {
      const seen = seenMsgs[m.patientId] || '';
      if (String(m.timestamp || '') <= seen) return acc;
      const cur = acc[m.patientId] || {patientId: m.patientId, patientName: m.patientName, count: 0, last: '', text: ''};
      cur.count += 1;
      if (String(m.timestamp || '') > cur.last) { cur.last = String(m.timestamp || ''); cur.text = m.text; }
      acc[m.patientId] = cur;
      return acc;
    }, {})
  ) as any[];

  const markMsgsSeen = (patientId: string, last: string) => {
    const next = {...seenMsgs, [patientId]: last};
    setSeenMsgs(next);
    try { localStorage.setItem('cardios_seen_msgs', JSON.stringify(next)); } catch { /* ignore */ }
  };

  const acknowledgeAlert = async (id: string) => {
    await updateDoc(doc(db, 'vitals', id), {status: 'acknowledged'});
  };

  const activeAlerts = alerts.filter(a => !a.status);

  return (
    <div className="bg-white p-5 rounded-2xl border border-slate-200 mt-6 font-sans" dir="rtl">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <AlertCircle className="text-slate-400" size={18} />
          <span>تنبيهات الضغط الحرجة والمراقبة المستمرة (Active RPM Alerts)</span>
        </h2>
        {activeAlerts.length > 0 && (
          <span className="text-xs text-slate-500 shrink-0">{activeAlerts.length} تنبيه حرج</span>
        )}
      </div>

      {missedDoses.length > 0 && (
        <div className="divide-y divide-slate-100 border-b border-slate-100">
          {missedDoses.map((d: any) => (
            <div key={d.key} className="py-2.5 flex items-start gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 mt-1.5 shrink-0" />
              <div>
                <p className="text-xs font-medium text-slate-800">جرعة فائتة: {d.med} • المريض: {d.patientName}</p>
                <p className="text-[11px] text-slate-500 mt-0.5">ميعاد الجرعة {d.time} ولم يسجّل المريض أخذها اليوم</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {unreadByPatient.length > 0 && (
        <div className="divide-y divide-slate-100 border-b border-slate-100">
          {unreadByPatient.map((u: any) => (
            <div key={u.patientId} className="py-2.5 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400 mt-1.5 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-800">رسالة جديدة من المريض: {u.patientName || u.patientId} ({u.count})</p>
                  <p className="text-[11px] text-slate-500 mt-0.5 truncate">{u.text} • افتح ملف المريض للرد</p>
                </div>
              </div>
              <button
                onClick={() => markMsgsSeen(u.patientId, u.last)}
                className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg shrink-0"
              >
                تم الاطلاع
              </button>
            </div>
          ))}
        </div>
      )}

      {activeAlerts.length > 0 ? (
        <div className="divide-y divide-slate-100">
          {activeAlerts.map(alert => (
            <div key={alert.id} className="py-3 flex items-center justify-between gap-3">
              <div className="flex items-start gap-2 min-w-0">
                <span className="w-1.5 h-1.5 rounded-full bg-red-500 mt-1.5 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-medium text-slate-900">
                    {(Number(alert.systolic) < 90 || Number(alert.diastolic) < 60) ? 'قراءة ضغط منخفضة' : 'قراءة ضغط مرتفعة'}: <span className="font-mono">{alert.systolic}/{alert.diastolic}</span> mmHg
                  </p>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    المريض: {alert.patientName || alert.patientId || 'غير محدد'} • {formatAlertTime(alert.timestamp)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => acknowledgeAlert(alert.id)}
                className="px-3 py-1.5 bg-white border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-medium rounded-lg transition-colors shrink-0"
              >
                تأكيد المراجعة
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="py-2">
          <p className="text-xs font-medium text-slate-800 flex items-center gap-2">
            <ShieldCheck size={16} className="text-emerald-600" />
            <span>لا توجد تنبيهات ضغط حرجة معلقة</span>
          </p>
          <p className="text-[11px] text-slate-500 mt-1 pr-6">جميع قراءات الضغط المرسلة من أجهزة المرضى بالعيادة ضمن النطاق الآمن المستقر.</p>
        </div>
      )}
    </div>
  );
}
