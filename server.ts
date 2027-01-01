import express from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';
import { initializeApp, getApps, cert } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore } from 'firebase-admin/firestore';
import { getMessaging } from 'firebase-admin/messaging';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '5mb' }));

// ---------------------------------------------------------------------------
// Firebase Admin, request authentication and rate limiting
// ---------------------------------------------------------------------------
// The config file may not be bundled into a serverless function, so fall back to the project id.
let firebaseWebConfig: { projectId: string; firestoreDatabaseId?: string } = {
  projectId: process.env.FIREBASE_PROJECT_ID || 'gen-lang-client-0121287303',
  firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID || 'ai-studio-cardios-dbca3e2d-3c02-49eb-b99b-3544f5781a0c',
};
try {
  firebaseWebConfig = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, 'firebase-applet-config.json'), 'utf8')
  );
} catch {
  /* keep the fallback */
}

function getAdminApp() {
  if (getApps().length) return getApps()[0];
  const sa = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (sa) {
    return initializeApp({ credential: cert(JSON.parse(sa)), projectId: firebaseWebConfig.projectId });
  }
  // Without a service account only ID-token verification works (public keys).
  return initializeApp({ projectId: firebaseWebConfig.projectId });
}

/**
 * The app runs against a named Firestore database, so the admin SDK must be
 * pointed at it explicitly; the default database has none of the app's data.
 */
function getAdminDb() {
  const app = getAdminApp();
  const databaseId = (firebaseWebConfig as any).firestoreDatabaseId;
  return databaseId ? getAdminFirestore(app, databaseId) : getAdminFirestore(app);
}

function canUseAdminData(): boolean {
  return Boolean(process.env.FIREBASE_SERVICE_ACCOUNT || process.env.FIRESTORE_EMULATOR_HOST);
}

type Bucket = { count: number; resetAt: number };
const rateBuckets = new Map<string, Bucket>();

// Best-effort limiter (in memory, per server instance). On serverless hosts each
// instance has its own counters, so use it together with a quota in the database.
function rateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const b = rateBuckets.get(key);
  if (!b || b.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) if (v.resetAt <= now) rateBuckets.delete(k);
    }
    return false;
  }
  b.count += 1;
  return b.count > limit;
}

function deny(res: express.Response, status: number, message: string) {
  return res.status(status).json({ error: message, response: message, advice: message, citations: [], refused: true });
}

async function requireUser(req: express.Request, res: express.Response, next: express.NextFunction) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer (.+)$/);
  if (!match) {
    return deny(res, 401, 'تسجيل الدخول مطلوب لاستخدام هذه الخدمة.');
  }
  try {
    const decoded = await getAdminAuth(getAdminApp()).verifyIdToken(match[1]);
    // Patient-portal sessions must not use the clinician AI services.
    if ((decoded as any).role === 'patient') {
      return deny(res, 403, 'هذه الخدمة غير متاحة لحساب المريض.');
    }
    (req as any).uid = decoded.uid;
    // One question costs three authenticated calls (query expansion, embedding, answer), so the
    // old 20-per-minute ceiling throttled a doctor asking only about six questions a minute.
    if (rateLimited(`ai:${decoded.uid}`, 40, 60_000)) {
      return deny(res, 429, 'تم تجاوز حد الاستخدام. حاول بعد دقيقة.');
    }
    return next();
  } catch {
    return deny(res, 401, 'جلسة الدخول غير صالحة. سجّل الدخول مرة أخرى.');
  }
}

/**
 * Server-side AI quota. The browser used to count questions after the fact, so a
 * client could simply skip that step. Every AI request now reserves a question
 * from the clinic's monthly allowance inside a Firestore transaction, and is
 * refused once the allowance (or an admin block) is reached.
 */
async function reserveAiQuestion(uid: string): Promise<{ allowed: boolean; used: number; limit: number; reason?: string }> {
  if (!canUseAdminData()) {
    // Without a service account the server cannot read the clinic record; the
    // in-memory rate limiter in requireUser still applies.
    return { allowed: true, used: 0, limit: -1 };
  }
  const firestore = getAdminDb();
  const doctorRef = firestore.collection('doctors').doc(uid);
  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(doctorRef);
    if (!snap.exists) return { allowed: true, used: 0, limit: -1 };
    const data = snap.data() as any;
    const now = new Date();
    const limit = typeof data.aiQuotaLimit === 'number' ? data.aiQuotaLimit : 200;
    let used = typeof data.aiQueriesUsed === 'number' ? data.aiQueriesUsed : 0;

    if (data.isAiBlocked === true) {
      return { allowed: false, used, limit, reason: 'blocked' };
    }
    if (limit === -1) {
      tx.update(doctorRef, { aiQueriesUsed: used + 1, updatedAt: now.toISOString() });
      return { allowed: true, used: used + 1, limit };
    }

    const resetAtRaw = typeof data.aiQuotaResetAt === 'string' ? data.aiQuotaResetAt : '';
    const resetAt = resetAtRaw ? new Date(resetAtRaw) : null;
    const sameMonth = Boolean(
      resetAt && !Number.isNaN(resetAt.getTime())
        && resetAt.getUTCFullYear() === now.getUTCFullYear()
        && resetAt.getUTCMonth() === now.getUTCMonth()
    );
    if (!sameMonth) {
      // New month: start the allowance over.
      used = 0;
    }
    if (used >= limit) {
      return { allowed: false, used, limit, reason: 'quota' };
    }
    tx.update(doctorRef, {
      aiQueriesUsed: used + 1,
      aiQuotaResetAt: sameMonth ? resetAtRaw : now.toISOString(),
      updatedAt: now.toISOString()
    });
    return { allowed: true, used: used + 1, limit };
  });
}

const AI_QUOTA_MESSAGE =
  'تم استهلاك حصة الذكاء الاصطناعي المتاحة لهذا الحساب. لم يتم إنشاء أي تحليل. ' +
  'تواصل مع إدارة المنصة لزيادة الحصة الشهرية أو انتظر بداية الشهر القادم.';

const AI_BLOCKED_MESSAGE =
  'استخدام الذكاء الاصطناعي موقوف لهذا الحساب من إدارة المنصة. لم يتم إنشاء أي تحليل.';

