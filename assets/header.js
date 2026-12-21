// The club's header on every club page (home, events, profile, privacy, terms, contact): the logo, About / Our Team /
// Events / Instagram, and Sign in or your photo with its menu (My Profile, All members for organizers, Sign Out).
// On phones the links fold into the ☰ button to the right of your photo. The markup is the same on every page
// (tests/pages.test.js checks it); this script only fills in the sign-in part and opens and closes the menus.
// It also puts on the club site's look (assets/site-theme.js), if organizers changed it.
import { fb, fbAuth } from './fb.js?v=2';
import { clubRoles } from './roles.js?v=1';
import { bigPhoto } from '../events/events-logic.js?v=9';
import { initials } from './team-logic.js?v=1';
import { toast } from './ui.js?v=1';
import { refreshTheme } from './site-theme.js?v=1';

refreshTheme(); // the club site's look (site/theme), if organizers changed it
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const meSlot = $('meSlot'), links = $('navLinks'), burger = $('navBurger');
const head = document.querySelector('.site-head'), nav = head.querySelector('nav');

// The logo never shrinks: when the full header (logo, links, photo) doesn't fit the window, switch to the phone style
// (.compact: the links move into the ☰ menu). Measured with the full header, then switched back if it overflows.
function fit() {
  const was = head.classList.contains('compact');
  head.classList.remove('compact');
  const tooWide = nav.scrollWidth > nav.clientWidth + 1;
  head.classList.toggle('compact', tooWide);
  if (was && !tooWide) openLinks(false);
}
new ResizeObserver(fit).observe(head);
document.fonts?.ready.then(fit);

let fs, db, authApi, auth, user = null, memberPhoto = '', memberFirst = '', isAdmin = false, ownerNow = false;
const isOwner = () => !!user && ownerNow; // site/admins owner (assets/roles.js)
const isOrganizer = () => isOwner() || isAdmin;

function drawMe() {
  if (!user) { meSlot.innerHTML = '<button class="signin" type="button" data-o="in">Sign in</button>'; fit(); return; }
  const photo = bigPhoto(memberPhoto || user.photoURL || '', 192);
  meSlot.innerHTML = `<button class="me" type="button" data-o="menu" aria-haspopup="menu" aria-expanded="false" aria-controls="meMenu" title="${esc(user.email)}" aria-label="Your account">${photo
    ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer">` : `<span>${esc(initials(user.displayName || user.email))}</span>`}</button>
    <div class="me-menu" id="meMenu" role="menu" hidden>
      <div class="who" title="${esc(user.email)}">Hello, ${esc(memberFirst || String(user.displayName || '').trim().split(/\s+/)[0] || 'there')}</div>
      <a role="menuitem" href="/profile/">My Profile</a>
      ${isOrganizer() ? '<a role="menuitem" href="/events/#members">All members</a>' : ''}
      <button role="menuitem" type="button" data-o="out">Sign Out</button>
    </div>`;
  fit();
}

// Only one of the two menus is open at a time
function openMe(open) {
  const btn = meSlot.querySelector('button.me'), menu = $('meMenu');
  if (!btn || !menu) return;
  if (open) openLinks(false);
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('[role="menuitem"]')?.focus();
}
function openLinks(open) {
  if (open) openMe(false);
  links.classList.toggle('open', open);
  burger.setAttribute('aria-expanded', String(open));
}

async function startAuth() {
  if (auth) return;
  ({ fs, db } = await fb());
  ({ authApi, auth } = await fbAuth());
  authApi.onAuthStateChanged(auth, async (u) => {
    user = u;
    memberPhoto = '';
    memberFirst = '';
    isAdmin = false;
    ownerNow = false;
    if (u) {
      const [m, r] = await Promise.all([ // their club profile's photo; whether they're the owner or a club admin
        fs.getDoc(fs.doc(db, 'members', u.uid)).catch(() => null), clubRoles(u)]);
      memberPhoto = m?.exists() ? m.data().photo || '' : '';
      memberFirst = m?.exists() ? m.data().first || '' : ''; // "Hello, …" in the menu: their club profile's first name, else Google's
      // "Last active" on All members: noted when they use the site signed in, at most every 30 minutes
      const last = m?.exists() ? m.data().lastActive?.toMillis?.() || 0 : null;
      if (last !== null && Date.now() - last > 30 * 60 * 1000) fs.updateDoc(fs.doc(db, 'members', u.uid), { lastActive: fs.serverTimestamp() }).catch(() => {});
      ({ owner: ownerNow, admin: isAdmin } = r);
      // Someone an organizer added who signed in but never finished their profile: take them to finish it
      if (m && !m.exists() && !ownerNow && !isAdmin && profileHere()) {
        const inv = await fs.getDoc(fs.doc(db, 'invitedMembers', (u.email || '').toLowerCase())).catch(() => null);
        if (inv?.exists()) { location.href = '/profile/'; return; }
      }
    }
    drawMe();
  });
}

// Whether this page may send someone to /profile/ to make their profile: not the profile page itself, and not a new
// guest's sign-up from the check-in desk (?join=CODE), which makes the profile on its own page
const profileHere = () => location.pathname !== '/profile/' && !new URLSearchParams(location.search).has('join');

async function signIn() {
  try {
    await startAuth();
    const { user: u } = await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider());
    // Someone with no club profile yet goes to make one (organizers stay)
    if (!profileHere()) return;
    const m = await fs.getDoc(fs.doc(db, 'members', u.uid)).catch(() => null);
    if (!m || m.exists()) return;
    const r = await clubRoles(u);
    if (!r.owner && !r.admin) location.href = '/profile/';
  } catch (err) {
    if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') toast(`Sign-in didn't work: ${err.code || err.message}`, 'bad');
  }
}

meSlot.addEventListener('click', async (e) => {
  const o = e.target.closest('[data-o]')?.dataset.o;
  if (o === 'in') signIn();
  else if (o === 'menu') openMe($('meMenu')?.hidden);
  else if (o === 'out') { openMe(false); await startAuth(); authApi.signOut(auth); }
});
burger.addEventListener('click', () => openLinks(!links.classList.contains('open')));
links.addEventListener('click', (e) => { if (e.target.closest('a')) openLinks(false); });
document.addEventListener('click', (e) => {
  if (!e.target.closest('#meSlot')) openMe(false);
  if (!e.target.closest('#navLinks, #navBurger')) openLinks(false);
});
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if ($('meMenu')?.hidden === false) { openMe(false); meSlot.querySelector('button.me')?.focus(); }
  if (links.classList.contains('open')) { openLinks(false); burger.focus(); }
});
startAuth();
