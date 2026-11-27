import { initializeApp, type FirebaseApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAI, GoogleAIBackend, type AI } from "firebase/ai";

// Each variable is read by name. Reading `import.meta.env` as a whole would
// make Vite inline every VITE_* value, including the App Check debug token,
// into the production bundle.
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

/** Cloud model used for reasoning and function calling. */
export const CLOUD_MODEL: string = import.meta.env.VITE_GEMINI_MODEL || "gemini-3.5-flash-lite";

export const firebaseConfigured = Boolean(
  firebaseConfig.apiKey && firebaseConfig.projectId && firebaseConfig.appId,
);

let app: FirebaseApp | null = null;
let ai: AI | null = null;

/** Lazily initializes Firebase, App Check and AI Logic. Throws if .env is missing. */
export function getFirebaseAI(): AI {
  if (ai) return ai;
  if (!firebaseConfigured) {
    throw new Error(
      "Firebase is not configured. Copy .env.example to .env and fill in your web app config.",
    );
  }
  app = initializeApp(firebaseConfig);

  const siteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY;
  if (siteKey) {
    if (import.meta.env.DEV) {
      // Dev builds only: this whole block, token included, is removed from
      // production builds. With no token set, one is printed in the console;
      // register it in Firebase console > App Check > Manage debug tokens.
      (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN: string | boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN =
        import.meta.env.VITE_APPCHECK_DEBUG_TOKEN || true;
    }
    initializeAppCheck(app, {
      provider: new ReCaptchaEnterpriseProvider(siteKey),
      isTokenAutoRefreshEnabled: true,
    });
  }

  ai = getAI(app, { backend: new GoogleAIBackend() });
  return ai;
}
