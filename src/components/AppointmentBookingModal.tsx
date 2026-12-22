import React, { useState, useEffect, useMemo } from 'react';
import { addDoc, collection, doc, getDoc, getDocs, query, setDoc, where } from 'firebase/firestore';
import { onAuthStateChanged } from 'firebase/auth';
import { db, auth } from '../lib/firebase';
import { Patient } from '../types/ehr';
import { StaffRole } from '../types/clinic';
import { DoctorWorkingDay } from '../types/appointment';
import { AlertTriangle, Calendar as CalendarIcon, CheckCircle2, Clock, Loader2, X } from 'lucide-react';

const ARABIC_DAYS = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function formatDateYMD(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function generateTimeSlots(start = '16:00', end = '21:00', stepMinutes = 30): string[] {
  const [sh, sm] = start.split(':').map(Number);
  const [eh, em] = end.split(':').map(Number);
  if (Number.isNaN(sh) || Number.isNaN(eh)) return ['16:00', '16:30', '17:00', '17:30', '18:00'];
  const startTotal = sh * 60 + (sm || 0);
  const endTotal = eh * 60 + (em || 0);
  const slots: string[] = [];
  for (let mins = startTotal; mins < endTotal && slots.length < 24; mins += Math.max(15, stepMinutes)) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    slots.push(`${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`);
  }
  return slots;
}

