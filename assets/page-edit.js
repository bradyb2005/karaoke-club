// Privacy policy, Terms of Service and Contact: the club's editors (the owner, the club admins and karaokeclubsuo@gmail.com) sign in
// at the top; then Edit shows in the footer (only for them) and they edit the page in place.
// Save commits the page straight to the karaoke-club repo on GitHub, so every change is in git history and the
// live site updates a minute or so later (GitHub Pages). The GitHub access token is pasted in once and kept in
// Firestore at site/github, which only the editors can read (misc/firestore.rules).
import { firebaseConfig } from '../the-voice/firebase-config.js';
import { rolesOf } from './roles-logic.js?v=1';

const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
const CLUB_EMAIL = 'karaokeclubsuo@gmail.com';
// The page's file in the repo, from its address: /terms/ → terms/index.html
const PAGE = (location.pathname.match(/^\/(privacy|terms|contact)\//) || [, 'privacy'])[1];
const NAME = { privacy: 'Privacy', terms: 'Terms', contact: 'Contact' }[PAGE];
const REPO = 'bradyb2005/karaoke-club', FILE = `${PAGE}/index.html`, BRANCH = 'main';
const main = document.querySelector('main');
const bar = document.getElementById('edBar');
let app, fs, db, authApi, auth, editing = false, before = '';

// The owner and the admins (site/admins, which only they can read), and the club's own account
async function isEditor(u) {
  if (!u) return false;
  if (u.emailVerified && (u.email || '').toLowerCase() === CLUB_EMAIL) return true;
  try {
    const s = await fs.getDoc(fs.doc(db, 'site', 'admins'));
    const r = rolesOf(s.exists() ? s.data() : {}, u);
    return r.owner || r.admin;
  } catch { return false; }
}
const escHtml = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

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

async function loadFirebase() {
  if (app) return;
  const [a, f, au] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-firestore.js`), import(`${SDK}/firebase-auth.js`)]);
  app = a.initializeApp(firebaseConfig);
  fs = f; db = f.getFirestore(app);
  authApi = au; auth = au.getAuth(app);
  au.onAuthStateChanged(auth, async (u) => {
    const ed = await isEditor(u);
    edLink.hidden = !ed; // Edit in the footer only shows for the club's editors
    if (ed) { localStorage.setItem('pageEditor', '1'); if (askedSignIn) { askedSignIn = false; startEditing(); } return; }
    localStorage.removeItem('pageEditor');
    stopEditing(); bar.hidden = true;
    if (u && askedSignIn) { askedSignIn = false; alert(`Only the club's editors can change this page (you're signed in as ${u.email}).`); }
  });
}

// The Voice UBCO shares this sign-in (same site), so someone else signed in is never signed out from here
let askedSignIn = false;
async function signIn() {
  await loadFirebase();
  await auth.authStateReady();
  if (await isEditor(auth.currentUser)) { startEditing(); return; }
  askedSignIn = true;
  const provider = new authApi.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  authApi.signInWithPopup(auth, provider).catch((e) => {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return authApi.signInWithRedirect(auth, provider);
    if (e.code !== 'auth/popup-closed-by-user') alert(e.message);
  });
}

// The bar only shows while editing (Save, Cancel), or for a few seconds after, to say how saving went. To start editing,
// use Edit in the footer; to sign out, the menu under your photo at the top.
let hideTimer;
function renderBar(status = '') {
  clearTimeout(hideTimer);
  if (!editing && !status) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = editing
    ? `<span>Editing: click any text to change it</span>${status ? ` <span>${status}</span>` : ''}
       <button class="primary" data-ed="save">Save</button><button data-ed="cancel">Cancel</button>`
    : `<span>${status}</span>`;
  if (!editing && !/Saving/.test(status)) hideTimer = setTimeout(() => { bar.hidden = true; }, 6000);
}

function startEditing() {
  editing = true;
  before = main.innerHTML;
  main.contentEditable = 'true';
  main.focus();
  renderBar();
}
function stopEditing() {
  if (!editing) return;
  editing = false;
  main.removeAttribute('contenteditable');
}

const today = () => new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
// UTF-8 safe base64, both ways (GitHub's API sends and takes file contents as base64)
const fromB64 = (b) => new TextDecoder().decode(Uint8Array.from(atob(b.replace(/\s/g, '')), (c) => c.charCodeAt(0)));
function b64(s) { // btoa on a long string of bytes, in chunks so it never overflows the call stack
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// The GitHub access token: from Firestore, or pasted in the first time
async function githubToken(ask = false) {
  const ref = fs.doc(db, 'site', 'github');
  if (!ask) {
    const snap = await fs.getDoc(ref);
    if (snap.exists() && snap.data().token) return snap.data().token;
  }
  const t = (prompt('Paste the GitHub access token for the karaoke-club repo (only needed once):') || '').trim();
  if (!t) return '';
  await fs.setDoc(ref, { token: t, updatedAt: fs.serverTimestamp() });
  return t;
}

async function save() {
  stopEditing();
  const upd = main.querySelector('.updated');
  if (upd) upd.textContent = `Last updated: ${today()}`;
  const body = clean(main.innerHTML);
  renderBar('Saving…');
  try {
    let token = await githubToken();
    if (!token) throw new Error('No GitHub token, so nothing was saved.');
    const api = `https://api.github.com/repos/${REPO}/contents/${FILE}`;
    const call = (opts = {}) => fetch(opts.url || `${api}?ref=${BRANCH}`, { ...opts, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...(opts.headers || {}) } });
    let res = await call();
    if (res.status === 401 || res.status === 403 || res.status === 404) { // token wrong or expired: ask for a new one once
      token = await githubToken(true);
      if (!token) throw new Error('No GitHub token, so nothing was saved.');
      res = await call();
    }
    if (!res.ok) throw new Error(`GitHub said ${res.status} reading the page.`);
    const file = await res.json();
    // Only what's inside <main> changes; the rest of the file (styles, scripts) stays exactly as it is
    const src = fromB64(file.content);
    const a = src.indexOf('<main>'), z = src.lastIndexOf('</main>');
    if (a < 0 || z < a) throw new Error("Couldn't find the page's <main> in the file.");
    const next = `${src.slice(0, a + 6)}${body}${src.slice(z)}`;
    if (next === src) { renderBar('No changes to save.'); return; }
    const put = await call({ url: api, method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: `${NAME}: edited on the site by ${auth.currentUser.email}`, content: b64(next), sha: file.sha, branch: BRANCH }) });
    if (!put.ok) throw new Error(`GitHub said ${put.status} saving the page.`);
    renderBar('✓ Saved to GitHub. The live page updates in about a minute.');
  } catch (e) {
    main.innerHTML = body; startEditing();
    renderBar(`Couldn't save: ${escHtml(e.message || e.code)}`);
  }
}

bar.addEventListener('click', async (e) => {
  const act = e.target.closest('[data-ed]')?.dataset.ed;
  if (act === 'edit') startEditing();
  else if (act === 'save') save();
  else if (act === 'cancel') { stopEditing(); main.innerHTML = before; renderBar(); }
});
const edLink = document.getElementById('edSignIn');
edLink.addEventListener('click', signIn);
// Ask before leaving with unsaved edits
addEventListener('beforeunload', (e) => { if (editing) e.preventDefault(); });
// Check who's signed in, to show Edit to the club's editors (they sign in with Sign in at the top)
loadFirebase();
