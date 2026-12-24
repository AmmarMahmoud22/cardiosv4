import {
  collection,
  doc,
  setDoc,
  getDoc,
  getDocs,
  deleteDoc,
  query,
  where,
  writeBatch,
  onSnapshot
} from 'firebase/firestore';
import { db } from './firebase';
import { extractPagesFromFile } from './pdfExtractor';
import {
  KnowledgeSource,
  KnowledgeChunk,
  KnowledgeSettings,
  RetrievedChunk
} from '../types/knowledge';
import { authedFetch } from './apiClient';

const SOURCES_COLLECTION = 'ai_knowledge_sources';
const CHUNKS_COLLECTION = 'ai_knowledge_chunks';
const SETTINGS_DOC_ID = 'ai_knowledge_settings';

const LOCAL_SOURCES_KEY = 'cardios_ai_kb_sources';
const LOCAL_CHUNKS_KEY = 'cardios_ai_kb_chunks';
const LOCAL_SETTINGS_KEY = 'cardios_ai_kb_settings';

export const DEFAULT_KNOWLEDGE_SETTINGS: KnowledgeSettings = {
  strictCardiologyOnly: true,
  strictKnowledgeOnly: true,
  requirePageCitation: true,
  minRelevanceScore: 0.25
};

export interface IngestionProgress {
  stage: 'extracting' | 'embedding' | 'saving' | 'done';
  message: string;
  current: number;
  total: number;
}

/**
 * Request dense semantic embeddings from our Express/Vercel backend (/api/ai/embed)
 */
export async function fetchEmbeddings(texts: string[]): Promise<number[][] | null> {
  if (!texts.length) return [];
  try {
    const res = await authedFetch('/api/ai/embed', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ texts })
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (Array.isArray(data.embeddings) && data.embeddings.length === texts.length) {
      return data.embeddings;
    }
    return null;
  } catch (err) {
    console.warn('Embedding API unavailable, falling back to lexical retrieval:', err);
    return null;
  }
}

/**
 * Compact built-in Arabic → English cardiology glossary used alongside (or as fallback for)
 * /api/ai/expand-query so drug interaction and BP target questions still retrieve guideline chunks.
 */
const CARDIOLOGY_GLOSSARY: Array<[RegExp, string]> = [
  [/ضغط|الضغط|ارتفاع الضغط/i, 'blood pressure hypertension target mmhg systolic diastolic'],
  [/هدف|مستهدف|المستهدف|المعدل/i, 'target goal threshold recommendation mmhg'],
  [/تعارض|تداخل|تفاعلات|ممنوع|موانع/i, 'drug interaction contraindication caution avoid adverse'],
  [/دواء|ادويه|أدوية|علاج|روشته|روشتة/i, 'drug medication therapy pharmacologic treatment'],
  [/قصور|فشل|عضله|عضلة|كفاءه|كفاءة/i, 'heart failure HFrEF HFmrEF HFpEF LVEF ejection fraction'],
  [/دهون|كوليسترول|ستاتين/i, 'lipid LDL cholesterol statin dyslipidemia'],
  [/سيوله|سيولة|تجلط|اسبرين|أسبرين|كلوبيدوجريل|دعامه|دعامة|قسطره|قسطرة/i, 'anticoagulant antiplatelet DAPT aspirin clopidogrel PCI stent bleeding'],
  [/سكري|سكر|تراكمي/i, 'diabetes mellitus HbA1c glycemic SGLT2'],
  [/كلى|كلي|كرياتينين|بوتاسيوم/i, 'kidney renal eGFR creatinine potassium hyperkalemia'],
  [/ذبذبه|ذبذبة|رفرفه|رفرفة|اضطراب|نبض/i, 'atrial fibrillation arrhythmia rate rhythm control'],
  [/الم صدر|ألم صدر|ذبحه|ذبحة|جلطه|جلطة|شرايين|تاجي/i, 'chest pain angina ACS STEMI NSTEMI coronary artery disease'],
  [/ايكو|إيكو|موجات/i, 'echocardiography echocardiogram LVEF'],
  [/حامل|حمل/i, 'pregnancy pregnant teratogenic'],
  [/جرعه|جرعة|الجرعة/i, 'dose dosing titration maximum'],
  [/هيدروكلوروثيازيد|هيدروكلوروثيرازيد|HCTZ/i, 'hydrochlorothiazide chlorthalidone thiazide diuretic mg dose daily'],
  [/سبيرونولاكتون|سبيرونولكتون|الداكتون/i, 'spironolactone mineralocorticoid receptor antagonist 12.5 25 50 mg resistant hypertension'],
  [/بيتا|بيتا بلوكر/i, 'beta blocker bisoprolol metoprolol carvedilol atenolol first line'],
  [/مقاوم|مقاومه|غير مستجيب/i, 'resistant uncontrolled apparent treatment resistant hypertension'],
  [/وقوف|الوقوف|اورثوستاتيك/i, 'orthostatic standing position blood pressure measurement hypotension'],
  [/صوديوم|الملح|ملح/i, 'sodium salt intake restriction 2300 1500 mg per day'],
  [/تطعيم|تطعيمات|لقاح|لقاحات/i, 'vaccination influenza pneumococcal vaccine'],
  [/وزن|الوزن|زياده الوزن/i, 'weight daily weighing fluid retention gain'],
  [/سوائل|السوائل|شرب/i, 'fluid intake restriction litres per day'],
  [/انعاش|إنعاش|ضغطات|عمق/i, 'CPR cardiopulmonary resuscitation chest compression depth rate 100 120 per minute'],
  [/ادرينالين|أدرينالين/i, 'epinephrine adrenaline 1 mg every 3 to 5 minutes cardiac arrest'],
  [/دعامه|دعامة|صفائح/i, 'stent PCI antiplatelet DAPT aspirin clopidogrel ticagrelor duration']
];

