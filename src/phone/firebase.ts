import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { deleteApp, type FirebaseApp, type FirebaseOptions, initializeApp } from 'firebase/app';
import {
  type Auth,
  connectAuthEmulator,
  initializeAuth,
  type Persistence,
  signInAnonymously,
  type User,
} from 'firebase/auth';
import {
  connectFirestoreEmulator,
  type Firestore,
  initializeFirestore,
  terminate,
} from 'firebase/firestore';

/**
 * The Firebase client for Connect (ADR-041): the JS client SDK with the caller's own anonymous
 * identity, never the Admin SDK, so the security rules apply to the Mac exactly as to a phone.
 */

/**
 * The registered Web app of project in-the-loop-513121. These are public identifiers (Firebase's
 * API key names the project; it grants nothing the rules don't), so they're fine to ship.
 */
export const FIREBASE_CONFIG: FirebaseOptions = {
  projectId: 'in-the-loop-513121',
  appId: '1:474119158620:web:d045e679d31f1846ee9f99',
  apiKey: 'AIzaSyB9Bk6x3sUQ3NzipZbd6mMtJQ-c_77Wk_8',
  authDomain: 'in-the-loop-513121.firebaseapp.com',
  messagingSenderId: '474119158620',
};

/** Where the emulators are, from the variables `firebase emulators:exec` sets. */
export interface Emulators {
  firestore: string;
  auth: string;
}

export function emulatorsFromEnv(env = process.env): Emulators | undefined {
  const firestore = env.FIRESTORE_EMULATOR_HOST;
  const auth = env.FIREBASE_AUTH_EMULATOR_HOST;
  return firestore && auth ? { firestore, auth } : undefined;
}

/**
 * Persists Firebase Auth's signed-in user (uid and refresh token) in one key of a JSON file,
 * mode 600. Node's default persistence is none, which would mint a new anonymous account on
 * every start. The SDK instantiates the class itself, so each file gets its own class.
 *
 * Follow-up: on the Mac this belongs in the Keychain through the native shell (Codex plan §3).
 */
export function filePersistence(file: string, key = 'auth'): Persistence {
  const read = (): Record<string, unknown> => {
    try {
      return JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const bucket = () => (read()[key] ?? {}) as Record<string, unknown>;
  const save = (b: Record<string, unknown>) => writeJsonPrivate(file, { ...read(), [key]: b });
  // The SDK keys the user by API key *and app name*; app names here are unique per instance
  // (a restart in the same process needs a new one), so drop the name to find the saved user.
  const norm = (k: string) => k.replace(/^(firebase:[A-Za-z]+:[^:]+):.*$/, '$1');
  class FilePersistence {
    static type = 'LOCAL' as const;
    readonly type = 'LOCAL' as const;
    async _isAvailable() {
      return true;
    }
    async _set(k: string, value: unknown) {
      save({ ...bucket(), [norm(k)]: value });
    }
    async _get(k: string) {
      return (bucket()[norm(k)] as never) ?? null;
    }
    async _remove(k: string) {
      const b = bucket();
      delete b[norm(k)];
      save(b);
    }
    _addListener() {}
    _removeListener() {}
  }
  return FilePersistence as unknown as Persistence;
}

/** Writes JSON readable only by this user, atomically (temp file, then rename). */
export function writeJsonPrivate(file: string, value: unknown): void {
  const dir = dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export interface CloudSession {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  user: User;
  close(): Promise<void>;
}

export interface SessionOptions {
  /** A unique app name per identity in this process (the Mac and a test phone differ). */
  name: string;
  /** Where the signed-in user persists; omit for an in-memory identity. */
  file?: string;
  config?: FirebaseOptions;
  emulators?: Emulators;
  /** Sign in anonymously when there's no saved user. */
  create?: boolean;
}

/** Opens a Firebase app with the saved identity (or a new anonymous one when `create`). */
export async function openSession(o: SessionOptions): Promise<CloudSession | null> {
  const config = o.config ?? FIREBASE_CONFIG;
  const app = initializeApp(config, o.name);
  const auth = initializeAuth(app, {
    ...(o.file && { persistence: filePersistence(o.file) }),
  });
  if (o.emulators)
    connectAuthEmulator(auth, `http://${o.emulators.auth}`, { disableWarnings: true });
  const db = initializeFirestore(app, {});
  if (o.emulators) {
    const [host, port] = o.emulators.firestore.split(':');
    connectFirestoreEmulator(db, host!, Number(port));
  }
  await auth.authStateReady();
  let user = auth.currentUser;
  if (!user && o.create) user = (await signInAnonymously(auth)).user;
  if (!user) {
    await terminate(db).catch(() => {});
    await deleteApp(app).catch(() => {});
    return null;
  }
  return {
    app,
    auth,
    db,
    user,
    async close() {
      await terminate(db).catch(() => {});
      await deleteApp(app).catch(() => {});
    },
  };
}

/** Retries a request a fresh client reports as offline while it's still connecting. */
export async function retryOffline<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (i >= tries || (err as { code?: string }).code !== 'unavailable') throw err;
      await new Promise((r) => setTimeout(r, 1000 * i));
    }
  }
}
