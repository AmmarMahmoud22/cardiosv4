import React, { useEffect, useState } from 'react';
import { Bell, BellOff, BellRing, Send, X } from 'lucide-react';
import {
  enableBrowserPush,
  disableBrowserPush,
  sendTestPush,
  pushPermission,
  pushPromptDismissed,
  dismissPushPrompt,
  pushSupported,
  storedPushToken,
  watchForegroundPush
} from '../lib/push';

/**
 * Doctor-facing switch for browser push notifications.
 *
 * It is deliberately a card the doctor clicks, not a permission prompt on page
 * load: browsers ignore a prompt the visitor did not ask for, and a doctor who
 * is mid-clinic should choose when their phone starts buzzing.
 */
export default function PushNotificationsCard({ className = '' }: { className?: string }) {
  const [supported, setSupported] = useState<boolean | null>(null);
  const [permission, setPermission] = useState(pushPermission());
  const [hasToken, setHasToken] = useState(Boolean(storedPushToken()));
  const [dismissed, setDismissed] = useState(pushPromptDismissed());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [tone, setTone] = useState<'ok' | 'warn'>('ok');

  useEffect(() => {
    let alive = true;
    pushSupported().then((ok) => {
      if (alive) setSupported(ok);
    });
    return () => {
      alive = false;
    };
  }, []);

  // While the clinic tab is open the worker stays quiet, so draw the notification here.
  const enabledNow = permission === 'granted' && hasToken;
  useEffect(() => {
    if (!enabledNow) return;
    let stop = () => {};
    let cancelled = false;
    watchForegroundPush().then((fn) => {
      if (cancelled) fn();
      else stop = fn;
    });
    return () => {
      cancelled = true;
      stop();
    };
  }, [enabledNow]);

  if (supported === null) return null;
  if (!supported) return null;

  const enabled = permission === 'granted' && hasToken;

  // Nothing to ask: the doctor dismissed the prompt and notifications are off.
  if (!enabled && permission === 'default' && dismissed) return null;

  const handleEnable = async () => {
    setBusy(true);
    setMessage('');
    const result = await enableBrowserPush();
    setBusy(false);
    setPermission(pushPermission());
    setHasToken(Boolean(result.token) || Boolean(storedPushToken()));
    if (result.ok) {
      setTone('ok');
      setMessage('تم تشغيل الإشعارات على هذا الجهاز.');
    } else {
      setTone('warn');
      setMessage(result.error || 'تعذر تشغيل الإشعارات.');
    }
  };

  const handleDisable = async () => {
    setBusy(true);
    await disableBrowserPush();
    setBusy(false);
    setHasToken(false);
    setPermission(pushPermission());
    setTone('ok');
    setMessage('تم إيقاف الإشعارات على هذا الجهاز.');
  };

  const handleTest = async () => {
    setBusy(true);
    setMessage('');
    const result = await sendTestPush();
    setBusy(false);
    if (!result.ok) {
      setTone('warn');
      setMessage(result.error || 'تعذر إرسال الإشعار التجريبي.');
      return;
    }
    if (result.sent && result.sent > 0) {
      setTone('ok');
      setMessage('تم إرسال إشعار تجريبي. لو لم يظهر، راجع إعدادات إشعارات المتصفح على هذا الجهاز.');
    } else if (result.skipped === 'no-devices') {
      setTone('warn');
      setMessage('لا يوجد جهاز مسجّل لهذا الحساب. شغّل الإشعارات أولاً من الزر أعلاه.');
    } else {
      setTone('warn');
      setMessage('لم يصل الإشعار التجريبي. حاول مرة أخرى أو راجع إعدادات المتصفح.');
    }
  };

  if (enabled) {
    return (
      <div className={`bg-white border border-emerald-200 rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3 shadow-2xs ${className}`}>
        <span className="w-8 h-8 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center shrink-0">
          <BellRing size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-bold text-slate-900">إشعارات المتصفح مفعّلة على هذا الجهاز</p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            تصلك قراءات الضغط الحرجة ونتائج المعمل حتى لو كانت صفحة العيادة مغلقة.
          </p>
          {message && (
            <p className={`text-[11px] mt-1 font-bold ${tone === 'ok' ? 'text-emerald-700' : 'text-amber-700'}`}>{message}</p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={handleTest}
            disabled={busy}
            className="px-3 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 border border-emerald-200 rounded-xl text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <Send size={13} />
            <span>إشعار تجريبي</span>
          </button>
          <button
            onClick={handleDisable}
            disabled={busy}
            className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-xl text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-50"
          >
            <BellOff size={13} />
            <span>إيقاف</span>
          </button>
        </div>
      </div>
    );
  }

  if (permission === 'denied') {
    return (
      <div className={`bg-amber-50 border border-amber-200 rounded-2xl px-4 py-3 flex items-start gap-3 ${className}`}>
        <span className="w-8 h-8 rounded-xl bg-amber-100 text-amber-700 flex items-center justify-center shrink-0">
          <BellOff size={16} />
        </span>
        <div className="min-w-0">
          <p className="text-xs font-bold text-amber-900">إشعارات المتصفح مرفوضة لهذا الموقع</p>
          <p className="text-[11px] text-amber-800 mt-0.5 leading-relaxed">
            من إعدادات الموقع في المتصفح (أيقونة القفل بجانب العنوان) اسمح بالإشعارات، ثم أعد تحميل الصفحة.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className={`bg-gradient-to-l from-teal-50 to-white border border-teal-200 rounded-2xl px-4 py-3 flex flex-wrap items-center gap-3 shadow-2xs ${className}`}>
      <span className="w-9 h-9 rounded-xl bg-teal-100 text-teal-700 flex items-center justify-center shrink-0">
        <Bell size={18} />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-bold text-slate-900">شغّل إشعارات المتصفح على هذا الجهاز</p>
        <p className="text-[11px] text-slate-500 mt-0.5">
          تصلك قراءة الضغط الحرجة ونتيجة المعمل لحظة وصولها، حتى لو كانت صفحة العيادة مغلقة.
        </p>
        {message && <p className={`text-[11px] mt-1 font-bold ${tone === 'ok' ? 'text-emerald-700' : 'text-amber-700'}`}>{message}</p>}
      </div>
      <div className="flex items-center gap-2 shrink-0">
        <button
          onClick={handleEnable}
          disabled={busy}
          className="px-3.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-xl text-[11px] font-bold flex items-center gap-1.5 disabled:opacity-60"
        >
          <BellRing size={14} />
          <span>{busy ? 'جارٍ التشغيل…' : 'تشغيل الإشعارات'}</span>
        </button>
        <button
          onClick={() => {
            dismissPushPrompt();
            setDismissed(true);
          }}
          className="p-2 text-slate-400 hover:text-slate-700 rounded-lg"
          title="لاحقاً"
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}
