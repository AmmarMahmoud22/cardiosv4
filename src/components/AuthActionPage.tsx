import React, { useEffect, useState } from 'react';
import {
  verifyPasswordResetCode,
  confirmPasswordReset,
  applyActionCode,
  checkActionCode
} from 'firebase/auth';
import { auth, BOOTSTRAP_ADMIN_EMAIL } from '../lib/firebase';
import {
  HeartPulse,
  KeyRound,
  Eye,
  EyeOff,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  ArrowRight
} from 'lucide-react';

interface AuthActionPageProps {
  mode: string;
  oobCode: string;
  continueUrl?: string;
  onComplete: (target: 'admin' | 'landing') => void;
}

export default function AuthActionPage({
  mode,
  oobCode,
  continueUrl = '',
  onComplete
}: AuthActionPageProps) {
  const [status, setStatus] = useState<'verifying' | 'ready' | 'submitting' | 'success' | 'error'>('verifying');
  const [accountEmail, setAccountEmail] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [confirmPassword, setConfirmPassword] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [successMsg, setSuccessMsg] = useState<string>('');

  const isAdminTarget =
    accountEmail.toLowerCase() === BOOTSTRAP_ADMIN_EMAIL.toLowerCase() ||
    continueUrl.includes('admin=true');

  useEffect(() => {
    let active = true;

    const runVerification = async () => {
      if (!oobCode) {
        setStatus('error');
        setErrorMsg('رابط التحقق غير مكتمل أو مفقود.');
        return;
      }

      try {
        if (mode === 'resetPassword') {
          const email = await verifyPasswordResetCode(auth, oobCode);
          if (!active) return;
          setAccountEmail(email);
          setStatus('ready');
        } else if (mode === 'verifyEmail') {
          await applyActionCode(auth, oobCode);
          if (!active) return;
          setSuccessMsg('تم تأكيد بريدك الإلكتروني بنجاح! يمكنك الآن تسجيل الدخول لحسابك.');
          setStatus('success');
        } else if (mode === 'recoverEmail') {
          const info = await checkActionCode(auth, oobCode);
          await applyActionCode(auth, oobCode);
          if (!active) return;
          setAccountEmail(info?.data?.email || '');
          setSuccessMsg('تم استرجاع البريد الإلكتروني المرتبط بحسابك بنجاح.');
          setStatus('success');
        } else {
          setStatus('error');
          setErrorMsg('نوع الإجراء المطلوب في الرابط غير مدعوم.');
        }
      } catch (err: any) {
        if (!active) return;
        const code = err?.code || '';
        setStatus('error');
        if (code === 'auth/expired-action-code') {
          setErrorMsg('انتهت صلاحية رابط استعادة كلمة المرور. يرجى طلب رابط جديد من شاشة تسجيل الدخول.');
        } else if (code === 'auth/invalid-action-code') {
          setErrorMsg('هذا الرابط غير صالح أو تم استخدامه مسبقاً. يرجى طلب رابط جديد.');
        } else {
          setErrorMsg('تعذر التحقق من صلاحية الرابط. يرجى المحاولة مرة أخرى.');
        }
      }
    };

    runVerification();
    return () => {
      active = false;
    };
  }, [mode, oobCode]);

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (newPassword.length < 6) {
      setErrorMsg('يجب أن تتكون كلمة المرور الجديدة من 6 أحرف على الأقل.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg('كلمتا المرور غير متطابقتين. يرجى التأكد وإعادة المحاولة.');
      return;
    }

    setStatus('submitting');
    try {
      await confirmPasswordReset(auth, oobCode, newPassword);
      setSuccessMsg('تم تحديث كلمة المرور بنجاح! يمكنك الآن تسجيل الدخول بكلمة المرور الجديدة.');
      setStatus('success');
    } catch (err: any) {
      const code = err?.code || '';
      setStatus('ready');
      if (code === 'auth/weak-password') {
        setErrorMsg('كلمة المرور ضعيفة جداً. اختر كلمة مرور أقوى (حروف وأرقام).');
      } else if (code === 'auth/expired-action-code' || code === 'auth/invalid-action-code') {
        setStatus('error');
        setErrorMsg('انتهت صلاحية الرابط أو تم استخدامه بالفعل. يرجى طلب رابط جديد.');
      } else {
        setErrorMsg('تعذر حفظ كلمة المرور الجديدة. يرجى المحاولة مرة أخرى.');
      }
    }
  };

  return (
    <div
      className="min-h-screen bg-slate-50 text-slate-900 flex items-center justify-center p-4 font-sans relative overflow-hidden"
      dir="rtl"
    >
      <div className="absolute -top-32 -right-32 w-96 h-96 bg-teal-200/40 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute -bottom-32 -left-32 w-96 h-96 bg-sky-200/40 rounded-full blur-3xl pointer-events-none" />

      <div className="w-full max-w-md bg-white/95 backdrop-blur-xl border border-slate-200/90 rounded-3xl p-8 shadow-xl relative overflow-hidden z-10">
        <div className="absolute top-0 left-0 right-0 h-1.5 bg-gradient-to-r from-teal-500 via-cyan-500 to-indigo-500" />

        {/* CardioS Brand Header */}
        <div className="text-center mb-6">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-teal-600 to-cyan-600 text-white flex items-center justify-center mx-auto mb-3 shadow-md">
            <HeartPulse size={32} />
          </div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-teal-50 border border-teal-200 text-teal-800 text-[11px] font-bold mb-2">
            <ShieldCheck size={13} />
            <span>أمان منصة كارديوس (CardioS Security)</span>
          </div>
          <h1 className="text-xl font-black text-slate-900">
            {mode === 'verifyEmail'
              ? 'تأكيد البريد الإلكتروني'
              : mode === 'recoverEmail'
              ? 'استرجاع البريد الإلكتروني'
              : 'إعادة تعيين كلمة المرور'}
          </h1>
          {accountEmail && (
            <p className="text-xs text-slate-500 mt-1.5 font-mono" dir="ltr">
              {accountEmail}
            </p>
          )}
        </div>

        {status === 'verifying' && (
          <div className="py-10 text-center space-y-3">
            <Loader2 size={28} className="animate-spin text-teal-600 mx-auto" />
            <p className="text-xs text-slate-500 font-bold">جاري التحقق من أمان وصلاحية الرابط...</p>
          </div>
        )}

        {(status === 'ready' || status === 'submitting') && (
          <form onSubmit={handleResetSubmit} className="space-y-4">
            {errorMsg && (
              <div className="p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs text-rose-700 font-semibold flex items-start gap-2">
                <AlertCircle size={16} className="shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                كلمة المرور الجديدة (6 أحرف على الأقل):
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="••••••••"
                  dir="ltr"
                  className="w-full bg-slate-50 border border-slate-300 focus:bg-white focus:border-teal-600 rounded-xl px-3.5 py-2.5 pl-10 text-xs font-mono text-slate-900 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute inset-y-0 left-0 pl-3 flex items-center text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                تأكيد كلمة المرور الجديدة:
              </label>
              <div className="relative">
                <input
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="••••••••"
                  dir="ltr"
                  className="w-full bg-slate-50 border border-slate-300 focus:bg-white focus:border-teal-600 rounded-xl px-3.5 py-2.5 pl-10 text-xs font-mono text-slate-900 focus:outline-none"
                />
                <KeyRound size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              </div>
            </div>

            <button
              type="submit"
              disabled={status === 'submitting'}
              className="w-full py-3 bg-teal-600 hover:bg-teal-700 disabled:opacity-60 text-white font-bold text-xs rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              {status === 'submitting' ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <CheckCircle2 size={16} />
              )}
              <span>{status === 'submitting' ? 'جاري الحفظ...' : 'حفظ كلمة المرور الجديدة'}</span>
            </button>
          </form>
        )}

        {status === 'success' && (
          <div className="space-y-4 text-center">
            <div className="p-4 bg-emerald-50 border border-emerald-200 rounded-2xl text-emerald-800 text-xs font-semibold leading-relaxed flex flex-col items-center gap-2">
              <CheckCircle2 size={28} className="text-emerald-600" />
              <span>{successMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => onComplete(isAdminTarget ? 'admin' : 'landing')}
              className="w-full py-3 bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs rounded-xl transition-all shadow-sm flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{isAdminTarget ? 'الانتقال لتسجيل دخول المشرف العام' : 'العودة إلى منصة CardioS'}</span>
              <ArrowRight size={15} className="transform -scale-x-100" />
            </button>
          </div>
        )}

        {status === 'error' && (
          <div className="space-y-4 text-center">
            <div className="p-4 bg-rose-50 border border-rose-200 rounded-2xl text-rose-800 text-xs font-semibold leading-relaxed flex flex-col items-center gap-2">
              <AlertCircle size={28} className="text-rose-600" />
              <span>{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => onComplete(isAdminTarget ? 'admin' : 'landing')}
              className="w-full py-3 bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs rounded-xl transition-all flex items-center justify-center gap-2 cursor-pointer"
            >
              <span>{isAdminTarget ? 'العودة لصفحة دخول المشرف العام' : 'العودة للصفحة الرئيسية'}</span>
              <ArrowRight size={15} className="transform -scale-x-100" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
