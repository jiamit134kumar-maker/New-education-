import firebaseAppletConfig from '../firebase-applet-config.json';

/**
 * Central Application Configuration
 *
 * Automatically reads provisioned Firebase Auth & Firestore settings from
 * firebase-applet-config.json (with optional env var overrides for RTDB & Cloudinary).
 */

function cleanEnv(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export const FIREBASE_CONFIG = {
  apiKey: cleanEnv(import.meta.env.VITE_FIREBASE_API_KEY) || cleanEnv(firebaseAppletConfig.apiKey),
  authDomain:
    cleanEnv(import.meta.env.VITE_FIREBASE_AUTH_DOMAIN) || cleanEnv(firebaseAppletConfig.authDomain),
  databaseURL: cleanEnv(import.meta.env.VITE_FIREBASE_DATABASE_URL),
  projectId:
    cleanEnv(import.meta.env.VITE_FIREBASE_PROJECT_ID) || cleanEnv(firebaseAppletConfig.projectId),
  appId: cleanEnv(import.meta.env.VITE_FIREBASE_APP_ID) || cleanEnv(firebaseAppletConfig.appId),
  storageBucket: cleanEnv(firebaseAppletConfig.storageBucket),
  messagingSenderId: cleanEnv(firebaseAppletConfig.messagingSenderId),
  firestoreDatabaseId: cleanEnv(firebaseAppletConfig.firestoreDatabaseId) || '(default)',
};

export const CLOUDINARY_CONFIG = {
  cloudName: cleanEnv(import.meta.env.VITE_CLOUDINARY_CLOUD_NAME),
  uploadPreset: cleanEnv(import.meta.env.VITE_CLOUDINARY_UPLOAD_PRESET),
};

/** Locked unique Admin Gmail ID verified strictly after Google Sign-In */
export const ADMIN_EMAIL =
  cleanEnv(import.meta.env.VITE_ADMIN_EMAIL) || 'jiamit134kumar@gmail.com';

/**
 * AI Vision & notes run directly over HTTPS from the browser using configured
 * Admin keys (Firestore-locked) or Student BYOK keys (IndexedDB), never bundled here.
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