function localExpandArabicCardiology(text: string): string {
  const normalized = text
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه');
  const hits: string[] = [];
  for (const [pattern, english] of CARDIOLOGY_GLOSSARY) {
    if (pattern.test(text) || pattern.test(normalized)) {
      hits.push(english);
    }
  }
  return hits.join(' ');
}

/**
 * For Arabic questions, ask the backend (Gemini) for an English translation plus keywords,
 * so retrieval can match English guideline text. Merges with local glossary fallback on failure.
 */
async function expandQueryToEnglish(text: string): Promise<string> {
  if (!/[\u0600-\u06FF]/.test(text)) return '';
  const localTerms = localExpandArabicCardiology(text);
  // The English expansion is what makes English guideline text findable from an Arabic
  // question. One retry, because a single failed expansion used to leave the question
  // matching nothing and the assistant refused a question the guideline answers.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await authedFetch('/api/ai/expand-query', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text })
      });
      if (res.ok) {
        const data = await res.json();
        const remote = typeof data.english === 'string' ? data.english.trim() : '';
        if (remote) return [remote, localTerms].filter(Boolean).join(' ').trim();
      }
    } catch {
      /* fall through to the retry, then the local glossary */
    }
    if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 600));
  }
  return localTerms;
}

/**
 * Detect table-of-contents, references, acknowledgements, cover pages, or garbled PDF extractions
 * so they do not outrank real clinical guideline recommendation chunks.
 */
function getChunkQualityMultiplier(text: string): number {
  const trimmed = (text || '').trim();
  if (trimmed.length < 40) return 0.25;

  const lower = trimmed.toLowerCase();
  const isBoilerplate =
    /(table of contents|list of abbreviations|list of figures|list of tables|acknowledgements?|references\s*\n|correspondence to|author contributions|funding|conflict of interest|copyright ©|all rights reserved|doi:\s*10\.)/i.test(lower);
  const dotLeaders = (trimmed.match(/\.{4,}/g) || []).length;
  const digitRatio = (trimmed.match(/\d/g) || []).length / trimmed.length;
  const readableLetters = (trimmed.match(/[\p{L}\p{N}]/gu) || []).length / trimmed.length;
  const weirdChars = (trimmed.match(/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/g) || []).length;

  // Reference lists are the worst offender for a drug-name query: every citation in the
  // bibliography mentions the drug, so a references page outranks the dosing table that
  // actually carries the dose.
  // Abbreviation lists ("HCTZ   hydrochlorothiazide", "OH   orthostatic hypotension") define
  // every term in the document, so they win every drug or term query while answering nothing.
  const acronymRows = (trimmed.match(/\b[A-Z][A-Z0-9]{1,6}\s{2,}[A-Za-z]/g) || []).length;
  const citationMarks = (trimmed.match(/\bet al\./gi) || []).length;
  const yearRefs = (trimmed.match(/\((?:19|20)\d{2}\)|\b(?:19|20)\d{2}[;:]\d+/g) || []).length;
  const numberedRefs = (trimmed.match(/\b\d{1,3}\.\s+[A-Z][A-Za-z-]+ [A-Z]{1,3}[,.]/g) || []).length;

  const summaryPage = /top 10 take-home|take-home messages|what's new|whats new|executive summary/i.test(trimmed);

  let multiplier = 1.0;
  if (isBoilerplate || dotLeaders >= 3) multiplier *= 0.4;
  if (citationMarks >= 2 || yearRefs >= 3 || numberedRefs >= 2) multiplier *= 0.3;
  if (acronymRows >= 3) multiplier *= 0.3;
  if (summaryPage) multiplier *= 0.75;
  if (readableLetters < 0.5 || weirdChars > 2) multiplier *= 0.3;
  if (digitRatio > 0.35 && !/mmhg|mg\/dl|\bmg\b|%|egfr|hba1c|class\s+[i1-3]/i.test(lower)) multiplier *= 0.6;
  return multiplier;
}

function getClinicalRecommendationBoost(queryLower: string, chunkLower: string): number {
  let boost = 0;
  const wantsTarget = /target|goal|mmhg|threshold|ضغط|مستهدف|هدف/i.test(queryLower);
  const wantsInteraction = /interact|contraindicat|avoid|caution|combine|تعارض|تداخل|ممنوع|موانع/i.test(queryLower);

  if (wantsTarget && /(target|mmhg|<\s*\d{2,3}\s*\/\s*\d{2,3}|<\s*1[2-4]0|120[-–]129|130\/80|class\s+i\b|recommend)/i.test(chunkLower)) {
    boost += 0.14;
  }
  if (wantsInteraction && /(interaction|contraindicat|avoid|should not|not recommended|caution|class\s+iii|adverse|bleeding|hyperkalemia|hypotension)/i.test(chunkLower)) {
    boost += 0.14;
  }
  if (/(class\s+i|level\s+[abc]\b|recommended|should be considered)/i.test(chunkLower)) {
    boost += 0.04;
  }
  return boost;
}

