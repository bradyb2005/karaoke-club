// Club accounts and check-in (event player, phase 2)
//   #checkin/ID   the check-in desk: a tablet signed in as an organizer. Guests type their name and tap themselves;
//                 new guests get a one-time QR code to sign up on their own phone (and are checked in when they finish).
//   ?join=CODE    a new guest's phone: sign in with Google, fill in the profile, checked in
//   /profile/     your profile: your details, the events you've been to with your songs and prizes, your Voice UBCO history
// Firestore: members/{uid} (+ attended/{eventId}), clubEvents/{id}/checkins/{uid}, checkinTokens/{code}, pastRecords/{email}
import * as L from './events-logic.js?v=9';
import * as H from './history-logic.js?v=1';
import { cropImage } from '../assets/crop.js?v=1';
import { ask, askText } from '../assets/ui.js?v=1';
import * as R from '../assets/roles-logic.js?v=1';
import { readAdmins, saveAdmins, syncCopy, startTransfer, readTransfer, cancelTransfer, acceptTransfer } from '../assets/roles.js?v=1';

const QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
let qrReady;
export const loadQr = () => (qrReady ||= new Promise((res) => {
  document.head.append(Object.assign(document.createElement('script'), { src: QR_LIB, onload: () => res(true), onerror: () => res(false) }));
}));
export function qrSvg(text) {
  if (!window.qrcode) return '';
  const q = window.qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export function accounts(c) {
  // c: { fs, db, main, $, esc, user(), isOrganizer(), isOwner(), admins() (site/admins), signInButton(text) }
  const { fs, db, main, $, esc } = c;
  const initials = (m) => esc(`${(m.first || '?')[0]}${(m.last || '')[0] || ''}`.toUpperCase());
  const avatar = (m, cls = 'avatar') => (m.photo ? `<img class="${cls}" src="${esc(L.bigPhoto(m.photo))}" alt="" referrerpolicy="no-referrer">` : `<span class="${cls} none" aria-hidden="true">${initials(m)}</span>`);
  // Each club night they checked in to, with the songs they sang (none if the songs can't be read, e.g. the event is gone)
  const withSongs = (attended, uid) => Promise.all(attended.map(async (a) => {
    const ids = [uid, a.was].filter(Boolean);
    try {
      const q = await fs.getDocs(fs.query(fs.collection(db, 'clubEvents', a.id, 'requests'), fs.where('performers', 'array-contains-any', ids)));
      return { ...a, songs: H.songsSung(q.docs.map((d) => d.data()), ids) };
    } catch (e) { console.warn('Songs did not load for', a.id, e); return a; }
  }));
  const historyHtml = (list) => `<ul class="history">${list.map((x) => `<li><b>${esc(x.name)}</b><span class="muted">${esc(L.fmtDate(x.date) || day(x.at))}</span>
    ${x.songs.map((s) => `<span>🎤 “${esc(s.song)}”${s.artist ? ` by ${esc(s.artist)}` : ''}${s.with.length ? ` <span class="muted">with ${esc(s.with.join(' & '))}</span>` : ''}</span>`).join('')}
    ${x.place ? `<b class="prize">🏆 ${L.ordinal(x.place)} place</b>` : ''}${x.dressed ? '<b class="prize">✨ Best dressed</b>' : ''}</li>`).join('')}</ul>`;
  const attendedDoc = (ev, extra) => ({ name: ev.name || '', date: ev.date || '', at: fs.serverTimestamp(), ...extra });

  // ---------------------------------------------------------------- the check-in desk
  let desk = null; // { id, ev, members, here: Map(uid -> checkin), timer }
  async function showCheckin(id) {
    clearTimeout(desk?.timer);
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the check-in desk…</span></p>';
    try {
      const [evSnap, mem, here, inv, invIn] = await Promise.all([
        fs.getDoc(fs.doc(db, 'clubEvents', id)), fs.getDocs(fs.collection(db, 'members')), fs.getDocs(fs.collection(db, 'clubEvents', id, 'checkins')),
        fs.getDocs(fs.collection(db, 'invitedMembers')).catch(() => ({ docs: [] })), fs.getDocs(fs.collection(db, 'inviteCheckins')).catch(() => ({ docs: [] }))]);
      if (!evSnap.exists()) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p><p><a class="btn" href="#">← Events</a></p>'; return; }
      // People an organizer added who haven't signed in yet (invitedMembers/{email}) can be checked in too: their check-in
      // is clubEvents/{eid}/checkins/inv-…, and inviteCheckins/{email} remembers it so it becomes theirs when they sign in
      const members = mem.docs.map((d) => ({ uid: d.id, ...d.data() })), have = new Set(members.map((m) => m.email));
      const invAt = new Map(invIn.docs.map((d) => [d.id, d.data().events?.[id]?.id]).filter(([, x]) => x));
      inv.docs.map((d) => d.data()).filter((i) => i.email && !have.has(i.email))
        .forEach((i) => members.push({ ...i, uid: invAt.get(i.email) || `invite:${i.email}`, invited: true }));
      desk = { id, ev: evSnap.data(), members, here: new Map(here.docs.map((d) => [d.id, d.data()])) };
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load it: ${esc(e.code || e.message)}</p><p class="muted">If this says permission-denied, republish the Firestore rules.</p>`; return; }
    if (!location.hash.startsWith('#checkin/')) return; // they left while it loaded
    c.theme(desk.ev); // the desk in the event's own colours, fonts and logo
    drawDesk();
  }
  // Moving between the desk's screens (welcome, Is this you?, You're checked in, the QR code): a soft cross-fade
  const smooth = (fn0) => {
    const fn = () => { document.body.classList.remove('desk-searching'); fn0(); }; // a new screen: out of search mode
    if (!main.querySelector('.desk') || !document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches) { fn(); return; }
    document.startViewTransition(fn);
  };
  function drawDesk(msg) { smooth(() => drawDeskNow(msg)); }
  function drawDeskNow(msg) {
    const d = desk;
    if (!location.hash.startsWith('#checkin/') || !d) return; // they left the desk
    document.body.classList.add('desk-mode'); // one screen, no scrolling
    document.body.classList.remove('desk-qr', 'desk-searching'); clicked = false;
    // The club's logo top left, how many are checked in top right; in the middle "Welcome to", the event's logo (big), the name search and "I'm new here"
    main.innerHTML = `<div class="desk desk-split">
      <div class="desk-side"><img class="desk-kc" src="/assets/logos/general/kc-line-white-1000.png" alt="SUO Karaoke Club">
        ${d.ev.format === 'voice' ? '<a href="#" class="linkish">← Events</a>' : ''}
        <span class="desk-count"><b>${d.here.size}</b> checked in</span></div>
      <div class="desk-main">
      <p class="desk-welcome">Welcome to</p>
      ${d.ev.logo ? `<img class="desk-logo" src="${esc(d.ev.logo)}" alt="${esc(d.ev.name)}">` : `<h1>${esc(d.ev.name)}</h1>`}
      <p class="desk-lede">Type your name to check in.</p>
      ${msg ? `<p class="desk-msg ${msg.bad ? 'bad' : ''}">${esc(msg.text)}</p>` : ''}
      <div class="desk-find"><input type="search" id="deskSearch" class="desk-search" placeholder="Your first or last name" autocomplete="off" autocapitalize="words" spellcheck="false">
        <div class="desk-hits" id="deskHits" role="listbox"></div></div>
      <div class="desk-new"><button class="btn launch big" data-d="new">I'm new here (or can't find my name)</button></div>
      </div>
    </div>`;
    $('deskSearch').focus();
    centreLogo(main.querySelector('.desk-main .desk-logo'));
  }
  // A logo with something off to one side (a microphone) looks off-centre when its box is centred: nudge it so the
  // middle of what's drawn (its weight, from the picture's opaque pixels) sits in the middle of the screen
  function centreLogo(img) {
    if (!img) return;
    const go = () => {
      try {
        const w = 120, h = Math.max(1, Math.round((w * img.naturalHeight) / img.naturalWidth)), cv = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const cx = cv.getContext('2d', { willReadFrequently: true });
        cx.drawImage(img, 0, 0, w, h);
        const px = cx.getImageData(0, 0, w, h).data;
        let sum = 0, at = 0;
        for (let i = 3; i < px.length; i += 4) { const a = px[i]; if (a > 40) { sum += a; at += a * (((i - 3) / 4) % w); } }
        if (!sum) return;
        const off = (0.5 - (at / sum + 0.5) / w) * img.getBoundingClientRect().width;
        if (Math.abs(off) > 2) img.style.transform = `translateX(${off.toFixed(1)}px)`;
      } catch { /* a picture we can't read: leave it */ }
    };
    if (img.complete && img.naturalWidth) go(); else img.addEventListener('load', go, { once: true });
  }
  function drawHits() {
    const q = $('deskSearch')?.value || '', out = $('deskHits');
    if (!out) return;
    const hits = L.findMembers(desk.members, q);
    out.innerHTML = L.nameKey(q).length < 2 ? '' : hits.length
      ? hits.map((m) => `<button class="desk-hit" role="option" data-uid="${esc(m.uid)}"><span class="desk-hit-text"><b>${esc(L.shortName(m))}</b>
          ${desk.here.has(m.uid) ? '<small>✓ Checked in</small>' : L.memberComplete(m) ? '' : '<small>Needs to finish their profile</small>'}</span>${avatar(m)}</button>`).join('')
      : '<p class="muted">No one by that name yet. Tap <b>I\'m new here</b> below.</p>';
  }
  function confirmHit(m) {
    if (desk.here.has(m.uid)) { drawDesk({ text: `${L.shortName(m)} is already checked in. Enjoy the show!` }); return; }
    smooth(() => { main.querySelector('.desk-main').innerHTML = `<div class="desk-confirm">${avatar(m, 'avatar big')}<h1>Is this you?</h1><p class="desk-lede"><b>${esc(m.first)} ${esc(m.last)}</b></p>
      <div class="row center"><button class="btn primary big" data-d="yes" data-uid="${esc(m.uid)}">Yes, check me in</button><button class="btn big" data-d="back">No, go back</button></div></div>`;
      main.querySelector('[data-d="yes"]')?.focus(); }); // Enter: yes
  }
  async function checkIn(m) {
    if (m.invited) return checkInInvited(m);
    const batch = fs.writeBatch(db);
    batch.set(fs.doc(db, 'clubEvents', desk.id, 'checkins', m.uid), { first: m.first || '', last: m.last || '', at: fs.serverTimestamp(), by: 'desk' }); // guests can see this list: no emails in it
    batch.set(fs.doc(db, 'members', m.uid, 'attended', desk.id), attendedDoc(desk.ev));
    try {
      await batch.commit();
      desk.here.set(m.uid, { first: m.first || '', last: m.last || '', at: fs.Timestamp.now(), by: 'desk' });
      welcome(m.first, !L.memberComplete(m));
    } catch (e) { drawDesk({ text: `Couldn't check in: ${e.code || e.message}`, bad: true }); }
  }
  // Someone an organizer added who hasn't signed in: a check-in under a made-up id (no email in it: guests see the list)
  async function checkInInvited(m) {
    const cid = m.uid.startsWith('inv-') ? m.uid : `inv-${L.newToken().slice(0, 16)}`, batch = fs.writeBatch(db);
    batch.set(fs.doc(db, 'clubEvents', desk.id, 'checkins', cid), { first: m.first || '', last: m.last || '', at: fs.serverTimestamp(), by: 'desk' });
    batch.set(fs.doc(db, 'inviteCheckins', m.email), { events: { [desk.id]: { id: cid, name: desk.ev.name || '', date: desk.ev.date || '' } } }, { merge: true });
    try {
      await batch.commit();
      m.uid = cid;
      desk.here.set(cid, { first: m.first || '', last: m.last || '', at: fs.Timestamp.now(), by: 'desk' });
      welcome(m.first, true);
    } catch (e) { drawDesk({ text: `Couldn't check in: ${e.code || e.message}`, bad: true }); }
  }
  // unfinished: they're in the system but haven't signed in and finished their profile yet (they can't vote or request)
  function welcome(first, unfinished) {
    smooth(() => { main.querySelector('.desk-main').innerHTML = `<div class="desk-confirm"><div class="desk-big">🎉</div><h1>You're checked in, ${esc(first)}!</h1><p class="desk-lede">Enjoy the show.</p>
      ${unfinished ? '<p class="desk-note">ℹ️ Please sign in on our website and activate your account before voting or requesting a song.</p>' : ''}</div>`; });
    desk.timer = setTimeout(() => drawDesk(), unfinished ? 6000 : 2000);
  }
  // A one-time code for a new guest: they scan it, sign up on their phone, and this screen says when they're in
  async function showQr(title = 'Scan with your phone camera') {
    const box = main.querySelector('.desk-main');
    smooth(() => { box.innerHTML = '<p class="muted">Making your code…</p>'; });
    const token = L.newToken();
    try {
      await Promise.all([loadQr(), fs.setDoc(fs.doc(db, 'checkinTokens', token), {
        eid: desk.id, eventName: desk.ev.name || '', createdAt: fs.serverTimestamp(), createdBy: c.user().email,
        expiresAt: fs.Timestamp.fromMillis(Date.now() + L.TOKEN_MINUTES * 60000), usedBy: null,
      })]);
    } catch (e) { drawDesk({ text: `Couldn't make a code: ${e.code || e.message}`, bad: true }); return; }
    const url = L.joinUrl(token, location.origin);
    smooth(() => {
    document.body.classList.add('desk-qr'); // just the code: no logo or Who's here in the corners (Esc goes back)
    box.innerHTML = `<div class="desk-confirm"><h1>${esc(title)}</h1>
      <div class="qr">${qrSvg(url) || `<p class="bad">The QR code didn't load. Type this on your phone: ${esc(url)}</p>`}</div>
      <ol class="desk-steps"><li>Open your phone's camera and point it at the code.</li><li>Sign in with Google and fill in a few details.</li><li>You're checked in, and this screen will say so.</li></ol>
      <p class="muted">The code works once and expires in ${L.TOKEN_MINUTES} minutes.</p>
      <button class="btn big" data-d="back">Back</button></div>`;
    });
    const until = Date.now() + L.TOKEN_MINUTES * 60000;
    const poll = async () => {
      if (!main.querySelector('.qr')) return; // they left
      try {
        const t = (await fs.getDoc(fs.doc(db, 'checkinTokens', token))).data();
        if (t?.usedBy) {
          const snap = await fs.getDoc(fs.doc(db, 'members', t.usedBy)).catch(() => null);
          const m = snap?.exists() ? { uid: t.usedBy, ...snap.data() } : { uid: t.usedBy, first: t.usedName || 'friend', last: '' };
          desk.members = [...desk.members.filter((x) => x.uid !== m.uid), m];
          desk.here.set(m.uid, { first: m.first, last: m.last, at: fs.Timestamp.now(), by: 'qr' });
          welcome(m.first);
          return;
        }
      } catch { /* try again */ }
      if (Date.now() > until) { drawDesk({ text: 'That code expired. Tap "I\'m new here" for a new one.', bad: true }); return; }
      desk.timer = setTimeout(poll, 2000);
    };
    desk.timer = setTimeout(poll, 2000);
  }
  main.addEventListener('input', (e) => { if (e.target.id === 'deskSearch') { drawHits(); searchMode(); } });
  // Search mode: once someone clicks the name box or starts typing, everything but the box, "I'm new here" and the
  // background fades away and the box slides up near the top, so the names have room. Empty and left: back again.
  let clicked = false;
  function searchMode() {
    const box = $('deskSearch'), find = box?.closest('.desk-find');
    if (!find) return;
    const on = !!box.value.trim() || (clicked && document.activeElement === box);
    if (on === document.body.classList.contains('desk-searching')) { if (on) fitHits(); return; }
    document.body.classList.toggle('desk-searching', on);
    if (on) {
      const top = main.querySelector('.desk-main').getBoundingClientRect().top + Math.max(16, innerHeight * 0.04);
      find.style.setProperty('--lift', `${Math.min(0, top - (find.getBoundingClientRect().top - (parseFloat(find.dataset.lift) || 0)))}px`);
      find.dataset.lift = find.style.getPropertyValue('--lift');
      fitHits();
    } else { find.style.setProperty('--lift', '0px'); find.dataset.lift = '0'; }
  }
  // The names fill the room between the box and "I'm new here"
  function fitHits() {
    const hits = $('deskHits'), find = hits?.closest('.desk-find'), btn = main.querySelector('.desk-new');
    if (!hits || !btn) return;
    const lift = parseFloat(find.dataset.lift) || 0, boxBottom = find.getBoundingClientRect().bottom - (parseFloat(getComputedStyle(find).transform.split(',')[5]) || 0) + lift;
    hits.style.maxHeight = `${Math.max(160, btn.getBoundingClientRect().top - boxBottom - 24)}px`;
  }
  main.addEventListener('pointerdown', (e) => { if (e.target.id === 'deskSearch') { clicked = true; setTimeout(searchMode); } });
  main.addEventListener('focusout', (e) => { if (e.target.id === 'deskSearch') setTimeout(() => { if (!$('deskSearch')?.value.trim() && document.activeElement?.id !== 'deskSearch') { clicked = false; searchMode(); } }); });
  // Typing anywhere on the desk types into the name box
  document.addEventListener('keydown', (e) => {
    const box = $('deskSearch');
    if (!box || !desk || !location.hash.startsWith('#checkin/') || document.activeElement === box || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key.length !== 1 || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || (e.key === ' ' && document.activeElement?.tagName === 'BUTTON')) return;
    e.preventDefault();
    box.focus();
    box.value += e.key;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
  // The name results: ↓ and ↑ move through them, Enter picks one
  main.addEventListener('keydown', (e) => {
    if (desk && e.key === 'Escape' && e.target.id === 'deskSearch') { e.target.value = ''; drawHits(); clicked = false; e.target.blur(); searchMode(); return; }
    if (desk && e.key === 'Enter' && e.target.id === 'deskSearch') { // Enter: the first result
      e.preventDefault();
      main.querySelector('#deskHits .desk-hit')?.click();
      return;
    }
    if (!desk || !['ArrowDown', 'ArrowUp'].includes(e.key) || !e.target.closest?.('.desk-find')) return;
    const list = [...main.querySelectorAll('#deskHits .desk-hit')];
    if (!list.length) return;
    e.preventDefault();
    const i = list.indexOf(document.activeElement), next = e.key === 'ArrowDown' ? Math.min(list.length - 1, i + 1) : i - 1;
    if (next < 0) $('deskSearch')?.focus(); else list[next].focus();
  });
  // Esc on the QR code screen: back to the desk
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && desk && document.body.classList.contains('desk-qr') && location.hash.startsWith('#checkin/')) { clearTimeout(desk.timer); drawDesk(); }
  });
  main.addEventListener('click', async (e) => {
    if (!desk || !main.querySelector('.desk')) return;
    const b = e.target.closest('[data-d], .desk-hit');
    if (!b) return;
    if (b.classList.contains('desk-hit')) { const m = desk.members.find((x) => x.uid === b.dataset.uid); if (m) confirmHit(m); return; }
    const act = b.dataset.d;
    if (act === 'new') showQr();
    else if (act === 'back') { clearTimeout(desk.timer); drawDesk(); }
    else if (act === 'yes') { const m = desk.members.find((x) => x.uid === b.dataset.uid); if (m) { b.disabled = true; checkIn(m); } }
    else if (act === 'undo') {
      const uid = b.closest('[data-uid]').dataset.uid, h = desk.here.get(uid);
      if (!await ask(`Undo ${h.first} ${h.last}'s check-in?`, { ok: 'Undo check-in' })) return;
      try {
        const batch = fs.writeBatch(db);
        batch.delete(fs.doc(db, 'clubEvents', desk.id, 'checkins', uid));
        batch.delete(fs.doc(db, 'members', uid, 'attended', desk.id));
        await batch.commit();
        desk.here.delete(uid);
        drawDesk({ text: `Undid ${h.first}'s check-in.` });
      } catch (err) { drawDesk({ text: `Couldn't undo: ${err.code || err.message}`, bad: true }); }
    }
  });

  // ---------------------------------------------------------------- the profile form (joining and /profile/)
  let form = null; // { photo }
  function memberForm(m, submit) {
    form = { photo: m.photo || '' };
    return `<form class="member-form" id="memberForm" novalidate>
      <div class="photo-row"><span id="mfPhoto">${avatar({ ...m, photo: form.photo }, 'avatar big')}</span>
        <div class="row"><button type="button" class="btn sm" data-m="photo">${form.photo ? 'Change photo' : 'Add a photo'}</button>${form.photo ? '<button type="button" class="linkish" data-m="nophoto">Remove photo</button>' : ''}<small class="muted">Optional. Shown at check-in so the desk can find you.</small></div></div>
      <div class="grid2">
        <label class="f">First name<input type="text" name="first" value="${esc(m.first)}" maxlength="40" autocomplete="given-name" required></label>
        <label class="f">Last name<input type="text" name="last" value="${esc(m.last)}" maxlength="40" autocomplete="family-name" required></label>
        <label class="f">Email <small>from your Google account</small><input type="text" value="${esc(m.email)}" disabled></label>
        <label class="f">Phone number<input type="tel" name="phone" value="${esc(m.phone)}" maxlength="20" autocomplete="tel" inputmode="tel" placeholder="(250) 555-1234" required></label>
        <label class="f">Instagram <small>optional</small><input type="text" name="instagram" value="${esc(m.instagram)}" maxlength="40" autocapitalize="none" spellcheck="false" placeholder="@username"></label>
      </div>
      <label class="check"><input type="checkbox" name="promo"${m.promo ? ' checked' : ''}><span>Email me about future Karaoke Club events</span></label>
      <label class="check"><input type="checkbox" name="terms"${m.terms === L.TERMS_VERSION ? ' checked' : ''}><span>I accept the <a href="../terms/" target="_blank">terms of service</a> and have read the <a href="../privacy/#accounts" target="_blank">privacy policy</a></span></label>
      <p class="bad" id="mfMsg" role="status"></p>
      <button type="submit" class="btn primary big">${esc(submit)}</button>
    </form>`;
  }
  function readForm(email) {
    const f = $('memberForm');
    return L.cleanMember({ first: f.first.value, last: f.last.value, email, phone: f.phone.value, instagram: f.instagram.value,
      photo: form.photo, promo: f.promo.checked, terms: f.terms.checked });
  }
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-m]');
    if (!b || !form) return;
    if (!$('memberForm')) return;
    if (b.dataset.m === 'nophoto') { form.photo = ''; $('mfPhoto').innerHTML = avatar({ first: $('memberForm').first.value, last: $('memberForm').last.value }, 'avatar big'); b.remove(); return; }
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const url = await cropImage(file, { title: 'Your photo', size: 480, maxLen: L.MEMBER_PHOTO_MAX });
        if (url) { form.photo = url; $('mfPhoto').innerHTML = avatar({ photo: url }, 'avatar big'); }
      } catch { $('mfMsg').textContent = "Couldn't open that photo. Try a JPEG or PNG."; }
    };
    input.click();
  });
  // A member's doc as it's saved (createdAt the first time)
  const memberDoc = (data, isNew) => ({ ...data, updatedAt: fs.serverTimestamp(), lastActive: fs.serverTimestamp(), ...(isNew ? { createdAt: fs.serverTimestamp() } : {}) });
  // Google's name and photo for someone signing up for the first time
  function fromGoogle(u) {
    const { first, last } = L.splitName(u.displayName);
    return { first, last, email: (u.email || '').toLowerCase(), photo: /^https:\/\/lh\d\.googleusercontent\.com\//.test(u.photoURL || '') ? L.bigPhoto(u.photoURL) : '' };
  }

  // ---------------------------------------------------------------- a new guest's phone (?join=CODE)
  async function showJoin(token) {
    const u = c.user();
    if (!u) {
      main.innerHTML = `<div class="center-box"><h1>Check in 🎤</h1><p class="muted">Sign in with Google to check in. The first time, you'll make a quick Karaoke Club profile.</p>
        <p>${c.signInButton('Sign in with Google')}</p></div>`;
      return;
    }
    main.innerHTML = '<p class="muted">Checking your code…</p>';
    let t, member = null;
    try {
      const [ts, ms] = await Promise.all([fs.getDoc(fs.doc(db, 'checkinTokens', token)), fs.getDoc(fs.doc(db, 'members', u.uid))]);
      t = ts.exists() ? ts.data() : null;
      member = ms.exists() ? ms.data() : null;
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't check your code: ${esc(e.code || e.message)}</p>`; return; }
    const problem = L.tokenProblem(t, u.uid);
    if (problem) { main.innerHTML = `<div class="center-box"><h1>Hmm…</h1><p>${esc(problem)}</p></div>`; return; }
    const finish = async (data, isNew) => {
      const name = `${data.first} ${data.last[0] || ''}.`.slice(0, 50), batch = fs.writeBatch(db);
      if (data) batch.set(fs.doc(db, 'members', u.uid), memberDoc(data, isNew), { merge: true });
      if (!t.usedBy) batch.update(fs.doc(db, 'checkinTokens', token), { usedBy: u.uid, usedAt: fs.serverTimestamp(), usedName: name });
      batch.set(fs.doc(db, 'clubEvents', t.eid, 'checkins', u.uid), { first: data.first, last: data.last, at: fs.serverTimestamp(), by: 'qr', token });
      batch.set(fs.doc(db, 'members', u.uid, 'attended', t.eid), attendedDoc({ name: t.eventName }, { token }));
      await batch.commit();
      main.innerHTML = `<div class="center-box"><div class="desk-big">🎉</div><h1>You're checked in, ${esc(data.first)}!</h1>
        <p class="muted">Welcome to ${esc(t.eventName || 'the show')}. Next time, just type your name at the check-in desk.</p>
        <p><a class="btn" href="/profile/">See your profile</a></p></div>`;
    };
    if (L.memberComplete(member) && member.email === (u.email || '').toLowerCase()) {
      try { await finish(member, false); } catch (e) { main.innerHTML = `<p class="bad">Couldn't check you in: ${esc(e.code || e.message)}</p>`; }
      return;
    }
    const invite = member ? null : await inviteFor((u.email || '').toLowerCase());
    const pre = { ...fromGoogle(u), ...fromInvite(invite), ...(member || {}), email: (u.email || '').toLowerCase() };
    main.innerHTML = `<div class="narrow"><h1>${member ? 'Finish your profile' : 'Welcome!'}</h1>
      <p class="muted">${esc(t.eventName ? `Checking in to ${t.eventName}. ` : '')}This makes your Karaoke Club profile: next time you'll just type your name at the door.</p>
      ${memberForm(pre, 'Check me in')}</div>`;
    $('memberForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const { data, errors } = readForm(pre.email), msg = $('mfMsg');
      if (errors.length) { msg.textContent = errors.join(' '); return; }
      msg.textContent = '';
      e.submitter && (e.submitter.disabled = true);
      try { await finish(data, !member); if (invite) { await claimInviteCheckins(pre.email, u.uid, data); doneInvite(pre.email); } } catch (err) {
        msg.textContent = /permission/.test(err.code || '') ? 'That code was just used or has expired. Ask the check-in desk for a new one.' : `Couldn't save: ${err.code || err.message}`;
        e.submitter && (e.submitter.disabled = false);
      }
    });
  }

  // ---------------------------------------------------------------- your profile (/profile/)
  async function showProfile(editing = false) {
    const u = c.user();
    document.title = 'Your profile | SUO Karaoke Club';
    if (!u) {
      main.innerHTML = `<div class="center-box"><h1>Your profile</h1><p class="muted">Sign in with the Google account you checked in with to see the events you've been to.</p><p>${c.signInButton('Sign in with Google')}</p></div>`;
      return;
    }
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading your profile…</span></p>';
    const email = (u.email || '').toLowerCase();
    let member = null, attended = [], past = {};
    try {
      const [ms, as, ps] = await Promise.all([fs.getDoc(fs.doc(db, 'members', u.uid)), fs.getDocs(fs.collection(db, 'members', u.uid, 'attended')),
        fs.getDoc(fs.doc(db, 'pastRecords', email)).catch(() => null)]);
      member = ms.exists() ? ms.data() : null;
      attended = await withSongs(as.docs.map((d) => ({ id: d.id, ...d.data() })), u.uid);
      past = ps?.exists() ? ps.data().records || {} : {};
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load your profile: ${esc(e.code || e.message)}</p>`; return; }
    const invite = member ? null : await inviteFor(email);
    const pre = member ? { ...member, email } : { ...fromGoogle(u), ...fromInvite(invite), email };
    if (!member || editing || !L.memberComplete(member)) {
      main.innerHTML = `<div class="narrow"><h1>${member ? 'Your details' : invite ? 'Finish your profile' : 'Make your profile'}</h1>
        ${member ? '' : invite ? '<p class="muted">The club already filled in your details. Check them, accept the terms of service and privacy policy, and save.</p>' : '<p class="muted">You don\'t have a Karaoke Club profile yet. Make one now, or at the check-in desk at your next event.</p>'}
        ${member && !L.memberComplete(member) ? '<p class="muted">Our terms of service changed, or a detail is missing. Check your details and accept the terms to continue.</p>' : ''}
        ${memberForm(pre, 'Save')}${member ? '<p><a href="#" data-p="cancel">Cancel</a></p>' : ''}</div>`;
      $('memberForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const { data, errors } = readForm(email), msg = $('mfMsg');
        if (errors.length) { msg.textContent = errors.join(' '); return; }
        try { await fs.setDoc(fs.doc(db, 'members', u.uid), memberDoc(data, !member), { merge: true }); if (invite) { await claimInviteCheckins(email, u.uid, data); await doneInvite(email); } showProfile(); } catch (err) { msg.textContent = `Couldn't save: ${err.code || err.message}`; }
      });
      return;
    }
    const list = H.historyList(attended, past);
    const offer = await transferForMe(u).catch(() => null);
    main.innerHTML = `<div class="narrow profile">
      ${offer ? acceptPanel(offer) : ''}
      <div class="profile-head">${avatar(member, 'avatar big')}<div><h1>${esc(member.first)} ${esc(member.last)}</h1>
        <p class="muted">${esc(member.email)} · ${esc(member.phone)}${member.instagram ? ` · @${esc(member.instagram)}` : ''}</p>
        <button class="btn sm" data-p="edit">Edit details</button></div></div>
      <section class="panel"><h2>Events you've been to (${list.length})</h2>
        ${historyHtml(list)}
        ${list.length ? '' : '<p class="muted">None yet. Check in at the door at your next Karaoke Club event.</p>'}
        <p class="muted" style="font-size:14px">Songs you sing and prizes you win at club nights show here too.</p></section>
      <p class="muted" style="font-size:14px">${member.promo ? "You're getting emails about future events." : "You're not getting emails about future events."} Change this in <a href="#" data-p="edit">Edit details</a>. To delete your profile, email <a href="mailto:karaokeclubsuo@gmail.com">karaokeclubsuo@gmail.com</a>.</p>
    </div>`;
    if (offer) wireAccept(u);
  }
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (!b) return;
    e.preventDefault();
    showProfile(b.dataset.p === 'edit');
  });

  // ---------------------------------------------------------------- The Voice UBCO history (organizers, after a show)
  async function importVoice() {
    const event = await askText('Which show is this? (shown on profiles)', 'The Voice UBCO 2027');
    if (!event) return null;
    const date = await askText('Its date (YYYY-MM-DD)', '2027-04-01');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return { text: 'Not imported: the date should look like 2027-04-01.', bad: true };
    const [singers, results, audience] = await Promise.all(['voiceSingers', 'voiceSingerResults', 'voiceAudience'].map((n) => fs.getDocs(fs.collection(db, n))));
    const list = singers.docs.map((d) => ({ pid: d.id, ...d.data() }));
    const byPid = Object.fromEntries(list.map((s) => [s.pid, s]));
    for (const s of list) if (s.captain && !s.song && byPid[s.captain]) Object.assign(s, { song: byPid[s.captain].song, artist: byPid[s.captain].artist });
    const recs = L.voiceRecords({ event, date, singers: list, results: Object.fromEntries(results.docs.map((d) => [d.id, d.data()])), audience: audience.docs.map((d) => d.data()) });
    const key = L.nameKey(event).replace(/ /g, '-') || 'voice';
    const emails = Object.keys(recs);
    for (let i = 0; i < emails.length; i += 400) {
      const batch = fs.writeBatch(db);
      for (const em of emails.slice(i, i + 400)) batch.set(fs.doc(db, 'pastRecords', em), { records: { [key]: recs[em] } }, { merge: true });
      await batch.commit();
    }
    const sang = Object.values(recs).filter((r) => r.role === 'singer').length;
    return { text: `Imported ${emails.length} people from ${event} (${sang} singers, ${emails.length - sang} audience). It shows on their profile once they sign in.` };
  }

  // ---------------------------------------------------------------- all members (organizers only)
  // Everyone with a profile, plus people an organizer added who haven't signed in yet (invitedMembers/{email}).
  // Click someone for their full profile (#member/UID, or #member/invite/EMAIL for someone added).
  const ms = (t) => (t?.toMillis ? t.toMillis() : 0);
  const when = (t) => (ms(t) ? new Date(ms(t)).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : ''); // this device's time zone
  const day = (t) => (ms(t) ? new Date(ms(t)).toLocaleDateString(undefined, { dateStyle: 'medium' }) : '');
  const SORTS = [['active-desc', 'Last active (newest first)'], ['active-asc', 'Last active (oldest first)'], ['name-asc', 'Name (A–Z)'], ['name-desc', 'Name (Z–A)'],
    ['created-desc', 'Account created (newest first)'], ['created-asc', 'Account created (oldest first)']];
  const memberHref = (m) => (m.invited ? `#member/invite/${encodeURIComponent(m.email)}` : `#member/${encodeURIComponent(m.uid)}`);

  // Roles: the owner (only one) and the admins (site/admins hosts). Only the owner makes someone an admin or not (the
  // Admin switch here is the same as Our Team's "Admin (host)" tickbox) or hands over ownership; nobody else can change
  // or delete the owner's profile (misc/firestore.rules).
  let admins = {}, transfer = null;
  async function loadRoles() {
    admins = (await readAdmins()) || c.admins() || {};
    if (c.isOwner()) {
      syncCopy(admins).catch(() => {}); // voice/hosts' copy of the admins, for the Storage rules
      transfer = await readTransfer();
      if (R.transferState(transfer, Date.now()) !== 'open') transfer = null;
    } else transfer = null;
  }
  const isOwnerId = (uid) => !!uid && uid === R.ownerOf(admins);
  const roleOf = (m) => (!m.invited && isOwnerId(m.uid) ? 'owner' : R.isAdminEmail(admins, m.email) ? 'admin' : '');
  const roleTag = (m) => ({ owner: '<span class="tag role-owner">Owner</span>', admin: '<span class="tag role-admin">Admin</span>' }[roleOf(m)] || '');
  // The owner's Admin switch on everyone else; anyone else just sees the tags
  const roleBit = (m) => (c.isOwner() && roleOf(m) !== 'owner' && m.email
    ? `<label class="mem-admin" title="Admins can do everything you can on the site, except change who the admins are, hand over ownership or change your profile"><input type="checkbox" data-admin="${esc(m.email)}" data-name="${esc(`${m.first} ${m.last}`)}"${roleOf(m) === 'admin' ? ' checked' : ''}> Admin</label>`
    : roleTag(m));
  // The owner flips someone's Admin switch: asked first, then saved (site/admins with voice/hosts' copy)
  async function flipAdmin(box, after) {
    const email = box.dataset.admin, name = box.dataset.name, on = box.checked;
    const okd = await ask(on
      ? `Make ${name} (${email}) an admin? They'll be able to do everything you can on the site, including deleting events and members, except change who the admins are, hand over ownership, or change your profile.`
      : `Remove ${name} (${email}) as an admin? They'll be a regular member again.`, { ok: on ? 'Make admin' : 'Remove admin' });
    if (!okd) { box.checked = !on; return; }
    box.disabled = true;
    const was = admins.members;
    try {
      admins.members = R.setAdmin(admins.members || {}, email, on);
      await saveAdmins(admins);
      after(`${name} is ${on ? 'now an admin' : 'no longer an admin'}.`);
    } catch (err) {
      admins.members = was;
      box.checked = !on; box.disabled = false;
      after(/permission/.test(err.code || '') ? "Couldn't save: the club's database rules need updating first." : `Couldn't save: ${err.code || err.message}`, true);
    }
  }
  const transferBanner = () => (transfer
    ? `<p class="panel transfer-note">⏳ Waiting for <b>${esc(transfer.toName || 'them')}</b> to accept ownership with the code you gave them (until ${esc(new Date(transfer.expiresMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}). <button class="btn sm" type="button" data-mem="canceltransfer">Cancel transfer</button></p>`
    : '');
  async function doCancelTransfer(again) {
    try { await cancelTransfer(); transfer = null; again('Transfer cancelled: that code no longer works.'); } catch (err) { again(`Couldn't cancel: ${err.code || err.message}`); }
  }

  async function showMembers(msg) {
    document.title = 'Members | SUO Karaoke Club';
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading members…</span></p>';
    let list, invites;
    try {
      const [mSnap, iSnap] = await Promise.all([fs.getDocs(fs.collection(db, 'members')), fs.getDocs(fs.collection(db, 'invitedMembers')).catch(() => ({ docs: [] })), loadRoles()]);
      list = mSnap.docs.map((d) => ({ uid: d.id, ...d.data() }));
      const have = new Set(list.map((m) => m.email));
      invites = iSnap.docs.map((d) => ({ email: d.id, ...d.data(), invited: true }));
      // Someone who has since made their profile: their invite is done
      invites.filter((i) => have.has(i.email)).forEach((i) => fs.deleteDoc(fs.doc(db, 'invitedMembers', i.email)).catch(() => {}));
      invites = invites.filter((i) => !have.has(i.email));
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load the members: ${esc(e.code || e.message)}</p>`; return; }
    const all = [...list, ...invites].map((m) => ({ ...m, activeMs: ms(m.lastActive), createdMs: ms(m.createdAt) || ms(m.addedAt) }));
    const row = (m) => `<li class="mem-row${m.invited ? ' invited' : ''}" data-q="${esc(`${m.first} ${m.last} ${m.email} ${m.phone} ${m.instagram || ''} ${roleOf(m)}`.toLowerCase())}">
        ${avatar(m)}<div class="mem-who"><a class="mem-open" href="${memberHref(m)}"><b>${esc(m.first)} ${esc(m.last)}</b></a>
          <span class="muted"><a href="mailto:${esc(m.email)}">${esc(m.email)}</a>${m.phone ? ` · ${esc(m.phone)}` : ''}${m.instagram ? ` · <a href="https://www.instagram.com/${encodeURIComponent(m.instagram)}/" target="_blank" rel="noopener">@${esc(m.instagram)}</a>` : ''}</span></div>
        <div class="mem-tags">${roleBit(m)}${m.invited
          ? `<span class="tag soft">Hasn't signed in yet</span><span class="muted">Added ${esc(day(m.addedAt))}</span>`
          : `${m.promo ? '<span class="tag soft">Emails OK</span>' : ''}<span class="muted">${m.activeMs ? `Last active ${esc(when(m.lastActive))}` : 'Not active since this was added'}</span><span class="muted">Joined ${esc(day(m.createdAt))}</span>`}</div></li>`;
    const promo = list.filter((m) => m.promo).length, nAdmins = (admins.hosts || []).length;
    const sortNow = SORTS.some(([v]) => v === localStorage.getItem('memSort')) ? localStorage.getItem('memSort') : 'active-desc';
    main.innerHTML = `<div class="head-row"><div><h1>All members</h1><p class="muted" style="margin:0">${list.length} ${list.length === 1 ? 'person has' : 'people have'} a Karaoke Club profile · ${promo} want emails about events${invites.length ? ` · ${invites.length} added and waiting to sign in` : ''} · ${nAdmins} ${nAdmins === 1 ? 'admin' : 'admins'}. Only organizers see this page.</p></div>
        <div class="row"><button class="btn primary" type="button" data-mem="add">＋ Add member</button><a class="btn" href="#">← Events</a></div></div>
      ${msg ? `<p class="${msg.bad ? 'bad' : 'muted'}">${esc(msg.text)}</p>` : ''}
      ${transferBanner()}
      ${c.isOwner() ? '<p class="muted" style="font-size:14px;margin-top:0">Switch on <b>Admin</b> to make someone an admin (the same as <b>Admin (host)</b> in Our Team). Only you can; admins see who the admins are but can\'t change it. Hand over ownership from someone\'s page.</p>' : ''}
      ${inviteForm(null)}
      <div class="mem-tools"><input id="memSearch" type="search" placeholder="Search by name, email, phone or Instagram" aria-label="Search members">
        <label class="mem-sort">Sort by <select id="memSort">${SORTS.map(([v, t]) => `<option value="${v}"${v === sortNow ? ' selected' : ''}>${t}</option>`).join('')}</select></label></div>
      <ul class="mem-list"></ul>
      <p class="muted" id="memNone" hidden>No one matches that.</p>`;
    const draw = () => {
      const [by, dir] = $('memSort').value.split('-');
      main.querySelector('.mem-list').innerHTML = L.sortMembers(all, by, dir).map(row).join('') || '<li class="muted">No one has made a profile yet.</li>';
      filter();
    };
    const filter = () => {
      const q = $('memSearch').value.trim().toLowerCase();
      let shown = 0;
      main.querySelectorAll('.mem-row').forEach((li) => { li.hidden = !!q && !li.dataset.q.includes(q); if (!li.hidden) shown++; });
      $('memNone').hidden = !all.length || shown > 0;
    };
    $('memSearch').addEventListener('input', filter);
    $('memSort').addEventListener('change', () => { localStorage.setItem('memSort', $('memSort').value); draw(); });
    draw();
    main.querySelector('.head-row').addEventListener('click', (e) => {
      if (e.target.closest('[data-mem="add"]')) { $('memAdd').hidden = false; $('memAdd').first.focus(); }
    });
    main.querySelector('.mem-list').addEventListener('change', (e) => {
      const box = e.target.closest('[data-admin]');
      if (box) flipAdmin(box, (text, bad) => showMembers({ text, bad }));
    });
    main.querySelector('[data-mem="canceltransfer"]')?.addEventListener('click', () => doCancelTransfer((text) => showMembers({ text })));
    wireInviteForm(null, list, (data) => showMembers({ text: `Added ${data.first} ${data.last}. Their profile is ready for them the first time they sign in with ${data.email}.` }));
  }

  // The form to add someone, or to change the details of someone added who hasn't signed in yet (i: their invite)
  let invitePhoto = '';
  function inviteForm(i) {
    const v = (k) => esc(i?.[k] || '');
    invitePhoto = i?.photo || '';
    return `<form class="panel mem-add" id="memAdd" hidden novalidate>
        <h2>${i ? 'Edit their details' : 'Add a member'}</h2>
        <div class="photo-row"><span id="memAddPhoto">${avatar({ ...(i || { first: '?' }), photo: invitePhoto }, 'avatar big')}</span>
          <div class="row"><button type="button" class="btn sm" data-mem="photo">${invitePhoto ? 'Change photo' : 'Add a photo'}</button><button type="button" class="linkish" data-mem="nophoto"${invitePhoto ? '' : ' hidden'}>Remove photo</button>
          <small class="muted">Optional. Used in place of their Google picture when they sign in; they can change it.</small></div></div>
        ${i ? '' : '<p class="muted" style="margin-top:0">They\'ll show here as "Hasn\'t signed in yet". The first time they sign in with this Google email, their profile is already filled in: they just accept the terms and privacy policy.</p>'}
        <div class="grid2">
          <label class="f">First name<input type="text" name="first" maxlength="40" value="${v('first')}" required></label>
          <label class="f">Last name<input type="text" name="last" maxlength="40" value="${v('last')}" required></label>
          <label class="f">Google email <small>the one they'll sign in with</small><input type="email" name="email" maxlength="120" value="${v('email')}" autocapitalize="none" spellcheck="false" required></label>
          <label class="f">Phone number<input type="tel" name="phone" maxlength="20" value="${v('phone')}" inputmode="tel" placeholder="(250) 555-1234" required></label>
          <label class="f">Instagram <small>optional</small><input type="text" name="instagram" maxlength="40" value="${i?.instagram ? `@${v('instagram')}` : ''}" autocapitalize="none" spellcheck="false" placeholder="@username"></label>
        </div>
        <p class="bad" id="memAddMsg" role="status"></p>
        <div class="row"><button class="btn primary" type="submit">${i ? 'Save' : 'Add member'}</button><button class="btn ghost" type="button" data-mem="cancel">Cancel</button></div>
      </form>`;
  }
  function wireInviteForm(i, members, done) {
    const formEl = $('memAdd');
    const drawPhoto = () => {
      $('memAddPhoto').innerHTML = avatar({ first: formEl.first.value || '?', last: formEl.last.value, photo: invitePhoto }, 'avatar big');
      formEl.querySelector('[data-mem="photo"]').textContent = invitePhoto ? 'Change photo' : 'Add a photo';
      formEl.querySelector('[data-mem="nophoto"]').hidden = !invitePhoto;
    };
    formEl.addEventListener('click', (e) => {
      const act = e.target.closest('[data-mem]')?.dataset.mem;
      if (act === 'cancel') { formEl.reset(); invitePhoto = i?.photo || ''; drawPhoto(); formEl.hidden = true; }
      if (act === 'nophoto') { invitePhoto = ''; drawPhoto(); }
      if (act === 'photo') {
        const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
        input.onchange = async () => {
          const file = input.files?.[0];
          if (!file) return;
          try {
            const url = await cropImage(file, { title: 'Their photo', size: 480, maxLen: L.MEMBER_PHOTO_MAX });
            if (url) { invitePhoto = url; drawPhoto(); }
          } catch { $('memAddMsg').textContent = "Couldn't open that photo. Try a JPEG or PNG."; }
        };
        input.click();
      }
    });
    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('memAddMsg');
      const { data, errors } = L.cleanInvite({ first: formEl.first.value, last: formEl.last.value, email: formEl.email.value, phone: formEl.phone.value, instagram: formEl.instagram.value, photo: invitePhoto });
      const moved = i && data.email !== i.email;
      if (!errors.length && (!i || moved)) {
        if ((members || []).some((m) => m.email === data.email)) errors.push(`${data.email} already has a profile.`);
        else if ((await fs.getDoc(fs.doc(db, 'invitedMembers', data.email)).catch(() => null))?.exists()) errors.push(`${data.email} has already been added.`);
      }
      if (errors.length) { out.textContent = errors.join(' '); return; }
      e.submitter && (e.submitter.disabled = true);
      try {
        const batch = fs.writeBatch(db);
        batch.set(fs.doc(db, 'invitedMembers', data.email), { ...data, addedBy: i?.addedBy || c.user()?.email || '', addedAt: i?.addedAt || fs.serverTimestamp() });
        if (moved) batch.delete(fs.doc(db, 'invitedMembers', i.email)); // a new email is a new invite
        await batch.commit();
        done(data);
      } catch (err) {
        out.textContent = /permission/.test(err.code || '') ? "Couldn't save: the club's database rules need updating first (ask Brady)." : `Couldn't save: ${err.code || err.message}`;
        e.submitter && (e.submitter.disabled = false);
      }
    });
  }

  // ---------------------------------------------------------------- one member's full profile (organizers only)
  async function showMember(id, msg) {
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading…</span></p>';
    const back = '<p><a class="btn sm" href="#members">← All members</a></p>';
    if (id.startsWith('invite/')) {
      const email = id.slice(7);
      // They've since signed in and made their profile: the invite is done, so go to their real profile
      const made = (await fs.getDocs(fs.query(fs.collection(db, 'members'), fs.where('email', '==', email))).catch(() => null))?.docs[0];
      if (made) { fs.deleteDoc(fs.doc(db, 'invitedMembers', email)).catch(() => {}); location.replace(`#member/${encodeURIComponent(made.id)}`); return; }
      const i = await inviteFor(email);
      if (!i) { main.innerHTML = `<div class="narrow">${back}<h1>Not found</h1><p class="muted">${esc(email)} isn't waiting to sign in any more. If they've made their profile, find them in All members.</p></div>`; return; }
      document.title = `${i.first} ${i.last} | SUO Karaoke Club`;
      main.innerHTML = `<div class="narrow profile">${back}
        <div class="profile-head">${avatar(i, 'avatar big')}<div><h1>${esc(i.first)} ${esc(i.last)}</h1>
          <p class="muted">${esc(i.email)} · ${esc(i.phone)}${i.instagram ? ` · @${esc(i.instagram)}` : ''}</p>
          <p><span class="tag soft">Hasn't signed in yet</span></p>
          <div class="row"><button class="btn sm" type="button" data-mem="edit">Edit details</button><button class="btn sm danger" type="button" data-mem="uninvite">Remove</button></div></div></div>
        ${msg ? `<p class="muted">${esc(msg)}</p>` : ''}
        ${inviteForm(i)}
        <section class="panel"><h2>Details</h2><dl class="mem-dl">
          <dt>Added</dt><dd>${esc(when(i.addedAt)) || '—'}${i.addedBy ? ` by ${esc(i.addedBy)}` : ''}</dd>
          <dt>Signing in</dt><dd>The first time they sign in with ${esc(i.email)}, their profile is filled in from these details and they accept the terms.</dd></dl></section></div>`;
      main.querySelector('.profile-head').addEventListener('click', async (e) => {
        const act = e.target.closest('[data-mem]')?.dataset.mem;
        if (act === 'edit') { $('memAdd').hidden = false; $('memAdd').first.focus(); }
        if (act === 'uninvite' && await ask(`Remove ${i.first} ${i.last} (${i.email})? They can still make a profile themselves.`, { ok: 'Remove' })) {
          try { await fs.deleteDoc(fs.doc(db, 'invitedMembers', email)); location.hash = '#members'; } catch (err) { showMember(id, `Couldn't remove: ${err.code || err.message}`); }
        }
      });
      const members = (await fs.getDocs(fs.collection(db, 'members')).catch(() => ({ docs: [] }))).docs.map((d) => d.data());
      wireInviteForm(i, members, (data) => {
        const next = `#member/invite/${encodeURIComponent(data.email)}`;
        if (location.hash === next) showMember(`invite/${data.email}`, 'Saved.'); else location.hash = next;
      });
      return;
    }
    let m, attended = [], past = {};
    try {
      const [snap] = await Promise.all([fs.getDoc(fs.doc(db, 'members', id)), loadRoles()]);
      if (!snap.exists()) { main.innerHTML = `<div class="narrow">${back}<h1>Not found</h1><p class="muted">This profile doesn't exist any more.</p></div>`; return; }
      m = snap.data();
      const [as, ps] = await Promise.all([fs.getDocs(fs.collection(db, 'members', id, 'attended')), fs.getDoc(fs.doc(db, 'pastRecords', m.email)).catch(() => null)]);
      attended = await withSongs(as.docs.map((d) => ({ id: d.id, ...d.data() })), id);
      past = ps?.exists() ? ps.data().records || {} : {};
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load this profile: ${esc(e.code || e.message)}</p>`; return; }
    document.title = `${m.first} ${m.last} | SUO Karaoke Club`;
    const list = H.historyList(attended, past);
    const me = c.user(), mm = { ...m, uid: id }, theOwner = isOwnerId(id), self = me?.uid === id;
    // Organizers delete anyone's profile but the owner's (and not their own from here); only the owner hands over ownership
    const canDelete = c.isOrganizer() && !theOwner && !self;
    const canHandOver = c.isOwner() && !self && !theOwner;
    main.innerHTML = `<div class="narrow profile">${back}
      <div class="profile-head">${avatar(m, 'avatar big')}<div><h1>${esc(m.first)} ${esc(m.last)}</h1>
        <p class="muted"><a href="mailto:${esc(m.email)}">${esc(m.email)}</a> · ${esc(m.phone)}${m.instagram ? ` · <a href="https://www.instagram.com/${encodeURIComponent(m.instagram)}/" target="_blank" rel="noopener">@${esc(m.instagram)}</a>` : ''}</p>
        <p class="mem-role">${roleBit(mm)}${theOwner ? ' <span class="muted" style="font-size:14px">Runs the site. Nobody else can change or delete this profile.</span>' : ''}</p>
        ${canDelete || canHandOver ? `<div class="row">${canHandOver ? '<button class="btn sm" type="button" data-mem="handover">Hand over ownership…</button>' : ''}${canDelete ? '<button class="btn sm danger" type="button" data-mem="delete">Delete profile</button>' : ''}</div>` : ''}</div></div>
      ${msg ? `<p class="${/^(✓|Transfer cancelled|.* is (now|no longer) an admin)/.test(msg) ? 'muted' : 'bad'}">${esc(msg)}</p>` : ''}
      ${transfer ? transferBanner() : ''}
      ${canHandOver ? handOverPanel(mm) : ''}
      <section class="panel"><h2>Details</h2><dl class="mem-dl">
        <dt>Last active</dt><dd>${esc(when(m.lastActive)) || 'Not since this was added'}</dd>
        <dt>Account created</dt><dd>${esc(when(m.createdAt)) || '—'}</dd>
        <dt>Last updated</dt><dd>${esc(when(m.updatedAt)) || '—'}</dd>
        <dt>Event emails</dt><dd>${m.promo ? 'Yes, they want emails about future events' : 'No'}</dd>
        <dt>Terms accepted</dt><dd>${m.terms ? `Version of ${esc(L.fmtDate(m.terms))}${m.terms === L.TERMS_VERSION ? '' : ' (not the current terms: they\'ll accept again next time)'}` : '—'}</dd></dl></section>
      <section class="panel"><h2>Events they've been to (${list.length})</h2>
        ${historyHtml(list)}
        ${list.length ? '' : '<p class="muted">None yet.</p>'}</section></div>`;
    main.querySelector('[data-admin]')?.addEventListener('change', (e) => flipAdmin(e.target, (text) => showMember(id, text)));
    main.querySelector('[data-mem="canceltransfer"]')?.addEventListener('click', () => doCancelTransfer((text) => showMember(id, text)));
    if (canHandOver) wireHandOver(mm, id);
    main.querySelector('[data-mem="delete"]')?.addEventListener('click', async (e) => {
      if (!(await ask(`Delete ${m.first} ${m.last}'s profile? This removes their details, photo, check-ins and event history, and shows them as "${L.DELETED_NAME}" in song queues. It can't be undone.`, { ok: 'Delete profile' }))) return;
      e.target.disabled = true;
      e.target.textContent = 'Deleting…';
      try { await deleteMember(id, m); location.hash = '#members'; } catch (err) { showMember(id, `Couldn't delete everything: ${err.code || err.message}. Try again.`); }
    });
  }

  // ---------------------------------------------------------------- handing over ownership (the owner only)
  // The owner signs in with Google again, then gets a one-time code for this person (15 minutes). They tell it to them
  // in person; the new owner types it on their own profile page (signed in as themselves) to accept.
  function handOverPanel(m) {
    return `<form class="panel transfer" id="handOver" hidden>
        <h2>Hand over ownership to ${esc(m.first)} ${esc(m.last)}</h2>
        <p>The owner can do everything on the site, including making and removing admins and handing ownership on. Once ${esc(m.first)} accepts, <b>you're no longer the owner</b> and can't undo it yourself: only they could hand it back.</p>
        <ol class="transfer-steps"><li>Click <b>Get a code</b> and sign in with Google again (so an open session alone can't do this).</li>
          <li>Tell ${esc(m.first)} the code <b>in person or by voice</b>. It works once, only for them, for ${R.TRANSFER_MINUTES - 1} minutes.</li>
          <li>${esc(m.first)} signs in as ${esc(m.email)}, opens <b>My Profile</b> and types it.</li></ol>
        <label class="switch-row"><input type="checkbox" name="keep" checked> Keep me as an admin afterwards</label>
        <p class="bad" id="hoMsg" role="status"></p>
        <div class="row"><button class="btn primary" type="submit">Get a code</button><button class="btn ghost" type="button" data-ho="close">Cancel</button></div>
      </form>`;
  }
  function wireHandOver(m, id) {
    const formEl = $('handOver');
    main.querySelector('[data-mem="handover"]').addEventListener('click', () => { formEl.hidden = false; formEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
    formEl.querySelector('[data-ho="close"]').addEventListener('click', () => { formEl.hidden = true; });
    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('hoMsg'), btn = formEl.querySelector('[type="submit"]');
      out.textContent = '';
      btn.disabled = true;
      try {
        const { code, expiresMs } = await startTransfer({ to: id, toName: `${m.first} ${m.last}`, keepAdmin: formEl.keep.checked, admins, me: c.user() });
        formEl.outerHTML = `<section class="panel transfer"><h2>Code for ${esc(m.first)}</h2>
          <p class="transfer-code" aria-label="Transfer code">${esc(R.showCode(code))}</p>
          <p>Tell ${esc(m.first)} this code in person. It works until <b>${esc(new Date(expiresMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</b>, once, and only when they're signed in as ${esc(m.email)}. It won't be shown again: if you lose it, start over.</p>
          <div class="row"><button class="btn sm" type="button" data-mem="canceltransfer2">Cancel transfer</button></div></section>`;
        main.querySelector('[data-mem="canceltransfer2"]').addEventListener('click', () => doCancelTransfer((text) => showMember(id, text)));
      } catch (err) {
        btn.disabled = false;
        const code = err.code || '';
        out.textContent = /popup-closed|cancelled-popup/.test(code) ? 'You need to sign in with Google again to get a code.'
          : /popup-blocked/.test(code) ? 'Your browser blocked the Google sign-in window: allow pop-ups for this site and try again.'
          : /user-mismatch/.test(code) ? "That's a different Google account: sign in again as yourself."
            : /permission/.test(code) ? "Couldn't start it: sign in again and try within a few minutes, or the club's database rules need updating."
              : `Couldn't start it: ${code || err.message}`;
      }
    });
  }

  // On your profile: someone's handing ownership to you. Type the code they told you.
  async function transferForMe(u) {
    const t = await readTransfer(); // only the owner and the person it's for can read it
    return t && t.to === u.uid && R.transferState(t, Date.now()) === 'open' ? t : null;
  }
  function acceptPanel(t) {
    return `<form class="panel transfer" id="acceptOwner">
        <h2>Become the site's owner?</h2>
        <p>The owner is handing the Karaoke Club site over to you. As owner you can do everything, including making and removing admins. Type the code they told you (until ${esc(new Date(t.expiresMs).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}).</p>
        <label class="f">Code<input name="code" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="14" placeholder="XXXXX-XXXXX" required></label>
        <p class="bad" id="acMsg" role="status"></p>
        <div class="row"><button class="btn primary" type="submit">Accept ownership</button></div>
      </form>`;
  }
  function wireAccept(u) {
    const formEl = $('acceptOwner');
    formEl?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('acMsg'), code = R.cleanCode(formEl.code.value);
      if (!R.codeOk(code)) { out.textContent = `The code is ${R.CODE_LENGTH} letters and numbers, like XXXXX-XXXXX.`; return; }
      e.submitter && (e.submitter.disabled = true);
      try {
        await acceptTransfer(code, u.uid);
        formEl.outerHTML = '<p class="panel transfer">✓ You\'re now the owner of the Karaoke Club site. Reloading…</p>';
        setTimeout(() => location.reload(), 1500);
      } catch (err) {
        e.submitter && (e.submitter.disabled = false);
        out.textContent = /permission/.test(err.code || '') ? "That code didn't work: check it, or it may have expired or been cancelled. Ask for a new one." : `Couldn't accept: ${err.code || err.message}`;
      }
    });
  }

  // Delete a profile and every reference to it: check-ins at each event (and the check-in codes they used), their
  // songs in each event's queue (they become "Deleted user"), their event history, The Voice UBCO history kept for
  // their profile, anything an organizer added for them, then the profile itself. Organizers can, except the owner's (the rules).
  async function deleteMember(uid, m) {
    const stand = `deleted-${Math.random().toString(36).slice(2, 10)}`;
    const ops = []; // (batch) => void
    const events = await fs.getDocs(fs.collection(db, 'clubEvents'));
    for (const ev of events.docs) {
      const [ci, reqs] = await Promise.all([fs.getDoc(fs.doc(db, 'clubEvents', ev.id, 'checkins', uid)),
        fs.getDocs(fs.query(fs.collection(db, 'clubEvents', ev.id, 'requests'), fs.where('performers', 'array-contains', uid)))]);
      if (ci.exists()) ops.push((b) => b.delete(ci.ref));
      reqs.docs.forEach((r) => ops.push((b) => b.update(r.ref, L.scrubRequest(r.data(), uid, stand))));
    }
    const [att, codes] = await Promise.all([fs.getDocs(fs.collection(db, 'members', uid, 'attended')),
      fs.getDocs(fs.query(fs.collection(db, 'checkinTokens'), fs.where('usedBy', '==', uid)))]);
    att.docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
    codes.docs.forEach((d) => ops.push((b) => b.delete(d.ref)));
    if (m.email) {
      ops.push((b) => b.delete(fs.doc(db, 'pastRecords', m.email)));
      ops.push((b) => b.delete(fs.doc(db, 'invitedMembers', m.email)));
    }
    for (let i = 0; i < ops.length; i += 400) { // a batch holds up to 500 writes
      const b = fs.writeBatch(db);
      ops.slice(i, i + 400).forEach((op) => op(b));
      await b.commit();
    }
    await fs.deleteDoc(fs.doc(db, 'members', uid)); // last, so a failure part-way can be tried again from their page
  }

  // The details an organizer added for this person, if any (invitedMembers/{their email}); null if none
  async function inviteFor(email) {
    try { const d = await fs.getDoc(fs.doc(db, 'invitedMembers', email)); return d.exists() ? d.data() : null; } catch { return null; }
  }
  // Their photo, if the organizer added one, comes in place of their Google picture (they can still change it)
  const fromInvite = (i) => (i ? { first: i.first, last: i.last, phone: i.phone, instagram: i.instagram, ...(i.photo ? { photo: i.photo } : {}) } : {});
  // Check-ins made at the desk before they signed in (inviteCheckins/{email}) become theirs: checked in under their own
  // account (so they can request songs and vote), with the event in their history
  async function claimInviteCheckins(email, uid, who) {
    try {
      const d = await fs.getDoc(fs.doc(db, 'inviteCheckins', email));
      const evs = Object.entries(d.data()?.events || {});
      if (!evs.length) return;
      const b = fs.writeBatch(db);
      const already = await Promise.all(evs.map(([eid]) => fs.getDoc(fs.doc(db, 'clubEvents', eid, 'checkins', uid)).then((x) => x.exists()).catch(() => false)));
      for (const [k, [eid, x]] of evs.entries()) {
        if (x.id) b.delete(fs.doc(db, 'clubEvents', eid, 'checkins', x.id));
        if (already[k]) continue; // (checked in with a code just now)
        b.set(fs.doc(db, 'clubEvents', eid, 'checkins', uid), { first: who.first, last: who.last, at: fs.serverTimestamp(), by: 'invite' });
        b.set(fs.doc(db, 'members', uid, 'attended', eid), { name: x.name || '', date: x.date || '', at: fs.serverTimestamp(),
          ...(x.id ? { was: x.id } : {}), ...(x.place ? { place: x.place } : {}), ...(x.dressed ? { dressed: true } : {}) }); // (songs and prizes from before they signed in)
      }
      b.delete(d.ref);
      await b.commit();
    } catch (e) { console.warn('Couldn\'t move the desk check-ins over', e); }
  }
  const doneInvite = (email) => fs.deleteDoc(fs.doc(db, 'invitedMembers', email)).catch(() => {});

  return { showCheckin, showJoin, showProfile, importVoice, showMembers, showMember };
}
