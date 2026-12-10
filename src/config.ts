import firebaseAppletConfig from '../firebase-applet-config.json';

/**
 * Central Application Configuration
 *
 * Automatically reads provisioned Firebase Auth & Firestore settings from
 * firebase-applet-config.json (with optional env var overrides for RTDB & Cloudinary).
 */

export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || firebaseAppletConfig.apiKey || '',
  authDomain:
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || firebaseAppletConfig.authDomain || '',
  databaseURL: import.meta.env.VITE_FIREBASE_DATABASE_URL || '',
  projectId:
    import.meta.env.VITE_FIREBASE_PROJECT_ID || firebaseAppletConfig.projectId || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || firebaseAppletConfig.appId || '',
  storageBucket: firebaseAppletConfig.storageBucket || '',
  messagingSenderId: firebaseAppletConfig.messagingSenderId || '',
  firestoreDatabaseId: firebaseAppletConfig.firestoreDatabaseId || '(default)',
};

export const CLOUDINARY_CONFIG = {
  cloudName: import.meta.env.VITE_CLOUDINARY_CLOUD_NAME || '',
  uploadPreset: import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET || '',
};

/** Locked unique Admin Gmail ID verified strictly after Google Sign-In */
export const ADMIN_EMAIL =
  import.meta.env.VITE_ADMIN_EMAIL || 'jiamit134kumar@gmail.com';

/**
 * Gemini Vision verification runs server-side via /api/verify-answer using
 * process.env.GEMINI_API_KEY so secrets are never exposed in client bundles.
 */
export const GEMINI_API_KEY = '';

/** Automatically switches to Live Firebase when a real apiKey is configured */
export const IS_DEMO_MODE =
  !FIREBASE_CONFIG.apiKey ||
  FIREBASE_CONFIG.apiKey.startsWith('YOUR_') ||
  FIREBASE_CONFIG.apiKey === 'MY_FIREBASE_API_KEY';

export const HAS_RTDB = Boolean(FIREBASE_CONFIG.databaseURL);

export const IS_CLOUDINARY_LIVE =
  Boolean(CLOUDINARY_CONFIG.cloudName) &&
  Boolean(CLOUDINARY_CONFIG.uploadPreset) &&
  !CLOUDINARY_CONFIG.cloudName.startsWith('YOUR_');