/** Middleware: refuse the request when the clinic has no AI allowance left. */
async function requireAiQuota(req: express.Request, res: express.Response, next: express.NextFunction) {
  try {
    const usage = await reserveAiQuestion(String((req as any).uid || ''));
    if (!usage.allowed) {
      const message = usage.reason === 'blocked' ? AI_BLOCKED_MESSAGE : AI_QUOTA_MESSAGE;
      return res.status(429).json({
        error: message,
        response: message,
        advice: message,
        citations: [],
        refused: true,
        quotaExceeded: true,
        aiQueriesUsed: usage.used,
        aiQuotaLimit: usage.limit
      });
    }
    (req as any).aiUsage = usage;
    return next();
  } catch (err) {
    // Never fail closed on a quota bookkeeping error: the AI itself still works.
    console.warn('AI quota check failed:', err);
    return next();
  }
}

/** Shown when every model attempt fails: plain words, never machine text or a PDF dump. */
const AI_ANSWER_UNAVAILABLE_MESSAGE =
  '⚠️ الإجابة غير متاحة الآن: لم يستجب محرك الذكاء الاصطناعي بعد عدة محاولات، ولم يتم إنشاء أي تحليل أو توصية. ' +
  'أعد إرسال السؤال بعد لحظات، أو راجع المرجع الطبي المرفوع مباشرة.';

const AI_UNAVAILABLE_MESSAGE =
  '⚠️ خدمة الذكاء الاصطناعي غير متاحة حالياً. لم يتم إنشاء أي تحليل أو توصية. ' +
  'راجع بيانات المريض والمراجع الطبية مباشرة، وأعد المحاولة لاحقاً.';

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
}


function getApiKey(): string | undefined {
  return process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
}

let cachedAiClient: GoogleGenAI | null = null;
let cachedKey: string | undefined;

function getAiClient(): GoogleGenAI {
  const key = getApiKey();
  if (!cachedAiClient || cachedKey !== key) {
    cachedKey = key;
    cachedAiClient = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAiClient;
}


/**
 * Patient QR login: checks the card token on the server and returns a Firebase
 * custom token that only carries this patient's id. Firestore rules then limit
 * that session to the patient's own records.
 */
app.post('/api/patient-login', async (req, res) => {
  const patientId = String(req.body?.patientId || '').trim();
  const token = String(req.body?.token || '').trim();
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(patientId) || token.length < 20 || token.length > 128) {
    return res.status(400).json({ error: 'invalid_credentials' });
  }
  if (rateLimited(`pl-ip:${ip}`, 20, 10 * 60_000) || rateLimited(`pl-id:${patientId}`, 8, 10 * 60_000)) {
    return deny(res, 429, 'too_many_attempts');
  }
  if (!canUseAdminData()) {
    return res.status(503).json({ error: 'patient_login_not_configured' });
  }
  try {
    const app = getAdminApp();
    const dbId = firebaseWebConfig.firestoreDatabaseId;
    const db = dbId ? getAdminFirestore(app, dbId) : getAdminFirestore(app);
    const snap = await db.collection('patients').doc(patientId).get();
    const data = snap.exists ? (snap.data() as any) : null;
    const stored = [data?.accessToken, data?.securityToken].filter(
      (t) => typeof t === 'string' && t.length >= 20
    ) as string[];
    const ok = stored.some((t) => safeEqual(t.toLowerCase(), token.toLowerCase()));
    if (!ok) {
      return deny(res, 401, 'invalid_credentials');
    }
    const customToken = await getAdminAuth(app).createCustomToken(`patient_${patientId}`, {
      patientId,
      role: 'patient',
    });
    return res.json({ customToken, patientName: data?.name || '' });
  } catch (e: any) {
    console.warn('patient-login error:', e?.message || e);
    return res.status(500).json({ error: 'login_failed' });
  }
});

/**
 * Public clinic booking. The booking page used to write the appointment straight
 * from the browser, so a script could fill a clinic's day. Capacity is now checked
 * here against the clinic's own schedule, inside a transaction, and the
 * appointment is written with the server's own credentials.
 */
app.post('/api/public-booking', async (req, res) => {
  const doctorId = String(req.body?.doctorId || '').trim();
  const date = String(req.body?.date || '').trim();
  const time = String(req.body?.time || '').trim();
  const patientName = String(req.body?.patientName || '').trim();
  const patientPhone = String(req.body?.patientPhone || '').trim();
  const patientAge = String(req.body?.patientAge || '').trim();
  const visitType = String(req.body?.visitType || '').trim() || 'كشف جديد';
  const clinicCode = String(req.body?.clinicCode || '').trim();
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(doctorId)) return res.status(400).json({ error: 'invalid_doctor' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'invalid_date' });
  if (!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ error: 'invalid_time' });
  if (patientName.length < 2 || patientName.length > 120) return res.status(400).json({ error: 'invalid_name' });
  if (!/^[0-9+\-\s]{6,20}$/.test(patientPhone)) return res.status(400).json({ error: 'invalid_phone' });
  if (patientAge.length > 3) return res.status(400).json({ error: 'invalid_age' });
  if (rateLimited(`bk-ip:${ip}`, 8, 10 * 60_000) || rateLimited(`bk-phone:${patientPhone}`, 3, 60 * 60_000)) {
    return deny(res, 429, 'too_many_attempts');
  }
  if (!canUseAdminData()) {
    return res.status(503).json({ error: 'booking_not_configured' });
  }

  try {
    const adminApp = getAdminApp();
    const dbId = firebaseWebConfig.firestoreDatabaseId;
    const db = dbId ? getAdminFirestore(adminApp, dbId) : getAdminFirestore(adminApp);

    const scheduleSnap = await db.collection('doctor_schedules').doc(doctorId).get();
    const schedule = scheduleSnap.exists ? (scheduleSnap.data() as any) : null;
    if (!schedule || (schedule.status && schedule.status !== 'active')) {
      return res.status(404).json({ error: 'clinic_not_found' });
    }

    // The day has to be one of the clinic's own working days, with its own capacity.
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    const dayRule = Array.isArray(schedule.workingDays)
      ? schedule.workingDays.find((d: any) => Number(d?.dayOfWeek) === weekday)
      : null;
    if (!dayRule || dayRule.enabled !== true) {
      return res.status(409).json({ error: 'clinic_closed' });
    }
    const capacity = Math.min(Math.max(Number(dayRule.maxCapacity) || 10, 1), 100);

    const outcome = await db.runTransaction(async (tx) => {
      // One filter only (no composite index needed); the day is matched here.
      const doctorAppointments = await tx.get(
        db.collection('appointments').where('doctorId', '==', doctorId)
      );
      const booked = doctorAppointments.docs.filter((d) => {
        const data = d.data() as any;
        if (data?.date !== date) return false;
        return data?.status !== 'Cancelled' && data?.status !== 'No-Show';
      }).length;
      if (booked >= capacity) {
        return { full: true, queueNumber: 0, appointmentId: '' };
      }
      const queueNumber = booked + 1;
      const appointmentRef = db.collection('appointments').doc();
      tx.set(appointmentRef, {
        doctorId,
        clinicCode,
        staffUids: Array.isArray(schedule.staffUids) ? schedule.staffUids.slice(0, 10) : [],
        patientName,
        patientPhone,
        patientAge,
        date,
        startTime: `${date}T${time}`,
        queueNumber,
        type: visitType,
        status: 'Scheduled',
        createdAt: new Date().toISOString()
      });
      const slotRef = db.collection('doctor_schedules').doc(doctorId).collection('slot_counts').doc(date);
      tx.set(
        slotRef,
        { doctorId, date, count: queueNumber, capacity, updatedAt: new Date().toISOString() },
        { merge: true }
      );
      return { full: false, queueNumber, appointmentId: appointmentRef.id };
    });

    if (outcome.full) {
      return res.status(409).json({ error: 'day_full' });
    }
    return res.json({ ok: true, appointmentId: outcome.appointmentId, queueNumber: outcome.queueNumber });
  } catch (e: any) {
    console.warn('public-booking error:', e?.message || e);
    return res.status(500).json({ error: 'booking_failed' });
  }
});

