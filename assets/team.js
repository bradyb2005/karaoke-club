// "Our Team" on the home page, plus the organizer sign-in in the footer.
// Everyone sees the team (Firestore clubTeam/{id} { name, title, photo, order }); the site owner signs in and edits it
// right on the page: photos, names, titles, add, remove, and drag to reorder.
import { firebaseConfig, OWNER_UID } from '../the-voice/firebase-config.js';
import { initials, sortTeam, moveItem, orderChanges, nextOrder, validPhoto, PHOTO_MAX } from './team-logic.js?v=1';

const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const section = $('team'), grid = $('teamGrid'), tools = $('teamTools'), status = $('teamStatus'), orgEl = $('organizer');

let app, fs, db, authApi, auth, user = null;
let team = [], editing = false, loaded = false;
const isOwner = () => !!user && user.uid === OWNER_UID;

async function firebase() {
  if (db) return;
  const [{ initializeApp }, store] = await Promise.all([import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-firestore-lite.js`)]);
  app = initializeApp(firebaseConfig);
  fs = store;
  db = fs.getFirestore(app);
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

grid.addEventListener('change', (e) => {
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
    if (!confirm(`Remove ${m.name || 'this member'} from the team? This can't be undone.`)) return;
    try {
      await fs.deleteDoc(fs.doc(db, 'clubTeam', id));
      team = team.filter((x) => x.id !== id);
      render();
      say('Removed');
    } catch (err) { say(`Couldn't remove: ${err.code || err.message}`, true); }
  }
});

// A photo: cropped to a centred square and shrunk to 480 px, saved as a JPEG with the member
function pickPhoto(m) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    say('Uploading photo…');
    try {
      if (/heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) throw new Error('That photo is HEIC (iPhone format), which this browser can\'t open. Export it as a JPEG or PNG first.');
      if (!f.size) throw new Error(`${f.name} is empty. If it's in OneDrive or iCloud, download it to the Mac first.`);
      // A OneDrive/iCloud file that's only in the cloud shows its size but can't be read
      await f.slice(0, 16).arrayBuffer().catch(() => { throw new Error(`Couldn't read ${f.name}: it's probably only in OneDrive or iCloud. In Finder, right-click it and choose "Always Keep on This Device" (or copy it to your Desktop), then try again.`); });
      const bmp = await openImage(f);
      const w = bmp.naturalWidth || bmp.width, h = bmp.naturalHeight || bmp.height;
      const side = Math.min(w, h), size = Math.min(480, side);
      const c = document.createElement('canvas');
      c.width = c.height = size;
      c.getContext('2d').drawImage(bmp, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
      let q = 0.86, url = c.toDataURL('image/jpeg', q);
      while (url.length > PHOTO_MAX && q > 0.4) { q -= 0.12; url = c.toDataURL('image/jpeg', q); }
      if (!validPhoto(url)) throw new Error('That photo is too big even after shrinking it.');
      m.photo = url;
      render();
      await save(m.id, { photo: url });
    } catch (err) { say(err.code ? `Couldn't save: ${err.code}` : err.message || "Couldn't read that photo.", true); }
  };
  input.click();
}

// Open a picked file as an image: the way the Voice page does (an <img>), then createImageBitmap as a backup
async function openImage(f) {
  const url = URL.createObjectURL(f);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    if (img.naturalWidth) return img;
  } catch { /* try the other way */ } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  try { return await createImageBitmap(f); } catch { /* fall through */ }
  const mb = (f.size / 1048576).toFixed(1);
  throw new Error(`Couldn't open ${f.name} (${f.type || 'unknown type'}, ${mb} MB). Try saving it again as a JPEG or PNG.`);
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

// ---- Organizer sign-in (footer) ----
function drawOrganizer() {
  orgEl.innerHTML = user
    ? `Signed in as ${esc(user.email)}${isOwner() ? '' : " (this account can't edit the site)"} · <a href="#" data-o="out">Sign out</a>`
    : '<a href="#" data-o="in">Organizer sign in</a>';
}
async function startAuth() {
  if (auth) return;
  await firebase();
  authApi = await import(`${SDK}/firebase-auth.js`);
  auth = authApi.getAuth(app);
  authApi.onAuthStateChanged(auth, (u) => {
    user = u;
    if (u) localStorage.setItem('kcOrganizer', '1'); else localStorage.removeItem('kcOrganizer');
    if (!isOwner()) editing = false;
    drawOrganizer();
    render();
  });
}
orgEl.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-o]');
  if (!a) return;
  e.preventDefault();
  try {
    await startAuth();
    if (a.dataset.o === 'in') {
      await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider());
      if (isOwner()) document.getElementById('team').scrollIntoView({ behavior: 'smooth' });
    } else await authApi.signOut(auth);
  } catch (err) {
    if (err.code !== 'auth/popup-closed-by-user' && err.code !== 'auth/cancelled-popup-request') alert(`Sign-in didn't work: ${err.code || err.message}`);
  }
});

drawOrganizer();
load();
if (localStorage.getItem('kcOrganizer') === '1') startAuth(); // only organizers who signed in before load the sign-in code