/**
 * Cosine similarity between two numeric vectors
 */
function cosineSimilarity(a: number[], b: number[]): number {
  if (!a || !b || a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * Normalize Arabic and English text for lexical keyword matching boost
 */
const STOP_WORDS = new Set([
  'في', 'من', 'عن', 'علي', 'على', 'الي', 'إلى', 'او', 'أو', 'ان', 'إن', 'هل', 'ما', 'هو', 'هي', 'كم', 'كيف', 'هذا', 'هذه', 'ذلك', 'التي', 'الذي',
  'in', 'on', 'at', 'to', 'of', 'is', 'it', 'or', 'an', 'as', 'by', 'for', 'the', 'and', 'how', 'what', 'why', 'with'
]);

function tokenizeText(text: string): string[] {
  const normalized = text
    .toLowerCase()
    .replace(/[أإآ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u064B-\u065F]/g, '') // strip Arabic diacritics
    .replace(/[^\p{L}\p{N}\s]/gu, ' ');
  return normalized
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
}

/**
 * IDF weighting over the active chunk corpus. Rare query terms (drug names,
 * guideline-specific phrases) count far more than common words, so repeated
 * header/title chunks can no longer saturate the score by matching generic
 * tokens like "cardiac", "guidelines" or "blood".
 */
function buildIdfIndex(chunkTokenSets: Set<string>[]): {
  idf: Map<string, number>;
  unseenIdf: number;
  documentFrequency: Map<string, number>;
  totalChunks: number;
} {
  const n = chunkTokenSets.length || 1;
  const df = new Map<string, number>();
  for (const cts of chunkTokenSets) {
    for (const t of cts) df.set(t, (df.get(t) || 0) + 1);
  }
  const idf = new Map<string, number>();
  for (const [t, c] of df) idf.set(t, Math.log(1 + n / (1 + c)));
  // A query token absent from the corpus is treated as maximally rare.
  return { idf, unseenIdf: Math.log(1 + n), documentFrequency: df, totalChunks: n };
}

function computeLexicalScore(
  queryTokens: string[],
  chunkTokens: Set<string>,
  idf: Map<string, number>,
  unseenIdf: number
): number {
  if (queryTokens.length === 0 || chunkTokens.size === 0) return 0;
  const idfOf = (t: string) => idf.get(t) ?? unseenIdf;

  let total = 0;
  for (const qt of queryTokens) total += idfOf(qt);
  if (total <= 0) return 0;

  let got = 0;
  for (const qt of queryTokens) {
    if (chunkTokens.has(qt)) {
      got += idfOf(qt);
    } else {
      // Partial stem/prefix match for medical terms
      for (const ct of chunkTokens) {
        if (ct.length >= 4 && qt.length >= 4 && (ct.includes(qt) || qt.includes(ct))) {
          got += 0.6 * idfOf(qt);
          break;
        }
      }
    }
  }
  return Math.min(1, got / total);
}

/**
 * Firestore rules only allow these source fields:
 * id, title, category, fileName, fileSize, pageCount, chunkCount, isActive, uploadedBy, createdAt.
 * Map the app model to that shape on write and back on read.
 */
function sourceToFirestore(src: KnowledgeSource) {
  return {
    id: src.id,
    title: src.title.slice(0, 300),
    category: String(src.category || '').slice(0, 100),
    fileName: String(src.fileName || '').slice(0, 255),
    fileSize: src.fileSize,
    pageCount: src.totalPages,
    chunkCount: src.totalChunks,
    isActive: src.isActive,
    uploadedBy: String(src.uploadedBy || '').slice(0, 200),
    createdAt: src.uploadedAt
  };
}

function sourceFromFirestore(id: string, data: any): KnowledgeSource {
  const ext = String(data.fileName || '').split('.').pop()?.toLowerCase();
  const fileType = ext === 'txt' || ext === 'md' ? ext : 'pdf';
  return {
    id,
    title: data.title || '',
    fileName: data.fileName || '',
    fileSize: data.fileSize || 0,
    fileType,
    category: data.category || '',
    totalPages: data.totalPages ?? data.pageCount ?? 0,
    totalChunks: data.totalChunks ?? data.chunkCount ?? 0,
    isActive: data.isActive === true,
    uploadedAt: data.uploadedAt || data.createdAt || '',
    uploadedBy: data.uploadedBy || '',
    hasEmbeddings: data.hasEmbeddings === true
  } as KnowledgeSource;
}

// Local storage helpers as resilient cache
function getLocalSources(): KnowledgeSource[] {
  try {
    const raw = localStorage.getItem(LOCAL_SOURCES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalSources(sources: KnowledgeSource[]) {
  try {
    localStorage.setItem(LOCAL_SOURCES_KEY, JSON.stringify(sources));
  } catch (e) {
    console.warn('localStorage sources save skipped:', e);
  }
}

function getLocalChunks(): KnowledgeChunk[] {
  try {
    const raw = localStorage.getItem(LOCAL_CHUNKS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveLocalChunks(chunks: KnowledgeChunk[]) {
  try {
    // Store without huge embeddings if near quota
    localStorage.setItem(LOCAL_CHUNKS_KEY, JSON.stringify(chunks));
  } catch {
    try {
      const stripped = chunks.map(({ embedding: _emb, ...rest }) => rest);
      localStorage.setItem(LOCAL_CHUNKS_KEY, JSON.stringify(stripped));
    } catch (e) {
      console.warn('localStorage chunks save skipped:', e);
    }
  }
}

/**
 * Subscribe to Knowledge Sources in real time
 */
export function subscribeToKnowledgeSources(
  callback: (sources: KnowledgeSource[]) => void,
  activeOnly = false
): () => void {
  const local = getLocalSources();
  if (local.length > 0) callback(local);

  try {
    const unsub = onSnapshot(
      activeOnly
        ? query(collection(db, SOURCES_COLLECTION), where('isActive', '==', true))
        : collection(db, SOURCES_COLLECTION),
      (snap) => {
        const list: KnowledgeSource[] = [];
        snap.forEach((docSnap) => {
          list.push(sourceFromFirestore(docSnap.id, docSnap.data()));
        });
        list.sort((a, b) => (b.uploadedAt || '').localeCompare(a.uploadedAt || ''));
        saveLocalSources(list);
        callback(list);
      },
      (err) => {
        console.warn('Firestore knowledge sources listener fallback:', err);
        callback(getLocalSources());
      }
    );
    return unsub;
  } catch {
    callback(getLocalSources());
    return () => {};
  }
}

/**
 * Load & save Admin AI Grounding Settings
 */
export async function getKnowledgeSettings(): Promise<KnowledgeSettings> {
  try {
    const snap = await getDoc(doc(db, 'system_config', SETTINGS_DOC_ID));
    if (snap.exists()) {
      const merged = { ...DEFAULT_KNOWLEDGE_SETTINGS, ...(snap.data() as Partial<KnowledgeSettings>) };
      localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(merged));
      return merged;
    }
  } catch (e) {
    console.warn('Firestore settings read fallback:', e);
  }

  try {
    const raw = localStorage.getItem(LOCAL_SETTINGS_KEY);
    if (raw) return { ...DEFAULT_KNOWLEDGE_SETTINGS, ...JSON.parse(raw) };
  } catch {
    // ignore
  }
  return DEFAULT_KNOWLEDGE_SETTINGS;
}

export async function saveKnowledgeSettings(settings: KnowledgeSettings): Promise<void> {
  try {
    localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore
  }
  await setDoc(doc(db, 'system_config', SETTINGS_DOC_ID), settings, { merge: true }).catch((err) => {
    console.warn('Firestore settings save fallback:', err);
  });
}

/**
 * Ingest a PDF/TXT/MD file into the AI Knowledge Base with exact page numbers and embeddings.
 */
export async function ingestKnowledgeFile(
  file: File,
  options: { title?: string; category?: string; uploadedBy?: string },
  onProgress?: (progress: IngestionProgress) => void
): Promise<KnowledgeSource> {
  const sourceId = `src-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const sourceTitle = (options.title || file.name).trim();
  const category = options.category || 'إرشادات أمراض القلب (ESC / AHA)';
  const uploadedBy = options.uploadedBy || 'Super Admin';

  onProgress?.({
    stage: 'extracting',
    message: 'جاري قراءة الملف واستخراج النصوص صفحة بصفحة...',
    current: 0,
    total: 1
  });

  const { pages, chunks: rawChunks, fileType } = await extractPagesFromFile(
    file,
    (curr, total) => {
      onProgress?.({
        stage: 'extracting',
        message: `جاري استخراج صفحة ${curr} من ${total}...`,
        current: curr,
        total
      });
    }
  );

  if (rawChunks.length === 0) {
    throw new Error(
      'لم يتم العثور على نص قابل للقراءة داخل هذا الملف. يرجى التأكد أن ملف الـ PDF نصي (وليس صوراً ممسوحة ضوئياً بدون OCR).'
    );
  }

  // Generate semantic embeddings in batches of 12
  const BATCH_SIZE = 12;
  const allEmbeddings: (number[] | undefined)[] = new Array(rawChunks.length).fill(undefined);
  let hasEmbeddings = false;

  for (let i = 0; i < rawChunks.length; i += BATCH_SIZE) {
    const slice = rawChunks.slice(i, i + BATCH_SIZE);
    onProgress?.({
      stage: 'embedding',
      message: `جاري الفهرسة الدلالية بالذكاء الاصطناعي (${Math.min(i + BATCH_SIZE, rawChunks.length)} / ${rawChunks.length} مقطع)...`,
      current: Math.min(i + BATCH_SIZE, rawChunks.length),
      total: rawChunks.length
    });

    const vectors = await fetchEmbeddings(slice.map((c) => c.text));
    if (vectors && vectors.length === slice.length) {
      hasEmbeddings = true;
      vectors.forEach((vec, idx) => {
        allEmbeddings[i + idx] = vec;
      });
    }
  }

  const chunkDocs: KnowledgeChunk[] = rawChunks.map((c, idx) => ({
    id: `${sourceId}_p${c.pageNumber}_c${c.chunkIndex}`,
    sourceId,
    sourceTitle,
    pageNumber: c.pageNumber,
    chunkIndex: c.chunkIndex,
    text: c.text,
    ...(allEmbeddings[idx] ? { embedding: allEmbeddings[idx] } : {})
  }));

  const sourceDoc: KnowledgeSource = {
    id: sourceId,
    title: sourceTitle,
    fileName: file.name,
    fileSize: file.size,
    fileType,
    category,
    totalPages: pages.length > 0 ? Math.max(...pages.map((p) => p.pageNumber)) : 1,
    totalChunks: chunkDocs.length,
    isActive: true,
    uploadedAt: new Date().toISOString(),
    uploadedBy,
    hasEmbeddings
  };

  onProgress?.({
    stage: 'saving',
    message: `جاري حفظ ${chunkDocs.length} مقطع مرجعي في قاعدة البيانات...`,
    current: 0,
    total: chunkDocs.length
  });

  // Save locally immediately for resilience
  const existingSources = getLocalSources();
  saveLocalSources([sourceDoc, ...existingSources]);
  const existingChunks = getLocalChunks();
  saveLocalChunks([...chunkDocs, ...existingChunks]);

  // Persist to Firestore in batches. Failures must be visible to the admin (never silent).
  try {
    await setDoc(doc(db, SOURCES_COLLECTION, sourceId), sourceToFirestore(sourceDoc));

    const FIRESTORE_BATCH_LIMIT = 80;
    for (let i = 0; i < chunkDocs.length; i += FIRESTORE_BATCH_LIMIT) {
      const batch = writeBatch(db);
      const slice = chunkDocs.slice(i, i + FIRESTORE_BATCH_LIMIT);
      slice.forEach((chunk) => {
        batch.set(doc(db, CHUNKS_COLLECTION, chunk.id), chunk);
      });
      await batch.commit();
      onProgress?.({
        stage: 'saving',
        message: `تم حفظ ${Math.min(i + FIRESTORE_BATCH_LIMIT, chunkDocs.length)} من ${chunkDocs.length} مقطع...`,
        current: Math.min(i + FIRESTORE_BATCH_LIMIT, chunkDocs.length),
        total: chunkDocs.length
      });
    }
  } catch (err: any) {
    console.error('Knowledge base save to Firestore FAILED:', err);
    // Roll back the local cache so the UI does not show a source that was never saved.
    saveLocalSources(getLocalSources().filter((s) => s.id !== sourceId));
    saveLocalChunks(getLocalChunks().filter((c) => c.sourceId !== sourceId));
    throw new Error(
      `فشل حفظ المرجع في قاعدة البيانات / Failed to save to database: ${err?.code || ''} ${err?.message || err}`.trim()
    );
  }

  onProgress?.({
    stage: 'done',
    message: `تمت إضافة المرجع بنجاح (${sourceDoc.totalPages} صفحة / ${chunkDocs.length} مقطع)!`,
    current: chunkDocs.length,
    total: chunkDocs.length
  });

  return sourceDoc;
}

/**
 * Toggle whether a source is currently active for AI retrieval
 */
export async function toggleKnowledgeSourceActive(source: KnowledgeSource): Promise<void> {
  const nextActive = !source.isActive;
  const updated = getLocalSources().map((s) =>
    s.id === source.id ? { ...s, isActive: nextActive } : s
  );
  saveLocalSources(updated);

  await setDoc(doc(db, SOURCES_COLLECTION, source.id), { isActive: nextActive }, { merge: true });
}

/**
 * Delete a source and all its indexed page chunks
 */
export async function deleteKnowledgeSource(sourceId: string): Promise<void> {
  saveLocalSources(getLocalSources().filter((s) => s.id !== sourceId));
  saveLocalChunks(getLocalChunks().filter((c) => c.sourceId !== sourceId));

  try {
    await deleteDoc(doc(db, SOURCES_COLLECTION, sourceId));
    const q = query(collection(db, CHUNKS_COLLECTION), where('sourceId', '==', sourceId));
    const snap = await getDocs(q);

    const docs = snap.docs;
    for (let i = 0; i < docs.length; i += 100) {
      const batch = writeBatch(db);
      docs.slice(i, i + 100).forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err) {
    console.warn('Error deleting source from Firestore:', err);
  }
}

/**
 * Load all chunks belonging to a specific source (for Admin Page Inspector)
 */
export async function getSourceChunks(sourceId: string): Promise<KnowledgeChunk[]> {
  try {
    const q = query(collection(db, CHUNKS_COLLECTION), where('sourceId', '==', sourceId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as KnowledgeChunk));
      items.sort((a, b) => a.pageNumber - b.pageNumber || a.chunkIndex - b.chunkIndex);
      return items;
    }
  } catch (err) {
    console.warn('Firestore source chunks fallback:', err);
  }
  return getLocalChunks()
    .filter((c) => c.sourceId === sourceId)
    .sort((a, b) => a.pageNumber - b.pageNumber || a.chunkIndex - b.chunkIndex);
}

/**
 * Load all active chunks across active sources for hybrid RAG retrieval
 */
async function loadActiveKnowledgeData(): Promise<{
  activeSources: KnowledgeSource[];
  activeChunks: KnowledgeChunk[];
}> {
  let sources: KnowledgeSource[] = [];
  let chunks: KnowledgeChunk[] = [];

  try {
    // Constrained query: rules only allow listing sources with isActive == true for non-admins.
    const sSnap = await getDocs(query(collection(db, SOURCES_COLLECTION), where('isActive', '==', true)));
    sources = sSnap.docs.map((d) => sourceFromFirestore(d.id, d.data()));
  } catch (e) {
    console.warn('Knowledge sources read failed:', e);
    sources = getLocalSources();
  }

  const activeSources = sources.filter((s) => s.isActive);
  if (activeSources.length === 0) {
    return { activeSources: [], activeChunks: [] };
  }

  const activeIds = new Set(activeSources.map((s) => s.id));

  try {
    // One constrained query per active source (rules need a sourceId constraint).
    const results = await Promise.all(
      activeSources.map((s) =>
        getDocs(query(collection(db, CHUNKS_COLLECTION), where('sourceId', '==', s.id)))
      )
    );
    chunks = results
      .flatMap((snap) => snap.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as KnowledgeChunk)))
      .filter((c) => activeIds.has(c.sourceId));
  } catch (e) {
    console.warn('Knowledge chunks read failed:', e);
    chunks = getLocalChunks().filter((c) => activeIds.has(c.sourceId));
  }

  return { activeSources, activeChunks: chunks };
}

/**
 * Only part of the corpus carries embeddings (the heart-failure guide, the CPR highlights and
 * most of the hypertension guideline were ingested without them). A weighted average of cosine
 * and lexical score therefore ranks a lexical-only excerpt far below a semantic one even when it
 * is the better match, and the old fixed threshold (0.28 whenever any embedding existed) dropped
 * every lexical-only excerpt. Scores are calibrated per chunk instead: a semantic match keeps its
 * hybrid score, a lexical-only match is mapped onto the same range.
 */
const LEXICAL_FULL_MATCH = 0.3;
const LEXICAL_SCALE = 0.55;
/** Below this calibrated score an excerpt is not worth showing the model at all. */
const MIN_CHUNK_RELEVANCE = 0.18;
/** A guideline below this relevance is not represented in the context. */
const MIN_DOCUMENT_SCORE = 0.22;

function calibrateScore(lexical: number, semantic: number | null): number {
  if (semantic !== null) {
    return Math.min(1, semantic * 0.65 + lexical * 0.35);
  }
  return Math.min(1, (lexical / LEXICAL_FULL_MATCH) * LEXICAL_SCALE);
}

interface ScoredChunk extends RetrievedChunk {
  relevant: boolean;
}

/** Excerpts sent to the model per question. Twelve leaves room for every uploaded guideline. */
export const DEFAULT_RETRIEVAL_TOP_K = 12;
/** No single guideline may fill the whole context window. */
const MAX_CHUNKS_PER_DOCUMENT = 5;
/** Nor may one page: a dosing table is spread over several chunks of the same page. */
const MAX_CHUNKS_PER_PAGE = 2;

/**
 * Hybrid Semantic + Lexical Retrieval across uploaded Admin PDF/TXT sources, with per-document
 * coverage: every guideline that is relevant to the question contributes at least one excerpt
 * before the strongest excerpts overall are added.
 */
export async function retrieveRelevantChunks(
  queryText: string,
  topK = DEFAULT_RETRIEVAL_TOP_K
): Promise<{
  chunks: RetrievedChunk[];
  activeSourceCount: number;
  totalChunkCount: number;
}> {
  const [{ activeSources, activeChunks }, englishQuery] = await Promise.all([
    loadActiveKnowledgeData(),
    expandQueryToEnglish(queryText)
  ]);
  const searchText = englishQuery ? `${queryText} ${englishQuery}` : queryText;

  if (activeSources.length === 0 || activeChunks.length === 0) {
    return {
      chunks: [],
      activeSourceCount: activeSources.length,
      totalChunkCount: activeChunks.length
    };
  }

  const chunksWithEmbeddings = activeChunks.some((c) => Array.isArray(c.embedding) && c.embedding.length > 0);
  let queryEmbedding: number[] | null = null;
  if (chunksWithEmbeddings) {
    const res = await fetchEmbeddings([englishQuery || queryText]);
    if (res && res[0]) {
      queryEmbedding = res[0];
    }
  }

  const queryLower = searchText.toLowerCase();
  const queryTokens = tokenizeText(searchText);
  const chunkTokenSets = activeChunks.map((c) => new Set(tokenizeText(c.text || '')));
  const { idf, unseenIdf, documentFrequency, totalChunks } = buildIdfIndex(chunkTokenSets);

  // The most distinctive words in the question (usually the drug name or the clinical term).
  // Without this, a page that repeats generic wording - "hypertension", "blood pressure",
  // "recommendations" - outranks the table row that actually holds the drug and its dose.
  // Anchor terms are the question's words that are genuinely rare in this corpus - in practice
  // the drug name or the specific clinical term ("hydrochlorothiazide", "orthostatic"). A page
  // that repeats generic wording scores well on every other signal, so these terms are what
  // separate the dosing table from the take-home-messages page.
  const rareDocumentFrequency = Math.max(2, Math.round(totalChunks * 0.02));
  // Anchors come from the question itself - the user's own wording plus the opening words of the
  // English translation - not from the keyword list appended to it, whose incidental rare words
  // ("sphygmomanometer", "tilt") would otherwise displace the concept the question is about.
  const coreTokens = tokenizeText(
    `${queryText} ${String(englishQuery || '').split(/\s+/).slice(0, 12).join(' ')}`
  );
  const anchorTerms = coreTokens
    // Latin script only: an Arabic word is "rare" in an English guideline corpus simply because
    // the corpus is English, so it would anchor on the one Arabic document and nothing else.
    .filter((token) => token.length >= 4 && /^[a-z][a-z0-9-]*$/.test(token))
    .filter((token) => (documentFrequency.get(token) ?? 0) <= rareDocumentFrequency)
    .sort((a, b) => (idf.get(b) ?? unseenIdf) - (idf.get(a) ?? unseenIdf))
    .slice(0, 5);
  const distinctiveTerms = queryTokens
    .filter((token) => token.length >= 4 && !/^\d+$/.test(token))
    .map((token) => ({ token, weight: idf.get(token) ?? unseenIdf }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map((entry) => entry.token);

  const asksForDose = /(جرعه|جرعة|الجرعة|dose|dosing|dosage|how much|what dose)/i.test(queryLower);
  const DOSE_PATTERN = /\b\d+(?:\.\d+)?\s*(?:-|–|to)?\s*\d*(?:\.\d+)?\s*(?:mg|mcg|µg|units?)\b/i;

  const scored: ScoredChunk[] = activeChunks.map((chunk, i) => {
    const chunkText = chunk.text || '';
    const lexical = computeLexicalScore(queryTokens, chunkTokenSets[i], idf, unseenIdf);
    const semantic =
      queryEmbedding && Array.isArray(chunk.embedding) && chunk.embedding.length === queryEmbedding.length
        ? Math.max(0, cosineSimilarity(queryEmbedding, chunk.embedding))
        : null;
    const calibrated = calibrateScore(lexical, semantic);
    const qualityMultiplier = getChunkQualityMultiplier(chunkText);
    const chunkLower = chunkText.toLowerCase();
    const clinicalBoost = lexical > 0.05 ? getClinicalRecommendationBoost(queryLower, chunkLower) : 0;

    // Specificity: how much of the question's distinctive vocabulary this excerpt carries.
    let specificityHits = 0;
    for (const term of distinctiveTerms) {
      if (chunkTokenSets[i].has(term)) {
        specificityHits += 1;
        continue;
      }
      for (const candidate of chunkTokenSets[i]) {
        if (candidate.length >= 4 && (candidate.includes(term) || term.includes(candidate))) {
          specificityHits += 1;
          break;
        }
      }
    }
    let anchorHits = 0;
    for (const anchor of anchorTerms) {
      if (chunkTokenSets[i].has(anchor)) {
        anchorHits += 1;
        continue;
      }
      for (const candidate of chunkTokenSets[i]) {
        if (candidate.length >= 4 && (candidate.includes(anchor) || anchor.includes(candidate))) {
          anchorHits += 1;
          break;
        }
      }
    }
    const anchorBoost = anchorTerms.length ? 0.3 * (anchorHits / anchorTerms.length) : 0;
    const specificityBoost = distinctiveTerms.length ? 0.1 * (specificityHits / distinctiveTerms.length) : 0;
    // A question that asks for a dose should prefer the excerpt that carries a dose.
    const shapeBoost = asksForDose && DOSE_PATTERN.test(chunkText) ? (anchorHits > 0 ? 0.28 : 0.08) : 0;

    const score = Math.max(
      0,
      Math.min(1, (calibrated + clinicalBoost + anchorBoost + specificityBoost + shapeBoost) * qualityMultiplier)
    );
    return {
      id: chunk.id,
      sourceId: chunk.sourceId,
      sourceTitle: chunk.sourceTitle,
      pageNumber: chunk.pageNumber,
      text: chunk.text || '',
      score: Number(score.toFixed(4)),
      relevant: score >= MIN_CHUNK_RELEVANCE
    };
  });

  // Score each document as well as each excerpt, so one guideline cannot monopolise retrieval.
  interface DocBucket {
    sourceId: string;
    sourceTitle: string;
    best: ScoredChunk | null;
    tokens: Set<string>;
  }
  const buckets = new Map<string, DocBucket>();
  activeChunks.forEach((chunk, i) => {
    let bucket = buckets.get(chunk.sourceId);
    if (!bucket) {
      bucket = { sourceId: chunk.sourceId, sourceTitle: chunk.sourceTitle, best: null, tokens: new Set<string>() };
      buckets.set(chunk.sourceId, bucket);
    }
    for (const token of chunkTokenSets[i]) bucket.tokens.add(token);
    if (!bucket.best || scored[i].score > bucket.best.score) bucket.best = scored[i];
  });

  const documents = Array.from(buckets.values())
    .filter((bucket) => bucket.best && bucket.best.relevant)
    .map((bucket) => {
      const best = bucket.best as ScoredChunk;
      const titleTokens = new Set(tokenizeText(bucket.sourceTitle || ''));
      const titleHit = queryTokens.some((t) => t.length >= 4 && titleTokens.has(t)) ? 0.08 : 0;
      let matched = 0;
      let total = 0;
      for (const token of queryTokens) {
        const weight = idf.get(token) ?? unseenIdf;
        total += weight;
        if (bucket.tokens.has(token)) matched += weight;
      }
      // Query-term coverage is computed the same way for every guideline, embedded or not, so it
      // is what makes a document's own relevance comparable across the corpus.
      const coverage = total > 0 ? matched / total : 0;
      return { sourceId: bucket.sourceId, sourceTitle: bucket.sourceTitle, best, coverage, titleHit };
    })
    .map((doc) => ({
      ...doc,
      docScore: Number((doc.coverage * 0.65 + doc.best.score * 0.35 + doc.titleHit).toFixed(4))
    }))
    .sort((a, b) => b.docScore - a.docScore)
    .filter((doc, _index, all) => doc.docScore >= Math.max(MIN_DOCUMENT_SCORE, (all[0]?.docScore || 0) * 0.45));

  // Coverage pass: one excerpt from every relevant guideline (up to ~60% of the budget),
  // then a depth pass with the strongest remaining excerpts overall.
  const selected: ScoredChunk[] = [];
  const used = new Set<string>();
  const perDocument = new Map<string, number>();
  const perPage = new Map<string, number>();
  const pageKey = (chunk: ScoredChunk) => `${chunk.sourceId}#${chunk.pageNumber}`;
  const coverageSlots = Math.min(documents.length, Math.max(3, Math.ceil(topK * 0.6)));

  for (const doc of documents.slice(0, coverageSlots)) {
    if (used.has(doc.best.id)) continue;
    used.add(doc.best.id);
    perDocument.set(doc.sourceId, 1);
    perPage.set(pageKey(doc.best), 1);
    selected.push(doc.best);
  }

  // Anchor-page pass: the pages that actually discuss the question's rarest terms (the dosing
  // table, the orthostatic-measurement section) must be in context, however well the document's
  // front matter scores on generic wording. Pages are ranked by how densely they use those terms,
  // weighted by how rare each term is, so an obscure word cannot outrank the clinical term.
  {
    const pageScores = new Map<string, { weight: number; best: ScoredChunk }>();
    for (const anchor of anchorTerms) {
      const anchorWeight = idf.get(anchor) ?? unseenIdf;
      activeChunks.forEach((chunk, i) => {
        const text = (chunk.text || '').toLowerCase();
        let occurrences = 0;
        let from = text.indexOf(anchor);
        while (from !== -1 && occurrences < 20) {
          occurrences += 1;
          from = text.indexOf(anchor, from + anchor.length);
        }
        if (!occurrences) return;
        const key = `${chunk.sourceId}#${chunk.pageNumber}`;
        const entry = pageScores.get(key);
        if (!entry) {
          pageScores.set(key, { weight: occurrences * anchorWeight, best: scored[i] });
        } else {
          entry.weight += occurrences * anchorWeight;
          if (scored[i].score > entry.best.score) entry.best = scored[i];
        }
      });
    }
    const anchorPages = Array.from(pageScores.values())
      .filter((entry) => entry.best.relevant && entry.best.score >= MIN_CHUNK_RELEVANCE)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 3);
    for (const entry of anchorPages) {
      if (selected.length >= topK) break;
      if (used.has(entry.best.id)) continue;
      if ((perPage.get(pageKey(entry.best)) || 0) >= MAX_CHUNKS_PER_PAGE) continue;
      used.add(entry.best.id);
      perDocument.set(entry.best.sourceId, (perDocument.get(entry.best.sourceId) || 0) + 1);
      perPage.set(pageKey(entry.best), (perPage.get(pageKey(entry.best)) || 0) + 1);
      selected.push(entry.best);
    }
  }

  const includedDocuments = new Set(documents.map((doc) => doc.sourceId));
  const remaining = scored
    .filter((chunk) => chunk.relevant && includedDocuments.has(chunk.sourceId) && !used.has(chunk.id))
    .sort((a, b) => b.score - a.score);
  for (const chunk of remaining) {
    if (selected.length >= topK) break;
    if ((perDocument.get(chunk.sourceId) || 0) >= MAX_CHUNKS_PER_DOCUMENT) continue;
    // Two excerpts per page: enough to cover a table split across chunks, without letting one
    // dense page fill the whole context.
    if ((perPage.get(pageKey(chunk)) || 0) >= MAX_CHUNKS_PER_PAGE) continue;
    used.add(chunk.id);
    perDocument.set(chunk.sourceId, (perDocument.get(chunk.sourceId) || 0) + 1);
    perPage.set(pageKey(chunk), (perPage.get(pageKey(chunk)) || 0) + 1);
    selected.push(chunk);
  }

  selected.sort((a, b) => b.score - a.score);

  return {
    chunks: selected.map(({ relevant: _relevant, ...chunk }) => chunk),
    activeSourceCount: activeSources.length,
    totalChunkCount: activeChunks.length
  };
}