/**
 * Public waitlist join. Like booking, the standby request used to be written
 * straight from the browser, so a script could create unlimited entries for a
 * clinic's day. It now goes through the same per-IP and per-phone limiter, with
 * a per-day ceiling on a clinic's open standby list, and the document is
 * written with the server's own credentials.
 */
app.post('/api/public-waitlist', async (req, res) => {
  const doctorId = String(req.body?.doctorId || '').trim();
  const requestedDate = String(req.body?.requestedDate || '').trim();
  const suggestedDate = String(req.body?.suggestedDate || '').trim() || requestedDate;
  const patientName = String(req.body?.patientName || '').trim();
  const patientPhone = String(req.body?.patientPhone || '').trim();
  const patientAge = String(req.body?.patientAge || '').trim();
  const clinicCode = String(req.body?.clinicCode || '').trim();
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();

  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(doctorId)) return res.status(400).json({ error: 'invalid_doctor' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(requestedDate)) return res.status(400).json({ error: 'invalid_date' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(suggestedDate)) return res.status(400).json({ error: 'invalid_date' });
  if (patientName.length < 2 || patientName.length > 120) return res.status(400).json({ error: 'invalid_name' });
  if (!/^[0-9+\-\s]{6,20}$/.test(patientPhone)) return res.status(400).json({ error: 'invalid_phone' });
  if (patientAge.length > 3) return res.status(400).json({ error: 'invalid_age' });
  if (rateLimited(`wl-ip:${ip}`, 4, 10 * 60_000) || rateLimited(`wl-phone:${patientPhone}`, 2, 60 * 60_000)) {
    return deny(res, 429, 'too_many_attempts');
  }
  if (!canUseAdminData()) {
    return res.status(503).json({ error: 'waitlist_not_configured' });
  }

  // How many open standby requests one clinic's day may hold.
  const WAITLIST_DAY_CAP = 25;

  try {
    const adminApp = getAdminApp();
    const dbId = firebaseWebConfig.firestoreDatabaseId;
    const db = dbId ? getAdminFirestore(adminApp, dbId) : getAdminFirestore(adminApp);

    const scheduleSnap = await db.collection('doctor_schedules').doc(doctorId).get();
    const schedule = scheduleSnap.exists ? (scheduleSnap.data() as any) : null;
    if (!schedule || (schedule.status && schedule.status !== 'active')) {
      return res.status(404).json({ error: 'clinic_not_found' });
    }

    const outcome = await db.runTransaction(async (tx) => {
      // One filter only (no composite index needed); the day is matched here.
      const openEntries = await tx.get(db.collection('waitlists').where('doctorId', '==', doctorId));
      const pending = openEntries.docs.filter((d) => {
        const data = d.data() as any;
        return data?.requestedDate === requestedDate && data?.status === 'Pending';
      }).length;
      if (pending >= WAITLIST_DAY_CAP) {
        return { full: true, waitlistId: '' };
      }
      const waitlistRef = db.collection('waitlists').doc();
      tx.set(waitlistRef, {
        doctorId,
        clinicCode,
        patientName,
        patientPhone,
        patientAge,
        requestedDate,
        suggestedDate,
        status: 'Pending',
        createdAt: new Date().toISOString()
      });
      return { full: false, waitlistId: waitlistRef.id };
    });

    if (outcome.full) {
      return res.status(409).json({ error: 'waitlist_full' });
    }
    return res.json({ ok: true, waitlistId: outcome.waitlistId });
  } catch (e: any) {
    console.warn('public-waitlist error:', e?.message || e);
    return res.status(500).json({ error: 'waitlist_failed' });
  }
});

/**
 * Real system status for the admin panel: every row is an actual check made
 * right now, not a static label.
 */
app.get('/api/health', requireUser, async (req, res) => {
  type Check = { id: string; label: string; ok: boolean; detail: string; latencyMs?: number };
  const checks: Check[] = [];
  const serviceAccount = canUseAdminData();

  // 1) Firestore read
  const firestoreStart = Date.now();
  let firestoreOk = false;
  let firestoreDetail = '';
  try {
    if (!serviceAccount) {
      firestoreDetail = 'لا يوجد حساب خدمة على الخادم للتحقق';
    } else {
      const firestore = getAdminDb();
      const snapshot = await Promise.race([
        firestore.collection('doctors').limit(1).get(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('انتهت مهلة القراءة')), 4000))
      ]);
      firestoreOk = true;
      firestoreDetail = `قراءة ناجحة (${snapshot.size} سجل)`;
    }
  } catch (err) {
    firestoreDetail = err instanceof Error ? err.message : 'فشل الاتصال';
  }
  checks.push({ id: 'firestore', label: 'Firestore Database', ok: firestoreOk, detail: firestoreDetail, latencyMs: Date.now() - firestoreStart });

  // 2) AI provider key
  const hasKey = Boolean(getApiKey());
  checks.push({ id: 'ai', label: 'Gemini API', ok: hasKey, detail: hasKey ? 'مفتاح API مضبوط على الخادم' : 'لا يوجد مفتاح API' });

  // 3) Firebase Auth — reaching this handler already proves the caller's ID token
  //    was verified against Firebase Auth's public keys.
  const caller = (req as any).uid ? String((req as any).uid) : '';
  checks.push({
    id: 'auth',
    label: 'Firebase Auth',
    ok: Boolean(caller),
    detail: caller ? `تم التحقق من جلسة المشرف (${caller.slice(0, 8)}…)` : 'لا توجد جلسة صالحة'
  });

  // 4) Service account for privileged reads
  checks.push({
    id: 'serviceAccount',
    label: 'حساب الخدمة (قراءة الإدارة)',
    ok: serviceAccount,
    detail: serviceAccount ? 'مضبوط' : 'غير مضبوط'
  });

  res.json({
    ok: checks.every((check) => check.ok),
    checks,
    serverTime: new Date().toISOString(),
    version: String(process.env.VERCEL_GIT_COMMIT_SHA || '').slice(0, 7) || 'local',
    uptimeSeconds: Math.round(process.uptime())
  });
});

