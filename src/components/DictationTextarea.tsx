import React, { useEffect, useRef, useState } from 'react';
import { Mic, MicOff, Check, X } from 'lucide-react';

/**
 * Arabic voice dictation on top of the browser's own speech recognition.
 * No paid service: the audio goes to whatever the browser already uses, and the
 * button disappears entirely on a browser that cannot do it.
 */

const recognitionCtor = (): any => {
  if (typeof window === 'undefined') return null;
  return (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition || null;
};

export function useDictationSupported(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    setSupported(Boolean(recognitionCtor()));
  }, []);
  return supported;
}

interface Props {
  value: string;
  onChange: (next: string) => void;
  rows?: number;
  className?: string;
  placeholder?: string;
  ariaLabel?: string;
}

/**
 * A textarea with a microphone next to it. What the microphone heard appears in
 * its own box first, so the doctor can fix or throw it away before it reaches
 * the report.
 */
export default function DictationTextarea({
  value,
  onChange,
  rows = 3,
  className = '',
  placeholder,
  ariaLabel
}: Props) {
  const supported = useDictationSupported();
  const [listening, setListening] = useState(false);
  const [heard, setHeard] = useState('');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState('');
  const recRef = useRef<any>(null);

  useEffect(() => {
    return () => {
      try {
        recRef.current?.abort?.();
      } catch {
        /* ignore */
      }
    };
  }, []);

  const reset = () => {
    setHeard('');
    setInterim('');
    setError('');
  };

  const start = () => {
    const Ctor = recognitionCtor();
    if (!Ctor) return;
    reset();
    const rec = new Ctor();
    rec.lang = 'ar-EG';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (event: any) => {
      let finalText = '';
      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        if (result.isFinal) finalText += result[0].transcript;
        else interimText += result[0].transcript;
      }
      if (finalText.trim()) setHeard((prev) => (prev ? `${prev} ${finalText.trim()}` : finalText.trim()));
      setInterim(interimText.trim());
    };
    rec.onerror = (event: any) => {
      const code = String(event?.error || '');
      setError(
        code === 'not-allowed' || code === 'service-not-allowed'
          ? 'المتصفح لم يسمح باستخدام الميكروفون. اسمح به من إعدادات الموقع ثم حاول مرة أخرى.'
          : code === 'no-speech'
          ? 'لم يُسمع صوت. اضغط الميكروفون وحاول مرة أخرى.'
          : 'تعذر التقاط الصوت. حاول مرة أخرى.'
      );
      setListening(false);
    };
    rec.onend = () => setListening(false);
    recRef.current = rec;
    try {
      rec.start();
      setListening(true);
    } catch {
      setError('تعذر بدء الاستماع.');
    }
  };

  const stop = () => {
    try {
      recRef.current?.stop?.();
    } catch {
      /* ignore */
    }
    setListening(false);
  };

  const discard = () => {
    try {
      recRef.current?.abort?.();
    } catch {
      /* ignore */
    }
    setListening(false);
    reset();
  };

  const insert = () => {
    const text = `${heard} ${interim}`.trim();
    if (!text) {
      discard();
      return;
    }
    onChange(value.trim() ? `${value.trim()} ${text}` : text);
    discard();
  };

  const panelOpen = listening || Boolean(heard) || Boolean(interim) || Boolean(error);

  return (
    <div>
      <div className="relative">
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={rows}
          placeholder={placeholder}
          aria-label={ariaLabel}
          style={supported ? {paddingLeft: '2.5rem'} : undefined}
          className={className}
        />
        {supported && (
          <button
            type="button"
            onClick={listening ? stop : start}
            title={listening ? 'إيقاف الاستماع' : 'إملاء صوتي بالعربية'}
            aria-label={listening ? 'إيقاف الاستماع' : 'إملاء صوتي بالعربية'}
            className={`absolute top-1.5 left-1.5 p-1.5 rounded-lg border transition-colors ${
              listening
                ? 'bg-red-600 text-white border-red-600 animate-pulse'
                : 'bg-white/90 text-slate-500 border-slate-200 hover:text-emerald-700 hover:border-emerald-300'
            }`}
          >
            {listening ? <MicOff size={14} /> : <Mic size={14} />}
          </button>
        )}
      </div>

      {supported && panelOpen && (
        <div className="mt-2 rounded-xl border border-emerald-200 bg-emerald-50/70 p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-black text-emerald-900 flex items-center gap-1.5">
              <Mic size={12} />
              ما تم سماعه (عدّله قبل الإدراج)
            </span>
            {listening && <span className="text-[10px] font-bold text-emerald-700">جارٍ الاستماع…</span>}
          </div>
          <textarea
            value={heard}
            onChange={(e) => setHeard(e.target.value)}
            rows={2}
            dir="auto"
            placeholder="لم يُسمع شيء بعد…"
            className="mt-1.5 w-full p-2 text-xs border border-emerald-200 rounded-lg bg-white"
          />
          {interim && <p className="text-[11px] text-slate-500 mt-1" dir="auto">… {interim}</p>}
          {error && <p className="text-[11px] text-red-600 mt-1">{error}</p>}
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <button
              type="button"
              onClick={insert}
              className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold flex items-center gap-1.5"
            >
              <Check size={12} />
              إدراج في التقرير
            </button>
            <button
              type="button"
              onClick={discard}
              className="px-3 py-1.5 bg-white hover:bg-slate-50 text-slate-600 border border-slate-200 rounded-lg text-[11px] font-bold flex items-center gap-1.5"
            >
              <X size={12} />
              تجاهل
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
