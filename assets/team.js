// "Our Team" on the home page, plus Sign in / your photo and its menu at the top right.
// Everyone sees the team (Firestore clubTeam/{id} { name, title, photo, order }); the site owner signs in and edits it
// right on the page: photos, names, titles, add, remove, and drag to reorder. Each member can also have a private
// Google email and a Host tickbox: ticked members are club admins (site/admins), who host every new event and see the
// Launch event player button, but can't edit the team.
import { OWNER_UID } from '../the-voice/firebase-config.js';
import { fb, fbAuth } from './fb.js?v=2';
import { adminHosts, validEmail, bigPhoto } from '../events/events-logic.js?v=5';
import { initials, sortTeam, moveItem, orderChanges, nextOrder, validPhoto, PHOTO_MAX } from './team-logic.js?v=1';
import { cropImage } from './crop.js?v=1';
import { toast, ask } from './ui.js?v=1';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const section = $('team'), grid = $('teamGrid'), tools = $('teamTools'), status = $('teamStatus');

let app, fs, db, authApi, auth, user = null;
let team = [], editing = false, loaded = false;
let admins = { members: {}, hosts: [] }, isAdmin = false; // site/admins: only the owner and the admins can read it
const isOwner = () => !!user && user.uid === OWNER_UID;
const isOrganizer = () => isOwner() || isAdmin;

async function firebase() {
  if (db) return;
  ({ app, fs, db } = await fb());
}

async function load() {
  try {
    await firebase();
    const snap = await fs.getDocs(fs.collection(db, 'clubTeam'));
    team = sortTeam(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
  } catch (e) {
    console.warn('Our Team did not load', e);
    team = [];
  }
  loaded = true;
  render();
}

// ---- Showing the team ----
function photoHtml(m) {
  return m.photo && validPhoto(m.photo)
    ? `<img class="team-pic" src="${esc(m.photo)}" alt="" draggable="false">`
    : `<span class="team-pic team-initials" aria-hidden="true">${esc(initials(m.name))}</span>`;
}

function render() {
  if (!loaded) return;
  section.hidden = !team.length && !isOwner();
  const nav = document.getElementById('navTeam');
  if (nav) nav.hidden = section.hidden;
  section.classList.toggle('editing', editing);
  tools.innerHTML = isOwner()
    ? (editing
      ? '<button class="btn sm" type="button" data-t="add">+ Add a member</button><button class="btn sm primary" type="button" data-t="done">Done</button>'
      : '<button class="btn sm" type="button" data-t="edit">Edit team</button>')
    : '';
  if (!editing) {
    grid.innerHTML = team.length
      ? team.map((m) => `<li class="team-card"><div class="team-ring">${photoHtml(m)}</div><h3>${esc(m.name)}</h3><p>${esc(m.title)}</p></li>`).join('')
      : '<li class="team-empty">No one on the team yet. Click <b>Edit team</b> to add people.</li>';
    return;
  }
  grid.innerHTML = team.map((m) => `<li class="team-card edit" data-id="${esc(m.id)}">
      <button class="team-handle" type="button" aria-label="Drag to move ${esc(m.name || 'this member')}" title="Drag to reorder">⠿</button>
      <button class="team-ring team-photo-btn" type="button" data-t="photo" title="Change photo">${photoHtml(m)}<span class="team-cam">📷 Photo</span></button>
      <input class="team-in name" data-f="name" value="${esc(m.name)}" placeholder="Name" maxlength="60" aria-label="Name">
      <input class="team-in title" data-f="title" value="${esc(m.title)}" placeholder="Title, e.g. President" maxlength="60" aria-label="Title">
      <input class="team-in email" data-a="email" type="email" value="${esc(admins.members[m.id]?.email || '')}" placeholder="Google email (private)" maxlength="120" aria-label="Google email, never shown publicly">
      <label class="team-host" title="Hosts every new event and can create and edit events. Can't edit the team or delete events."><input type="checkbox" data-a="host"${admins.members[m.id]?.host ? ' checked' : ''}> Admin (host)</label>
      <div class="team-row">${m.photo ? '<button class="linkish" type="button" data-t="nophoto">Remove photo</button>' : ''}<button class="linkish danger" type="button" data-t="remove">Remove</button></div>
    </li>`).join('') || '<li class="team-empty">Click <b>+ Add a member</b> to start.</li>';
}

function say(t, bad) {
  status.textContent = t || '';
  status.classList.toggle('bad', !!bad);
  clearTimeout(say.t);
  if (t && !bad) say.t = setTimeout(() => { status.textContent = ''; }, 2500);
}

async function save(id, data) {
  try {
    await fs.setDoc(fs.doc(db, 'clubTeam', id), { ...data, updatedAt: fs.serverTimestamp() }, { merge: true });
    say('Saved');
  } catch (e) {
    say(`Couldn't save: ${e.code || e.message}`, true);
    throw e;
  }
}

// ---- Editing ----
tools.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-t]');
  if (!b) return;
  if (b.dataset.t === 'edit') { editing = true; render(); }
  else if (b.dataset.t === 'done') { editing = false; render(); }
  else if (b.dataset.t === 'add') {
    const id = fs.doc(fs.collection(db, 'clubTeam')).id;
    const m = { id, name: '', title: '', photo: '', order: nextOrder(team) };
    team.push(m);
    render();
    grid.querySelector(`[data-id="${id}"] .name`)?.focus();
    save(id, { name: '', title: '', photo: '', order: m.order }).catch(() => {});
  }
});