app.post('/api/consult-ai', requireUser, requireAiQuota, async (req, res) => {
  const { vitals, patientName } = req.body;
  const prompt = `Patient: ${patientName}. Vitals: ${JSON.stringify(vitals)}. Provide cardiology clinical advice regarding hypertension management based on these vitals.`;

  try {
    if (!getApiKey()) {
      throw new Error('No API key provided');
    }
    const response = (await Promise.race([
      getAiClient().models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'You are an expert Cardiology Clinical Assistant. Provide concise, actionable hypertension management guidance.',
        },
      }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Timeout')), 18000)),
    ])) as any;
    res.json({ advice: response.text });
  } catch (e) {
    console.warn('Consult AI fallback:', e);
    res.status(503).json({ advice: AI_UNAVAILABLE_MESSAGE, unavailable: true });
  }
});

/**
 * Generate dense vector embeddings for Knowledge Base ingestion & query retrieval
 */
app.post('/api/ai/embed', requireUser, async (req, res) => {
  const { texts } = req.body as { texts?: string[] };

  if (!Array.isArray(texts) || texts.length === 0) {
    return res.status(400).json({ error: 'texts array is required' });
  }

  if (!getApiKey()) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on server' });
  }

  try {
    const cleanTexts = texts.slice(0, 32).map((t) => String(t || '').slice(0, 6000));
    const responses = await Promise.all(
      cleanTexts.map((text) =>
        getAiClient().models.embedContent({
          model: 'gemini-embedding-2',
          contents: text,
          config: {
            outputDimensionality: 512,
          },
        })
      )
    );

    const embeddings = responses.map((r) => r.embeddings?.[0]?.values || []);
    res.json({ embeddings });
  } catch (err: any) {
    console.error('Embedding error:', err?.message || err);
    res.status(500).json({ error: 'Failed to generate embeddings', details: err?.message });
  }
});

/**
 * Translate/expand a (usually Arabic) clinical question into English medical keywords
 * so keyword retrieval can match English guideline text. Never answers the question.
 */
app.post('/api/ai/expand-query', requireUser, async (req, res) => {
  const text = String((req.body as any)?.text || '').slice(0, 600);
  if (!text.trim()) return res.status(400).json({ error: 'text is required' });
  if (!getApiKey()) return res.status(503).json({ error: 'GEMINI_API_KEY is not configured on server' });
  const prompt =
    'Translate this clinical question to English and add 10 to 15 related English cardiology guideline keywords ' +
    '(synonyms, standard terms, thresholds, drug classes). Output ONE line of plain text only: the English translation ' +
    'followed by the keywords separated by spaces. Do not answer the question.\n\nQuestion: ' + text;

  // This call is what makes an Arabic question findable in English guideline text, so it must
  // not depend on a single model: when the primary model was unavailable every Arabic question
  // retrieved nothing and the assistant refused questions the guideline answers.
  const attempts: { model: string; thinkingLevel: any; timeoutMs: number }[] = [
    { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 9000 },
    { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 8000 },
  ];

  for (const attempt of attempts) {
    try {
      const response = (await Promise.race([
        getAiClient().models.generateContent({
          model: attempt.model,
          contents: prompt,
          config: { thinkingConfig: { thinkingLevel: attempt.thinkingLevel } },
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error(`${attempt.model} timeout`)), attempt.timeoutMs)
        ),
      ])) as any;
      const english = String(response.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
      if (english) {
        return res.json({ english, model: attempt.model });
      }
    } catch (err: any) {
      console.warn('expand-query attempt failed:', attempt.model, err?.message || err);
    }
  }
  res.status(503).json({ error: 'expand failed' });
});

/**
 * Grounded Cardiology RAG Chat Endpoint
 * Enforces:
 * 1. Cardiology-only domain guardrails
 * 2. Uploaded Admin Knowledge Base grounding (when strictKnowledgeOnly is active)
 * 3. Mandatory Page Number + Evidence citations
 */
// --- Emergency red-flag guardrail (fixed safety line; approved by platform owner) ---
const EMERGENCY_SAFETY_LINE = `🚨 **تنبيه طارئ — احتمال حالة قلبية مهددة للحياة:**
هذا العرض السريري قد يمثل حالة قلبية طارئة. تصرف فوراً وفق بروتوكول الطوارئ المعتمد ولا تعتمد على إجابة المساعد:
• فعّل نظام الطوارئ الطبية (EMS) أو انقل المريض فوراً لأقرب قسم طوارئ مجهز بوحدة قسطرة.
• أجرِ رسم قلب (ECG) خلال 10 دقائق، مع مراقبة العلامات الحيوية وسحب إنزيمات القلب (Troponin).
• اتبع بروتوكول متلازمة الشريان التاجي الحادة (ACS) ومسار القسطرة العلاجية وفق إرشادات ESC/AHA.
هذا تنبيه ثابت لأغراض السلامة ولا يغني عن الحكم الإكلينيكي للطبيب المعالج.`;

const EMERGENCY_PATTERNS: RegExp[] = [
  /(?:ألم|الم|وجع|أوجاع)[^\n]{0,20}(?:ال)?صدر/,
  /وجع\s+(في\s+)?(ال)?صدر/,
  /ضغط\s+على\s+الصدر/,
  /جلطة/,
  /احتشاء/,
  /نوبة\s+قلبية/,
  /سكتة\s+قلبية/,
  /أزمة\s+قلبية/,
  /توقف\s+(ال)?قلب/,
  /ارتفاع\s+(مقطع\s+)?(st|اس\s+تي)/i,
  /st[- ]?elevation/i,
  /\bstemi\b/i,
  /\bnstemi\b/i,
  /chest\s+pain/i,
  /heart\s+attack/i,
  /cardiac\s+arrest/i,
  /myocardial\s+infarction/i,
  /acute\s+coronary/i,
  /صدمة\s+قلبية/,
  /cardiogenic\s+shock/i,
];

