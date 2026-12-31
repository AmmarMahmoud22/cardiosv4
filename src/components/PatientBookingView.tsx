import React, { useState, useEffect } from 'react';
import {
  Calendar,
  Clock,
  User,
  Phone,
  CheckCircle2,
  AlertTriangle,
  Users,
  HeartPulse,
  Stethoscope,
  Activity,
  Building2,
  ShieldCheck,
  Sparkles,
  RefreshCw
} from 'lucide-react';
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  getDoc
} from 'firebase/firestore';
import { db } from '../lib/firebase';
import { DoctorScheduleSettings, DoctorWorkingDay, WaitlistEntry } from '../types/appointment';
import DigitalReceiptModal, { ReceiptData } from './DigitalReceiptModal';
import { format, addDays } from 'date-fns';
import { ar } from 'date-fns/locale';


/** Default length of a single appointment slot when the clinic has not set one. */
const DEFAULT_SLOT_MINUTES = 20;
const MAX_SLOTS_PER_DAY = 40;

/** "16:00" -> "1600" so it is a safe Firestore map key. */
function slotKey(time: string): string {
  return time.replace(':', '');
}

/** Build the day's appointment times from the clinic's working hours. */
function buildTimeSlots(startTime: string, endTime: string, stepMinutes: number): string[] {
  const toMinutes = (value: string) => {
    const parts = String(value || '').split(':');
    const hours = Number(parts[0]);
    const minutes = Number(parts[1]);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return NaN;
    return hours * 60 + minutes;
  };
  const start = toMinutes(startTime);
  const end = toMinutes(endTime);
  const step = stepMinutes >= 5 && stepMinutes <= 120 ? stepMinutes : DEFAULT_SLOT_MINUTES;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return [];

  const slots: string[] = [];
  for (let minute = start; minute + step <= end && slots.length < MAX_SLOTS_PER_DAY; minute += step) {
    const hours = Math.floor(minute / 60);
    const mins = minute % 60;
    slots.push(`${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`);
  }
  return slots;
}

