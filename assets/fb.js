// The Karaoke Club's Firebase, loaded once per page and shared by the home page's scripts and the event player
import { firebaseConfig } from '../the-voice/firebase-config.js';

export const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
let ready;
// { app, fs (Firestore Lite), db }
export function fb() {
  ready ||= Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-firestore-lite.js`)]).then(([{ initializeApp }, fs]) => {
    const app = initializeApp(firebaseConfig);
    return { app, fs, db: fs.getFirestore(app) };
  });
  return ready;
}
let authReady;
// { authApi, auth }
export function fbAuth() {
  authReady ||= fb().then(async ({ app }) => {
    const authApi = await import(`${SDK}/firebase-auth.js`);
    return { authApi, auth: authApi.getAuth(app) };
  });
  return authReady;
}
