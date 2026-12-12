// Privacy policy: an edited version saved from this page (site/privacy in Firestore) replaces the built-in text,
// and the club's editors (Brady's account and karaokeclubsuo@gmail.com) can sign in and change it right here.
// Firestore rules (misc/firestore.rules, match /site/{page}) are what actually limit who can save.
import { firebaseConfig, OWNER_UID } from '../the-voice/firebase-config.js';

const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
const CLUB_EMAIL = 'karaokeclubsuo@gmail.com';
const main = document.querySelector('main');
const bar = document.getElementById('edBar');
const builtIn = main.innerHTML;
let app, fs, db, authApi, auth, saved = null, editing = false;

const isEditor = (u) => !!u && (u.uid === OWNER_UID || (u.emailVerified && (u.email || '').toLowerCase() === CLUB_EMAIL));

// Only plain content is kept: no scripts, frames, styles or event handlers
function clean(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  t.content.querySelectorAll('script, iframe, object, embed, style, link, meta, form, input, textarea, button').forEach((el) => el.remove());
  t.content.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) {
      if (/^on/i.test(a.name) || a.name === 'contenteditable' || a.name === 'style') el.removeAttribute(a.name);
      else if (/^(href|src)$/i.test(a.name) && /^\s*(javascript|data|vbscript):/i.test(a.value)) el.removeAttribute(a.name);
    }
  });
  return t.innerHTML;
}

function show(html) {
  if (main.innerHTML === html) return;
  main.innerHTML = html;
  if (location.hash) document.getElementById(decodeURIComponent(location.hash.slice(1)))?.scrollIntoView();
}

async function start() {
  const [a, f] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-firestore.js`)]);
  app = a.initializeApp(firebaseConfig);
  fs = f; db = f.getFirestore(app);
  try {
    const snap = await f.getDoc(f.doc(db, 'site', 'privacy'));
    saved = snap.exists() ? snap.data() : null;
    if (saved?.html) show(clean(saved.html));
  } catch { /* the built-in text stays */ }
  if (localStorage.getItem('privacyEditor')) loadAuth(false);
}

// The Voice UBCO shares this sign-in (same site), so someone else signed in is never signed out from here
let askedSignIn = false;
async function loadAuth(signIn) {
  if (!authApi) {
    authApi = await import(`${SDK}/firebase-auth.js`);
    auth = authApi.getAuth(app);
    authApi.onAuthStateChanged(auth, (u) => {
      if (isEditor(u)) { localStorage.setItem('privacyEditor', '1'); renderBar(); return; }
      localStorage.removeItem('privacyEditor');
      stopEditing(); bar.hidden = true;
      if (u && askedSignIn) { askedSignIn = false; alert(`Only the club's editors can change this page (you're signed in as ${u.email}).`); }
    });
  }
  if (!signIn) return;
  await auth.authStateReady();
  if (isEditor(auth.currentUser)) { startEditing(); return; }
  askedSignIn = true;
  const provider = new authApi.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  authApi.signInWithPopup(auth, provider).catch((e) => {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return authApi.signInWithRedirect(auth, provider);
    if (e.code !== 'auth/popup-closed-by-user') alert(e.message);
  });
}

function renderBar(status = '') {
  bar.hidden = false;
  const who = auth.currentUser?.email || '';
  bar.innerHTML = editing
    ? `<span>Editing: click any text to change it</span>${status ? ` <span>${status}</span>` : ''}
       <button class="primary" data-ed="save">Save</button><button data-ed="cancel">Cancel</button>`
    : `<span>Signed in as ${who.replace(/[<>&]/g, '')}${saved?.html ? ' · showing your edited version' : ''}</span>${status ? ` <span>${status}</span>` : ''}
       <button class="primary" data-ed="edit">Edit this page</button>${saved?.html ? '<button data-ed="reset">Back to the built-in version</button>' : ''}<button data-ed="out">Sign out</button>`;
}

function startEditing() {
  editing = true;
  main.contentEditable = 'true';
  main.focus();
  renderBar();
}
function stopEditing() {
  if (!editing) return;
  editing = false;
  main.removeAttribute('contenteditable');
}

// Saving also sets "Last updated" to today
function today() { return new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }); }

async function save() {
  stopEditing();
  const upd = main.querySelector('.updated');
  if (upd) upd.textContent = `Last updated: ${today()}`;
  const html = clean(main.innerHTML);
  renderBar('Saving…');
  try {
    await fs.setDoc(fs.doc(db, 'site', 'privacy'), { html, updatedAt: fs.serverTimestamp(), by: auth.currentUser.email });
    saved = { html };
    renderBar('✓ Saved');
  } catch (e) {
    startEditing();
    renderBar(`Couldn't save (${e.code || e.message}). Have the new Firestore rules been published?`);
  }
}

bar.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-ed]')?.dataset.ed;
  if (act === 'edit') startEditing();
  else if (act === 'save') save();
  else if (act === 'cancel') { stopEditing(); show(saved?.html ? clean(saved.html) : builtIn); renderBar(); }
  else if (act === 'reset') {
    if (!confirm('Go back to the built-in version of this page? Your edited version is deleted.')) return;
    try { await fs.deleteDoc(fs.doc(db, 'site', 'privacy')); saved = null; show(builtIn); renderBar('✓ Back to the built-in version'); }
    catch (err) { renderBar(`Couldn't change it (${err.code || err.message}).`); }
  }
  else if (act === 'out') { stopEditing(); await authApi.signOut(auth); }
});
document.getElementById('edSignIn').addEventListener('click', () => loadAuth(true));
// Ask before leaving with unsaved edits
addEventListener('beforeunload', (e) => { if (editing) e.preventDefault(); });

start();
