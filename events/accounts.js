// Club accounts and check-in (event player, phase 2)
//   #checkin/ID   the check-in desk: a tablet signed in as an organizer. Guests type their name and tap themselves;
//                 new guests get a one-time QR code to sign up on their own phone (and are checked in when they finish).
//   ?join=CODE    a new guest's phone: sign in with Google, fill in the profile, checked in
//   /profile/     your profile: your details, the events you've been to, your Voice UBCO history
// Firestore: members/{uid} (+ attended/{eventId}), clubEvents/{id}/checkins/{uid}, checkinTokens/{code}, pastRecords/{email}
import * as L from './events-logic.js?v=6';
import { cropImage } from '../assets/crop.js?v=1';
import { ask, askText } from '../assets/ui.js?v=1';

const QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
let qrReady;
const loadQr = () => (qrReady ||= new Promise((res) => {
  document.head.append(Object.assign(document.createElement('script'), { src: QR_LIB, onload: () => res(true), onerror: () => res(false) }));
}));
function qrSvg(text) {
  if (!window.qrcode) return '';
  const q = window.qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

export function accounts(c) {
  // c: { fs, db, main, $, esc, user(), isOrganizer(), isOwner(), signInButton(text) }
  const { fs, db, main, $, esc } = c;
  const initials = (m) => esc(`${(m.first || '?')[0]}${(m.last || '')[0] || ''}`.toUpperCase());
  const avatar = (m, cls = 'avatar') => (m.photo ? `<img class="${cls}" src="${esc(L.bigPhoto(m.photo))}" alt="" referrerpolicy="no-referrer">` : `<span class="${cls} none" aria-hidden="true">${initials(m)}</span>`);
  const attendedDoc = (ev, extra) => ({ name: ev.name || '', date: ev.date || '', at: fs.serverTimestamp(), ...extra });

  // ---------------------------------------------------------------- the check-in desk
  let desk = null; // { id, ev, members, here: Map(uid -> checkin), timer }
  async function showCheckin(id) {
    clearTimeout(desk?.timer);
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the check-in desk…</span></p>';
    try {
      const [evSnap, mem, here] = await Promise.all([
        fs.getDoc(fs.doc(db, 'clubEvents', id)), fs.getDocs(fs.collection(db, 'members')), fs.getDocs(fs.collection(db, 'clubEvents', id, 'checkins'))]);
      if (!evSnap.exists()) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p><p><a class="btn" href="#">← Events</a></p>'; return; }
      desk = { id, ev: evSnap.data(), members: mem.docs.map((d) => ({ uid: d.id, ...d.data() })), here: new Map(here.docs.map((d) => [d.id, d.data()])) };
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load it: ${esc(e.code || e.message)}</p><p class="muted">If this says permission-denied, republish the Firestore rules.</p>`; return; }
    drawDesk();
  }
  function drawDesk(msg) {
    const d = desk;
    if (!location.hash.startsWith('#checkin/') || !d) return; // they left the desk
    document.body.classList.add('desk-mode'); // one screen, no scrolling
    main.innerHTML = `<div class="desk">
      <div class="desk-top"><a href="#" class="linkish">← Events</a><span class="muted">${esc(d.ev.name)} · <b>${d.here.size}</b> checked in</span></div>
      <h1>Welcome! 🎤</h1>
      <p class="desk-lede">Type your name to check in.</p>
      ${msg ? `<p class="desk-msg ${msg.bad ? 'bad' : ''}">${esc(msg.text)}</p>` : ''}
      <input type="search" id="deskSearch" class="desk-search" placeholder="Your first or last name" autocomplete="off" autocapitalize="words" spellcheck="false">
      <div class="desk-hits" id="deskHits"></div>
      <div class="desk-new"><button class="btn launch big" data-d="new">I'm new here (or can't find my name)</button></div>
      <details class="desk-here"><summary>Who's here (${d.here.size})</summary>
        <ul>${[...d.here.entries()].sort((a, b) => (b[1].at?.toMillis?.() || 0) - (a[1].at?.toMillis?.() || 0))
          .map(([uid, h]) => `<li data-uid="${esc(uid)}">${esc(`${h.first} ${h.last}`)} <span class="muted">${h.at?.toDate ? esc(h.at.toDate().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })) : ''}${h.by === 'qr' ? ' · new sign-up' : ''}</span>
            <button class="linkish" data-d="undo">Undo</button></li>`).join('') || '<li class="muted">No one yet.</li>'}</ul></details>
    </div>`;
    $('deskSearch').focus();
  }
  function drawHits() {
    const q = $('deskSearch')?.value || '', out = $('deskHits');
    if (!out) return;
    const hits = L.findMembers(desk.members, q);
    out.innerHTML = L.nameKey(q).length < 2 ? '' : hits.length
      ? hits.map((m) => `<button class="desk-hit" data-uid="${esc(m.uid)}">${avatar(m)}<b>${esc(L.shortName(m))}</b>
          ${desk.here.has(m.uid) ? '<small>✓ Checked in</small>' : L.memberComplete(m) ? '' : '<small>Needs to finish their profile</small>'}</button>`).join('')
      : '<p class="muted">No one by that name yet. Tap <b>I\'m new here</b> below.</p>';
  }
  function confirmHit(m) {
    if (desk.here.has(m.uid)) { drawDesk({ text: `${L.shortName(m)} is already checked in. Enjoy the show!` }); return; }
    if (!L.memberComplete(m)) { showQr(`Hi ${m.first}! Scan this to finish your profile`); return; }
    main.querySelector('.desk').innerHTML = `<div class="desk-confirm">${avatar(m, 'avatar big')}<h1>Is this you?</h1><p class="desk-lede"><b>${esc(m.first)} ${esc(m.last)}</b></p>
      <div class="row center"><button class="btn primary big" data-d="yes" data-uid="${esc(m.uid)}">Yes, check me in</button><button class="btn big" data-d="back">No, go back</button></div></div>`;
  }
  async function checkIn(m) {
    const batch = fs.writeBatch(db);
    batch.set(fs.doc(db, 'clubEvents', desk.id, 'checkins', m.uid), { first: m.first, last: m.last, at: fs.serverTimestamp(), by: 'desk' }); // guests can see this list: no emails in it
    batch.set(fs.doc(db, 'members', m.uid, 'attended', desk.id), attendedDoc(desk.ev));
    try {
      await batch.commit();
      desk.here.set(m.uid, { first: m.first, last: m.last, at: fs.Timestamp.now(), by: 'desk' });
      welcome(m.first);
    } catch (e) { drawDesk({ text: `Couldn't check in: ${e.code || e.message}`, bad: true }); }
  }
  function welcome(first) {
    main.querySelector('.desk').innerHTML = `<div class="desk-confirm"><div class="desk-big">🎉</div><h1>You're in, ${esc(first)}!</h1><p class="desk-lede">Enjoy the show.</p></div>`;
    desk.timer = setTimeout(() => drawDesk(), 3500);
  }
  // A one-time code for a new guest: they scan it, sign up on their phone, and this screen says when they're in
  async function showQr(title = 'Scan with your phone camera') {
    const box = main.querySelector('.desk');
    box.innerHTML = '<p class="muted">Making your code…</p>';
    const token = L.newToken();
    try {
      await Promise.all([loadQr(), fs.setDoc(fs.doc(db, 'checkinTokens', token), {
        eid: desk.id, eventName: desk.ev.name || '', createdAt: fs.serverTimestamp(), createdBy: c.user().email,
        expiresAt: fs.Timestamp.fromMillis(Date.now() + L.TOKEN_MINUTES * 60000), usedBy: null,
      })]);
    } catch (e) { drawDesk({ text: `Couldn't make a code: ${e.code || e.message}`, bad: true }); return; }
    const url = L.joinUrl(token, location.origin);
    box.innerHTML = `<div class="desk-confirm"><h1>${esc(title)}</h1>
      <div class="qr">${qrSvg(url) || `<p class="bad">The QR code didn't load. Type this on your phone: ${esc(url)}</p>`}</div>
      <ol class="desk-steps"><li>Open your phone's camera and point it at the code.</li><li>Sign in with Google and fill in a few details.</li><li>You're checked in, and this screen will say so.</li></ol>
      <p class="muted">The code works once and expires in ${L.TOKEN_MINUTES} minutes.</p>
      <button class="btn big" data-d="back">Cancel</button></div>`;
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
  main.addEventListener('input', (e) => { if (e.target.id === 'deskSearch') drawHits(); });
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
  const memberDoc = (data, isNew) => ({ ...data, updatedAt: fs.serverTimestamp(), ...(isNew ? { createdAt: fs.serverTimestamp() } : {}) });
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
      try { await finish(data, !member); if (invite) doneInvite(pre.email); } catch (err) {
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
      attended = as.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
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
        try { await fs.setDoc(fs.doc(db, 'members', u.uid), memberDoc(data, !member), { merge: true }); if (invite) await doneInvite(email); showProfile(); } catch (err) { msg.textContent = `Couldn't save: ${err.code || err.message}`; }
      });
      return;
    }
    const pastList = Object.values(past).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    main.innerHTML = `<div class="narrow profile">
      <div class="profile-head">${avatar(member, 'avatar big')}<div><h1>${esc(member.first)} ${esc(member.last)}</h1>
        <p class="muted">${esc(member.email)} · ${esc(member.phone)}${member.instagram ? ` · @${esc(member.instagram)}` : ''}</p>
        <button class="btn sm" data-p="edit">Edit details</button></div></div>
      <section class="panel"><h2>Events you've been to (${attended.length + pastList.length})</h2>
        <ul class="history">${attended.map((a) => `<li><b>${esc(a.name || 'Karaoke Club event')}</b><span class="muted">${esc(L.fmtDate(a.date))}</span></li>`).join('')}
          ${pastList.map((p) => `<li><b>${esc(p.event)}</b><span class="muted">${esc(L.fmtDate(p.date))}${p.role === 'singer' ? ` · sang “${esc(p.song)}”${p.artist ? ` by ${esc(p.artist)}` : ''}${p.place ? ` · <b class="prize">${L.ordinal(p.place)} place 🏆</b>` : ''}` : ''}</span></li>`).join('')}</ul>
        ${attended.length + pastList.length ? '' : '<p class="muted">None yet. Check in at the door at your next Karaoke Club event.</p>'}
        <p class="muted" style="font-size:14px">Songs you sing and prizes you win at club nights will show here too.</p></section>
      <p class="muted" style="font-size:14px">${member.promo ? "You're getting emails about future events." : "You're not getting emails about future events."} Change this in <a href="#" data-p="edit">Edit details</a>. To delete your profile, email <a href="mailto:karaokeclubsuo@gmail.com">karaokeclubsuo@gmail.com</a>.</p>
    </div>`;
  }
  main.addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]');
    if (!b) return;
    e.preventDefault();
    showProfile(b.dataset.p === 'edit');
  });

  // ---------------------------------------------------------------- The Voice UBCO history (owner, after a show)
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
  // Everyone with a profile, plus people an organizer added who haven't signed in yet (invitedMembers/{email})
  async function showMembers(msg) {
    document.title = 'Members | SUO Karaoke Club';
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading members…</span></p>';
    let list, invites;
    try {
      const [ms, is] = await Promise.all([fs.getDocs(fs.collection(db, 'members')), fs.getDocs(fs.collection(db, 'invitedMembers')).catch(() => ({ docs: [] }))]);
      list = ms.docs.map((d) => ({ uid: d.id, ...d.data() }));
      const have = new Set(list.map((m) => m.email));
      invites = is.docs.map((d) => ({ email: d.id, ...d.data(), invited: true }));
      // Someone who has since made their profile: their invite is done
      invites.filter((i) => have.has(i.email)).forEach((i) => fs.deleteDoc(fs.doc(db, 'invitedMembers', i.email)).catch(() => {}));
      invites = invites.filter((i) => !have.has(i.email));
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load the members: ${esc(e.code || e.message)}</p>`; return; }
    const all = [...list, ...invites].sort((a, b) => `${a.first} ${a.last}`.toLowerCase().localeCompare(`${b.first} ${b.last}`.toLowerCase()));
    const joined = (m) => (m.createdAt?.toDate ? L.fmtDate(m.createdAt.toDate().toISOString().slice(0, 10)) : '');
    const row = (m) => `<li class="mem-row${m.invited ? ' invited' : ''}" data-q="${esc(`${m.first} ${m.last} ${m.email} ${m.phone} ${m.instagram || ''}`.toLowerCase())}">
        ${avatar(m)}<div class="mem-who"><b>${esc(m.first)} ${esc(m.last)}</b>
          <span class="muted"><a href="mailto:${esc(m.email)}">${esc(m.email)}</a>${m.phone ? ` · ${esc(m.phone)}` : ''}${m.instagram ? ` · <a href="https://www.instagram.com/${encodeURIComponent(m.instagram)}/" target="_blank" rel="noopener">@${esc(m.instagram)}</a>` : ''}</span></div>
        <div class="mem-tags">${m.invited
          ? `<span class="tag soft">Hasn't signed in yet</span><button class="linkish" type="button" data-mem="uninvite" data-email="${esc(m.email)}">Remove</button>`
          : `${m.promo ? '<span class="tag soft">Emails OK</span>' : ''}${joined(m) ? `<span class="muted">Joined ${esc(joined(m))}</span>` : ''}`}</div></li>`;
    const promo = list.filter((m) => m.promo).length;
    main.innerHTML = `<div class="head-row"><div><h1>All members</h1><p class="muted" style="margin:0">${list.length} ${list.length === 1 ? 'person has' : 'people have'} a Karaoke Club profile · ${promo} want emails about events${invites.length ? ` · ${invites.length} added and waiting to sign in` : ''}. Only organizers see this page.</p></div>
        <div class="row"><button class="btn primary" type="button" data-mem="add">＋ Add member</button><a class="btn" href="#">← Events</a></div></div>
      ${msg ? `<p class="${msg.bad ? 'bad' : 'muted'}">${esc(msg.text)}</p>` : ''}
      <form class="panel mem-add" id="memAdd" hidden novalidate>
        <h2>Add a member</h2>
        <p class="muted" style="margin-top:0">They'll show here as "Hasn't signed in yet". The first time they sign in with this Google email, their profile is already filled in: they just accept the terms and privacy policy.</p>
        <div class="grid2">
          <label class="f">First name<input type="text" name="first" maxlength="40" required></label>
          <label class="f">Last name<input type="text" name="last" maxlength="40" required></label>
          <label class="f">Google email <small>the one they'll sign in with</small><input type="email" name="email" maxlength="120" autocapitalize="none" spellcheck="false" required></label>
          <label class="f">Phone number<input type="tel" name="phone" maxlength="20" inputmode="tel" placeholder="(250) 555-1234" required></label>
          <label class="f">Instagram <small>optional</small><input type="text" name="instagram" maxlength="40" autocapitalize="none" spellcheck="false" placeholder="@username"></label>
        </div>
        <p class="bad" id="memAddMsg" role="status"></p>
        <div class="row"><button class="btn primary" type="submit">Add member</button><button class="btn ghost" type="button" data-mem="cancel">Cancel</button></div>
      </form>
      <input id="memSearch" type="search" placeholder="Search by name, email, phone or Instagram" aria-label="Search members" style="width:100%;margin:6px 0 14px">
      <ul class="mem-list">${all.map(row).join('') || '<li class="muted">No one has made a profile yet.</li>'}</ul>
      <p class="muted" id="memNone" hidden>No one matches that.</p>`;
    $('memSearch').addEventListener('input', (e) => {
      const q = e.target.value.trim().toLowerCase();
      let shown = 0;
      main.querySelectorAll('.mem-row').forEach((li) => { li.hidden = !!q && !li.dataset.q.includes(q); if (!li.hidden) shown++; });
      $('memNone').hidden = !all.length || shown > 0;
    });
    const formEl = $('memAdd');
    main.querySelector('.head-row').addEventListener('click', (e) => {
      if (e.target.closest('[data-mem="add"]')) { formEl.hidden = false; formEl.first.focus(); }
    });
    formEl.addEventListener('click', (e) => { if (e.target.closest('[data-mem="cancel"]')) { formEl.reset(); formEl.hidden = true; } });
    formEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      const out = $('memAddMsg');
      const { data, errors } = L.cleanInvite({ first: formEl.first.value, last: formEl.last.value, email: formEl.email.value, phone: formEl.phone.value, instagram: formEl.instagram.value });
      if (!errors.length && list.some((m) => m.email === data.email)) errors.push(`${data.email} already has a profile.`);
      if (errors.length) { out.textContent = errors.join(' '); return; }
      e.submitter && (e.submitter.disabled = true);
      try {
        await fs.setDoc(fs.doc(db, 'invitedMembers', data.email), { ...data, addedBy: c.user()?.email || '', addedAt: fs.serverTimestamp() });
        showMembers({ text: `Added ${data.first} ${data.last}. Their profile is ready for them the first time they sign in with ${data.email}.` });
      } catch (err) {
        out.textContent = /permission/.test(err.code || '') ? "Couldn't save: the club's database rules need updating first (ask Brady)." : `Couldn't save: ${err.code || err.message}`;
        e.submitter && (e.submitter.disabled = false);
      }
    });
    main.querySelector('.mem-list').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-mem="uninvite"]');
      if (!b) return;
      if (!(await ask(`Remove ${b.dataset.email}? They can still make a profile themselves.`, { ok: 'Remove' }))) return;
      try { await fs.deleteDoc(fs.doc(db, 'invitedMembers', b.dataset.email)); showMembers({ text: 'Removed.' }); } catch (err) { showMembers({ text: `Couldn't remove: ${err.code || err.message}`, bad: true }); }
    });
  }

  // The details an organizer added for this person, if any (invitedMembers/{their email}); null if none
  async function inviteFor(email) {
    try { const d = await fs.getDoc(fs.doc(db, 'invitedMembers', email)); return d.exists() ? d.data() : null; } catch { return null; }
  }
  const fromInvite = (i) => (i ? { first: i.first, last: i.last, phone: i.phone, instagram: i.instagram } : {});
  const doneInvite = (email) => fs.deleteDoc(fs.doc(db, 'invitedMembers', email)).catch(() => {});

  return { showCheckin, showJoin, showProfile, importVoice, showMembers };
}