export default function PatientBookingView({
  clinicCode: urlClinicCode = '',
  onBackToMain
}: {
  clinicCode?: string;
  onBackToMain?: () => void;
}) {
  const [clinicCode] = useState<string>(urlClinicCode);
  const [schedule, setSchedule] = useState<DoctorScheduleSettings | null>(null);
  const [clinicNotFound, setClinicNotFound] = useState<boolean>(false);
  const [availableDays, setAvailableDays] = useState<Array<{
    dateStr: string;
    dayNameAr: string;
    formattedDisplay: string;
    maxCapacity: number;
    currentBooked: number;
    remaining: number;
    isFull: boolean;
    dayOfWeek: number;
    slots: Array<{ time: string; taken: number; isFull: boolean }>;
    freeSlotCount: number;
  }>>([]);

  const [selectedDateStr, setSelectedDateStr] = useState<string>('');
  const [selectedTime, setSelectedTime] = useState<string>('');
  const [patientName, setPatientName] = useState<string>('');
  const [patientPhone, setPatientPhone] = useState<string>('');
  const [patientAge, setPatientAge] = useState<string>('');
  const [visitType, setVisitType] = useState<'كشف عيادة' | 'متابعة' | 'فحص إيكو'>('كشف عيادة');

  const [bookedSlotsByDate, setBookedSlotsByDate] = useState<Record<string, Record<string, number>>>({});
  const [loadingDays, setLoadingDays] = useState<boolean>(true);
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [bookingError, setBookingError] = useState<string>('');
  const [receiptData, setReceiptData] = useState<ReceiptData | null>(null);
  const [showReceipt, setShowReceipt] = useState<boolean>(false);

  // Waitlist state
  const [isWaitlistMode, setIsWaitlistMode] = useState<boolean>(false);
  const [waitlistAddedSuccess, setWaitlistAddedSuccess] = useState<boolean>(false);

  useEffect(() => {
    const loadScheduleAndSlots = async () => {
      setLoadingDays(true);
      setClinicNotFound(false);
      if (!clinicCode.trim()) {
        setClinicNotFound(true);
        setLoadingDays(false);
        return;
      }

      try {
        const cleanCode = clinicCode.trim();
        const upperCode = cleanCode.toUpperCase();
        let schedSnapDocs = (await getDocs(
          query(collection(db, 'doctor_schedules'), where('clinicCodeUpper', '==', upperCode))
        )).docs;

        if (schedSnapDocs.length === 0) {
          schedSnapDocs = (await getDocs(
            query(collection(db, 'doctor_schedules'), where('clinicCode', '==', cleanCode))
          )).docs;
        }

        const matchedSched = schedSnapDocs.find((d) => d.data().status !== 'suspended');
        if (!matchedSched) {
          setClinicNotFound(true);
          setLoadingDays(false);
          return;
        }

        const resolvedDocId = matchedSched.id;
        const schedData = matchedSched.data() as DoctorScheduleSettings & { staffUids?: string[] };
        const currentSchedule: DoctorScheduleSettings = {
          ...schedData,
          doctorId: schedData.doctorId || resolvedDocId,
          clinicCode: schedData.clinicCode || cleanCode,
          workingDays: Array.isArray(schedData.workingDays) && schedData.workingDays.length > 0
            ? schedData.workingDays
            : [
                { dayOfWeek: 6, dayNameAr: 'السبت', enabled: true, maxCapacity: 10, startTime: '16:00', endTime: '21:00' },
                { dayOfWeek: 0, dayNameAr: 'الأحد', enabled: true, maxCapacity: 10, startTime: '16:00', endTime: '21:00' },
                { dayOfWeek: 2, dayNameAr: 'الثلاثاء', enabled: true, maxCapacity: 10, startTime: '16:00', endTime: '21:00' },
                { dayOfWeek: 4, dayNameAr: 'الخميس', enabled: true, maxCapacity: 12, startTime: '16:00', endTime: '22:00' }
              ],
          instructions: schedData.instructions || 'يرجى التواجد قبل الموعد بـ 15 دقيقة وإحضار التحاليل والأشعة السابقة.'
        };
        setSchedule(currentSchedule);

        // Read ONLY non-PII slot_counts summary subcollection (never query patient appointments publicly)
        const slotCountsSnap = await getDocs(collection(db, 'doctor_schedules', resolvedDocId, 'slot_counts'));
        const bookedCountByDate: Record<string, number> = {};
        const perSlotBookings: Record<string, Record<string, number>> = {};
        slotCountsSnap.forEach((sDoc) => {
          const data = sDoc.data();
          const dateKey = data.date || sDoc.id;
          bookedCountByDate[dateKey] = Math.max(0, Number(data.count) || 0);
          if (data.slots && typeof data.slots === 'object') {
            const cleaned: Record<string, number> = {};
            Object.keys(data.slots).forEach((key) => {
              cleaned[key] = Math.max(0, Number(data.slots[key]) || 0);
            });
            perSlotBookings[dateKey] = cleaned;
          }
        });
        setBookedSlotsByDate(perSlotBookings);

        const slotStepMinutes = Number((schedData as any).slotDurationMinutes) || DEFAULT_SLOT_MINUTES;

        const daysList = [];
        const today = new Date();

        for (let i = 0; i < 14; i++) {
          const checkDate = addDays(today, i);
          const dayOfWeek = checkDate.getDay();
          const matchingConfig = currentSchedule.workingDays?.find(w => w.dayOfWeek === dayOfWeek && w.enabled);

          if (matchingConfig) {
            const dateStr = format(checkDate, 'yyyy-MM-dd');
            const bookedCount = bookedCountByDate[dateStr] || 0;
            const maxCap = matchingConfig.maxCapacity || 10;
            const takenToday = perSlotBookings[dateStr] || {};
            const daySlots = buildTimeSlots(matchingConfig.startTime, matchingConfig.endTime, slotStepMinutes).map((time) => {
              const taken = takenToday[slotKey(time)] || 0;
              return { time, taken, isFull: taken >= 1 };
            });
            const freeSlotCount = daySlots.filter((slot) => !slot.isFull).length;
            // A day stays bookable while it has both capacity left and a free appointment time.
            const remaining = Math.max(0, Math.min(maxCap - bookedCount, freeSlotCount));
            const isFull = remaining === 0;

            daysList.push({
              dateStr,
              dayOfWeek,
              dayNameAr: matchingConfig.dayNameAr,
              formattedDisplay: format(checkDate, 'EEEE d MMMM', { locale: ar }),
              maxCapacity: maxCap,
              currentBooked: bookedCount,
              remaining,
              isFull,
              slots: daySlots,
              freeSlotCount
            });
          }
        }

        setAvailableDays(daysList);
        if (daysList.length > 0) {
          const firstAvailable = daysList.find(d => !d.isFull) || daysList[0];
          setSelectedDateStr(firstAvailable.dateStr);
          setIsWaitlistMode(firstAvailable.isFull);
          const firstFreeSlot = firstAvailable.slots.find(slot => !slot.isFull);
          setSelectedTime(firstFreeSlot ? firstFreeSlot.time : '');
        }
      } catch (err) {
        console.error('Error loading clinic slots:', err);
      } finally {
        setLoadingDays(false);
      }
    };

    loadScheduleAndSlots();
  }, [clinicCode]);

  const handleDaySelect = (dayObj: typeof availableDays[0]) => {
    setSelectedDateStr(dayObj.dateStr);
    setIsWaitlistMode(dayObj.isFull);
    setWaitlistAddedSuccess(false);
    const firstFreeSlot = dayObj.slots.find(slot => !slot.isFull);
    setSelectedTime(firstFreeSlot ? firstFreeSlot.time : '');
  };

  const renderHeaderLogo = () => {
    if (schedule?.clinicLogoUrl) {
      return (
        <img
          src={schedule.clinicLogoUrl}
          alt="لوجو العيادة"
          className="w-14 h-14 object-contain mx-auto rounded-2xl bg-white p-1 shadow-md border border-white/30"
        />
      );
    }
    switch (schedule?.clinicLogoIcon) {
      case 'Stethoscope': return <Stethoscope size={32} />;
      case 'Activity': return <Activity size={32} />;
      case 'Building2': return <Building2 size={32} />;
      case 'ShieldCheck': return <ShieldCheck size={32} />;
      case 'Sparkles': return <Sparkles size={32} />;
      default: return <HeartPulse size={32} />;
    }
  };

  const handleBookingSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBookingError('');
    if (!patientName.trim() || !patientPhone.trim() || !patientAge.trim() || !selectedDateStr) {
      setBookingError('يرجى استكمال جميع البيانات المطلوبة (الاسم، الهاتف، والسن).');
      return;
    }
    if (!isWaitlistMode && !selectedTime) {
      setBookingError('يرجى اختيار وقت الموعد من الأوقات المتاحة.');
      return;
    }

    setSubmitting(true);

    try {
      const selectedDayObj = availableDays.find(d => d.dateStr === selectedDateStr);
      const targetDoctorId = schedule?.doctorId || '';
      if (!targetDoctorId) {
        setBookingError('تعذر تحديد العيادة المطلوبة للحجز.');
        setSubmitting(false);
        return;
      }

      if (isWaitlistMode || selectedDayObj?.isFull) {
        const nextAvailableDay = availableDays.find(d => d.dateStr > selectedDateStr && !d.isFull) || availableDays[0];

        const waitlistEntry: Omit<WaitlistEntry, 'id'> = {
          doctorId: targetDoctorId,
          clinicCode,
          patientName: patientName.trim(),
          patientPhone: patientPhone.trim(),
          patientAge: patientAge.trim(),
          requestedDate: selectedDateStr,
          suggestedDate: nextAvailableDay ? nextAvailableDay.dateStr : selectedDateStr,
          status: 'Pending',
          createdAt: new Date().toISOString()
        };

        // The standby request is written by the server, which applies the same per-IP
        // and per-phone limits as booking plus a per-day cap on the clinic's list, so
        // the browser can no longer create unlimited entries.
        const waitlistResponse = await fetch('/api/public-waitlist', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify(waitlistEntry)
        });
        const waitlistResult = await waitlistResponse.json().catch(() => ({}) as any);
        if (!waitlistResponse.ok) {
          const code = String(waitlistResult?.error || '');
          setBookingError(
            code === 'waitlist_full'
              ? 'قائمة الانتظار مكتملة لهذا اليوم. اختر يوماً آخر أو تواصل مع العيادة.'
              : code === 'too_many_attempts'
                ? 'تمت محاولات كثيرة من هذا الجهاز. حاول بعد قليل.'
                : 'تعذر إضافة الطلب إلى قائمة الانتظار، يرجى إعادة المحاولة.'
          );
          setSubmitting(false);
          return;
        }
        setWaitlistAddedSuccess(true);
        setSubmitting(false);
        return;
      }

      // The booking is written by the server, which checks the clinic's own daily
      // capacity in a transaction. The browser can no longer create appointments
      // directly, so a script cannot fill a clinic's day.
      const bookingResponse = await fetch('/api/public-booking', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({
          doctorId: targetDoctorId,
          clinicCode,
          date: selectedDateStr,
          time: selectedTime || '16:00',
          patientName: patientName.trim(),
          patientPhone: patientPhone.trim(),
          patientAge: patientAge.trim(),
          visitType
        })
      });
      const bookingResult = await bookingResponse.json().catch(() => ({}) as any);
      if (!bookingResponse.ok) {
        const code = String(bookingResult?.error || '');
        setBookingError(
          code === 'day_full'
            ? 'اكتمل العدد المسموح لهذا اليوم في العيادة. اختر يوماً آخر أو سجّل في قائمة الانتظار.'
            : code === 'clinic_closed'
              ? 'العيادة لا تستقبل كشوفات في هذا اليوم. اختر يوماً آخر.'
              : code === 'too_many_attempts'
                ? 'تمت محاولات حجز كثيرة من هذا الجهاز. حاول بعد قليل.'
                : 'حدث خطأ أثناء حفظ الموعد، يرجى إعادة المحاولة.'
        );
        setSubmitting(false);
        return;
      }
      const queueNumber = Number(bookingResult?.queueNumber) || 1;

      const receipt: ReceiptData = {
        appointmentId: String(bookingResult?.appointmentId || ''),
        queueNumber,
        patientName: patientName.trim(),
        patientPhone: patientPhone.trim(),
        patientAge: patientAge.trim(),
        dateStr: selectedDateStr,
        doctorName: schedule?.doctorName || 'الطبيب المعالج',
        clinicName: schedule?.clinicName || 'عيادة أمراض القلب والقسطرة',
        clinicCode,
        clinicLogoUrl: schedule?.clinicLogoUrl,
        clinicLogoIcon: schedule?.clinicLogoIcon,
        visitType,
        instructions: schedule?.instructions
      };

      setReceiptData(receipt);
      setShowReceipt(true);
    } catch (err) {
      console.error('Error completing booking:', err);
      setBookingError('حدث خطأ أثناء حفظ الموعد، يرجى إعادة المحاولة.');
    } finally {
      setSubmitting(false);
    }
  };

  if (clinicNotFound) {
    return (
      <div className="min-h-screen bg-slate-100 font-sans p-4 flex items-center justify-center text-slate-800" dir="rtl">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-3xl shadow-xl p-8 text-center space-y-4">
          <div className="w-16 h-16 rounded-2xl bg-rose-50 text-rose-600 flex items-center justify-center mx-auto border border-rose-200">
            <AlertTriangle size={32} />
          </div>
          <h2 className="text-lg font-black text-slate-900">العيادة غير موجودة أو غير مفعلة</h2>
          <p className="text-xs text-slate-500 leading-relaxed">
            تأكد من مسح رمز QR الصحيح الصادر من العيادة أو التحقق من كود العيادة ({clinicCode || 'غير محدد'}).
          </p>
          {onBackToMain && (
            <button
              onClick={onBackToMain}
              className="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-all"
            >
              العودة للصفحة الرئيسية
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 font-sans p-3 sm:p-6 flex flex-col items-center justify-center text-slate-800" dir="rtl">
      <div className="w-full max-w-xl bg-white border border-slate-200 rounded-3xl shadow-xl overflow-hidden my-4">
        {/* Top Header Card */}
        <div className="bg-gradient-to-r from-teal-700 via-teal-600 to-blue-700 text-white p-6 sm:p-8 text-center space-y-2 relative overflow-hidden">
          <div className="absolute top-0 right-0 left-0 h-1.5 bg-gradient-to-r from-emerald-400 to-amber-300" />
          {onBackToMain && (
            <button
              onClick={onBackToMain}
              className="absolute top-4 left-4 bg-white/10 hover:bg-white/20 text-white text-xs px-3 py-1.5 rounded-xl transition-colors font-bold"
            >
              &larr; الصفحة الرئيسية
            </button>
          )}

          <div className="w-16 h-16 rounded-2xl bg-white/10 backdrop-blur-md text-white border border-white/20 flex items-center justify-center mx-auto shadow-inner p-1">
            {renderHeaderLogo()}
          </div>

          <h1 className="text-xl sm:text-2xl font-black">{schedule?.clinicName || 'عيادة أمراض القلب والقسطرة'}</h1>
          <p className="text-xs sm:text-sm font-bold text-teal-100">{schedule?.doctorName || 'الطبيب المعالج'}</p>
          <div className="inline-block bg-white/15 backdrop-blur-xs px-3 py-1 rounded-full text-[11px] font-mono font-bold mt-1">
            كود العيادة: {clinicCode}
          </div>
        </div>

        {/* Form Container */}
        <div className="p-5 sm:p-8 space-y-6">
          <div className="text-center space-y-1 pb-2 border-b border-slate-100">
            <h2 className="text-base sm:text-lg font-black text-slate-900">حجز موعد جديد بالعيادة أونلاين</h2>
            <p className="text-xs text-slate-500">اختر اليوم المناسب وأدخل بياناتك لاستلام إيصال الكشف ورقم الدور فوراً</p>
          </div>

          {bookingError && (
            <div className="p-3 bg-rose-50 border border-rose-200 rounded-2xl text-xs font-bold text-rose-700 flex items-center gap-2">
              <AlertTriangle size={16} className="text-rose-600 shrink-0" />
              <span>{bookingError}</span>
            </div>
          )}

          {loadingDays ? (
            <div className="py-12 text-center text-slate-400 text-xs flex flex-col items-center gap-2">
              <RefreshCw size={24} className="animate-spin text-teal-600" />
              <span>جاري التحقق من الأيام المتاحة والأعداد المتبقية...</span>
            </div>
          ) : (
            <form onSubmit={handleBookingSubmit} className="space-y-6">
              {/* Step 1: Select Day */}
              <div className="space-y-3">
                <label className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                  <Calendar size={16} className="text-teal-600" />
                  <span>1. اختر يوم الكشف المفضل:</span>
                </label>

                {availableDays.length === 0 ? (
                  <div className="p-4 bg-amber-50 text-amber-800 rounded-2xl text-xs font-bold text-center">
                    لا توجد أيام متاح بها حجز حالياً. يرجى التواصل مع العيادة مباشرة.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {availableDays.map((day) => {
                      const isSelected = selectedDateStr === day.dateStr;
                      return (
                        <button
                          key={day.dateStr}
                          type="button"
                          onClick={() => handleDaySelect(day)}
                          className={`p-3.5 rounded-2xl border text-right transition-all flex flex-col justify-between space-y-2 ${
                            isSelected
                              ? 'bg-teal-50 border-teal-600 ring-2 ring-teal-500/20 shadow-xs'
                              : 'bg-slate-50 hover:bg-slate-100/80 border-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-black text-xs text-slate-900">{day.formattedDisplay}</span>
                            {day.isFull ? (
                              <span className="text-[10px] bg-rose-100 text-rose-800 font-bold px-2 py-0.5 rounded-full">
                                مكتمل العدد
                              </span>
                            ) : (
                              <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-full">
                                متبقي {day.remaining} مكان
                              </span>
                            )}
                          </div>

                          <div className="text-[10px] text-slate-500 font-medium flex items-center justify-between">
                            <span>السعة: {day.currentBooked} / {day.maxCapacity} مرضى</span>
                            {isSelected && <span className="font-bold text-teal-700">محدد ✓</span>}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Step 2: Select appointment time from the clinic's real capacity */}
              {!isWaitlistMode && availableDays.length > 0 && (() => {
                const selectedDay = availableDays.find(d => d.dateStr === selectedDateStr);
                const daySlots = selectedDay ? selectedDay.slots : [];
                if (daySlots.length === 0) return null;
                return (
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    <label className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                      <Clock size={16} className="text-teal-600" />
                      <span>2. اختر وقت الموعد:</span>
                    </label>
                    <p className="text-[11px] text-slate-500 font-medium">
                      الأوقات المتاحة فعلياً في هذا اليوم حسب سعة العيادة. الوقت المحجوز يظهر مغلقاً.
                    </p>
                    <div className="grid grid-cols-3 sm:grid-cols-4 gap-2">
                      {daySlots.map((slot) => {
                        const isPicked = selectedTime === slot.time;
                        return (
                          <button
                            key={slot.time}
                            type="button"
                            disabled={slot.isFull}
                            onClick={() => setSelectedTime(slot.time)}
                            className={`py-2 rounded-xl border text-xs font-black transition-all ${
                              slot.isFull
                                ? 'bg-slate-100 border-slate-200 text-slate-400 line-through cursor-not-allowed'
                                : isPicked
                                  ? 'bg-teal-600 border-teal-700 text-white shadow-sm'
                                  : 'bg-white border-slate-200 text-slate-800 hover:border-teal-500 hover:text-teal-700'
                            }`}
                          >
                            {slot.time}
                          </button>
                        );
                      })}
                    </div>
                    {selectedTime && (
                      <div className="text-[11px] font-bold text-teal-800 bg-teal-50 border border-teal-200 rounded-xl px-3 py-2 flex items-center gap-1.5">
                        <CheckCircle2 size={14} />
                        <span>الموعد المختار: {selectedTime} — {selectedDay ? selectedDay.formattedDisplay : ''}</span>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Waitlist Warning Notice if Selected Day is Full */}
              {isWaitlistMode && !waitlistAddedSuccess && (
                <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 text-xs space-y-2">
                  <div className="flex items-center gap-2 text-amber-900 font-black">
                    <AlertTriangle size={18} className="text-amber-600 shrink-0" />
                    <span>هذا اليوم مكتمل العدد بالطاقة القصوى (100%)</span>
                  </div>
                  <p className="text-amber-800 leading-relaxed text-[11px]">
                    يمكنك كتابة بياناتك أدناه للانضمام لـ <strong>قائمة الانتظار التلقائية</strong> وسيتم تسكينك في حال إلغاء أي حجز أو نقل موعدك لليوم المتاح القادم.
                  </p>
                </div>
              )}

              {/* Waitlist Success Screen */}
              {waitlistAddedSuccess && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-5 text-center space-y-3">
                  <div className="w-12 h-12 bg-emerald-100 text-emerald-700 rounded-full flex items-center justify-center mx-auto">
                    <CheckCircle2 size={28} />
                  </div>
                  <h3 className="font-black text-emerald-950 text-sm">تم إدراجك في قائمة الانتظار بنجاح!</h3>
                  <p className="text-xs text-emerald-800 leading-relaxed">
                    نشكرك {patientName}. تم إرسال طلبك لإدارة العيادة وسيتواصل معك سكرتير العيادة فور إتاحة مكان أو عند تأكيد الموعد القادم.
                  </p>
                  <button
                    type="button"
                    onClick={() => setWaitlistAddedSuccess(false)}
                    className="text-xs text-emerald-700 underline font-bold"
                  >
                    إجراء حجز ليوم آخر
                  </button>
                </div>
              )}

              {!waitlistAddedSuccess && (
                <>
                  {/* Step 2: Patient Info */}
                  <div className="space-y-3 pt-2 border-t border-slate-100">
                    <label className="text-xs font-black text-slate-900 flex items-center gap-1.5">
                      <User size={16} className="text-teal-600" />
                      <span>3. أدخل بيانات المريض الكشف:</span>
                    </label>

                    <div className="space-y-3">
                      <div>
                        <label className="text-[11px] font-bold text-slate-700 block mb-1">الاسم الكامل:</label>
                        <input
                          type="text"
                          required
                          value={patientName}
                          onChange={(e) => setPatientName(e.target.value)}
                          placeholder="مثال: أحمد محمد علي"
                          className="w-full bg-slate-50 border border-slate-200 focus:bg-white focus:border-teal-600 rounded-xl px-4 py-2.5 text-xs text-slate-900"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] font-bold text-slate-700 block mb-1">رقم التليفون / الموبايل:</label>
                          <input
                            type="tel"
                            required
                            value={patientPhone}
                            onChange={(e) => setPatientPhone(e.target.value)}
                            placeholder="010XXXXXXXX"
                            className="w-full bg-slate-50 border border-slate-200 focus:bg-white focus:border-teal-600 rounded-xl px-4 py-2.5 text-xs text-slate-900 font-mono"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-bold text-slate-700 block mb-1">السن / العمر (بالسنوات):</label>
                          <input
                            type="number"
                            required
                            min="1"
                            max="110"
                            value={patientAge}
                            onChange={(e) => setPatientAge(e.target.value)}
                            placeholder="مثال: 45"
                            className="w-full bg-slate-50 border border-slate-200 focus:bg-white focus:border-teal-600 rounded-xl px-4 py-2.5 text-xs text-slate-900 font-mono"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-bold text-slate-700 block mb-1">نوع الكشف / الزيارة:</label>
                        <div className="grid grid-cols-3 gap-2">
                          {(['كشف عيادة', 'متابعة', 'فحص إيكو'] as const).map((t) => (
                            <button
                              key={t}
                              type="button"
                              onClick={() => setVisitType(t)}
                              className={`py-2 px-3 rounded-xl text-xs font-bold transition-all border ${
                                visitType === t
                                  ? 'bg-teal-600 text-white border-teal-600 shadow-2xs'
                                  : 'bg-slate-50 border-slate-200 text-slate-700'
                              }`}
                            >
                              {t}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Submit Button */}
                  <button
                    type="submit"
                    disabled={submitting}
                    className={`w-full py-3.5 text-white font-bold text-sm rounded-xl transition-all shadow-md flex items-center justify-center gap-2 ${
                      isWaitlistMode
                        ? 'bg-amber-600 hover:bg-amber-700'
                        : 'bg-gradient-to-r from-teal-600 via-emerald-600 to-teal-700 hover:from-teal-700 hover:to-emerald-700 active:scale-98'
                    }`}
                  >
                    {submitting ? (
                      <>
                        <RefreshCw size={18} className="animate-spin" />
                        <span>جاري حفظ البيانات والمزامنة...</span>
                      </>
                    ) : isWaitlistMode ? (
                      <>
                        <Users size={18} />
                        <span>الانضمام لقائمة الانتظار</span>
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={18} />
                        <span>تأكيد الحجز واستخراج إيصال الكشف</span>
                      </>
                    )}
                  </button>
                </>
              )}
            </form>
          )}
        </div>
      </div>

      {/* Digital Examination Receipt Modal */}
      <DigitalReceiptModal
        isOpen={showReceipt}
        onClose={() => setShowReceipt(false)}
        data={receiptData}
      />
    </div>
  );
}
