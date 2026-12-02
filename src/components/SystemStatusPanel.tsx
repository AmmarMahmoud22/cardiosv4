import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { authedFetch } from '../lib/apiClient';

type HealthCheck = {
  id: string;
  label: string;
  ok: boolean;
  detail: string;
  latencyMs?: number;
};

type HealthReport = {
  ok: boolean;
  checks: HealthCheck[];
  serverTime: string;
  version: string;
  uptimeSeconds: number;
};

/**
 * Live system status for the admin overview. Every row comes from a real check
 * the server runs on request (/api/health) instead of a fixed "100% operating"
 * label, so a broken dependency shows up as broken.
 */
export default function SystemStatusPanel({ isRTL = true }: { isRTL?: boolean }) {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const response = await authedFetch('/api/health', { method: 'GET' });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = (await response.json()) as HealthReport;
      setReport(data);
      setCheckedAt(new Date());
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'فشل الاتصال بفحص الحالة');
      setCheckedAt(new Date());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 60_000);
    return () => clearInterval(timer);
  }, [load]);

  const failing = report ? report.checks.filter((check) => !check.ok).length : 0;
  const headline = loading && !report
    ? 'جارٍ فحص المنظومة...'
    : error
      ? 'تعذر الوصول إلى فحص الحالة'
      : failing === 0
        ? 'كل الفحوصات تعمل الآن'
        : `${failing} فحص يحتاج انتباه`;

  const headlineClass = error
    ? 'text-rose-700'
    : failing === 0
      ? 'text-emerald-800'
      : 'text-amber-800';

  return (
    <div className="bg-white/80 backdrop-blur-xl border border-white/80 p-5 rounded-3xl space-y-3 shadow-[0_8px_30px_rgba(15,23,42,0.04)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-bold text-slate-500">
          {isRTL ? 'حالة الخوادم وقواعد البيانات (فحص فعلي)' : 'Live system status (real checks)'}
        </span>
        <button
          type="button"
          onClick={load}
          disabled={loading}
          className="flex items-center gap-1 text-[10px] font-bold text-teal-700 bg-teal-50 border border-teal-200 rounded-lg px-2 py-1 hover:bg-teal-100 disabled:opacity-60"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
          {isRTL ? 'إعادة الفحص' : 'Re-check'}
        </button>
      </div>

      <div className={`text-xl font-black flex items-center gap-2 ${headlineClass}`}>
        {error ? <XCircle size={20} /> : failing === 0 && report ? <CheckCircle2 size={20} /> : <AlertTriangle size={20} />}
        <span>{headline}</span>
      </div>

      <ul className="text-xs text-slate-600 space-y-1.5 pt-2 border-t border-slate-100">
        {report
          ? report.checks.map((check) => (
              <li key={check.id} className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${check.ok ? 'bg-emerald-500' : 'bg-rose-500'}`} />
                  {check.label}
                </span>
                <span className={`font-bold text-left ${check.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                  {check.detail}
                  {typeof check.latencyMs === 'number' ? ` · ${check.latencyMs}ms` : ''}
                </span>
              </li>
            ))
          : (
            <li className="text-slate-500">
              {error ? `تفاصيل الخطأ: ${error}` : 'جارٍ جمع نتائج الفحص...'}
            </li>
          )}
      </ul>

      <div className="flex items-center justify-between text-[10px] text-slate-500 pt-2 border-t border-slate-100">
        <span className="flex items-center gap-1">
          <Activity size={11} />
          {report ? `الإصدار: ${report.version}` : 'بدون بيانات'}
        </span>
        <span>
          {checkedAt
            ? `${isRTL ? 'آخر فحص' : 'Checked'}: ${checkedAt.toLocaleTimeString(isRTL ? 'ar-EG' : 'en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
            : ''}
        </span>
      </div>
    </div>
  );
}
