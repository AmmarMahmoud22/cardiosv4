import { getMessaging, getToken, deleteToken, isSupported, onMessage } from 'firebase/messaging';
import app, { auth } from './firebase';
import { authedFetch } from './apiClient';

/**
 * Browser push notifications for clinicians.
 *
 * The public VAPID key below is the Web Push certificate from the Firebase
 * project (Firebase console → Project settings → Cloud Messaging → Web Push
 * certificates). It is a public key, safe to ship in the bundle; the matching
 * private key never leaves Google. Set VITE_FIREBASE_VAPID_KEY to override it.
 */
export const VAPID_PUBLIC_KEY =
  (import.meta.env.VITE_FIREBASE_VAPID_KEY as string | undefined) ||
  'BGVHLaLGLZUuM3AWJ17o0RYgyJOuRQCNgSiHHJXQFCRYMwEe5HaTv-vQ3Se9PS1mDCw7uqiY7pnbLjvvSHmpkwI';

const TOKEN_KEY = 'cardios_push_token';
const DISMISS_KEY = 'cardios_push_prompt_dismissed';

export type PushPermission = 'unsupported' | 'default' | 'granted' | 'denied';

export function pushPermission(): PushPermission {
  if (typeof window === 'undefined') return 'unsupported';
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  return (Notification.permission as PushPermission) || 'default';
}

export async function pushSupported(): Promise<boolean> {
  if (pushPermission() === 'unsupported') return false;
  try {
    return await isSupported();
  } catch {
    return false;
  }
}

export function storedPushToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function pushPromptDismissed(): boolean {
  try {
    return localStorage.getItem(DISMISS_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissPushPrompt(): void {
  try {
    localStorage.setItem(DISMISS_KEY, '1');
  } catch {
    /* ignore */
  }
}

function readablePushError(err: any): string {
  const code = String(err?.code || err?.message || '');
  if (code.includes('permission-blocked') || code.includes('permission')) {
    return 'المتصفح رفض الإشعارات. افتح إعدادات الموقع في المتصفح واسمح بالإشعارات ثم أعد المحاولة.';
  }
  if (code.includes('failed-service-worker-registration')) {
    return 'تعذر تسجيل خدمة الإشعارات في المتصفح. أعد تحميل الصفحة ثم حاول مرة أخرى.';
  }
  if (code.includes('token-subscribe-failed')) {
    return 'تعذر إنشاء رمز الإشعارات من Firebase. تأكد من الاتصال بالإنترنت ثم أعد المحاولة.';
  }
  return 'تعذر تشغيل إشعارات المتصفح. حاول مرة أخرى.';
}

/** Ask the browser for permission (called from a button, never on first load). */
export async function enableBrowserPush(): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (!(await pushSupported())) {
    return { ok: false, error: 'هذا المتصفح أو الجهاز لا يدعم إشعارات الويب.' };
  }

  let permission: PushPermission = Notification.permission as PushPermission;
  if (permission !== 'granted') {
    permission = (await Notification.requestPermission()) as PushPermission;
  }
  if (permission !== 'granted') {
    return {
      ok: false,
      error:
        permission === 'denied'
          ? 'تم رفض إذن الإشعارات. اسمح به من إعدادات الموقع في المتصفح ثم أعد المحاولة.'
          : 'لم يتم منح إذن الإشعارات.'
    };
  }

  try {
    const messaging = getMessaging(app);
    const token = await getToken(messaging, { vapidKey: VAPID_PUBLIC_KEY });
    if (!token) return { ok: false, error: 'لم يصل رمز الإشعارات من Firebase.' };

    const res = await authedFetch('/api/push/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, platform: navigator.platform || '' })
    });
    if (!res.ok) {
      return { ok: false, error: 'تعذر حفظ هذا الجهاز على الخادم. سجّل الدخول مرة أخرى ثم حاول.' };
    }

    try {
      localStorage.setItem(TOKEN_KEY, token);
      localStorage.removeItem(DISMISS_KEY);
    } catch {
      /* ignore */
    }
    return { ok: true, token };
  } catch (err) {
    return { ok: false, error: readablePushError(err) };
  }
}

/** Turn notifications off on this browser and forget its token on the server. */
export async function disableBrowserPush(): Promise<{ ok: boolean }> {
  const token = storedPushToken();
  try {
    if (token) {
      await authedFetch('/api/push/unregister', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token })
      }).catch(() => {});
    }
    const messaging = getMessaging(app);
    await deleteToken(messaging).catch(() => {});
    try {
      localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* ignore */
    }
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

/** Send a test push to this account's own registered devices. */
export async function sendTestPush(): Promise<{
  ok: boolean;
  sent?: number;
  failed?: number;
  skipped?: string;
  error?: string;
}> {
  try {
    const res = await authedFetch('/api/push/test', { method: 'POST' });
    if (!res.ok) return { ok: false, error: 'تعذر إرسال الإشعار التجريبي.' };
    const data = await res.json();
    return { ok: true, sent: data.sent || 0, failed: data.failed || 0, skipped: data.skipped };
  } catch {
    return { ok: false, error: 'تعذر الاتصال بالخادم.' };
  }
}

/**
 * Tell the server that a reading or a lab result just landed, so it can push the
 * alert to the doctor's registered devices. The server re-reads the record and
 * applies the alert rule itself; this call never decides anything.
 *
 * `user` is passed for patient-card sessions, which sign in on their own app
 * instance rather than the clinician's.
 */
export async function notifyClinician(
  body: { kind: 'vitals' | 'lab'; patientId: string; readingId?: string },
  user?: { getIdToken(): Promise<string> } | null
): Promise<{ ok: boolean; sent?: number; skipped?: string }> {
  try {
    const target = user === undefined ? auth.currentUser : user;
    const token = target ? await target.getIdToken().catch(() => '') : '';
    const res = await fetch('/api/push/notify', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) return { ok: false };
    const data = await res.json().catch(() => ({}));
    return { ok: true, sent: data.sent, skipped: data.skipped };
  } catch {
    return { ok: false };
  }
}

/**
 * Foreground pushes: while the clinic tab is open the service worker does not draw
 * the notification, so show it here instead.
 */
export async function watchForegroundPush(): Promise<() => void> {
  try {
    const messaging = getMessaging(app);
    return onMessage(messaging, (payload: any) => {
      const title = payload?.data?.title || 'Cardios';
      const body = payload?.data?.body || '';
      const url = payload?.data?.url || '/';
      navigator.serviceWorker
        .getRegistration('/firebase-cloud-messaging-push-scope')
        .then((reg) => {
          if (!reg) return;
          reg.showNotification(title, {
            body,
            icon: '/pwa-192x192.png',
            badge: '/pwa-192x192.png',
            tag: payload?.data?.kind ? `cardios-${payload.data.kind}` : 'cardios',
            data: { url }
          } as NotificationOptions);
        })
        .catch(() => {});
    });
  } catch {
    return () => {};
  }
}
