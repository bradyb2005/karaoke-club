// The home page's round logo: loads the images a click goes through (heroLogos), and for admins (the owner and club
// admins) shows a pencil at the circle's bottom right after they click it. The pencil opens a list to add, reorder,
// describe and remove the images. Pure parts: hero-logic.js.
import { OWNER_UID } from '../the-voice/firebase-config.js';
import { fb, fbAuth } from './fb.js?v=2';
import { cropImage } from './crop.js?v=1';
import { toast } from './ui.js?v=1';
import { HERO_DEFAULTS, HERO_MAX, HERO_SRC_MAX, cleanLogos, publicLogos } from './hero-logic.js?v=2';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const btn = document.querySelector('button.photo'), pencil = document.querySelector('.photo-edit');
let fs, db, saved = []; // saved: [{ id, src, alt, order }]; empty means the built-in two
let admin = false;

const shown = () => (saved.length ? saved : HERO_DEFAULTS);
const apply = () => btn?.kcLogos?.(publicLogos(shown()).map((l) => [l.src, l.alt]));

async function load() {
  ({ fs, db } = await fb());
  const snap = await fs.getDocs(fs.query(fs.collection(db, 'heroLogos'), fs.orderBy('order'))).catch(() => null);
  saved = snap ? snap.docs.map((d) => ({ id: d.id, ...d.data() })) : [];
  if (saved.length) apply();
  const { authApi, auth } = await fbAuth();
  authApi.onAuthStateChanged(auth, async (u) => {
    admin = false;
    if (u && u.uid === OWNER_UID) admin = true;
    else if (u) {
      const a = await fs.getDoc(fs.doc(db, 'site', 'admins')).catch(() => null); // only admins can read it
      admin = !!a?.exists() && (a.data().hosts || []).includes(String(u.email || '').toLowerCase());
    }
    if (!admin) pencil.hidden = true;
  });
}

// The pencil only ever shows after an admin clicks the circle
btn?.addEventListener('click', () => { if (admin) pencil.hidden = false; });
pencil?.addEventListener('click', () => { if (admin) edit(); });

function edit() {
  let list = shown().map((l) => ({ ...l })), cropping = false;
  const d = document.createElement('dialog');
  d.className = 'club-ask hero-ed';
  document.body.append(d);
  const draw = (msg = '') => {
    d.innerHTML = `<form method="dialog">
      <h2>Logo images</h2>
      <p class="muted">A click on the circle goes to the next one, in this order. The first is the one people see first.</p>
      <ol class="hero-list">${list.map((l, i) => `<li${l.hidden ? ' class="off"' : ''}>
        <img src="${esc(l.src)}" alt="">
        <label>Description <small>for screen readers${l.hidden ? ' · <b class="hid">Hidden from the public</b>' : ''}</small><input type="text" data-alt="${i}" maxlength="120" value="${esc(l.alt)}"></label>
        <div class="hero-moves">
          <button type="button" class="btn sm" data-up="${i}" aria-label="Move up"${i ? '' : ' disabled'}>↑</button>
          <button type="button" class="btn sm" data-down="${i}" aria-label="Move down"${i < list.length - 1 ? '' : ' disabled'}>↓</button>
          <button type="button" class="btn sm" data-hide="${i}"${!l.hidden && publicLogos(list).length < 2 ? ' disabled title="Keep at least one showing"' : ''}>${l.hidden ? 'Show' : 'Hide'}</button>
          <button type="button" class="btn sm danger" data-del="${i}"${list.length > 1 && (l.hidden || publicLogos(list).length > 1) ? '' : ' disabled title="Keep at least one showing"'}>Remove</button></div></li>`).join('')}</ol>
      ${list.length < HERO_MAX ? '<p><button type="button" class="btn" data-add>＋ Add an image</button></p>' : `<p class="muted">Up to ${HERO_MAX} images.</p>`}
      <p class="bad" role="status">${esc(msg)}</p>
      <div class="row"><button type="button" class="btn ghost" data-cancel>Cancel</button><button type="button" class="btn primary" data-save>Save</button></div></form>`;
  };
  d.addEventListener('input', (e) => { const i = e.target.dataset.alt; if (i !== undefined) list[i].alt = e.target.value; });
  d.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (e.target === d || t?.dataset.cancel !== undefined) { d.close(); return; }
    if (!t) return;
    const n = (k) => Number(t.dataset[k]);
    if (t.dataset.up !== undefined) { const i = n('up'); [list[i - 1], list[i]] = [list[i], list[i - 1]]; draw(); }
    if (t.dataset.down !== undefined) { const i = n('down'); [list[i + 1], list[i]] = [list[i], list[i + 1]]; draw(); }
    if (t.dataset.del !== undefined && list.length > 1) { list.splice(n('del'), 1); draw(); }
    if (t.dataset.hide !== undefined) { const l = list[n('hide')]; l.hidden = !l.hidden; draw(); }
    if (t.dataset.add !== undefined) {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        // An open dialog always draws above the page, so step aside while the crop window is up, then come back
        cropping = true;
        d.close();
        try {
          const src = await cropImage(file, { title: 'Logo image', size: 600, maxLen: HERO_SRC_MAX });
          if (src) list.push({ src, alt: '' });
          draw();
        } catch { draw("Couldn't open that image. Try a JPEG or PNG."); }
        cropping = false;
        d.showModal();
      };
      input.click();
    }
    if (t.dataset.save !== undefined) {
      t.disabled = true;
      t.textContent = 'Saving…';
      try {
        const next = cleanLogos(list);
        const batch = fs.writeBatch(db);
        const keep = new Set(next.map((l) => l.id).filter(Boolean));
        saved.filter((l) => !keep.has(l.id)).forEach((l) => batch.delete(fs.doc(db, 'heroLogos', l.id)));
        next.forEach((l) => {
          const ref = l.id ? fs.doc(db, 'heroLogos', l.id) : fs.doc(fs.collection(db, 'heroLogos'));
          l.id = ref.id;
          batch.set(ref, { src: l.src, alt: l.alt, order: l.order, ...(l.hidden ? { hidden: true } : {}), updatedAt: fs.serverTimestamp() });
        });
        await batch.commit();
        saved = next;
        apply();
        d.close();
        toast('Saved the logo images.');
      } catch (err) {
        draw(/permission/.test(err.code || '') ? "Couldn't save: the club's database rules need updating first (ask Brady)." : `Couldn't save: ${err.code || err.message}`);
      }
    }
  });
  d.addEventListener('close', () => { if (!cropping) d.remove(); });
  draw();
  d.showModal();
}

load();
