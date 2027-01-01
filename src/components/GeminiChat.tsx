import React, { useState, useRef, useEffect } from 'react';
import {
  Sparkles,
  X,
  Send,
  RotateCcw,
  ChevronDown,
  Bot,
  HeartPulse,
  UserCheck,
  Check,
  Copy,
  ShieldCheck,
  Stethoscope,
  Lock,
  BookOpen,
  Quote,
  Ban
} from 'lucide-react';
import { CitationEvidence, KnowledgeSettings, KnowledgeSource } from '../types/knowledge';
import {
  retrieveRelevantChunks,
  DEFAULT_RETRIEVAL_TOP_K,
  getKnowledgeSettings,
  subscribeToKnowledgeSources,
  DEFAULT_KNOWLEDGE_SETTINGS
} from '../lib/knowledgeBase';
import { authedFetch } from '../lib/apiClient';
import { doc, updateDoc, increment } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';

interface ChatMessage {
  role: 'user' | 'model';
  text: string;
  time?: string;
  citations?: CitationEvidence[];
  refused?: boolean;
}

export interface PatientContext {
  id?: string;
  name: string;
  nameEn?: string;
  dob?: string;
  age?: number;
  gender?: string;
  status?: string;
  diagnosis?: string;
  riskTier?: string;
  ef?: number;
  vitals?: any[];
  medications?: any[];
  labs?: any;
  echo?: any;
}

interface Props {
  patientContext?: PatientContext;
  externalOpenTrigger?: number;
  externalAutoSend?: { id: number; text: string } | null;
  isAiBlocked?: boolean;
  aiBlockedReason?: string;
  /** Hide the floating launcher (the patient file does this while a red alert is on screen). */
  hideLauncher?: boolean;
}

const GENERAL_PROMPTS = [
  'توصيات علاج ضغط الدم المرتفع (Stage 2) وفق المراجع المرفوعة',
  'الجرعات الآمنة لحاصرات بيتا في مرضى قصور عضلة القلب (HFrEF)',
  'احتياطات الجمع بين مضادات التجلط والأسبرين بعد القسطرة',
  'قواعد تعديل جرعات أدوية القلب وفق وظائف الكلى و eGFR'
];