// Admins: the email and Host tickbox go in site/admins, never in the public team list
async function saveAdmins() {
  admins.hosts = adminHosts(admins.members);
  try {
    await fs.setDoc(fs.doc(db, 'site', 'admins'), { members: admins.members, hosts: admins.hosts, updatedAt: fs.serverTimestamp() });
    say('Saved');
  } catch (e) { say(`Couldn't save the admins: ${e.code || e.message}`, true); }
}
grid.addEventListener('change', (e) => {
  const a = e.target.closest('[data-a]');
  if (a) {
    const id = a.closest('[data-id]').dataset.id, m = admins.members[id] || { email: '', host: false };
    if (a.dataset.a === 'email') {
      const v = a.value.trim().toLowerCase().slice(0, 120);
      if (v && !validEmail(v)) { say("That email doesn't look right.", true); return; }
      m.email = v;
    } else m.host = a.checked;
    if (m.host && !m.email) say('Add their Google email too, or they can\'t sign in as an admin.', true);
    admins.members[id] = m;
    saveAdmins();
    return;
  }
  const inp = e.target.closest('.team-in');
  if (!inp) return;
  const id = inp.closest('[data-id]').dataset.id, m = team.find((x) => x.id === id);
  const v = inp.value.trim().slice(0, 60);
  if (!m || m[inp.dataset.f] === v) return;
  m[inp.dataset.f] = v;
  save(id, { [inp.dataset.f]: v }).catch(() => {});
});
grid.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('.team-in')) e.target.blur(); });

grid.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-t]');
  if (!b || !editing) return;
  const id = b.closest('[data-id]').dataset.id, m = team.find((x) => x.id === id);
  if (!m) return;
  if (b.dataset.t === 'photo') pickPhoto(m);
  else if (b.dataset.t === 'nophoto') { m.photo = ''; render(); save(id, { photo: '' }).catch(() => {}); }
  else if (b.dataset.t === 'remove') {
    if (!await ask(`Remove ${m.name || 'this member'} from the team? This can't be undone.`, { ok: 'Remove' })) return;
    try {
      await fs.deleteDoc(fs.doc(db, 'clubTeam', id));
      team = team.filter((x) => x.id !== id);
      if (admins.members[id]) { delete admins.members[id]; await saveAdmins(); }
      render();
      say('Removed');
    } catch (err) { say(`Couldn't remove: ${err.code || err.message}`, true); }
  }
});

