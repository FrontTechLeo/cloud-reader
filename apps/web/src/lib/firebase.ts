import { initializeApp, type FirebaseApp } from 'firebase/app';
import {
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';

const SESSION_HINT_KEY = 'cloud-reader:session-hint:v1';

export interface SessionHint {
  email: string | null;
}

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY as string | undefined,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined,
  appId: import.meta.env.VITE_FIREBASE_APP_ID as string | undefined,
};

export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.authDomain &&
    firebaseConfig.projectId &&
    firebaseConfig.appId,
);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;

export function getFirebaseAuth(): Auth {
  if (!isFirebaseConfigured) {
    throw new Error('Firebase 环境变量未配置，请检查 VITE_FIREBASE_* 配置。');
  }
  if (!app) {
    app = initializeApp(firebaseConfig);
    // Avoid pulling in unused OAuth popup/redirect resolvers for faster startup.
    auth = initializeAuth(app, {
      persistence: indexedDBLocalPersistence,
    });
  }
  return auth!;
}

export function getCachedSessionHint(): SessionHint | null {
  try {
    const raw = window.localStorage.getItem(SESSION_HINT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as SessionHint;
  } catch {
    return null;
  }
}

export function saveSessionHint(user: User | null): void {
  try {
    if (user) {
      window.localStorage.setItem(SESSION_HINT_KEY, JSON.stringify({ email: user.email }));
    } else {
      window.localStorage.removeItem(SESSION_HINT_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export async function loginWithEmail(email: string, password: string): Promise<User> {
  const cred = await signInWithEmailAndPassword(getFirebaseAuth(), email.trim(), password);
  saveSessionHint(cred.user);
  return cred.user;
}

export async function logout(): Promise<void> {
  saveSessionHint(null);
  if (!auth) return;
  await signOut(auth);
}

export function subscribeAuth(cb: (user: User | null) => void): () => void {
  if (!isFirebaseConfigured) {
    cb(null);
    return () => {};
  }
  return onAuthStateChanged(getFirebaseAuth(), (u) => {
    saveSessionHint(u);
    cb(u);
  });
}

export async function getIdToken(): Promise<string> {
  const instance = getFirebaseAuth();
  if (instance.currentUser) {
    return instance.currentUser.getIdToken();
  }
  // Wait briefly for IndexedDB session restoration if an API call fired immediately on cached view.
  const restored = await new Promise<User | null>((resolve) => {
    const unsub = onAuthStateChanged(instance, (u) => {
      unsub();
      resolve(u);
    });
    window.setTimeout(() => {
      unsub();
      resolve(instance.currentUser);
    }, 5000);
  });
  if (!restored) {
    throw new Error('尚未登录');
  }
  return restored.getIdToken();
}