export default function GeminiChat({
  patientContext,
  externalOpenTrigger,
  externalAutoSend,
  isAiBlocked = false,
  aiBlockedReason,
  hideLauncher = false
}: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [knowledgeSources, setKnowledgeSources] = useState<KnowledgeSource[]>([]);
  const [knowledgeSettings, setKnowledgeSettings] = useState<KnowledgeSettings>(DEFAULT_KNOWLEDGE_SETTINGS);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastAutoSendIdRef = useRef<number>(0);

  useEffect(() => {
    const unsub = subscribeToKnowledgeSources(setKnowledgeSources, true);
    getKnowledgeSettings().then(setKnowledgeSettings);
    return () => unsub();
  }, []);

  // Refresh settings whenever drawer opens
  useEffect(() => {
    if (isOpen) {
      getKnowledgeSettings().then(setKnowledgeSettings);
    }
  }, [isOpen]);

  // If external open trigger changes, auto open
  useEffect(() => {
    if (externalOpenTrigger && externalOpenTrigger > 0) {
      setIsOpen(true);
    }
  }, [externalOpenTrigger]);

  // If externalAutoSend changes, open drawer and immediately dispatch the query
  useEffect(() => {
    if (externalAutoSend && externalAutoSend.id > 0 && externalAutoSend.id !== lastAutoSendIdRef.current) {
      lastAutoSendIdRef.current = externalAutoSend.id;
      setIsOpen(true);
      handleSendMessage(externalAutoSend.text);
    }
  }, [externalAutoSend]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  useEffect(() => {
    if (isOpen) {
      scrollToBottom();
      inputRef.current?.focus();
    }
  }, [isOpen, messages, loading]);

  const latestVital =
    patientContext?.vitals && patientContext.vitals.length > 0
      ? patientContext.vitals[patientContext.vitals.length - 1]
      : null;

  const activeSourcesCount = knowledgeSources.filter((s) => s.isActive).length;

  const dynamicPrompts = patientContext?.name
    ? [
        `قيّم حالة ${patientContext.name} بناءً على آخر قراءة ضغط (${latestVital ? `${latestVital.systolic}/${latestVital.diastolic}` : 'المسجلة'}) والمراجع المعتمدة`,
        `هل توجد أي تعارضات دوائية في أدوية ${patientContext.name} الحالية مع الدليل المرجعي؟`,
        `ما هو التعديل العلاجي المقترح لضبط ضغط دم ${patientContext.name} وفق المراجع المرفوعة؟`,
        `ما هي الفحوصات والتحاليل الدورية الموصى بها لحالته؟`
      ]
    : GENERAL_PROMPTS;

  const handleSendMessage = async (textToSend?: string) => {
    const messageContent = (textToSend ?? input).trim();
    if (!messageContent || loading) return;

    const time = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

    if (isAiBlocked) {
      setMessages((prev) => [
        ...prev,
        { role: 'user', text: messageContent, time },
        {
          role: 'model',
          text: `⚠️ تعذر إجراء الاستعلام الذكي!\n\n${aiBlockedReason || 'تم حظر خدمة الذكاء الاصطناعي لهذه العيادة أو استنفاد الكوتة الشهرية المحددة من قبل المشرف العام (Super Admin).'}\n\nيرجى التواصل مع إدارة المنظومة لرفع الحظر أو تزويد رصيد الاستعلامات.`,
          time,
          refused: true
        }
      ]);
      if (!textToSend) setInput('');
      return;
    }

    const newMessages: ChatMessage[] = [
      ...messages,
      { role: 'user', text: messageContent, time }
    ];

    setMessages(newMessages);
    if (!textToSend) setInput('');
    setLoading(true);

    try {
      // Retrieve top relevant page excerpts from uploaded Admin PDF/TXT sources
      const [retrievalResult, latestSettings] = await Promise.all([
        retrieveRelevantChunks(messageContent, DEFAULT_RETRIEVAL_TOP_K),
        getKnowledgeSettings()
      ]);

      const response = await authedFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          history: newMessages.map((m) => ({
            role: m.role,
            parts: [{ text: m.text }]
          })),
          message: messageContent,
          retrievedChunks: retrievalResult.chunks,
          knowledgeSettings: latestSettings,
          activeSourceCount: retrievalResult.activeSourceCount,
          patientContext: patientContext
            ? {
                id: patientContext.id,
                name: patientContext.name,
                dob: patientContext.dob,
                age: patientContext.age,
                diagnosis: patientContext.diagnosis,
                riskTier: patientContext.riskTier,
                status: patientContext.status,
                vitals: patientContext.vitals?.slice(-7) || [],
                medications: patientContext.medications || [],
                labs: patientContext.labs,
                echo: patientContext.echo
              }
            : undefined
        })
      });

      const data = await response.json();

      // The monthly quota is reserved on the server before the model is called,
      // so the browser no longer counts questions (a client could skip that).
      if (response.status === 429) {
        setMessages([
          ...newMessages,
          {
            role: 'model',
            text: data.response || 'تم استهلاك حصة الذكاء الاصطناعي المتاحة لهذا الحساب.',
            time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
            citations: [],
            refused: true
          }
        ]);
        return;
      }
      const replyTime = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setMessages([
        ...newMessages,
        {
          role: 'model',
          text: data.response || 'تم استلام الاستشارة ولكن لم يتم إنشاء نص.',
          time: replyTime,
          citations: Array.isArray(data.citations) ? data.citations : [],
          refused: Boolean(data.refused)
        }
      ]);
    } catch {
      setMessages([
        ...newMessages,
        {
          role: 'model',
          text: '⚠️ تعذر الاتصال بمحرك الذكاء الاصطناعي السريري. يرجى التحقق من الخادم وإعادة المحاولة.',
          time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        }
      ]);
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const handleCopy = (text: string, idx: number) => {
    navigator.clipboard.writeText(text);
    setCopiedIndex(idx);
    setTimeout(() => setCopiedIndex(null), 2000);
  };

  const clearChat = () => {
    setMessages([]);
  };

  return (
    <>
      {/* Floating Chat Drawer Window */}
      {isOpen && (
        <div data-cardios-chat="1" className="fixed bottom-24 right-4 sm:right-6 z-50 w-[94vw] sm:w-[480px] h-[620px] max-h-[85vh] bg-white rounded-3xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden animate-in fade-in slide-in-from-bottom-4 duration-200 font-sans">
          {/* Header */}
          <div className="bg-gradient-to-r from-blue-700 via-indigo-700 to-slate-900 text-white p-4 flex items-center justify-between select-none shadow-sm">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/15 backdrop-blur-xs flex items-center justify-center text-white border border-white/20 shadow-inner">
                <Sparkles size={20} className="text-amber-300 animate-pulse" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="font-bold text-sm tracking-wide">Cardios AI Clinical Assistant</h3>
                  <span className="w-2 h-2 rounded-full bg-emerald-400 ring-2 ring-emerald-300/40 animate-ping" />
                </div>
                <p className="text-[11px] text-blue-100/90 flex items-center gap-1.5 font-normal">
                  <BookOpen size={11} className="text-teal-300" />
                  <span>
                    {knowledgeSettings.strictKnowledgeOnly
                      ? `مقيد بالمصادر (${activeSourcesCount} مرجع) • بالدليل ورقم الصفحة`
                      : 'مساعد طبيب القلب • إرشادات ESC & AHA'}
                  </span>
                </p>
              </div>
            </div>
            <div className="flex items-center gap-1">
              {messages.length > 0 && (
                <button
                  onClick={clearChat}
                  title="مسح المحادثة"
                  className="p-1.5 text-blue-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
                >
                  <RotateCcw size={16} />
                </button>
              )}
              <button
                onClick={() => setIsOpen(false)}
                title="تصغير المساعد"
                className="p-1.5 text-blue-200 hover:text-white hover:bg-white/10 rounded-lg transition-colors"
              >
                <ChevronDown size={20} />
              </button>
            </div>
          </div>

          {/* Active Patient Context Clinical Banner or Knowledge Guardrail Banner */}
          {isAiBlocked ? (
            <div className="bg-red-50 border-b border-red-200 p-3 text-xs text-red-900 flex items-start gap-2.5" dir="rtl">
              <ShieldCheck size={18} className="text-red-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold block text-red-950">خدمة الذكاء الاصطناعي موقوفة للعيادة</span>
                <span className="text-[11px] text-red-700 block mt-0.5 leading-relaxed">
                  {aiBlockedReason || 'تم إيقاف صلاحية الذكاء الاصطناعي أو استنفاد رصيد الباقة الشهرية من قِبل المشرف العام (Super Admin).'}
                </span>
              </div>
            </div>
          ) : patientContext?.name ? (
            <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-blue-50 border-b border-emerald-200/80 px-4 py-2.5 flex items-center justify-between text-xs text-emerald-950" dir="rtl">
              <div className="flex items-center gap-2 truncate">
                <UserCheck size={16} className="text-emerald-700 shrink-0" />
                <div className="truncate">
                  <div className="font-bold text-emerald-900 truncate">
                    ملف نشط: {patientContext.name}
                  </div>
                  <div className="text-[11px] text-emerald-700 flex items-center gap-2 mt-0.5">
                    {latestVital && (
                      <span className="font-mono font-semibold">
                        آخر ضغط: {latestVital.systolic}/{latestVital.diastolic}
                      </span>
                    )}
                    {patientContext.ef && <span>• كفاءة القلب: {patientContext.ef}%</span>}
                    {patientContext.medications && <span>• {patientContext.medications.length} أدوية</span>}
                  </div>
                </div>
              </div>
              <span className="text-[10px] bg-emerald-200/80 text-emerald-900 font-bold px-2 py-0.5 rounded-full shrink-0 flex items-center gap-1">
                <BookOpen size={11} className="text-emerald-700" />
                {activeSourcesCount} مصادر
              </span>
            </div>
          ) : (
            <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 text-xs text-slate-700 flex items-center justify-between" dir="rtl">
              <span className="flex items-center gap-1.5 font-medium">
                <Stethoscope size={14} className="text-teal-600" />
                استشارة قلبية موثقة من المصادر المعتمدة فقط
              </span>
              <span className="text-[10px] font-bold bg-teal-100 text-teal-800 px-2 py-0.5 rounded-full">
                {activeSourcesCount} مراجع نشطة
              </span>
            </div>
          )}

          {/* Conversation Thread */}
          <div className="flex-1 overflow-y-auto p-4 space-y-3.5 bg-slate-50/60" dir="rtl">
            {isAiBlocked ? (
              <div className="h-full flex flex-col items-center justify-center text-center p-6 space-y-4">
                <div className="w-16 h-16 rounded-3xl bg-red-100 text-red-600 flex items-center justify-center border-2 border-red-200 shadow-lg shadow-red-500/10">
                  <Lock size={32} />
                </div>
                <div>
                  <h4 className="font-black text-slate-900 text-base">خدمة الذكاء الاصطناعي موقوفة للعيادة</h4>
                  <p className="text-xs text-red-700 mt-2 leading-relaxed max-w-xs mx-auto">
                    {aiBlockedReason || 'تم إيقاف صلاحية الاستعلامات وفحص التعارضات لهذه العيادة من قِبل المشرف العام (Super Admin).'}
                  </p>
                </div>
                <div className="p-3 bg-red-50 border border-red-200 rounded-2xl text-[11px] text-red-800 font-mono font-bold">
                  الحالة: AI Blocked by Super Admin
                </div>
              </div>
            ) : messages.length === 0 ? (
              <div className="h-full flex flex-col justify-center text-center p-2">
                <div className="w-14 h-14 mx-auto mb-3 rounded-2xl flex items-center justify-center shadow-xs border bg-blue-100/80 text-blue-600 border-blue-200/60">
                  <HeartPulse size={28} className="text-blue-600 animate-pulse" />
                </div>
                <h4 className="font-bold text-slate-800 text-base mb-1">
                  {patientContext?.name ? `استشارة سريرية موثقة لـ ${patientContext.name}` : 'المساعد القلبي الموثق بالمراجع'}
                </h4>
                <p className="text-xs text-slate-500 mb-4 max-w-sm mx-auto leading-relaxed">
                  {knowledgeSettings.strictKnowledgeOnly
                    ? `مضبوط للإجابة حصرياً في أمراض القلب ومن المراجع المرفوعة في لوحة الأدمن (${activeSourcesCount} مرجع) بالدليل ورقم الصفحة.`
                    : 'اسأل عن بروتوكولات القلب، التعارضات الدوائية، وإرشادات علاج قصور الشرايين وارتفاع الضغط.'}
                </p>

                <div className="space-y-2 text-right">
                  <p className="text-[11px] font-bold text-slate-400 uppercase tracking-wider px-1">
                    أسئلة مقترحة:
                  </p>
                  {dynamicPrompts.map((prompt, idx) => (
                    <button
                      key={idx}
                      onClick={() => handleSendMessage(prompt)}
                      className="w-full text-right text-xs p-3 rounded-2xl transition-all duration-150 flex items-center justify-between group shadow-xs bg-white border border-slate-200 hover:border-blue-400 hover:bg-blue-50/70 text-slate-700 active:scale-99"
                    >
                      <span className="truncate pl-2 leading-relaxed font-medium">{prompt}</span>
                      <Send size={13} className="text-slate-400 group-hover:text-blue-600 shrink-0 transform -scale-x-100" />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              messages.map((m, i) => (
                <div
                  key={i}
                  className={`flex flex-col ${m.role === 'user' ? 'items-start' : 'items-end'}`}
                >
                  <div
                    className={`p-3.5 rounded-2xl text-xs sm:text-sm max-w-[92%] leading-relaxed ${
                      m.role === 'user'
                        ? 'bg-blue-600 text-white rounded-tl-xs shadow-xs text-right'
                        : m.refused
                        ? 'bg-rose-50 border border-rose-200 text-rose-900 rounded-tr-xs shadow-xs text-right'
                        : 'bg-white border border-slate-200 text-slate-800 rounded-tr-xs shadow-xs text-right'
                    }`}
                  >
                    {m.role === 'model' && (
                      <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-indigo-700 mb-2 pb-1.5 border-b border-slate-100">
                        <div className="flex items-center gap-1.5">
                          {m.refused ? (
                            <>
                              <Ban size={14} className="text-rose-600" />
                              <span className="text-rose-700">خارج النطاق المسموح (تخصص القلب والمصادر)</span>
                            </>
                          ) : (
                            <>
                              <Bot size={14} className="text-indigo-600" />
                              <span>Cardios Evidence AI</span>
                            </>
                          )}
                        </div>
                        <button
                          onClick={() => handleCopy(m.text, i)}
                          title="نسخ التوصية للسجل الطبي"
                          className="flex items-center gap-1 text-[10px] text-slate-500 hover:text-indigo-600 px-1.5 py-0.5 rounded-md hover:bg-slate-100 transition-colors"
                        >
                          {copiedIndex === i ? (
                            <>
                              <Check size={12} className="text-emerald-600" />
                              <span className="text-emerald-600">تم النسخ</span>
                            </>
                          ) : (
                            <>
                              <Copy size={12} />
                              <span>نسخ للسجل</span>
                            </>
                          )}
                        </button>
                      </div>
                    )}

                    <div className="whitespace-pre-wrap font-sans">{m.text}</div>

                    {/* Evidence & Page Number Cards */}
                    {m.role === 'model' && m.citations && m.citations.length > 0 && (
                      <div className="mt-3 pt-2.5 border-t border-slate-100 space-y-2">
                        <div className="text-[10px] font-black text-teal-800 flex items-center gap-1">
                          <BookOpen size={12} className="text-teal-600" />
                          <span>الأدلة وأرقام الصفحات من المراجع المعتمدة:</span>
                        </div>
                        <div className="space-y-1.5">
                          {m.citations.map((cit, cIdx) => (
                            <div
                              key={cIdx}
                              className="bg-teal-50/70 border border-teal-200/80 rounded-xl p-2 text-[11px] space-y-1"
                            >
                              <div className="flex items-center justify-between gap-2 font-bold text-teal-950">
                                <span className="truncate">{cit.sourceTitle}</span>
                                <span className="shrink-0 bg-teal-600 text-white px-2 py-0.5 rounded-md font-mono text-[10px]">
                                  صفحة {cit.pageNumber}
                                </span>
                              </div>
                              {cit.quote && (
                                <p className="text-[10px] text-slate-600 flex items-start gap-1 leading-relaxed">
                                  <Quote size={10} className="shrink-0 mt-0.5 text-teal-600" />
                                  <span>"{cit.quote}"</span>
                                </p>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                  {m.time && (
                    <span className="text-[10px] text-slate-400 mt-1 px-1 font-mono">{m.time}</span>
                  )}
                </div>
              ))
            )}

            {loading && (
              <div className="flex items-center gap-2.5 p-3.5 bg-white border border-slate-200 rounded-2xl rounded-tr-xs w-fit text-xs text-slate-600 shadow-xs">
                <Sparkles size={16} className="text-blue-600 animate-spin" />
                <span>جاري البحث في المراجع المرفوعة واستخراج رقم الصفحة والدليل...</span>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input Footer */}
          <div className="p-3 bg-white border-t border-slate-200" dir="rtl">
            {isAiBlocked ? (
              <div className="p-3 bg-red-50 border border-red-200 rounded-xl text-center">
                <p className="text-xs font-bold text-red-800">خدمة الذكاء الاصطناعي موقوفة حالياً للعيادة</p>
                <p className="text-[11px] text-red-600 mt-0.5">تم الحظر من قِبل المشرف العام أو انتهاء باقة الاستعلامات الشهرية.</p>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <input
                  ref={inputRef}
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  disabled={loading}
                  className="flex-1 px-3.5 py-2.5 text-xs sm:text-sm bg-slate-50 border border-slate-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:bg-white transition-all disabled:opacity-60 text-right"
                  placeholder={
                    patientContext?.name
                      ? `اسأل عن علاج ${patientContext.name} وفق المراجع...`
                      : 'اسأل في أمراض القلب أو المراجع المرفوعة...'
                  }
                />
                <button
                  onClick={() => handleSendMessage()}
                  disabled={!input.trim() || loading}
                  className="bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 disabled:opacity-40 text-white p-2.5 rounded-xl shadow-xs transition-all active:scale-95 flex items-center justify-center shrink-0"
                  title="إرسال السؤال"
                >
                  <Send size={16} className="transform -scale-x-100" />
                </button>
              </div>
            )}
            <p className="text-[10px] text-slate-400 text-center mt-2">
              {isAiBlocked
                ? 'الحظر مفعل من إدارة المنظومة (Super Admin Governance)'
                : knowledgeSettings.strictCardiologyOnly
                ? 'مقيد بتخصص أمراض القلب والمصادر المرفوعة فقط • مع توثيق رقم الصفحة'
                : 'مساعد طبيب القلب الذكي • داعم للقرار السريري'}
            </p>
          </div>
        </div>
      )}

      {/* Floating Action Button (FAB) */}
      <div data-cardios-chat="1" className={`fixed bottom-6 right-6 z-50 ${hideLauncher ? 'hidden' : ''}`}>
        <button
          onClick={() => setIsOpen(!isOpen)}
          className={`flex items-center gap-2.5 px-4.5 py-3.5 rounded-full shadow-2xl transition-all duration-300 hover:scale-105 active:scale-95 text-white ${
            isOpen
              ? 'bg-slate-900 hover:bg-black ring-4 ring-slate-300/50'
              : isAiBlocked
              ? 'bg-gradient-to-r from-red-600 to-rose-700 ring-4 ring-red-400/40 shadow-red-500/30'
              : patientContext?.name
              ? 'bg-gradient-to-r from-emerald-600 via-teal-600 to-blue-700 hover:from-emerald-700 hover:to-blue-800 ring-4 ring-emerald-400/40 shadow-emerald-500/30'
              : 'bg-gradient-to-r from-blue-600 via-indigo-600 to-blue-700 hover:from-blue-700 hover:to-indigo-800 ring-4 ring-blue-400/30 shadow-blue-500/30'
          }`}
          title={
            isOpen
              ? 'إغلاق مساعد الذكاء الاصطناعي'
              : isAiBlocked
              ? 'مساعد الذكاء الاصطناعي (موقف)'
              : 'فتح مساعد القلب الذكي'
          }
          aria-label="Cardiology AI Assistant"
        >
          {isOpen ? (
            <>
              <X size={20} className="text-white" />
              <span className="text-xs font-bold tracking-wide hidden sm:inline">إغلاق</span>
            </>
          ) : (
            <>
              <div className="relative">
                {isAiBlocked ? (
                  <Lock size={18} className="text-white" />
                ) : (
                  <Sparkles size={20} className="text-amber-300 animate-pulse" />
                )}
                <span
                  className={`absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full ${
                    isAiBlocked ? 'bg-amber-300 ring-2 ring-red-700' : 'bg-emerald-400 ring-2 ring-blue-600 animate-ping'
                  }`}
                />
              </div>
              <span className="text-xs font-bold tracking-wide">
                {isAiBlocked
                  ? 'الـ AI موقف إدارياً'
                  : patientContext?.name
                  ? `AI: ${patientContext.name}`
                  : 'مساعد القلب الموثق (AI)'}
              </span>
            </>
          )}
        </button>
      </div>
    </>
  );
}
