import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, type Auth } from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  type Firestore,
} from 'firebase/firestore';
import { getDatabase, type Database } from 'firebase/database';
import { FIREBASE_CONFIG, IS_DEMO_MODE } from '../config';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let firestoreInstance: Firestore | null = null;
let rtdbInstance: Database | null = null;
let googleProviderInstance: GoogleAuthProvider | null = null;

if (!IS_DEMO_MODE) {
  appInstance = getApps().length ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
  authInstance = getAuth(appInstance);
  firestoreInstance = getFirestore(
    appInstance,
    FIREBASE_CONFIG.firestoreDatabaseId
  );
  if (FIREBASE_CONFIG.databaseURL) {
    rtdbInstance = getDatabase(appInstance);
  }
  googleProviderInstance = new GoogleAuthProvider();
  googleProviderInstance.setCustomParameters({ prompt: 'select_account' });

  // Validate connection to Firestore on startup
  const testConnection = async () => {
    if (!firestoreInstance) return;
    try {
      await getDocFromServer(doc(firestoreInstance, 'test', 'connection'));
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('the client is offline')
      ) {
        console.error('Please check your Firebase configuration.');
      }
    }
  };
  void testConnection();
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const currentUser = authInstance?.currentUser;
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: currentUser?.uid,
      email: currentUser?.email,
      emailVerified: currentUser?.emailVerified,
      isAnonymous: currentUser?.isAnonymous,
      tenantId: currentUser?.tenantId,
      providerInfo:
        currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export const firebaseApp = appInstance;
export const firebaseAuth = authInstance;
export const firestoreDb = firestoreInstance;
export const realtimeDb = rtdbInstance;
export const googleAuthProvider = googleProviderInstance;