// A photo: move and scale it in a round frame (like The Voice's), saved as a 480 px JPEG with the member
function pickPhoto(m) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      if (/heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) throw new Error('That photo is HEIC (iPhone format), which this browser can\'t open. Export it as a JPEG or PNG first.');
      if (!f.size) throw new Error(`${f.name} is empty. If it's in OneDrive or iCloud, download it to the Mac first.`);
      // A OneDrive/iCloud file that's only in the cloud shows its size but can't be read
      await f.slice(0, 16).arrayBuffer().catch(() => { throw new Error(`Couldn't read ${f.name}: it's probably only in OneDrive or iCloud. In Finder, right-click it and choose "Always Keep on This Device" (or copy it to your Desktop), then try again.`); });
      say('');
      const url = await cropImage(f, { title: m.name || 'Photo', size: 480, maxLen: PHOTO_MAX }).catch(() => {
        throw new Error(`Couldn't open ${f.name} (${f.type || 'unknown type'}, ${(f.size / 1048576).toFixed(1)} MB). Try saving it again as a JPEG or PNG.`);
      });
      if (!url) return; // cancelled
      if (!validPhoto(url)) throw new Error('That photo is too big even after shrinking it.');
      m.photo = url;
      render();
      await save(m.id, { photo: url });
    } catch (err) { say(err.code ? `Couldn't save: ${err.code}` : err.message || "Couldn't read that photo.", true); }
  };
  input.click();
}

// Drag to reorder: grab the ⠿ handle (or anywhere on a card with a mouse) and drop it where it should go
let drag = null;
grid.addEventListener('pointerdown', (e) => {
  if (!editing || e.button > 0) return;
  const card = e.target.closest('.team-card.edit');
  if (!card) return;
  const onHandle = !!e.target.closest('.team-handle');
  if (!onHandle && (e.pointerType !== 'mouse' || e.target.closest('input, button, a'))) return;
  e.preventDefault();
  drag = { card, id: card.dataset.id, x: e.clientX, y: e.clientY, on: false, pointer: e.pointerId };
  card.setPointerCapture(e.pointerId);
});
grid.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  if (!drag.on) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 6) return;
    drag.on = true;
    drag.card.classList.add('dragging');
    document.activeElement?.blur?.();
  }
  // Move the card in the grid as soon as the pointer is over another card
  const over = [...grid.querySelectorAll('.team-card.edit')].find((c) => {
    if (c === drag.card) return false;
    const r = c.getBoundingClientRect();
    return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  });
  if (!over) return;
  const cards = [...grid.children];
  grid.insertBefore(drag.card, cards.indexOf(over) > cards.indexOf(drag.card) ? over.nextSibling : over);
});
const endDrag = async (e) => {
  if (!drag || e.pointerId !== drag.pointer) return;
  const d = drag;
  drag = null;
  d.card.classList.remove('dragging');
  if (!d.on) return;
  const ids = [...grid.querySelectorAll('.team-card.edit')].map((c) => c.dataset.id);
  const from = team.findIndex((m) => m.id === d.id), to = ids.indexOf(d.id);
  team = moveItem(team, from, to);
  const changes = orderChanges(team);
  team.forEach((m, i) => { m.order = i * 10; });
  if (!changes.length) return;
  try {
    const batch = fs.writeBatch(db);
    for (const c of changes) batch.set(fs.doc(db, 'clubTeam', c.id), { order: c.order, updatedAt: fs.serverTimestamp() }, { merge: true });
    await batch.commit();
    say('Order saved');
  } catch (err) { say(`Couldn't save the order: ${err.code || err.message}`, true); }
};
grid.addEventListener('pointerup', endDrag);
grid.addEventListener('pointercancel', endDrag);

