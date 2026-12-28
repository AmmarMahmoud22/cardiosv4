import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDocFromServer,
  waitForPendingWrites
} from 'firebase/firestore';
import {
  getAuth,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail,
  ActionCodeSettings,
  signOut
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

export const BOOTSTRAP_ADMIN_EMAIL = '12345865amar@gmail.com';
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const databaseId = (firebaseConfig as any).firestoreDatabaseId;

function createFirestoreInstance() {
  try {
    return initializeFirestore(
      app,
      {
        localCache: persistentLocalCache({
          tabManager: persistentMultipleTabManager()
        }),
        experimentalForceLongPolling: true
      },
      databaseId || undefined
    );
  } catch {
    try {
      return initializeFirestore(
        app,
        { experimentalForceLongPolling: true },
        databaseId || undefined
      );
    } catch {
      return databaseId ? getFirestore(app, databaseId) : getFirestore(app);
    }
  }
}

export const db = createFirestoreInstance();
export const auth = getAuth(app);

/**
 * Patient card sessions live on their own Firebase App instance.
 *
 * A browser has one signed-in user per Firebase App. Signing a patient in on the
 * default app therefore replaced whichever doctor / admin / lab was signed in on
 * the same browser: their dashboard stayed on screen from the saved profile, the
 * patient list went empty (the security rules rejected the reads) and every save
 * failed with an account/clinic mismatch. Giving patient sessions a separate app
 * keeps the clinic session intact while a patient card is used on the same device.
 */
const PATIENT_APP_NAME = 'cardios-patient-session';
export const patientApp =
  getApps().find((a) => a.name === PATIENT_APP_NAME) || initializeApp(firebaseConfig, PATIENT_APP_NAME);
export const patientAuth = getAuth(patientApp);

export const patientDb = (() => {
  try {
    return initializeFirestore(patientApp, { experimentalForceLongPolling: true }, databaseId || undefined);
  } catch {
    return databaseId ? getFirestore(patientApp, databaseId) : getFirestore(patientApp);
  }
})();

/**
 * Provisions a Firebase Auth account using an isolated secondary Firebase App
 * instance so the currently signed-in SuperAdmin or Doctor does not get logged out.
 */
export async function createSecondaryAuthUser(
  email: string,
  password: string,
  displayName?: string
): Promise<string> {
  const secondaryName = 'cardios-staff-provisioner';
  const existing = getApps().find((a) => a.name === secondaryName);
  const secondaryApp = existing || initializeApp(firebaseConfig, secondaryName);
  const secondaryAuth = getAuth(secondaryApp);
  try {
    const cred = await createUserWithEmailAndPassword(secondaryAuth, email.trim(), password);
    if (displayName && cred.user) {
      await updateProfile(cred.user, { displayName: displayName.trim() }).catch(() => {});
    }
    return cred.user.uid;
  } finally {
    await signOut(secondaryAuth).catch(() => {});
  }
}

export async function sendCardiosPasswordResetEmail(
  email: string,
  returnTarget: 'admin' | 'doctor' | 'lab' | 'landing' = 'landing'
): Promise<void> {
  const cleanEmail = email.trim();
  auth.languageCode = 'ar';

  const querySuffix =
    returnTarget === 'admin'
      ? '?admin=true'
      : returnTarget === 'lab'
      ? '?lab=true'
      : returnTarget === 'doctor'
      ? '?dashboard=true'
      : '';

  const continueUrl =
    typeof window !== 'undefined' ? `${window.location.origin}/${querySuffix}` : '';

  if (continueUrl) {
    const actionCodeSettings: ActionCodeSettings = {
      url: continueUrl,
      handleCodeInApp: false
    };
    try {
      await sendPasswordResetEmail(auth, cleanEmail, actionCodeSettings);
      return;
    } catch (err: any) {
      const code = err?.code || '';
      if (code !== 'auth/unauthorized-continue-uri' && code !== 'auth/invalid-continue-uri') {
        throw err;
      }
      // Fall back cleanly if the current preview domain is not yet in Firebase Authorized Domains
    }
  }

  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function syncPendingOfflineWrites(): Promise<void> {
  if (typeof window === 'undefined' || !navigator.onLine) return;
  try {
    await waitForPendingWrites(db);
  } catch {
    // Ignore transient network interruption during reconnect
  }
}

export default app;