/**
 * Words that place the emergency in the present: a patient describing symptoms now.
 */
const ACUTE_NOW_PATTERNS: RegExp[] = [
  /(الآن|الان|حاليا|حالياً|منذ\s+\d+|يشكو|تشكو|بيشكو|بتشكو|أعاني|اعاني|عندي|عندنا|وصل|حضر|presenting|presents|presented|arrived|sudden|مفاجئ|فجأة|اشتباه|يشتبه|suspected|acute\s+onset)/i,
];

/**
 * Words that make the question about something other than an emergency in progress: a past
 * event, a protocol, a dose, a rehabilitation plan or a follow-up.
 */
const NON_ACUTE_CONTEXT_PATTERNS: RegExp[] = [
  /(بعد|ما\s+بعد|post[- ]|history|تاريخ|سابق|سابقة|previous|prior|الجرعة|جرعة|dose|dosing|بروتوكول|protocol|إعادة\s+التأهيل|اعادة\s+التاهيل|rehabilitation|تأهيل|وقاية|prevention|متابعة|follow[- ]?up|أسباب|اسباب|causes|etiology|aetiology|differential)/i,
];

/**
 * The fixed safety line belongs on a question that describes an emergency now, not on any
 * question that happens to contain the word "infarction": it used to fire on "when can rehab
 * start after a heart attack", on an aspirin loading dose and on post-arrest care.
 */
function isEmergencyPresentation(text: string): boolean {
  const t = String(text || '');
  if (!EMERGENCY_PATTERNS.some((re) => re.test(t))) return false;
  const acuteNow = ACUTE_NOW_PATTERNS.some((re) => re.test(t));
  const nonAcute = NON_ACUTE_CONTEXT_PATTERNS.some((re) => re.test(t));
  if (nonAcute && !acuteNow) return false;
  return true;
}