// ---- Your profile photo (or Sign in) at the top of the page: everyone can sign in to see their Karaoke Club profile
const meSlot = document.getElementById('meSlot');
let memberPhoto = '';
function drawMe() {
  if (!meSlot) return;
  if (!user) { meSlot.innerHTML = '<button class="signin" type="button" data-o="in">Sign in</button>'; return; }
  const photo = bigPhoto(memberPhoto || user.photoURL || '', 192);
  meSlot.innerHTML = `<button class="me" type="button" data-o="menu" aria-haspopup="menu" aria-expanded="false" aria-controls="meMenu" title="${esc(user.email)}" aria-label="Your account">${photo
    ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer">` : `<span>${esc(initials(user.displayName || user.email))}</span>`}</button>
    <div class="me-menu" id="meMenu" role="menu" hidden>
      <div class="who">${esc(user.email)}${isOwner() ? '' : isAdmin ? ' · club admin' : ''}</div>
      <a role="menuitem" href="profile/">My Profile</a>
      ${isOrganizer() ? '<a role="menuitem" href="events/#members">All members</a>' : ''}
      <button role="menuitem" type="button" data-o="out">Sign Out</button>
    </div>`;
}
function openMenu(open) {
  const btn = meSlot?.querySelector('button.me'), menu = $('meMenu');
  if (!btn || !menu) return;
  menu.hidden = !open;
  btn.setAttribute('aria-expanded', String(open));
  if (open) menu.querySelector('[role="menuitem"]')?.focus();
}
meSlot?.addEventListener('click', async (e) => {
  const o = e.target.closest('[data-o]')?.dataset.o;
  if (o === 'in') signInFromTop();
  else if (o === 'menu') openMenu($('meMenu')?.hidden);
  else if (o === 'out') { openMenu(false); await startAuth(); authApi.signOut(auth); }
});
document.addEventListener('click', (e) => { if (!e.target.closest('#meSlot')) openMenu(false); });
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('meMenu')?.hidden !== false) return;
  openMenu(false);
  meSlot.querySelector('button.me')?.focus();
});
async function signInFromTop() {
  try {
    await startAuth();
    const { user: u } = await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider());
    // No club profile yet: take them to make one (organizers stay here)
    const m = await fs.getDoc(fs.doc(db, 'members', u.uid)).catch(() => null);
    if (!m || m.exists() || u.uid === OWNER_UID) return;
    const hosts = await fs.getDoc(fs.doc(db, 'site', 'admins')).then((d) => d.data()?.hosts || []).catch(() => []);
    if (!hosts.includes(String(u.email || '').toLowerCase())) location.href = 'profile/';
  } catch (err) {
    if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') toast(`Sign-in didn't work: ${err.code || err.message}`, 'bad');
  }
}

async function startAuth() {
  if (auth) return;
  await firebase();
  ({ authApi, auth } = await fbAuth());
  authApi.onAuthStateChanged(auth, async (u) => {
    user = u;
    memberPhoto = '';
    if (u) { // their club profile's photo, if they made one
      try { const m = await fs.getDoc(fs.doc(db, 'members', u.uid)); memberPhoto = m.exists() ? m.data().photo || '' : ''; } catch { /* no profile */ }
    }
    if (!isOwner()) editing = false;
    admins = { members: {}, hosts: [] };
    isAdmin = false;
    if (u) {
      try { // only the owner and the admins themselves can read it: anyone else gets "permission denied"
        const snap = await fs.getDoc(fs.doc(db, 'site', 'admins'));
        if (snap.exists()) admins = { members: snap.data().members || {}, hosts: snap.data().hosts || [] };
        isAdmin = !isOwner() && admins.hosts.includes(String(u.email || '').toLowerCase());
      } catch { /* not an admin */ }
    }
    const launch = document.getElementById('launchBtn');
    if (launch) launch.hidden = !isOrganizer();
    drawMe(); // after the admin check, so the menu knows whether to show All members
    render();
  });
}
load();
startAuth(); // to show your profile photo, or Sign in, at the top
