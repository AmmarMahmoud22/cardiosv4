import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, X } from 'lucide-react';

/**
 * The shortcuts are useless if nobody knows they exist, so they sit behind one
 * visible keyboard button in the dashboard header.
 */
export default function ShortcutsHint() {
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <div className="relative" ref={boxRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="px-3 py-2 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
        title="اختصارات لوحة المفاتيح"
        aria-expanded={open}
      >
        <Keyboard size={15} className="text-slate-500" />
        <span className="hidden sm:inline">اختصارات</span>
      </button>

      {open && (
        <div className="absolute z-50 mt-2 end-0 w-72 bg-white border border-slate-200 rounded-2xl shadow-xl p-3 text-right" dir="rtl">
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-black text-slate-900">اختصارات لوحة المفاتيح</p>
            <button type="button" onClick={() => setOpen(false)} className="p-1 text-slate-400 hover:text-slate-700 rounded">
              <X size={14} />
            </button>
          </div>
          <ul className="space-y-2">
            <li className="flex items-start justify-between gap-3">
              <span className="text-[11px] text-slate-600 leading-relaxed">فتح البحث عن مريض والانتقال إليه</span>
              <kbd className="shrink-0 px-1.5 py-0.5 text-[10px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded">Ctrl K</kbd>
            </li>
            <li className="flex items-start justify-between gap-3">
              <span className="text-[11px] text-slate-600 leading-relaxed">
                ملاحظة سريرية جديدة: يفتح خانة الاستنتاج والتوصيات في تقرير القلب للمريض المفتوح
              </span>
              <span className="shrink-0 flex flex-col items-end gap-1">
                <kbd className="px-1.5 py-0.5 text-[10px] font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded">Ctrl N</kbd>
                <kbd className="px-1.5 py-0.5 text-[10px] font-mono text-slate-500 bg-slate-50 border border-slate-200 rounded">Alt N</kbd>
              </span>
            </li>
          </ul>
          <p className="text-[10px] text-slate-400 mt-2 leading-relaxed">
            Alt N يعمل دائمًا؛ بعض المتصفحات تحتفظ ب Ctrl N لنافذة جديدة. لا تعمل الاختصارات أثناء الكتابة داخل حقل أو داخل مساعد الذكاء الاصطناعي. على ماك استخدم ⌘ بدل Ctrl.
          </p>
        </div>
      )}
    </div>
  );
}