export default function AppointmentBookingModal({
  onClose,
  onBooked,
  doctorId = '',
  clinicCode = '',
  staffUids = [],
  staffRole = 'doctor'
}: {
  onClose: () => void;
  onBooked?: (message: string) => void;
  doctorId?: string;
  clinicCode?: string;
  staffUids?: string[];
  staffRole?: StaffRole;
}) {
  const [authUid, setAuthUid] = useState<string>(() => auth.currentUser?.uid || '');
  const [patients, setPatients] = useState<Array<Patient & { age?: number; phone?: string }>>([]);
  const [workingDays, setWorkingDays] = useState<DoctorWorkingDay[]>([]);
  const [slotDurationMinutes, setSlotDurationMinutes] = useState<number>(30);
  const [bookedCountByDate, setBookedCountByDate] = useState<Record<string, number>>({});
  const [loadingSchedule, setLoadingSchedule] = useState(false);

  const [patientId, setPatientId] = useState('');
  const [type, setType] = useState<'كشف جديد' | 'استشارة ومتابعة' | 'فحص إيكو / رسم قلب'>('كشف جديد');
  const [selectedDate, setSelectedDate] = useState<string>('');
  const [selectedTime, setSelectedTime] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => setAuthUid(u?.uid || ''));
    return () => unsub();
  }, []);

  useEffect(() => {
    const fetchAll = async () => {
      if (!doctorId || !authUid) {
        setPatients([]);
        return;
      }
      setLoadingSchedule(true);
      try {
        const isRec = staffRole === 'receptionist';
        const pQ = isRec
          ? query(collection(db, 'patients'), where('staffUids', 'array-contains', authUid))
          : query(collection(db, 'patients'), where('doctorId', '==', doctorId));

        const aQ = isRec
          ? query(collection(db, 'appointments'), where('staffUids', 'array-contains', authUid))
          : query(collection(db, 'appointments'), where('doctorId', '==', doctorId));

        const [pSnap, schedSnap, aSnap] = await Promise.all([
          getDocs(pQ),
          getDoc(doc(db, 'doctor_schedules', doctorId)),
          getDocs(aQ)
        ]);

        const allPatients = pSnap.docs.map((d) => ({ id: d.id, ...d.data() })) as Array<Patient & { doctorId?: string; age?: number; phone?: string }>;
        setPatients(isRec ? allPatients.filter((p) => p.doctorId === doctorId) : allPatients);

        if (schedSnap.exists()) {
          const sData = schedSnap.data() as any;
          if (Array.isArray(sData.workingDays)) {
            setWorkingDays(sData.workingDays);
          }
          if (typeof sData.slotDurationMinutes === 'number' && sData.slotDurationMinutes >= 10) {
            setSlotDurationMinutes(sData.slotDurationMinutes);
          }
        }

        const counts: Record<string, number> = {};
        aSnap.docs.forEach((d) => {
          const a = d.data() as any;
          if (a.doctorId && a.doctorId !== doctorId) return;
          if (a.status === 'Cancelled' || a.status === 'No-Show') return;
          const dateKey = a.date || (typeof a.startTime === 'string' && a.startTime.length >= 10 ? a.startTime.slice(0, 10) : '');
          if (dateKey) {
            counts[dateKey] = (counts[dateKey] || 0) + 1;
          }
        });
        setBookedCountByDate(counts);
      } catch (e) {
        console.warn('Error loading booking schedule:', e);
      } finally {
        setLoadingSchedule(false);
      }
    };
    fetchAll();
  }, [doctorId, staffRole, authUid]);

  // Build next 14 days with working day status and capacity
  const upcomingDays = useMemo(() => {
    const days: Array<{
      dateStr: string;
      dayOfWeek: number;
      dayNameAr: string;
      shortDateAr: string;
      enabled: boolean;
      maxCapacity: number;
      booked: number;
      startTime: string;
      endTime: string;
      isFull: boolean;
    }> = [];
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    for (let i = 0; i < 14; i++) {
      const dt = new Date(today);
      dt.setDate(today.getDate() + i);
      const dateStr = formatDateYMD(dt);
      const dow = dt.getDay();
      const rule = workingDays.find((w) => w.dayOfWeek === dow);
      const hasSchedule = workingDays.length > 0;
      const enabled = hasSchedule ? Boolean(rule?.enabled) : true;
      const maxCapacity = hasSchedule ? Number(rule?.maxCapacity || 20) : 30;
      const booked = bookedCountByDate[dateStr] || 0;
      const startTime = rule?.startTime || '16:00';
      const endTime = rule?.endTime || '21:00';
      days.push({
        dateStr,
        dayOfWeek: dow,
        dayNameAr: ARABIC_DAYS[dow],
        shortDateAr: dt.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' }),
        enabled,
        maxCapacity,
        booked,
        startTime,
        endTime,
        isFull: booked >= maxCapacity
      });
    }
    return days;
  }, [workingDays, bookedCountByDate]);

  // Auto-select first available open day when schedule finishes loading
  useEffect(() => {
    if (!selectedDate && upcomingDays.length > 0) {
      const firstOpen = upcomingDays.find((d) => d.enabled && !d.isFull) || upcomingDays[0];
      setSelectedDate(firstOpen.dateStr);
    }
  }, [upcomingDays, selectedDate]);

  const selectedDayInfo = useMemo(() => {
    if (!selectedDate) return null;
    const found = upcomingDays.find((d) => d.dateStr === selectedDate);
    if (found) return found;
    const parsed = new Date(`${selectedDate}T00:00:00`);
    if (Number.isNaN(parsed.getTime())) return null;
    const dow = parsed.getDay();
    const rule = workingDays.find((w) => w.dayOfWeek === dow);
    const hasSchedule = workingDays.length > 0;
    const enabled = hasSchedule ? Boolean(rule?.enabled) : true;
    const maxCapacity = hasSchedule ? Number(rule?.maxCapacity || 20) : 30;
    const booked = bookedCountByDate[selectedDate] || 0;
    return {
      dateStr: selectedDate,
      dayOfWeek: dow,
      dayNameAr: ARABIC_DAYS[dow],
      shortDateAr: parsed.toLocaleDateString('ar-EG', { day: 'numeric', month: 'short' }),
      enabled,
      maxCapacity,
      booked,
      startTime: rule?.startTime || '16:00',
      endTime: rule?.endTime || '21:00',
      isFull: booked >= maxCapacity
    };
  }, [selectedDate, upcomingDays, workingDays, bookedCountByDate]);

  const timeSlots = useMemo(() => {
    if (!selectedDayInfo) return generateTimeSlots();
    return generateTimeSlots(selectedDayInfo.startTime, selectedDayInfo.endTime, slotDurationMinutes);
  }, [selectedDayInfo, slotDurationMinutes]);

  useEffect(() => {
    if (timeSlots.length > 0 && (!selectedTime || !timeSlots.includes(selectedTime))) {
      setSelectedTime(timeSlots[0]);
    }
  }, [timeSlots]);

  const isBookingBlocked = Boolean(
    selectedDayInfo && (!selectedDayInfo.enabled || selectedDayInfo.isFull)
  );

  const saveAppointment = async () => {
    setError('');
    if (!patientId) {
      setError('يرجى اختيار المريض أولاً.');
      return;
    }
    if (!selectedDate || !selectedTime) {
      setError('يرجى اختيار تاريخ ووقت الموعد.');
      return;
    }
    if (selectedDayInfo && !selectedDayInfo.enabled) {
      setError(`يوم ${selectedDayInfo.dayNameAr} غير متاح للحجز (إجازة) حسب إعدادات العيادة.`);
      return;
    }
    if (selectedDayInfo && selectedDayInfo.isFull) {
      setError(`اكتملت السعة اليومية ليوم ${selectedDayInfo.dayNameAr} (${selectedDayInfo.booked}/${selectedDayInfo.maxCapacity}). يرجى اختيار يوم آخر.`);
      return;
    }

    setSaving(true);
    try {
      const patient = patients.find((p) => p.id === patientId);
      const nextQueue = (selectedDayInfo?.booked || 0) + 1;
      const startTimeIso = `${selectedDate}T${selectedTime}`;
      await addDoc(collection(db, 'appointments'), {
        patientId,
        patientName: patient?.name || '',
        patientPhone: patient?.phone || '',
        doctorId,
        clinicCode,
        staffUids,
        date: selectedDate,
        startTime: startTimeIso,
        queueNumber: nextQueue,
        type,
        status: 'Scheduled',
        createdAt: new Date().toISOString()
      });

      // Keep public slot counter synced (best effort)
      try {
        await setDoc(
          doc(db, 'doctor_schedules', doctorId, 'slot_counts', selectedDate),
          {
            doctorId,
            date: selectedDate,
            count: nextQueue,
            updatedAt: new Date().toISOString()
          },
          { merge: true }
        );
      } catch (cntErr) {
        console.warn('Slot counter sync notice:', cntErr);
      }

      const dayLabel = selectedDayInfo ? `${selectedDayInfo.dayNameAr} ${selectedDayInfo.shortDateAr}` : selectedDate;
      const msg = `تم تأكيد حجز موعد ${patient?.name || 'المريض'} يوم ${dayLabel} الساعة ${selectedTime} (دور #${nextQueue}).`;
      setSuccessMessage(msg);
      if (onBooked) onBooked(msg);
      setTimeout(() => {
        onClose();
      }, 950);
    } catch (e) {
      console.error('Error booking appointment:', e);
      setError('تعذر حفظ الموعد، يرجى التحقق من الصلاحيات والمحاولة مرة أخرى.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 font-sans" dir="rtl">
      <div className="bg-white p-5 sm:p-6 rounded-3xl shadow-xl max-w-lg w-full max-h-[92vh] overflow-y-auto border border-slate-200 animate-in fade-in zoom-in duration-200">
        <div className="flex items-center justify-between pb-4 border-b border-slate-100 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center font-bold border border-blue-100">
              <CalendarIcon size={20} />
            </div>
            <div>
              <h2 className="text-base font-black text-slate-900">حجز موعد مريض جديد</h2>
              <p className="text-[11px] text-slate-400">مرتبط بأيام العمل والسعة اليومية للعيادة تلقائياً</p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-600 rounded-xl hover:bg-slate-100 cursor-pointer">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-4 text-xs">
          {/* Patient Dropdown */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">اختر المريض من سجل العيادة *</label>
            <select
              value={patientId}
              onChange={(e) => setPatientId(e.target.value)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-blue-500"
            >
              <option value="">-- اختر مريض --</option>
              {patients.map((p) => {
                const detailParts = [
                  p.age ? `${p.age} سنة` : '',
                  p.phone ? p.phone : '',
                  !p.age && !p.phone && p.dob ? p.dob : ''
                ].filter(Boolean);
                return (
                  <option key={p.id} value={p.id}>
                    {p.name}{detailParts.length > 0 ? ` — ${detailParts.join(' • ')}` : ''}
                  </option>
                );
              })}
            </select>
          </div>

          {/* Visit Type */}
          <div>
            <label className="block font-bold text-slate-700 mb-1">نوع الكشف أو الزيارة *</label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as any)}
              className="w-full p-2.5 bg-slate-50 border border-slate-200 rounded-xl font-medium focus:ring-2 focus:ring-blue-500"
            >
              <option value="كشف جديد">كشف جديد (First Consultation)</option>
              <option value="استشارة ومتابعة">استشارة ومتابعة (Follow-up)</option>
              <option value="فحص إيكو / رسم قلب">فحص إيكو / رسم قلب (ECHO / ECG Exam)</option>
            </select>
          </div>

          {/* Arabic Working-Day Picker */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="font-bold text-slate-700">اختر يوم الموعد *</label>
              {loadingSchedule && (
                <span className="text-[11px] text-slate-400 flex items-center gap-1">
                  <Loader2 size={12} className="animate-spin" />
                  جاري التحقق من أيام العمل...
                </span>
              )}
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-44 overflow-y-auto p-1 bg-slate-50 rounded-2xl border border-slate-200">
              {upcomingDays.map((d) => {
                const isSelected = selectedDate === d.dateStr;
                const disabled = !d.enabled || d.isFull;
                return (
                  <button
                    key={d.dateStr}
                    type="button"
                    onClick={() => {
                      setSelectedDate(d.dateStr);
                      setError('');
                    }}
                    className={`p-2 rounded-xl border text-center transition-all cursor-pointer ${
                      isSelected
                        ? disabled
                          ? 'bg-rose-50 border-rose-500 text-rose-800'
                          : 'bg-blue-600 border-blue-600 text-white shadow-xs'
                        : disabled
                        ? 'bg-slate-100/80 border-slate-200 text-slate-400'
                        : 'bg-white border-slate-200 text-slate-800 hover:border-blue-400 hover:bg-blue-50/40'
                    }`}
                  >
                    <div className="font-bold text-[11px]">{d.dayNameAr}</div>
                    <div className={`text-[10px] mt-0.5 ${isSelected && !disabled ? 'text-blue-100' : 'text-slate-500'}`}>
                      {d.shortDateAr}
                    </div>
                    <div className={`text-[9px] font-bold mt-0.5 ${
                      !d.enabled
                        ? 'text-rose-500'
                        : d.isFull
                        ? 'text-amber-600'
                        : isSelected
                        ? 'text-blue-100'
                        : 'text-emerald-600'
                    }`}>
                      {!d.enabled ? 'إجازة' : d.isFull ? `مكتمل (${d.booked}/${d.maxCapacity})` : `${d.booked}/${d.maxCapacity}`}
                    </div>
                  </button>
                );
              })}
            </div>

            {selectedDayInfo && !selectedDayInfo.enabled && (
              <div className="mt-2 p-2.5 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl flex items-center gap-2 font-bold">
                <AlertTriangle size={15} className="shrink-0" />
                <span>يوم {selectedDayInfo.dayNameAr} ({selectedDayInfo.shortDateAr}) مغلق / إجازة في إعدادات العيادة — لا يمكن الحجز فيه.</span>
              </div>
            )}

            {selectedDayInfo && selectedDayInfo.enabled && selectedDayInfo.isFull && (
              <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl flex items-center gap-2 font-bold">
                <AlertTriangle size={15} className="shrink-0" />
                <span>اكتملت السعة اليومية ({selectedDayInfo.booked}/{selectedDayInfo.maxCapacity}). يرجى اختيار يوم آخر.</span>
              </div>
            )}

            {selectedDayInfo && selectedDayInfo.enabled && !selectedDayInfo.isFull && (
              <div className="mt-2 text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-xl px-3 py-1.5 font-medium flex items-center justify-between">
                <span>متاح للحجز ({selectedDayInfo.dayNameAr} {selectedDayInfo.shortDateAr})</span>
                <span className="font-mono font-bold">المتبقي: {selectedDayInfo.maxCapacity - selectedDayInfo.booked} من {selectedDayInfo.maxCapacity}</span>
              </div>
            )}
          </div>

          {/* Time Slot Selector */}
          {selectedDayInfo && selectedDayInfo.enabled && (
            <div>
              <label className="block font-bold text-slate-700 mb-1.5 flex items-center gap-1.5">
                <Clock size={14} className="text-blue-600" />
                <span>اختر وقت الموعد ({selectedDayInfo.startTime} - {selectedDayInfo.endTime})</span>
              </label>
              <div className="grid grid-cols-4 gap-1.5 max-h-32 overflow-y-auto">
                {timeSlots.map((slot) => (
                  <button
                    key={slot}
                    type="button"
                    onClick={() => setSelectedTime(slot)}
                    className={`py-2 px-1 rounded-xl border text-[11px] font-mono font-bold transition-all cursor-pointer ${
                      selectedTime === slot
                        ? 'bg-blue-600 text-white border-blue-600 shadow-xs'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-blue-50 hover:border-blue-300'
                    }`}
                  >
                    {slot}
                  </button>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 rounded-xl font-bold flex items-center gap-2">
              <AlertTriangle size={15} className="shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl font-bold flex items-center gap-2">
              <CheckCircle2 size={16} className="text-emerald-600 shrink-0" />
              <span>{successMessage}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 mt-5 pt-4 border-t border-slate-100">
          <button
            type="button"
            onClick={saveAppointment}
            disabled={!patientId || !selectedDate || !selectedTime || isBookingBlocked || saving}
            className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-xl shadow-xs transition-all disabled:opacity-50 cursor-pointer"
          >
            {saving ? 'جاري الحجز...' : 'تأكيد وحفظ الموعد'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs rounded-xl transition-all cursor-pointer"
          >
            إلغاء
          </button>
        </div>
      </div>
    </div>
  );
}