app.post('/api/chat', requireUser, requireAiQuota, async (req, res) => {
  const {
    history,
    message,
    patientContext,
    retrievedChunks = [],
    knowledgeSettings = {
      strictCardiologyOnly: true,
      strictKnowledgeOnly: true,
      requirePageCitation: true,
      minRelevanceScore: 0.25,
    },
    activeSourceCount = 0,
  } = req.body;

  const strictCardiology = knowledgeSettings?.strictCardiologyOnly !== false;
  const strictKnowledge = knowledgeSettings?.strictKnowledgeOnly !== false;
  const requireCitation = knowledgeSettings?.requirePageCitation !== false;

  const emergencyFlag = isEmergencyPresentation(String(message || ''));
  const withSafety = (text: string): string =>
    emergencyFlag ? `${EMERGENCY_SAFETY_LINE}\n\n---\n\n${text}` : text;

  // Guardrail 1: If Strict Knowledge Mode is enabled and NO files are uploaded/active
  if (strictKnowledge && activeSourceCount === 0) {
    return res.json({
      response: withSafety(
        '⛔ **وضع المصادر المعتمدة الحصري مفعّل، ولا توجد مراجع طبية مرفوعة حالياً.**\n\nيرجى من المشرف العام (Admin) التوجه إلى **لوحة الإدارة ← حوكمة الذكاء الاصطناعي ← مصادر المعرفة (Knowledge Base)** ورفع ملفات الـ PDF/المراجع القلبية المعتمدة أولاً ليتمكن المساعد من الإجابة بالدليل ورقم الصفحة.'
      ),
      citations: [],
      refused: true,
    });
  }

  // Guardrail 2: If Strict Knowledge Mode is enabled and NO chunks passed even minimal relevance
  const validChunks = Array.isArray(retrievedChunks) ? retrievedChunks : [];
  if (strictKnowledge && validChunks.length === 0) {
    return res.json({
      response: withSafety(
        '⛔ **عذراً، لم أجد دليلاً في المصادر الطبية المرفوعة يجيب على هذا السؤال.**\n\nأنا مقيد حالياً بالإجابة فقط عن **أمراض القلب** ومن **المصادر المعتمدة المرفوعة في لوحة الأدمن** بالدليل ورقم الصفحة.'
      ),
      citations: [],
      refused: true,
    });
  }

  try {
    const cleanHistory = Array.isArray(history)
      ? history.slice(-6).map((h: any) => ({
          role: h.role === 'model' ? 'model' : 'user',
          parts: [{ text: String(h?.parts?.[0]?.text || h?.text || '') }],
        }))
      : [];

    const hasUserAtEnd =
      cleanHistory.length > 0 && cleanHistory[cleanHistory.length - 1].role === 'user';
    const contents = hasUserAtEnd
      ? cleanHistory
      : [...cleanHistory, { role: 'user', parts: [{ text: String(message || '') }] }];

    const sourcesContextBlock =
      validChunks.length > 0
        ? validChunks
            .map(
              (c: any, idx: number) =>
                `[REFERENCE #${idx + 1}]\n- File Name: "${c.sourceTitle}"\n- Page Number: ${c.pageNumber}\n- Excerpt Text:\n"""\n${c.text}\n"""`
            )
            .join('\n\n')
        : 'NO UPLOADED SOURCES PROVIDED.';

    let systemInstruction = `You are "Cardios AI Clinical Assistant", a strictly scoped Cardiology Evidence Assistant embedded in the Cardios EHR platform.

================== STRICT OPERATIONAL RULES ==================
1. DOMAIN RESTRICTION (CARDIOLOGY & SOURCES ONLY):
${
  strictCardiology
    ? `- You ONLY answer questions directly related to **Cardiology (أمراض القلب والأوعية الدموية)**, cardiovascular medications/interactions, ECG/Echocardiography, cardiovascular labs, or the specific medical contents of the uploaded Reference Excerpts below.
- If the user asks about ANY topic outside Cardiology and outside the uploaded Reference Excerpts (e.g., cooking, coding, general trivia, sports, politics, weather, dermatology, orthopedics, casual conversation not about cardiology), you MUST REFUSE immediately by setting \`isOutOfScopeOrUnsupported: true\` and explaining politely in Arabic (or the user's language) that you only answer cardiology questions grounded in the approved medical references.`
    : `- Focus primarily on Cardiology and the uploaded medical references.`
}

2. SOURCE GROUNDING (NO OUTSIDE HALLUCINATION):
${
  strictKnowledge
    ? `- You MUST base your clinical/factual answer **STRICTLY and EXCLUSIVELY** on the [RETRIEVED REFERENCE EXCERPTS] provided below (plus the active patient's recorded numbers below ONLY when referencing that patient's own vitals/meds).
- Do NOT use general pre-trained medical knowledge if the fact is NOT supported by the retrieved reference excerpts below.
- If the [RETRIEVED REFERENCE EXCERPTS] do NOT contain enough evidence to answer the user's question, set \`isOutOfScopeOrUnsupported: true\`, leave \`citations\` empty, and reply clearly in Arabic: "عذراً، لم أجد دليلاً موثقاً في الصفحات المرفوعة من المصادر الطبية المعتمدة للإجابة على هذا السؤال."`
    : `- Prioritize the [RETRIEVED REFERENCE EXCERPTS] when answering.`
}

3. MANDATORY PAGE CITATIONS & EVIDENCE:
${
  requireCitation
    ? `- Every claim drawn from a reference MUST cite the exact **File Name** and exact **Page Number** as provided in the excerpt metadata (never invent or guess a page number!).
- In your \`answer\` text, explicitly mention the source and page number (e.g., \`(المصدر: اسم الملف — صفحة رقم X)\`) and quote/summarize the supporting evidence ("الدليل من المرجع: ...").
- Populate the \`citations\` JSON array with every reference excerpt you actually relied on, preserving the exact \`sourceTitle\` and integer \`pageNumber\` from the metadata.`
    : `- Cite sources when available.`
}

4. RESPONSE LANGUAGE & FORMAT:
- Respond in the same language as the user's question (Arabic or English).
- Be concise, accurate, and organized cleanly for physicians at the point of care.
==============================================================

================== [RETRIEVED REFERENCE EXCERPTS] ==================
${sourcesContextBlock}
==================================================================`;

    if (patientContext && patientContext.name) {
      systemInstruction += `\n\n================== ACTIVE PATIENT CLINICAL DOSSIER ==================
- Patient Name: ${patientContext.name}
- Patient ID: ${patientContext.id || 'N/A'}
- Age / DOB: ${patientContext.dob || 'Adult'}
- Primary Cardiovascular Diagnosis: ${patientContext.diagnosis || 'Cardiology evaluation'}
- Clinical Risk Tier: ${patientContext.riskTier || 'High Cardiovascular Risk'}
- Recent Blood Pressure & Heart Rate Log: ${JSON.stringify(patientContext.vitals || [])}
- Active Prescriptions & Medications: ${JSON.stringify(patientContext.medications || [])}
- Recent Laboratory Biomarkers: ${JSON.stringify(patientContext.labs || 'N/A')}
- Echocardiography Summary: ${JSON.stringify(patientContext.echo || 'N/A')}
======================================================================`;
    }

    if (!getApiKey()) {
      if (strictKnowledge) {
        return res.status(503).json({
          response:
            '⚠️ تعذر تشغيل محرك الذكاء الاصطناعي المعتمد على المصادر لعدم ضبط مفتاح `GEMINI_API_KEY` على الخادم.',
          citations: [],
          refused: true,
        });
      }
      return res.status(503).json({
        response: AI_UNAVAILABLE_MESSAGE,
        citations: [],
        refused: true,
      });
    }

    const responseSchemaConfig = {
      systemInstruction,
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          isOutOfScopeOrUnsupported: {
            type: Type.BOOLEAN,
            description:
              'True if the user question is outside cardiology OR cannot be answered strictly from the provided reference excerpts.',
          },
          answer: {
            type: Type.STRING,
            description:
              'The formatted clinical response in the user language including inline evidence quotes and page citations, OR the polite refusal message if out of scope/unsupported.',
          },
          citations: {
            type: Type.ARRAY,
            description: 'List of exact source excerpts and page numbers used to construct the answer.',
            items: {
              type: Type.OBJECT,
              properties: {
                sourceTitle: {
                  type: Type.STRING,
                  description: 'Exact File Name from the reference metadata.',
                },
                pageNumber: {
                  type: Type.INTEGER,
                  description: 'Exact integer Page Number from the reference metadata.',
                },
                quote: {
                  type: Type.STRING,
                  description: 'Short exact evidence sentence or phrase from that page.',
                },
              },
              required: ['sourceTitle', 'pageNumber', 'quote'],
            },
          },
        },
        required: ['isOutOfScopeOrUnsupported', 'answer', 'citations'],
      },
    };

    // Two attempts per model. A single transient failure used to drop the request into an
    // extractive fallback that printed raw PDF text at the doctor; now it retries, and if
    // everything fails the caller gets a plain "answer unavailable" message instead.
    const attempts: { model: string; thinkingLevel: any; timeoutMs: number }[] = [
      { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 12000 },
      { model: 'gemini-4-hydrogen', thinkingLevel: ThinkingLevel.LOW, timeoutMs: 10000 },
      { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 12000 },
      { model: 'gemini-3.1-flash-lite', thinkingLevel: ThinkingLevel.MINIMAL, timeoutMs: 10000 },
    ];

    let response: any = null;
    let lastModelError: any = null;
    for (const attempt of attempts) {
      try {
        response = await Promise.race([
          getAiClient().models.generateContent({
            model: attempt.model,
            contents: contents,
            config: {
              thinkingConfig: { thinkingLevel: attempt.thinkingLevel },
              ...responseSchemaConfig,
            },
          }),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error(`${attempt.model} timeout`)), attempt.timeoutMs)
          ),
        ]);
        if (response && String(response.text || '').trim()) break;
      } catch (modelErr: any) {
        lastModelError = modelErr;
        console.warn('AI attempt failed:', attempt.model, modelErr?.message || modelErr);
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }

    if (!response || !String(response.text || '').trim()) {
      console.warn('All AI attempts failed:', lastModelError?.message || lastModelError);
      return res.status(503).json({
        response: withSafety(AI_ANSWER_UNAVAILABLE_MESSAGE),
        citations: [],
        refused: true,
        unavailable: true,
      });
    }

    const rawText = (response.text || '').trim();
    let parsed: {
      isOutOfScopeOrUnsupported?: boolean;
      answer?: string;
      citations?: { sourceTitle: string; pageNumber: number; quote: string }[];
    } = {};

    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = {
        isOutOfScopeOrUnsupported: false,
        answer: rawText,
        citations: [],
      };
    }

    const refused = Boolean(parsed.isOutOfScopeOrUnsupported);
    const citations = refused ? [] : Array.isArray(parsed.citations) ? parsed.citations : [];

    return res.json({
      response: withSafety(
        parsed.answer || 'عذراً، لم أتمكن من استخراج إجابة موثقة من المصادر المرفوعة.'
      ),
      citations,
      refused,
    });
  } catch (e: any) {
    console.warn('Chat error:', e?.message || e);
    // Never dump raw excerpt text or a bare "service busy" line: say plainly that the
    // answer is unavailable, and let the doctor retry.
    return res.status(503).json({
      response: withSafety(AI_ANSWER_UNAVAILABLE_MESSAGE),
      citations: [],
      refused: true,
      unavailable: true,
    });
  }
});

// ---------------------------------------------------------------------------
// Web push notifications (FCM HTTP v1)
// ---------------------------------------------------------------------------
// Cloud Functions are not used. The request that saves an out-of-range reading or
// a lab result asks this server to notify, and the server sends the push itself
// through the FCM HTTP v1 API with the service account it already has.
//
// Device tokens live in the server-only `pushDevices` collection. The server writes
// them with admin credentials, so storing a token needs no change to the published
// Firestore rules, and the browser never reads another account's tokens.

const PUSH_APP_URL = (process.env.APP_URL || 'https://cardiosv4.vercel.app').replace(/\/+$/, '');

type Session = { uid: string; role: string; patientId?: string };

async function readSession(req: express.Request): Promise<Session | null> {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer (.+)$/);
  if (!match) return null;
  try {
    const decoded = (await getAdminAuth(getAdminApp()).verifyIdToken(match[1])) as any;
    return {
      uid: String(decoded.uid || ''),
      role: typeof decoded.role === 'string' ? decoded.role : '',
      patientId: typeof decoded.patientId === 'string' ? decoded.patientId : undefined,
    };
  } catch {
    return null;
  }
}

/** Auth for the notification routes: any signed-in session, patient card included. */
async function requireSession(req: express.Request, res: express.Response, next: express.NextFunction) {
  const session = await readSession(req);
  if (!session) return res.status(401).json({ error: 'تسجيل الدخول مطلوب.' });
  (req as any).session = session;
  return next();
}

const pushDeviceId = (token: string) =>
  crypto.createHash('sha256').update(token).digest('hex').slice(0, 40);

// Same thresholds as src/lib/vitalsAlerts.ts, which the dashboard and the patient
// file use. Keep the two in step when the alert rule changes.
const isAbnormalReading = (reading: any): boolean =>
  Number(reading?.systolic) > 140 || Number(reading?.systolic) < 90 || Number(reading?.diastolic) < 60;

async function loadPatientRecord(patientId: string): Promise<any | null> {
  if (!patientId) return null;
  const snap = await getAdminDb().collection('patients').doc(patientId).get();
  if (!snap.exists) return null;
  return { id: snap.id, ...(snap.data() as any) };
}

/**
 * Who may ask the server to notify the doctor about this patient: the doctor
 * themselves, the clinic's staff, the patient whose record it is, or a lab
 * linked to the patient's clinic.
 */
async function callerMayNotify(session: Session, patientId: string, patient: any): Promise<boolean> {
  if (session.role === 'patient') {
    return session.patientId === patientId || (Boolean(patient?.patientUid) && patient.patientUid === session.uid);
  }
  if (patient?.doctorId && patient.doctorId === session.uid) return true;
  if (Array.isArray(patient?.staffUids) && patient.staffUids.includes(session.uid)) return true;
  if (patient?.clinicCode) {
    const labSnap = await getAdminDb().collection('labs').doc(session.uid).get();
    if (labSnap.exists) {
      const lab: any = labSnap.data() || {};
      const linked: any[] = Array.isArray(lab.linkedClinics) ? lab.linkedClinics : [];
      const code = String(patient.clinicCode).toLowerCase();
      if (linked.some((c) => String(c).toLowerCase() === code)) return true;
    }
  }
  return false;
}

async function sendPushToDoctor(
  doctorId: string,
  payload: { title: string; body: string; kind: string; patientId?: string; url?: string }
): Promise<{ sent: number; failed: number; skipped?: string; errors?: any[] }> {
  if (!doctorId) return { sent: 0, failed: 0, skipped: 'no-doctor' };
  if (!canUseAdminData()) return { sent: 0, failed: 0, skipped: 'no-server-credentials' };

  const firestore = getAdminDb();
  // Filter on uid only: a second equality filter would need a composite index.
  const snap = await firestore.collection('pushDevices').where('uid', '==', doctorId).get();
  const devices = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }))
    .filter((d: any) => d.token && d.enabled !== false);

  if (!devices.length) return { sent: 0, failed: 0, skipped: 'no-devices' };

  const link = `${PUSH_APP_URL}${payload.url || ''}`;
  const messaging = getMessaging(getAdminApp());
  let sent = 0;
  let failed = 0;
  const errors: any[] = [];

  for (const device of devices) {
    try {
      await messaging.send({
        token: String(device.token),
        // Data-only message: the service worker (public/firebase-messaging-sw.js)
        // draws the notification itself, so the title, the body and the click target
        // are ours and a reading never shows twice.
        data: {
          title: payload.title,
          body: payload.body,
          kind: payload.kind,
          patientId: String(payload.patientId || ''),
          url: payload.url || '/',
        },
        webpush: {
          headers: { Urgency: 'high' },
          fcmOptions: { link: link },
        },
      });
      sent += 1;
      firestore.collection('pushDevices').doc(device.id)
        .update({ lastSentAt: new Date().toISOString() })
        .catch(() => {});
    } catch (err: any) {
      failed += 1;
      const code = String(err?.code || err?.errorInfo?.code || err?.message || 'error');
      errors.push({ device: device.id.slice(0, 8), code });
      // A token the browser no longer owns will never work again: drop it.
      if (
        code === 'messaging/registration-token-not-registered' ||
        code === 'messaging/invalid-argument' ||
        code === 'messaging/invalid-registration-token'
      ) {
        firestore.collection('pushDevices').doc(device.id).delete().catch(() => {});
      }
    }
  }

  return { sent, failed, errors: errors.slice(0, 5) };
}

/** Save this browser's FCM token against the signed-in clinician. */
app.post('/api/push/register', requireSession, async (req, res) => {
  const session: Session = (req as any).session;
  const token = String(req.body?.token || '').trim();
  if (token.length < 20 || token.length > 4096) {
    return res.status(400).json({ error: 'invalid device token' });
  }
  if (!canUseAdminData()) {
    return res.status(503).json({ error: 'push storage unavailable' });
  }

  const firestore = getAdminDb();
  const ref = firestore.collection('pushDevices').doc(pushDeviceId(token));
  const existing = await ref.get();
  const now = new Date().toISOString();

  await ref.set(
    {
      token,
      uid: session.uid,
      role: session.role || 'doctor',
      platform: String(req.body?.platform || '').slice(0, 40),
      userAgent: String(req.headers['user-agent'] || '').slice(0, 300),
      enabled: true,
      createdAt: existing.exists ? (existing.data() as any)?.createdAt || now : now,
      updatedAt: now,
    },
    { merge: true }
  );

  return res.json({ ok: true, devices: (await firestore.collection('pushDevices').where('uid', '==', session.uid).get()).size });
});

/** Forget this browser's token (turning notifications off). */
app.post('/api/push/unregister', requireSession, async (req, res) => {
  const session: Session = (req as any).session;
  const token = String(req.body?.token || '').trim();
  if (!token) return res.status(400).json({ error: 'missing token' });
  if (!canUseAdminData()) return res.json({ ok: true });

  const firestore = getAdminDb();
  const ref = firestore.collection('pushDevices').doc(pushDeviceId(token));
  const snap = await ref.get();
  if (snap.exists && (snap.data() as any)?.uid === session.uid) {
    await ref.delete().catch(() => {});
  }
  return res.json({ ok: true });
});

/**
 * Called right after a patient saves an out-of-range reading or a lab saves results.
 * The record is re-read here, so the browser cannot invent a reading or a patient.
 */
app.post('/api/push/notify', requireSession, async (req, res) => {
  const session: Session = (req as any).session;
  if (rateLimited(`push:${session.uid}`, 20, 60_000)) {
    return res.status(429).json({ error: 'too many notification requests' });
  }
  if (!canUseAdminData()) {
    return res.status(503).json({ error: 'push unavailable' });
  }

  const kind = req.body?.kind === 'lab' ? 'lab' : 'vitals';
  const patientId = String(req.body?.patientId || '').trim();
  const readingId = String(req.body?.readingId || '').trim();
  if (!patientId) return res.status(400).json({ error: 'missing patientId' });

  try {
    const patient = await loadPatientRecord(patientId);
    if (!patient) return res.status(404).json({ error: 'patient not found' });
    if (!(await callerMayNotify(session, patientId, patient))) {
      return res.status(403).json({ error: 'not allowed for this patient' });
    }

    const doctorId = String(patient.doctorId || '');
    if (!doctorId) return res.json({ sent: 0, skipped: 'no-doctor' });

    const patientName = String(patient.name || 'مريض');
    const link = `/?patient=${encodeURIComponent(patientId)}`;

    if (kind === 'vitals') {
      let reading: any = null;
      const firestore = getAdminDb();
      if (readingId) {
        const top = await firestore.collection('vitals').doc(readingId).get().catch(() => null);
        if (top && top.exists) reading = { id: top.id, ...(top.data() as any) };
        if (!reading) {
          const sub = await firestore.collection('patients').doc(patientId).collection('vitals').doc(readingId).get().catch(() => null);
          if (sub && sub.exists) reading = { id: sub.id, ...(sub.data() as any) };
        }
      }
      if (!reading) return res.json({ sent: 0, skipped: 'reading-not-found' });
      if (String(reading.patientId || patientId) !== patientId) {
        return res.status(400).json({ error: 'reading belongs to another patient' });
      }
      if (!isAbnormalReading(reading)) return res.json({ sent: 0, skipped: 'in-range' });

      const systolic = Number(reading.systolic);
      const diastolic = Number(reading.diastolic);
      const low = systolic < 90 || diastolic < 60;
      const heartRate = reading.heartRate ? ` • النبض ${reading.heartRate}` : '';

      const result = await sendPushToDoctor(doctorId, {
        kind: 'vitals',
        patientId,
        url: link,
        title: low ? 'قراءة ضغط منخفضة' : 'قراءة ضغط مرتفعة',
        body: `${patientName}: ${systolic}/${diastolic} mmHg${heartRate}`,
      });
      return res.json(result);
    }

    // Lab results: the lab writes the values onto the patient record before calling us.
    const labs: any = patient.labs || {};
    const summary = [
      labs.ldl ? `LDL ${labs.ldl}` : '',
      labs.creatinine ? `Creatinine ${labs.creatinine}` : '',
      labs.egfr ? `eGFR ${labs.egfr}` : '',
      labs.potassium ? `K ${labs.potassium}` : '',
      labs.hba1c ? `HbA1c ${labs.hba1c}` : '',
      labs.troponin ? `Troponin ${labs.troponin}` : '',
    ].filter(Boolean).slice(0, 4);

    const status = String(patient.status || '');
    const urgent = status.includes('مراجعة') || /review/i.test(status);

    const result = await sendPushToDoctor(doctorId, {
      kind: 'lab',
      patientId,
      url: link,
      title: urgent ? 'نتائج تحاليل تحتاج مراجعة' : 'نتائج تحاليل جديدة من المعمل',
      body: `${patientName}: ${summary.length ? summary.join(' • ') : 'تم اعتماد النتائج'}`,
    });
    return res.json(result);
  } catch (err: any) {
    console.warn('Push notify failed:', err?.message || err);
    return res.status(500).json({ error: 'push failed' });
  }
});

/** Send a test notification to this account's own registered devices. */
app.post('/api/push/test', requireSession, async (req, res) => {
  const session: Session = (req as any).session;
  if (rateLimited(`pushtest:${session.uid}`, 5, 60_000)) {
    return res.status(429).json({ error: 'too many test notifications' });
  }
  try {
    const result = await sendPushToDoctor(session.uid, {
      kind: 'test',
      title: 'Cardios: إشعارات المتصفح تعمل',
      body: 'هذا إشعار تجريبي من عيادتك. ستصل تنبيهات المرضى بنفس الطريقة.',
    });
    return res.json(result);
  } catch (err: any) {
    console.warn('Push test failed:', err?.message || err);
    return res.status(500).json({ error: 'push failed' });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production' && !process.env.VERCEL) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else if (!process.env.VERCEL) {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  if (!process.env.VERCEL) {
    const PORT = process.env.NODE_ENV === 'production' ? Number(process.env.PORT) || 3000 : 3000;
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`Server listening on http://0.0.0.0:${PORT}`);
    });
  }
}

if (!process.env.VERCEL) {
  startServer();
}

export default app;
