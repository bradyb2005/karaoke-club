// The night itself at a regular event (event player, phase 3a): the song queue.
//   Guests (checked in): on the event's page, request a song (KaraFun's catalogue), alone or with others who are
//   checked in, see the queue and take back their own song.
//   Hosts: #host/ID, the live queue (drag to reorder, up now, done, remove), requests open/closed, and the performers.
//   KaraFun (phase 3b): on the Mac with KaraFun, the host page talks to events/tools/karafun-helper.py: Add all to
//   KaraFun, song lengths, and community lookups for guests' songs that aren't in KaraFun's main list.
//   Big screen (phase 3c): #screen/ID in a browser window on the projector, on the KaraFun Mac: Now playing / Up next,
//   between songs the logo, up next and a QR code, and pre-show slides if the host turns them on. The host page on that
//   Mac swaps the projector between KaraFun and the big screen through the helper (clubEventLive.screen).
//   Best performance voting (3c piece 2, vote-logic.js): when the host marks a singer's first solo song Done, checked-in
//   guests vote 1-10 on the event page for the event's voting time; judges (execs ticked in the event form) score each
//   voted song 0-10 on the same page; the host sees the scores on #host/ID's Scores tab; the big screen shows the vote.
//   Winner reveal (piece 3): from the Scores tab the host locks in the top 3 and steps the big screen through 3rd, 2nd
//   and 1st with The Voice's trophies, confetti and celebration song (celebrate.js).
//   Best dressed (phase 4): checked-in guests upload one outfit photo on the event page; the host shortlists them on
//   #host/ID's Best dressed tab and opens voting any time; guests pick one favourite; the winner gets a reveal slide.
// Order rules: queue-logic.js. Firestore: clubEvents/{id}/requests/{songKey}, clubEventLive/{id}, clubEvents/{id}/checkins,
//   clubEvents/{id}/lookups/{songKey}, karafunSongs/{songKey}, clubEvents/{id}/votes, /scores, /judges, /private/reveal,
//   /outfits, /dressedVotes, /feedback, /feedbackDone.
//   The big screen's look per event (its heading texts, sizes and layout) comes from the event form (screen-logic.js).
//   Feedback (phase 4 piece 3, feedback.js): #host/ID's Feedback tab opens the form after the night and sums up the answers.
import * as Q from './queue-logic.js?v=5';
import * as V from './vote-logic.js?v=4';
import { trophySvg, startConfetti, CELEBRATION } from './celebrate.js?v=1';
import * as L from './events-logic.js?v=9';
import { parseSongList, findSong, suggestFor } from '../the-voice/form-logic.js?v=5';
import { fbLive } from '../assets/fb.js?v=2';
import { toast, ask } from '../assets/ui.js?v=1';
import * as FB from './feedback.js?v=2';
import * as S from './screen-logic.js?v=1';

let songsP = null;
// KaraFun's main list plus the songs the KaraFun helper has found (community versions)
const loadSongs = (fs, db) => (songsP ||= Promise.all([
  fetch('/the-voice/karafun-songs.txt').then((r) => (r.ok ? r.text() : '')).then(parseSongList).catch(() => []),
  fs.getDocs(fs.collection(db, 'karafunSongs')).then((s) => s.docs.map((d) => d.data())).catch(() => []),
]).then(([list, found]) => Q.mergeSongs(list, found)));
const HELPER = `http://127.0.0.1:${Q.HELPER_PORT}`;
// Suggestion lists, like a search box: ↑/↓ highlight one, Enter picks it (or the first), Esc closes the list
function suggestKeys(e, ul) {
  if (!ul || ul.hidden || e.isComposing) return;
  const lis = [...ul.querySelectorAll('li[data-k]')];
  if (!lis.length) return;
  const i = ul._i ?? -1;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    ul._i = e.key === 'ArrowDown' ? (i + 1) % lis.length : i <= 0 ? lis.length - 1 : i - 1;
    lis.forEach((li, k) => li.classList.toggle('on', k === ul._i));
    lis[ul._i].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') { e.preventDefault(); lis[Math.max(0, i)].click(); }
  else if (e.key === 'Escape') ul.hidden = true;
}
const shortOf = (c) => `${c.first || ''}${c.last ? ` ${c.last[0].toUpperCase()}.` : ''}`.trim();
const msOf = (t) => (t?.toMillis ? t.toMillis() : Number(t) || Date.now());
// An outfit photo, made small enough to save (a JPEG data URL of at most V.PHOTO_MAX characters), not cropped
async function outfitPhoto(file) {
  const src = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; })
      .catch(() => { throw new Error(/heic|heif/i.test(file.type) || /\.hei[cf]$/i.test(file.name) ? 'This browser can\'t open iPhone HEIC photos. Take a screenshot of it and upload that, or try Safari.' : 'Couldn\'t open that photo. Try a JPEG or PNG.'); });
    for (const [max, q] of [[1000, 0.82], [820, 0.78], [680, 0.72], [540, 0.66]]) {
      const k = Math.min(1, max / Math.max(img.naturalWidth || max, img.naturalHeight || max));
      const c = Object.assign(document.createElement('canvas'), { width: Math.round((img.naturalWidth || max) * k), height: Math.round((img.naturalHeight || max) * k) });
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const url = c.toDataURL('image/jpeg', q);
      if (url.length <= V.PHOTO_MAX) return url;
    }
    throw new Error('That photo is too big, even made smaller.');
  } finally { URL.revokeObjectURL(src); }
}

export function night(c) {
  // c: { fs, db, main, $, esc, user(), isOrganizer() }
  const { fs, db, main, $, esc } = c;
  const songList = () => loadSongs(fs, db);
  let stops = [];
  const stop = () => {
    stops.forEach((f) => f()); stops = []; clearInterval(tick); tick = 0;
    main.onclick = main.oninput = main.onsubmit = main.onkeydown = main.onpointerdown = main.onpointermove = main.onpointerup = main.onpointercancel = null; // the host view's
  };
  let tick = 0;

  // Live: the requests, the live state and who's checked in, kept up to date while the page is open
  async function watch(eid, onChange) {
    const { lf, ldb } = await fbLive();
    const st = { reqs: [], live: {}, here: [], lookups: [], ready: 0 };
    const done = () => { if (st.ready >= 4) onChange(st); };
    const fail = (e) => { console.warn(e); main.querySelector('.night-err')?.replaceChildren(`Couldn't load the queue: ${e.code || e.message}`); };
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'requests'), (s) => { st.reqs = s.docs.map((d) => ({ id: d.id, ...d.data() })); if (!st.r) { st.r = 1; st.ready++; } done(); }, fail));
    stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEventLive', eid), (s) => { st.live = s.data() || {}; if (!st.l) { st.l = 1; st.ready++; } done(); }, fail));
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'checkins'), (s) => { st.here = s.docs.map((d) => ({ uid: d.id, ...d.data() })); if (!st.h) { st.h = 1; st.ready++; } done(); }, fail));
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'lookups'), (s) => { st.lookups = s.docs.map((d) => ({ id: d.id, ...d.data() })); if (!st.k) { st.k = 1; st.ready++; } done(); },
      (e) => { console.warn(e); if (!st.k) { st.k = 1; st.ready++; } done(); })); // lookups are extra: the queue works without them
    return { lf, ldb, st };
  }
  const nowReq = (reqs) => reqs.find((r) => r.status === 'now') || null;
  const closedWhy = (ev, st, times) => Q.requestsClosed({ open: !!st.live.requestsOpen, end: ev.end, date: ev.date, finishAt: times[times.length - 1] });

  // ---------------------------------------------------------------- guests, on the event's page
  async function guestPanel(eid, ev, box) {
    stop();
    if (!box || ev.format === 'voice') return;
    const u = c.user(), voting = !!ev.prizes?.performance;
    if (!u) { box.innerHTML = `<div class="night-card"><h2>Here tonight?</h2><p>Sign in to request a song${voting ? ' and vote' : ''} once you've checked in at the door.</p><button class="cta" data-a="signin">Sign in with Google</button></div>`; return; }
    const [inHere, judge] = await Promise.all([
      fs.getDoc(fs.doc(db, 'clubEvents', eid, 'checkins', u.uid)).then((d) => d.exists()).catch(() => false), // not checked in
      voting && u.email ? fs.getDoc(fs.doc(db, 'clubEvents', eid, 'judges', u.email.toLowerCase())).then((d) => (d.exists() ? d.data() : null)).catch(() => null) : null,
    ]);
    if (!inHere && !judge) { box.innerHTML = `<div class="night-card"><h2>Here tonight?</h2><p>Check in at the door to request songs${voting ? ' and vote' : ''}. Once you're in, reload this page.</p></div>`; return; }
    if (judge) { box.innerHTML = '<div id="judgeBox"></div><div id="guestBox"></div>'; judgePanel(eid, judge, box.querySelector('#judgeBox')); box = box.querySelector('#guestBox'); }
    if (!inHere) return;
    box.innerHTML = '<div class="night-card"><p>Loading the queue…</p><p class="night-err"></p></div>';
    const form = { song: '', artist: '', with: [], msg: '', busy: false };
    let songs = null, last = null;
    let live = null; // set once watch() returns (the vote card needs it)
    const myVote = { rid: null, score: null, stop: null, msg: '' }; // my vote on the song being voted on
    // Best dressed: my photo (undefined until loaded), the shortlist while voting is open, my pick
    const dressing = !!ev.prizes?.bestDressed, dz = { mine: undefined, short: [], pick: null, msg: '', busy: false, stopShort: null, shown: '' };
    live = await watch(eid, (st) => { last = st; draw(); });
    if (last) drawVote();
    if (dressing) {
      const { lf, ldb } = live;
      stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEvents', eid, 'outfits', u.uid), (d) => { dz.mine = d.exists() ? d.data() : null; drawDressed(); }, () => { dz.mine = null; drawDressed(); }));
      stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEvents', eid, 'dressedVotes', u.uid), (d) => { dz.pick = d.data()?.pick || null; drawDressed(); }, () => {}));
      stops.push(() => dz.stopShort?.());
    }
    songList().then((l) => { songs = l; });
    tick = setInterval(() => last && drawQueue(), 30000);

    // The form is only redrawn when it has to be (opened/closed, or forced), so live updates don't wipe what they're typing
    let shownWhy = null;
    function draw(force = false) {
      const st = last;
      const order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur, lens: Q.lensOf(st.reqs) });
      const why = closedWhy(ev, st, times);
      const mine = st.reqs.filter((r) => r.performers.includes(u.uid));
      const asked = st.lookups.filter((l) => l.by === u.uid && (l.status === 'pending' || l.status === 'none'));
      if (!box.querySelector('#reqCard')) box.innerHTML = '<div id="voteCard"></div><div id="dressCard"></div><div class="night-card" id="reqCard"></div><div id="mineCard"></div><div class="night-card" id="queueBox"></div>';
      drawVote(); drawDressed();
      if (force || why !== shownWhy) { shownWhy = why; box.querySelector('#reqCard').innerHTML = `
<h2>Request a song 🎤</h2>
        ${why === 'closed' ? '<p class="night-note">Song requests are closed right now.</p>'
          : why === 'full' ? '<p class="night-note">The queue is full for tonight: no more songs would fit before the end. Thanks for singing!</p>'
          : `<form id="reqForm" class="req-form" autocomplete="off">
          <label class="f">Song<input type="text" name="song" value="${esc(form.song)}" placeholder="Start typing a song title" required></label>
          <ul class="req-suggest" id="reqSuggest" hidden></ul>
          <label class="f">Artist<input type="text" name="artist" value="${esc(form.artist)}" placeholder="Original artist" required></label>
          <label class="f">Singing with <small>optional: people who are checked in</small><input type="text" name="who" placeholder="Type a name"></label>
          <ul class="req-suggest" id="whoSuggest" hidden></ul>
          <div class="chips">${form.with.map((w) => `<span class="chip">${esc(w.name)} <button type="button" data-g="unwith" data-uid="${esc(w.uid)}" aria-label="Remove ${esc(w.name)}">×</button></span>`).join('')}</div>
          <p class="night-msg" id="reqMsg" role="status">${form.msg}</p>
          <button class="cta" type="submit"${form.busy ? ' disabled' : ''}>Add to the queue</button></form>`}
        <p class="night-err"></p>`; }
      box.querySelector('#mineCard').innerHTML = `${mine.length || asked.length ? `<div class="night-card"><h2>Your songs</h2><ul class="q-list">${asked.map((l) => `<li><b>${esc(l.song)}</b> <span>${esc(l.artist)}</span>
          <small>${l.status === 'pending' ? '🔎 Checking KaraFun\'s community songs. If it\'s there, it goes in the queue by itself.'
            : `Not on KaraFun, sorry! Pick another song, or fill out our <a href="${Q.CUSTOM_KARAOKE_FORM}" target="_blank" rel="noopener noreferrer">custom karaoke request form</a> to sing it at a later event.`}</small>
          <button class="linkish" data-g="unask" data-id="${esc(l.id)}">${l.status === 'pending' ? 'Take it back' : 'OK'}</button></li>`).join('')}${mine.map((r) => {
        const i = order.findIndex((x) => x.id === r.id);
        return `<li><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span>${r.performers.length > 1 ? `<small>with ${esc(r.names.filter((n, k) => r.performers[k] !== u.uid).join(', '))}</small>` : ''}
          <small>${r.status === 'now' ? '🎤 On stage now!' : r.status === 'sung' ? '✓ Sung' : `#${i + 1} in line · about ${Q.fmtClock(times[i])}`}</small>
          ${r.status === 'queued' && r.by === u.uid ? `<button class="linkish" data-g="cancel" data-id="${esc(r.id)}">Take it back</button>` : ''}</li>`;
      }).join('')}</ul></div>` : ''}`;
      drawQueue();
    }
    function drawQueue() {
      const st = last, qb = box.querySelector('#queueBox');
      if (!qb) return;
      const order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur, lens: Q.lensOf(st.reqs) });
      qb.innerHTML = `<h2>Tonight's queue (${order.length})</h2>
        ${cur ? `<p class="now-line">🎤 Now: <b>${esc(cur.song)}</b> · ${esc(cur.names.join(' & '))}</p>` : ''}
        <ol class="q-list">${order.map((r, i) => `<li class="${r.performers.includes(u.uid) ? 'me' : ''}"><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span><small>${esc(r.names.join(' & '))} · ~${Q.fmtClock(times[i])}</small></li>`).join('') || '<li class="muted">No songs yet. Be the first!</li>'}</ol>`;
    }
    // ---- Voting: a card at the top while voting on a song is open (not for the singer's own song)
    function drawVote() {
      const el = box.querySelector('#voteCard');
      if (!el || !voting || !live) return;
      const vs = V.voteState(last.live.vote, Date.now()), r = vs.open && last.reqs.find((x) => x.id === vs.rid);
      if (vs.rid !== myVote.rid) { // listen to my vote on this song
        myVote.stop?.(); Object.assign(myVote, { rid: vs.rid, score: null, stop: null, msg: '' });
        if (vs.rid) myVote.stop = live.lf.onSnapshot(live.lf.doc(live.ldb, 'clubEvents', eid, 'votes', `${vs.rid}_${u.uid}`), (d) => { myVote.score = d.data()?.score ?? null; drawVote(); }, () => {});
      }
      if (!r) { el.innerHTML = ''; return; }
      const mine = r.performers.includes(u.uid);
      el.innerHTML = `<div class="night-card vote-card"><h2>${mine ? 'Nice one! 🎉' : 'Vote! 🗳️'}</h2>
        <p><b>${esc(r.names.join(' & '))}</b> sang <b>${esc(r.song)}</b>.${mine ? ' Everyone\'s voting on your song now.' : ' How was it, 1 to 10?'}</p>
        ${mine ? '' : `<div class="vote-btns">${Array.from({ length: 10 }, (_, i) => `<button type="button" data-g="vote" data-n="${i + 1}" class="${myVote.score === i + 1 ? 'on' : ''}">${i + 1}</button>`).join('')}</div>`}
        <p class="muted">${vs.left != null ? `<b class="vote-left">${V.clock(vs.left)}</b> left. ` : ''}${myVote.msg || (myVote.score ? `You voted ${myVote.score}. You can change it until voting closes.` : mine ? '' : 'Tap a number.')}</p></div>`;
    }
    const vt = setInterval(() => {
      if (!last) return;
      if (voting) {
        const vs = V.voteState(last.live.vote, Date.now()), el = box.querySelector('#voteCard .vote-left');
        if (el && vs.left != null) el.textContent = V.clock(vs.left);
        if (!vs.open && box.querySelector('#voteCard .vote-card')) drawVote(); // time's up
      }
      if (dressing) drawDressed(); // its clock (it only redraws when something changed)
    }, 1000);
    // ---- Best dressed: upload one photo of your outfit; when voting opens, pick a favourite from the shortlist
    const dressVs = () => { const d = last.live.dressed || {}; return V.voteState(d.open ? { rid: 'dressed', ...d } : null, Date.now()); };
    function drawDressed() {
      const el = box.querySelector('#dressCard');
      if (!el || !dressing || !live || !last || dz.mine === undefined) return;
      const d = last.live.dressed || {}, vs = dressVs(), { lf, ldb } = live;
      if (vs.open && !dz.stopShort) {
        dz.stopShort = lf.onSnapshot(lf.query(lf.collection(ldb, 'clubEvents', eid, 'outfits'), lf.where('shortlisted', '==', true)),
          (q) => { dz.short = q.docs.map((x) => ({ uid: x.id, ...x.data() })).sort((a, b) => msOf(a.at) - msOf(b.at)); drawDressed(); }, (e) => console.warn(e));
      } else if (!vs.open && dz.stopShort) { dz.stopShort(); dz.stopShort = null; dz.short = []; }
      const key = JSON.stringify([vs.open, vs.left, d.locked, dz.mine && [msOf(dz.mine.at), dz.mine.shortlisted], dz.short.map((o) => o.uid), dz.pick, dz.msg, dz.busy]);
      if (key === dz.shown) return;
      dz.shown = key;
      const head = '<h2>Best dressed 👗✨</h2>';
      if (vs.open) {
        const picked = dz.short.find((o) => o.uid === dz.pick);
        el.innerHTML = `<div class="night-card dress-card">${head}<p>Tap your favourite outfit.${vs.left != null ? ` <b>${V.clock(vs.left)}</b> left.` : ''}</p>
          <div class="dress-grid">${dz.short.map((o) => `<button type="button" class="dress-pick${dz.pick === o.uid ? ' on' : ''}" data-g="dpick" data-uid="${esc(o.uid)}"${o.uid === u.uid ? ' disabled' : ''}>
            <img src="${esc(o.photo)}" alt=""><span>${esc(o.name)}${o.uid === u.uid ? ' (you)' : ''}</span></button>`).join('') || '<p class="muted">Loading the shortlist…</p>'}</div>
          <p class="muted">${esc(dz.msg) || (picked ? `You picked ${esc(picked.name)}. You can change it until voting closes.` : '')}</p></div>`;
      } else if (d.locked) {
        el.innerHTML = `<div class="night-card dress-card">${head}<p class="muted">Best dressed voting is closed. The winner is revealed at the end of the night!</p></div>`;
      } else {
        el.innerHTML = `<div class="night-card dress-card">${head}
          <p>Upload one photo of your outfit. Only the hosts see it until they pick a shortlist; then everyone votes for their favourite.</p>
          ${dz.mine ? `<img class="dress-mine" src="${esc(dz.mine.photo)}" alt="Your outfit">${dz.mine.shortlisted ? '<p class="night-note">⭐ You\'re on the shortlist! (Changing your photo takes you off it until the hosts look again.)</p>' : ''}` : ''}
          <div class="row"><button type="button" class="cta" data-g="dup"${dz.busy ? ' disabled' : ''}>${dz.busy ? 'Saving…' : dz.mine ? 'Change photo' : 'Upload a photo'}</button>${dz.mine && !dz.busy ? '<button type="button" class="linkish" data-g="ddel">Remove it</button>' : ''}</div>
          ${dz.msg ? `<p class="night-msg">${esc(dz.msg)}</p>` : ''}</div>`;
      }
    }
    function uploadOutfit() {
      const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*' });
      input.onchange = async () => {
        const file = input.files?.[0];
        if (!file) return;
        Object.assign(dz, { busy: true, msg: '' }); drawDressed();
        try {
          const photo = await outfitPhoto(file), me = last.here.find((h) => h.uid === u.uid) || {};
          await live.lf.setDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'outfits', u.uid), { photo, name: (shortOf(me) || 'Guest').slice(0, 60), at: live.lf.serverTimestamp() });
          dz.msg = '✓ Saved. Only the hosts see it for now.';
        } catch (err) { dz.msg = /permission/.test(err.code || '') ? 'Best dressed voting has started, so photos can\'t change now.' : err.message || String(err); }
        dz.busy = false; drawDressed();
      };
      input.click();
    }
    stops.push(() => { clearInterval(vt); myVote.stop?.(); });
    const f = () => box.querySelector('#reqForm');
    function suggest(kind) {
      const el = box.querySelector(kind === 'song' ? '#reqSuggest' : '#whoSuggest'), fm = f();
      if (!el || !fm) return;
      let items = [];
      if (kind === 'song') items = songs?.length ? suggestFor(songs, fm.song.value).map((x) => ({ a: x.title, b: x.artist })) : [];
      else {
        const q = fm.who.value.trim().toLowerCase();
        items = q.length < 2 ? [] : last.here.filter((h) => h.uid !== u.uid && !form.with.some((w) => w.uid === h.uid)
          && `${h.first} ${h.last}`.toLowerCase().split(' ').some((w) => w.startsWith(q))).slice(0, 6).map((h) => ({ a: shortOf(h), uid: h.uid }));
      }
      el.innerHTML = items.map((x, k) => `<li data-k="${k}"><b>${esc(x.a)}</b>${x.b ? ` <span>${esc(x.b)}</span>` : ''}</li>`).join('');
      el._items = items; el._i = -1;
      el.hidden = !items.length;
    }
    box.addEventListener('keydown', (e) => {
      if (e.target.name === 'song') suggestKeys(e, box.querySelector('#reqSuggest'));
      else if (e.target.name === 'who') suggestKeys(e, box.querySelector('#whoSuggest'));
    });
    box.addEventListener('input', (e) => {
      if (!f()) return;
      if (e.target.name === 'song') { form.song = e.target.value; suggest('song'); }
      else if (e.target.name === 'artist') form.artist = e.target.value;
      else if (e.target.name === 'who') suggest('who');
    });
    box.addEventListener('click', async (e) => {
      const li = e.target.closest('.req-suggest li');
      if (li) {
        const ul = li.parentElement, x = ul._items[li.dataset.k];
        if (ul.id === 'reqSuggest') { form.song = x.a; form.artist = x.b; f().song.value = x.a; f().artist.value = x.b; }
        else if (form.with.length < Q.MAX_PERFORMERS - 1) { form.with.push({ uid: x.uid, name: x.a }); draw(true); return; }
        ul.hidden = true;
        return;
      }
      const b = e.target.closest('[data-g]');
      if (!b) return;
      if (b.dataset.g === 'dup') uploadOutfit();
      else if (b.dataset.g === 'ddel') {
        if (!await ask('Remove your best dressed photo?', { ok: 'Remove it', cancel: 'Keep it' })) return;
        try { await live.lf.deleteDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'outfits', u.uid)); dz.msg = ''; } catch (err) { toast(`Couldn't: ${err.code || err.message}`, 'bad'); }
      } else if (b.dataset.g === 'dpick') {
        const pick = b.dataset.uid;
        dz.pick = pick; dz.msg = ''; drawDressed();
        try { await live.lf.setDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'dressedVotes', u.uid), { pick, at: live.lf.serverTimestamp() }); }
        catch (err) { dz.msg = /permission/.test(err.code || '') ? 'Voting just closed, sorry!' : `Couldn't vote: ${err.code || err.message}`; drawDressed(); }
      } else if (b.dataset.g === 'vote') {
        const n = Number(b.dataset.n), rid = myVote.rid;
        myVote.score = n; myVote.msg = ''; drawVote();
        try { await live.lf.setDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'votes', `${rid}_${u.uid}`), { rid, uid: u.uid, score: n, at: live.lf.serverTimestamp() }); }
        catch (err) { myVote.msg = /permission/.test(err.code || '') ? 'Voting just closed, sorry!' : `Couldn't vote: ${esc(err.code || err.message)}`; drawVote(); }
      } else if (b.dataset.g === 'unwith') { form.with = form.with.filter((w) => w.uid !== b.dataset.uid); draw(true); }
      else if (b.dataset.g === 'unask') {
        try { await live.lf.deleteDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'lookups', b.dataset.id)); } catch (err) { toast(`Couldn't: ${err.code || err.message}`, 'bad'); }
      } else if (b.dataset.g === 'cancel') {
        if (!await ask('Take this song out of the queue?', { ok: 'Take it out', cancel: 'Keep it' })) return;
        try { await live.lf.deleteDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'requests', b.dataset.id)); } catch (err) { toast(`Couldn't: ${err.code || err.message}`, 'bad'); }
      }
    });
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.busy) return;
      const song = form.song.trim(), artist = form.artist.trim(), msg = box.querySelector('#reqMsg');
      if (!songs) songs = await songList();
      const hit = findSong(songs, song, artist), key = Q.songKey(hit?.title || song, hit?.artist || artist);
      const performers = [u.uid, ...form.with.map((w) => w.uid)];
      const problem = Q.requestProblem({ song, artist, performers, found: !!hit, taken: last.reqs.some((r) => r.id === key) });
      if (problem === 'not-found') return askKaraFun(song, artist, performers, msg);
      if (problem) { msg.textContent = problem; return; }
      form.song = song; form.artist = artist;
      const me = last.here.find((h) => h.uid === u.uid) || {};
      form.busy = true; msg.textContent = 'Adding…'; form.msg = '';
      try {
        await live.lf.setDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'requests', key), {
          song: hit.title, artist: hit.artist, performers, names: [shortOf(me) || 'You', ...form.with.map((w) => w.name)],
          by: u.uid, at: live.lf.serverTimestamp(), status: 'queued',
        });
        Object.assign(form, { song: '', artist: '', with: [], msg: `✓ “${esc(hit.title)}” is in the queue!`, busy: false });
      } catch (err) {
        form.busy = false;
        form.msg = /permission/.test(err.code || '') ? 'Someone just requested that song, or requests just closed. Pick another one!' : `Couldn't add it: ${esc(err.code || err.message)}`;
      }
      draw(true);
    });
    // Not in KaraFun's main list: ask the host's Mac to look among KaraFun's community songs (karafun-helper.py)
    async function askKaraFun(song, artist, performers, msg) {
      const key = Q.songKey(song, artist), step = Q.lookupStep({ key, reqs: last.reqs, lookups: last.lookups, uid: u.uid });
      const link = `<a href="${Q.CUSTOM_KARAOKE_FORM}" target="_blank" rel="noopener noreferrer">custom karaoke request form</a>`;
      if (step === 'taken') { msg.textContent = 'Someone has already asked for that song tonight. Pick another one!'; return; }
      if (step === 'none') { msg.innerHTML = `"${esc(song)}" by ${esc(artist)} isn't on KaraFun. Pick another song, or fill out our ${link} to sing it at a later event.`; return; }
      if (step === 'wait') { msg.textContent = `You have ${Q.MAX_PENDING_LOOKUPS} songs being checked already. Wait for those, or pick a song from the suggestions.`; return; }
      if (!await ask(`"${song}" by ${artist} isn't in KaraFun's main list. Check KaraFun's community songs for it? If it's there, it goes in the queue by itself (in your place in line); if not, you'll get a link to ask for a custom track.`, { ok: 'Check KaraFun', cancel: 'Let me fix the spelling' })) return;
      const me = last.here.find((h) => h.uid === u.uid) || {};
      try {
        await live.lf.setDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'lookups', key), {
          song: song.slice(0, 200), artist: artist.slice(0, 200), performers, names: [shortOf(me) || 'You', ...form.with.map((w) => w.name)],
          by: u.uid, at: live.lf.serverTimestamp(), status: 'pending',
        });
        Object.assign(form, { song: '', artist: '', with: [], msg: `🔎 Checking KaraFun for “${esc(song)}”. See Your songs below.` });
      } catch (err) {
        form.msg = /permission/.test(err.code || '') ? 'Someone just asked for that song, or requests just closed.' : `Couldn't ask: ${esc(err.code || err.message)}`;
      }
      draw(true);
    }
  }

  // ---------------------------------------------------------------- judges, on the event's page
  // Club execs ticked as judges in the event form (clubEvents/{eid}/judges/{email}): each voted song (a singer's first
  // solo song, from when it starts) with a 0-10 score and a note. They can skip any song. Only they and the hosts see it.
  async function judgePanel(eid, judge, el) {
    const { lf, ldb } = await fbLive();
    const st = { reqs: [], live: {}, mine: new Map(), ready: 0 }, drafts = new Map(), msgs = new Map();
    let shown = '';
    const sref = (rid) => lf.doc(ldb, 'clubEvents', eid, 'scores', `${rid}_${judge.id}`);
    const fail = (e) => { console.warn(e); el.innerHTML = `<div class="night-card"><p class="bad">Couldn't load the judging: ${esc(e.code || e.message)}</p></div>`; };
    const ready = (k) => { if (!st[k]) { st[k] = 1; st.ready++; } if (st.ready >= 3) draw(); };
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'requests'), (q) => { st.reqs = q.docs.map((d) => ({ id: d.id, ...d.data() })); ready('r'); }, fail));
    stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEventLive', eid), (d) => { st.live = d.data() || {}; ready('l'); }, fail));
    stops.push(lf.onSnapshot(lf.query(lf.collection(ldb, 'clubEvents', eid, 'scores'), lf.where('jid', '==', judge.id)),
      (q) => { st.mine = new Map(q.docs.map((d) => [d.data().rid, d.data()])); ready('s'); }, fail));
    function stateText(rid) {
      const m = st.mine.get(rid);
      return msgs.get(rid) || (m ? `✓ Saved: ${V.fmtScore(m.score)}${m.note ? ' with a note' : ''}` : 'Not scored yet. Leave it blank to skip this one.');
    }
    function draw() {
      const list = [...(st.live.voted || [])].reverse().map((rid) => st.reqs.find((r) => r.id === rid)).filter(Boolean); // newest first
      const key = JSON.stringify(list.map((r) => [r.id, r.status]));
      if (key !== shown) {
        shown = key;
        el.innerHTML = `<div class="night-card judge-card"><h2>Judging tonight 🎙️</h2>
          <p class="muted">Hi ${esc(judge.name || 'judge')}! Score each singer's first solo song from 0 to 10 (halves are fine), with a note if you like. Skip any song by leaving it blank. Only you and the hosts see your scores.</p>
          ${list.map((r) => { const m = st.mine.get(r.id), d = drafts.get(r.id) || {}; return `<form class="judge-song${r.status === 'now' ? ' now' : ''}" data-rid="${esc(r.id)}">
            <div><b>${esc(r.names.join(' & '))}</b> <span class="muted">${esc(r.song)} · ${esc(r.artist)}${r.status === 'now' ? ' · 🎤 on stage' : ''}</span></div>
            <div class="j-row"><input name="score" inputmode="decimal" autocomplete="off" placeholder="0-10" aria-label="Score" value="${esc(d.score ?? (m ? m.score : ''))}">
              <textarea name="note" maxlength="${V.NOTE_MAX}" rows="1" placeholder="Note (optional)">${esc(d.note ?? m?.note ?? '')}</textarea>
              <button class="btn sm primary" type="submit">Save</button></div>
            <small class="j-state">${esc(stateText(r.id))}</small></form>`; }).join('') || '<p class="muted">No songs to score yet. Each singer\'s first solo song shows here when it starts.</p>'}</div>`;
      } else el.querySelectorAll('.judge-song').forEach((fm) => { fm.querySelector('.j-state').textContent = stateText(fm.dataset.rid); });
    }
    el.addEventListener('input', (e) => {
      const fm = e.target.closest('.judge-song');
      if (!fm) return;
      drafts.set(fm.dataset.rid, { score: fm.score.value, note: fm.note.value });
      msgs.set(fm.dataset.rid, 'Not saved yet.');
      fm.querySelector('.j-state').textContent = stateText(fm.dataset.rid);
    });
    el.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fm = e.target.closest('.judge-song'), rid = fm.dataset.rid, score = V.parseScore(fm.score.value), note = fm.note.value.trim().slice(0, V.NOTE_MAX);
      const say = (t) => { msgs.set(rid, t); fm.querySelector('.j-state').textContent = stateText(rid); };
      if (score === null) { say('The score should be a number from 0 to 10.'); return; }
      say('Saving…');
      try {
        if (score === '') { if (st.mine.has(rid)) await lf.deleteDoc(sref(rid)); }
        else await lf.setDoc(sref(rid), { rid, jid: judge.id, uid: c.user().uid, score, note, at: lf.serverTimestamp() });
        drafts.delete(rid); msgs.delete(rid);
        if (score === '') msgs.set(rid, 'Skipped.');
        draw();
      } catch (err) { say(`Couldn't save: ${err.code || err.message}`); }
    });
  }

  // ---------------------------------------------------------------- hosts: #host/ID
  async function showHost(eid, tab = sessionStorage.getItem(`hostTab:${eid}`) || 'queue') {
    stop();
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the night…</span></p><p class="night-err bad"></p>';
    let ev;
    try { ev = (await fs.getDoc(fs.doc(db, 'clubEvents', eid))).data(); } catch (e) { main.innerHTML = `<p class="bad">${esc(e.code || e.message)}</p>`; return; }
    if (!ev) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p>'; return; }
    if (!location.hash.startsWith('#host/')) return; // they left while it loaded
    c.theme(ev); // the night's pages in the event's own colours, fonts and logo
    let last = null, dragging = null;
    // The host's own "Add a song" form (for anyone checked in), and in test mode, pretend guests to play with.
    // It's drawn once and kept, so live updates don't wipe what's being typed.
    const add = { song: '', artist: '', who: [], msg: '' };
    let songs = null;
    songList().then((l) => { songs = l; });
    const nameOf = (uid) => { const h = last.here.find((x) => x.uid === uid); return h ? shortOf(h) : '?'; };
    function drawAdd() {
      const el = $('hostAdd');
      el.dataset.drawn = '1';
      el.innerHTML = `<h2>Add a song</h2><p class="hint">For anyone who's checked in. Hosts can add songs even when requests are closed.</p>
        ${ev.testing ? `<div class="row" style="margin-bottom:12px"><button type="button" class="btn sm launch" data-h="fake" data-n="1">Add a test guest</button>
          <button type="button" class="btn sm launch" data-h="fake" data-n="5">Add 5 test guests</button>
          <span class="muted">Pretend people, no Google account. <b>Clear test data</b> removes them.</span></div>` : ''}
        <form id="hostAddForm" class="req-form" autocomplete="off">
          <div class="grid2"><label class="f">Song<input type="text" name="song" value="${esc(add.song)}" placeholder="Start typing a song title"></label>
            <label class="f">Artist<input type="text" name="artist" value="${esc(add.artist)}"></label></div>
          <ul class="req-suggest" id="hostSuggest" hidden></ul>
          <div><b class="f">Who's singing</b> <small class="muted">tap up to ${Q.MAX_PERFORMERS}; the first one tapped requested it</small><div class="pick-who" id="hostWho"></div></div>
          <p class="night-msg" id="hostAddMsg" role="status">${add.msg}</p>
          <button class="btn primary" type="submit">Add to the queue</button></form>`;
      drawWho();
    }
    function drawWho() {
      const el = $('hostWho');
      if (!el) return;
      add.who = add.who.filter((u) => last.here.some((h) => h.uid === u));
      const counts = new Map();
      last.reqs.forEach((r) => r.performers.forEach((x) => counts.set(x, (counts.get(x) || 0) + 1)));
      el.innerHTML = [...last.here].sort((a, b) => shortOf(a).localeCompare(shortOf(b))).map((h) => {
        const i = add.who.indexOf(h.uid);
        return `<button type="button" class="who-chip ${i >= 0 ? 'on' : ''}" data-h="who" data-uid="${esc(h.uid)}">${i >= 0 ? `<i>${i + 1}</i>` : ''}${esc(shortOf(h))}${h.test ? ' 🧪' : ''}${counts.get(h.uid) ? ` <small>${counts.get(h.uid)}♪</small>` : ''}</button>`;
      }).join('') || '<span class="muted">No one is checked in yet.</span>';
    }
    const FIRST = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Riley', 'Casey', 'Morgan', 'Jamie', 'Avery', 'Quinn', 'Charlie', 'Drew', 'Skyler', 'Rowan', 'Emerson', 'Harper', 'Kai', 'Reese', 'Sage', 'Parker'];
    const LAST = ['Test', 'Testerson', 'Sample', 'Demo', 'Mockingbird', 'Pretend', 'Example', 'Trial'];
    async function addFakes(n) {
      const lf = live.lf, batch = lf.writeBatch(live.ldb);
      for (let i = 0; i < n; i++) {
        const uid = `test-${crypto.randomUUID().slice(0, 8)}`;
        batch.set(lf.doc(live.ldb, 'clubEvents', eid, 'checkins', uid), {
          first: FIRST[Math.floor(Math.random() * FIRST.length)], last: LAST[Math.floor(Math.random() * LAST.length)], at: lf.serverTimestamp(), by: 'test', test: true });
      }
      await batch.commit();
    }
    async function addSong() {
      const msg = $('hostAddMsg'), fm = $('hostAddForm');
      add.song = fm.song.value.trim(); add.artist = fm.artist.value.trim();
      if (!songs) songs = await songList();
      const hit = findSong(songs, add.song, add.artist), key = hit && Q.songKey(hit.title, hit.artist);
      const problem = !add.who.length ? 'Tap who\'s singing.' : Q.requestProblem({ song: add.song, artist: add.artist, performers: add.who, found: !!hit, taken: !!key && last.reqs.some((r) => r.id === key) });
      if (problem === 'not-found') { msg.textContent = `“${add.song}” by ${add.artist} isn't in KaraFun's catalogue.`; return; }
      if (problem) { msg.textContent = problem; return; }
      await live.lf.setDoc(ref(key), { song: hit.title, artist: hit.artist, performers: add.who, names: add.who.map(nameOf), by: c.user().uid, at: live.lf.serverTimestamp(), status: 'queued' });
      Object.assign(add, { song: '', artist: '', who: [], msg: `✓ Added “${esc(hit.title)}”.` });
      drawAdd();
    }
    main.oninput = (e) => {
      const fm = e.target.closest('#hostAddForm');
      if (!fm) return;
      if (e.target.name === 'song') {
        const el = $('hostSuggest'), items = songs?.length ? suggestFor(songs, e.target.value) : [];
        el.innerHTML = items.map((x, k) => `<li data-k="${k}"><b>${esc(x.title)}</b> <span>${esc(x.artist)}</span></li>`).join('');
        el._items = items; el._i = -1; el.hidden = !items.length;
      }
    };
    main.onkeydown = (e) => { if (e.target.name === 'song' && e.target.closest('#hostAddForm')) suggestKeys(e, $('hostSuggest')); };
    main.onsubmit = (e) => { if (e.target.id === 'hostAddForm') { e.preventDefault(); addSong().catch((ex) => { $('hostAddMsg').textContent = `Couldn't add it: ${ex.code || ex.message}`; }); } };
    const L12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
    const members = new Map(); // uid -> profile (for the Performers tab)
    let live = null;
    const ref = (id) => live.lf.doc(live.ldb, 'clubEvents', eid, 'requests', id);
    const lookupRef = (id) => live.lf.doc(live.ldb, 'clubEvents', eid, 'lookups', id);
    const liveRef = () => live.lf.doc(live.ldb, 'clubEventLive', eid);
    const slides = Q.preshowSlides(ev); // the big screen's pre-show slides
    // Best performance voting (vote-logic.js): every vote and judge score, for the On stage box and the Scores tab
    const voting = !!ev.prizes?.performance, judges = V.cleanJudges(ev.judges), sc = { votes: [], scores: [], lock: {}, outfits: [], dvotes: [], feedback: [] };
    const dressing = !!ev.prizes?.bestDressed, voters = () => new Set(last.here.map((h) => h.uid));
    const shortlist = () => sc.outfits.filter((o) => o.shortlisted);
    const dressedRank = () => V.dressedRanking(shortlist(), V.dressedCounts(sc.dvotes, shortlist(), voters()));
    const dressVs = (st) => { const d = st.live.dressed || {}; return V.voteState(d.open ? { rid: 'dressed', ...d } : null, Date.now()); };
    const revealRef = () => live.lf.doc(live.ldb, 'clubEvents', eid, 'private', 'reveal');
    const nameOfRid = (rid) => { const r = last.reqs.find((x) => x.id === rid); return r ? r.names.join(' & ') : '?'; };
    const votesOf = (rid) => V.voteCounts(sc.votes, rid, new Set(last.here.map((h) => h.uid))).reduce((a, b) => a + b, 0);
    const scoreOf = (rid) => V.scoreFor(rid, { ...sc, judges, voting: ev.voting, voters: new Set(last.here.map((h) => h.uid)) });
    // The live-doc change when a song ends: voting on it opens (a singer's first solo song)
    function voteOnEnd(r, st, upd) {
      if (!voting || !r || V.voteFor(r, st.reqs, st.live.voted || []) !== 'ok') return upd;
      const ends = V.voteEnds(V.cleanVoting(ev.voting).secs, Date.now()), lf = live.lf;
      return { ...upd, voted: lf.arrayUnion(r.id), vote: { rid: r.id, open: true, endsAt: ends ? lf.Timestamp.fromMillis(ends) : null, at: lf.serverTimestamp() } };
    }

    // ---- KaraFun on this computer (events/tools/karafun-helper.py). Only after a host connects it on this computer
    // (remembered), so tablets at the door never ask for local network access.
    const kf = { on: localStorage.getItem('kfHelper') === '1', ok: null, seq: 0, st: null, sent: new Set(), err: '', shown: '', toRemove: [] };
    const helperCmd = () => `cd ~/Downloads && curl -fsSLO ${location.origin}/the-voice/tools/now-playing.py && curl -fsSLO ${location.origin}/events/tools/karafun-helper.py && python3 karafun-helper.py`;
    async function helperPost(path, songs) {
      const r = await fetch(HELPER + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ songs }) });
      if (!r.ok) throw new Error(`the KaraFun helper said ${r.status}`);
    }
    const kfBusy = () => new Set([...(kf.st?.todo || []), kf.st?.busy].filter((j) => j && j.kind === 'queue').map((j) => j.id));
    let kfTimer = 0;
    async function pollHelper() {
      clearTimeout(kfTimer);
      if (!kf.on || !location.hash.startsWith('#host/')) return;
      if (!last || !live) { kfTimer = setTimeout(pollHelper, 500); return; } // the queue hasn't loaded yet
      try {
        const st = await (await fetch(`${HELPER}/status?since=${kf.seq}`, { signal: AbortSignal.timeout(2500) })).json();
        if (st.helper !== 'events') throw new Error('not the event helper');
        if (st.seq < kf.seq) kf.seq = 0; // the helper was restarted: start counting again
        kf.ok = true; kf.st = st;
        for (const res of st.results) await applyResult(res);
        kf.seq = Math.max(kf.seq, st.seq);
        await sendScreen();
        await sendLookups();
        await sendRemovals();
        await autoSync();
      } catch { kf.ok = false; kf.st = null; }
      const shown = JSON.stringify([kf.ok, kf.st && [kf.st.running, kf.st.busy, kf.st.todo.length, kf.st.fake, kf.st.kfq], kf.err, kf.syncErr, kf.scrErr]);
      if (shown !== kf.shown) { kf.shown = shown; draw(); }
      kfTimer = setTimeout(pollHelper, kf.ok ? 2000 : 8000);
    }
    stops.push(() => clearTimeout(kfTimer));
    // What the helper did: save the song's length (and community finds) for every event, mark the request, and turn
    // finished lookups into requests (or tell the guest it isn't on KaraFun)
    async function applyResult(res) {
      const lf = live.lf, info = Q.songInfo(res), warn = (e) => console.warn(e);
      if (info) await lf.setDoc(lf.doc(live.ldb, 'karafunSongs', res.id), { ...info, at: lf.serverTimestamp() }, { merge: true }).catch(warn);
      if (res.kind === 'sync' || res.kind === 'remove') { kf.syncErr = res.ok ? '' : String(res.error || ''); return; }
      if (res.kind === 'screen') { kf.scrErr = res.ok ? '' : String(res.error || ''); return; }
      if (res.kind === 'queue') {
        if (!last.reqs.some((r) => r.id === res.id)) return;
        await lf.updateDoc(ref(res.id), res.ok ? { kf: lf.serverTimestamp(), kfErr: lf.deleteField(), kfTitle: String(res.title || res.song).slice(0, 200), ...(info?.secs ? { secs: info.secs } : {}) }
          : { kfErr: String(res.error || 'Failed').slice(0, 300) }).catch(warn);
        return;
      }
      if (res.error) { kf.err = `Couldn't check “${res.song}”: ${res.error}`; return; }
      const l = last.lookups.find((x) => x.id === res.id);
      if (!l || l.status !== 'pending') return;
      const x = Q.lookupRequest(l, res, last.reqs), batch = lf.writeBatch(live.ldb);
      if (x.req) batch.set(ref(l.id), x.req);
      batch.update(lookupRef(l.id), { status: x.status, msg: String(res.msg || '').slice(0, 300) });
      await batch.commit().catch(warn);
    }
    // The projector: KaraFun or the big screen (clubEventLive.screen), told to the helper once per change, on this Mac only
    const scrKey = `kfScreen:${eid}`;
    async function sendScreen() {
      if (!kf.ok || !kf.st?.screen || !last) return;
      const s = last.live.screen, cmd = Q.screenCmd(s, localStorage.getItem(scrKey));
      if (!cmd) return;
      localStorage.setItem(scrKey, s.id); // first, so a second host tab on this Mac doesn't send it too
      const r = await fetch(`${HELPER}/screen`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ cmd }) });
      if (!r.ok) throw new Error(`the KaraFun helper said ${r.status}`);
    }
    async function sendLookups() {
      const want = last.lookups.filter((l) => l.status === 'pending' && !kf.sent.has(l.id));
      if (!want.length) return;
      want.forEach((l) => kf.sent.add(l.id));
      await helperPost('/lookup', want.map((l) => ({ id: l.id, song: l.song, artist: l.artist })));
    }
    // KaraFun's queue follows the site's order: when the site's order of songs in KaraFun changes (a drag, Up now, a new
    // song slotting in) and KaraFun's doesn't match, the helper moves them. Once per change, so a failed try doesn't loop.
    const kfWant = () => Q.kfWant(Q.queueOrder(last.reqs), nowReq(last.reqs));
    const syncing = () => [...(kf.st?.todo || []), kf.st?.busy].some((j) => j?.kind === 'sync');
    async function autoSync() {
      const q = kf.st?.kfq, want = kfWant(), sig = JSON.stringify(want.map((w) => w.id));
      if (!q?.rows || syncing() || sig === kf.syncSig) return;
      kf.syncSig = sig;
      if (!Q.kfCheck(want, q).inOrder) await helperPost('/sync', want);
    }
    // Songs that were in KaraFun and are gone from the queue here: take them out of KaraFun too (sent once connected)
    let tracked = null;
    function trackGone(st) {
      if (tracked) Q.kfGone(tracked, st.reqs).forEach((x) => { if (!kf.toRemove.some((y) => y.id === x.id)) kf.toRemove.push(x); });
      tracked = Q.kfTracked(st.reqs);
      if (kf.toRemove.length && kf.ok) sendRemovals().catch((e) => console.warn(e));
    }
    async function sendRemovals() {
      const list = kf.toRemove.splice(0);
      if (list.length) await helperPost('/remove', list);
    }
    async function toKaraFun(only) {
      const list = Q.toKaraFun(Q.queueOrder(last.reqs), nowReq(last.reqs), kfBusy()).filter((x) => !only || x.id === only);
      if (!list.length) { toast('Everything in the queue is already in KaraFun.'); return; }
      await helperPost('/queue', list);
      pollHelper();
    }
    // Requests without a length: use the one saved from an earlier time the song was in KaraFun (any event)
    const lenChecked = new Set();
    function fillLens(st) {
      for (const r of st.reqs) {
        if (!live || r.status === 'sung' || r.secs > 0 || lenChecked.has(r.id)) continue;
        lenChecked.add(r.id);
        fs.getDoc(fs.doc(db, 'karafunSongs', r.id)).then((d) => { const secs = d.data()?.secs; if (secs > 0) return live.lf.updateDoc(ref(r.id), { secs }); }).catch(() => {});
      }
    }
    async function downloadCommunity() {
      const snap = await fs.getDocs(fs.collection(db, 'karafunSongs'));
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([Q.communityTxt(snap.docs.map((d) => d.data()))], { type: 'text/plain' }));
      a.download = 'karafun-community-songs.txt';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    }
    function kfHtml(order, cur) {
      const todo = Q.toKaraFun(order, cur, kfBusy()).length, pend = last.lookups.filter((l) => l.status === 'pending');
      let body;
      if (!kf.on) {
        body = `<p class="muted">On the Mac that runs KaraFun: add the queue to KaraFun, get song lengths for better queue times, and check KaraFun's community songs for guests' songs that aren't in its main list.</p>
          <button class="btn sm" data-h="kfon">Connect to KaraFun on this computer</button>`;
      } else if (!kf.ok) {
        body = `<p class="${kf.ok === false ? 'bad' : 'muted'}">${kf.ok === false ? 'The KaraFun helper isn\'t running on this computer.' : 'Looking for the KaraFun helper…'}</p>
          <p class="hint">Open Terminal on this Mac, paste this and press Return. The first time, switch on Terminal in System Settings › Privacy & Security › Accessibility. If the browser asks to reach devices on your local network, allow it.</p>
          <pre class="cmd"><code>${esc(helperCmd())}</code></pre>
          <div class="row"><button class="btn sm" data-h="kfcopy">Copy command</button><button class="linkish" data-h="kfoff">Not this computer</button></div>`;
      } else {
        const st = kf.st;
        body = `<p class="muted">✓ Connected${st.fake ? ' (fake KaraFun, for testing)' : ''}. ${st.running ? '' : '<b class="bad">KaraFun isn\'t open.</b> '}${st.busy ? `Working on “${esc(st.busy.song)}”${st.todo.length ? ` (${st.todo.length} more)` : ''}…` : ''}</p>
          <div class="row"><button class="btn primary" data-h="kfall"${todo ? '' : ' disabled'}>Add all to KaraFun${todo ? ` (${todo})` : ''}</button><button class="linkish" data-h="kfoff">Disconnect</button></div>
          <p class="hint">Adds the songs not in KaraFun yet, in queue order, with the singers' names. After that, KaraFun's queue follows this page: move songs here, not in KaraFun. While a song plays, KaraFun's #1 is left alone.</p>
          ${st.screen ? '' : '<p class="bad">This helper is from before the big screen: stop it (Ctrl+C in Terminal) and paste the command again, so this page can swap the projector between KaraFun and the big screen.</p>'}
          ${kfOrderHtml()}`;
      }
      const looks = pend.map((l) => `<li><b>${esc(l.song)}</b> <span>${esc(l.artist)}</span><small>${esc((l.names || []).join(' & '))} · ${kf.ok ? (kf.sent.has(l.id) ? 'checking KaraFun…' : 'waiting') : 'waiting for the KaraFun Mac'}</small>
          <span class="row"><button class="linkish" data-h="kfretry" data-id="${esc(l.id)}">Check again</button><button class="linkish" data-h="kfnone" data-id="${esc(l.id)}">Not on KaraFun</button><button class="linkish danger" data-h="kfdrop" data-id="${esc(l.id)}">Remove</button></span></li>`).join('');
      return `<section class="panel kf-panel"><h2>KaraFun</h2>${body}${kf.err ? `<p class="bad">${esc(kf.err)}</p>` : ''}
        ${pend.length ? `<h3>Guests' songs to check (${pend.length})</h3><p class="hint">Not in KaraFun's main list. The helper looks among KaraFun's community songs: found ones join the queue in the guest's place in line.</p><ul class="q-list">${looks}</ul>` : ''}
        <p><button class="linkish" data-h="kftxt">Download the community songs found so far (.txt)</button></p></section>`;
    }
    function kfOrderHtml() {
      const q = kf.st?.kfq;
      if (!q) return '';
      if (q.error) return `<p class="bad">Can't read KaraFun's queue: ${esc(q.error)}</p>`;
      const want = kfWant(), c = Q.kfCheck(want, q), busy = syncing();
      const done = new Set(last.reqs.filter((r) => r.status === 'sung').map((r) => r.kfTitle || r.song));
      const extra = c.extra.filter((x) => !done.has(x.title));
      c.missing = c.missing.filter((w) => w.id !== nowReq(last.reqs)?.id); // the song on stage: KaraFun may have finished it already // songs already sung here: KaraFun keeps them until they're played
      const n = want.length - c.missing.length; // tonight's songs that are in KaraFun
      return `<p class="${c.inOrder ? 'muted' : 'bad'}">${busy ? 'Putting KaraFun\'s queue in this order…' : !n ? 'None of tonight\'s songs are in KaraFun yet.'
          : c.inOrder ? `✓ KaraFun has tonight's ${n === 1 ? 'song' : `${n} songs`} in the same order as this page.`
          : '⚠ KaraFun\'s queue is in a different order.'}${!c.inOrder && !busy ? ' <button class="btn sm" data-h="kfsync">Fix KaraFun\'s order</button>' : ''}</p>
        ${kf.syncErr ? `<p class="bad">${esc(kf.syncErr)}</p>` : ''}
        ${c.missing.length ? `<p class="bad">Not in KaraFun's queue any more: ${c.missing.map((w) => `${esc(w.title)} <button class="linkish" data-h="kfre" data-id="${esc(w.id)}">Add again</button>`).join(', ')}</p>` : ''}
        ${extra.length ? `<p class="hint">Also in KaraFun's queue, but not in tonight's queue${n ? ' (they stay after tonight\'s songs)' : ''}: ${extra.map((x) => `${esc(x.title)}${x.singer ? ` (${esc(x.singer)})` : ''} <button class="linkish" data-h="kfrm" data-t="${esc(x.title)}" data-s="${esc(x.singer || '')}">Remove</button>`).join(', ')}</p>` : ''}`;
    }
    const kfMark = (r) => `${r.secs > 0 ? ` · ${Q.fmtLen(r.secs)}` : ''}${r.kf ? ' <small class="q-tag kf-in">✓ in KaraFun</small>' : r.kfErr ? ` <small class="bad">KaraFun: ${esc(r.kfErr)}</small>` : ''}`;
    const kfOne = (r) => (kf.ok && !r.kf ? `<button class="linkish" data-h="kf1" data-id="${esc(r.id)}">→ KaraFun</button>` : '');

    live = await watch(eid, (st) => { last = st; trackGone(st); draw(); fillLens(st); sendScreen().catch((e) => console.warn(e)); });
    tick = setInterval(() => last && draw(), 30000);
    stops.push(live.lf.onSnapshot(live.lf.collection(live.ldb, 'clubEvents', eid, 'feedback'), (q) => { sc.feedback = q.docs.map((d) => d.data()); if (last) draw(); }, (e) => console.warn(e)));
    if (voting || dressing) {
      const { lf, ldb } = live, warn = (e) => console.warn(e);
      if (voting) {
        stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'votes'), (q) => { sc.votes = q.docs.map((d) => d.data()); if (last) draw(); }, warn));
        stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'scores'), (q) => { sc.scores = q.docs.map((d) => d.data()); if (last) draw(); }, warn));
      }
      if (dressing) {
        stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'outfits'), (q) => { sc.outfits = q.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => msOf(a.at) - msOf(b.at)); if (last) draw(); }, warn));
        stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'dressedVotes'), (q) => { sc.dvotes = q.docs.map((d) => ({ uid: d.id, ...d.data() })); if (last) draw(); }, warn));
      }
      stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEvents', eid, 'private', 'reveal'), (d) => { sc.lock = d.data() || {}; if (last) draw(); }, warn));
      // The vote's clock, every second; redraw when time's up
      let wasOpen = false;
      const vt = setInterval(() => {
        if (!last) return;
        const vs = V.voteState(last.live.vote, Date.now());
        main.querySelectorAll('.vote-left').forEach((x) => { if (vs.left != null) x.textContent = V.clock(vs.left); });
        if (wasOpen && !vs.open) draw();
        wasOpen = vs.open;
      }, 1000);
      stops.push(() => clearInterval(vt));
    }
    pollHelper();

    function draw() {
      if (!location.hash.startsWith('#host/') || dragging) return;
      const st = last, order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs), tier = Q.tiers(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur, lens: Q.lensOf(st.reqs) });
      const why = closedWhy(ev, st, times);
      const sung = st.reqs.filter((r) => r.status === 'sung').sort((a, b) => msOf(b.sungAt) - msOf(a.sungAt));
      const votes = voting ? V.willVote([cur, ...order], st.reqs, st.live.voted || []) : new Set();
      const voteTag = (r) => (votes.has(r.id) ? ' <small class="q-tag vote" title="A singer\'s first solo song: voted on when it ends">🗳️ vote</small>' : '');
      if (!$('hostView')) main.innerHTML = '<div id="hostView"></div><section class="panel" id="hostAdd"></section>';
      $('hostAdd').hidden = tab !== 'queue';
      if (!$('hostAdd').dataset.drawn) drawAdd();
      else drawWho();
      const E = encodeURIComponent(eid), tb = (t, label) => `<button role="tab" aria-selected="${tab === t}" class="${tab === t ? 'on' : ''}" data-h="tab" data-t="${t}">${label}</button>`;
      $('hostView').innerHTML = `<div class="run-head">${ev.logo ? `<img src="${esc(ev.logo)}" alt="">` : ''}<div><a href="#" class="linkish">← Events</a><h1>${esc(ev.name)}</h1>
          <p class="muted" style="margin:0">${esc(L.eventWhen(ev))} · ${st.here.length} checked in · ${order.length} waiting · ${sung.length} sung${order.length ? ` · queue ends about ${Q.fmtClock(times[times.length - 1])}` : ''}</p></div></div>
        <div class="tabs run-tabs" role="tablist">${tb('queue', 'Live')}${tb('checkin', `Check-in <span class="count">${st.here.length || ''}</span>`)}${tb('people', 'Performers')}${voting ? tb('scores', 'Scores') : ''}${dressing ? tb('dressed', `Best dressed <span class="count">${sc.outfits.length || ''}</span>`) : ''}${tb('feedback', `Feedback <span class="count">${sc.feedback.length || (ev.feedbackOpen ? 'open' : '')}</span>`)}
          <span class="tablinks"><a class="tablink" href="#edit/${E}">Edit event</a><a class="tablink" href="./?e=${E}" target="_blank" rel="noopener">Guest page ↗</a><a class="tablink" href="#screen/${E}" target="_blank" rel="noopener" title="Open it on the KaraFun Mac, on the projector">Open big screen ↗</a></span></div>
        <p class="night-err bad"></p>
        ${st.live.reveal?.on ? revealHtml(st) : ''}
        ${tab === 'queue' ? `
        <div class="run-reqs"><p class="${why ? 'bad' : 'muted'}">${why === 'closed' ? 'Song requests are closed. Guests can\'t add songs.' : why === 'full' ? `Requests are open but the queue is full: no more songs fit before ${esc(L12(ev.end))}.` : `Song requests are open: checked-in guests add songs on the <a href="./?e=${E}" target="_blank" rel="noopener">event page</a>${ev.testing ? ' (test mode: any day)' : ev.date === L.todayStr() ? '' : ' (the request box only shows on the event\'s date)'}.`}</p>
          <div class="row">${ev.testing ? '<button class="btn sm danger" data-h="clear">Clear test data</button>' : ''}<button class="btn ${st.live.requestsOpen ? '' : 'primary'}" data-h="open">${st.live.requestsOpen ? 'Close requests' : 'Open requests'}</button></div></div>
        <section class="panel now-panel"><h2>On stage</h2>${cur ? `<div class="q-row now"><div><b>${esc(cur.song)}</b> <span class="muted">${esc(cur.artist)}</span><div>${esc(cur.names.join(' & '))}${kfMark(cur)}${voteTag(cur)}</div></div>
            <div class="row">${kfOne(cur)}<button class="btn primary" data-h="done" data-id="${esc(cur.id)}">Done ✓</button><button class="btn sm" data-h="back" data-id="${esc(cur.id)}">Back to the queue</button></div></div>`
          : `<p class="muted">No one yet.${order.length ? ' Press <b>Up now</b> on the first song when they go up.' : ''}</p>`}
          ${screenHtml(st, cur)}${voteHtml(st)}</section>
        ${kfHtml(order, cur)}
        <section class="panel"><h2>Queue</h2><p class="hint">Drag ⠿ to move a song: it stays under the song you put it under. New requests slot in by the rules (first songs first).</p>
          <ol class="q-host" id="qHost">${order.map((r, i) => `<li class="q-row" data-id="${esc(r.id)}">
            <button class="q-handle" aria-label="Drag to move" title="Drag to move">⠿</button>
            <span class="q-pos">${i + 1}</span>
            <div class="q-main"><b>${esc(r.song)}</b> <span class="muted">${esc(r.artist)}</span>
              <div>${esc(r.names.join(' & '))} <small class="q-tag">${esc(Q.tierLabel(tier.get(r.id)))}${r.pinAfter != null ? ' · moved' : ''}</small>${kfMark(r)}${voteTag(r)}</div></div>
            <span class="q-time">~${Q.fmtClock(times[i])}</span>
            <div class="row">${i === 0 || !cur ? `<button class="btn sm primary" data-h="up" data-id="${esc(r.id)}">Up now</button>` : ''}
              ${kfOne(r)}${r.pinAfter != null ? `<button class="linkish" data-h="unpin" data-id="${esc(r.id)}" title="Let the rules place it again">Unpin</button>` : ''}
              <button class="linkish danger" data-h="remove" data-id="${esc(r.id)}">Remove</button></div></li>`).join('') || '<li class="muted">No songs waiting.</li>'}</ol></section>
        ${sung.length ? `<details class="panel"><summary><b>Sung tonight (${sung.length})</b></summary><ol class="q-list">${sung.map((r) => `<li><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span><small>${esc(r.names.join(' & '))}${r.sungAt ? ` · ${Q.fmtClock(msOf(r.sungAt))}` : ''}</small></li>`).join('')}</ol></details>` : ''}`
        : tab === 'checkin' ? checkinHtml(st) : tab === 'scores' && voting ? scoresHtml(st) : tab === 'dressed' && dressing ? dressedHtml(st) : tab === 'feedback' ? FB.hostTabHtml({ ev, list: sc.feedback, esc, eid }) : peopleHtml(st)}`;
    }
    // Check-in: open the desk on the tablet at the door, and who's in so far
    function checkinHtml(st) {
      const here = [...st.here].sort((a, b) => msOf(b.at) - msOf(a.at));
      return `<section class="panel"><h2>Check-in desk</h2><p class="hint">Open it on the tablet at the door: guests type their name, or scan a code to sign up on their phone. It fills the screen in this event's look.</p>
          <a class="btn primary big" href="#checkin/${encodeURIComponent(eid)}">Open the check-in desk</a></section>
        <section class="panel"><h2>Checked in (${here.length})</h2><p class="hint">Undo a check-in on the desk, under <b>Who's here</b>.</p>
          <ul class="here-list">${here.map((h) => `<li><b>${esc(`${h.first || ''} ${h.last || ''}`.trim() || '?')}</b>${h.test ? ' 🧪' : ''} <span class="muted">${h.at ? Q.fmtClock(msOf(h.at)) : ''}${h.by === 'qr' ? ' · new sign-up' : ''}</span></li>`).join('') || '<li class="muted">No one yet.</li>'}</ul></section>`;
    }
    // The projector on the KaraFun Mac: KaraFun or the big screen, and the pre-show slides before the first song
    function screenHtml(st, cur) {
      const onKf = !!st.live.screen?.kf, started = cur || st.reqs.some((r) => r.status === 'sung');
      return `<div class="scr-ctl"><span class="muted">Projector: <b>${onKf ? 'KaraFun' : 'big screen'}</b></span>
        ${cur ? '<button class="btn sm primary" data-h="scr" data-kf="1" data-play="1" title="Shows KaraFun on the projector and plays the song">▶ Play in KaraFun</button>' : ''}
        <button class="btn sm" data-h="scr" data-kf="${onKf ? '' : '1'}">${onKf ? 'Show the big screen' : 'Show KaraFun'}</button>
        ${!started && slides.length ? `<label class="switch-row"><input type="checkbox" data-h="preshow"${st.live.preshow ? ' checked' : ''}> Pre-show slides until the first song</label>` : ''}</div>
        ${kf.scrErr ? `<p class="bad">${esc(kf.scrErr)}</p>` : ''}
        <p class="hint">Open <b>Big screen</b> on the KaraFun Mac and put it full screen on the projector. <b>Up now</b> shows the singer there; <b>Play in KaraFun</b> switches to KaraFun and starts the song; <b>Done ✓</b> switches back.${kf.ok ? '' : ' The switching needs the KaraFun helper connected on that Mac (KaraFun box below).'}</p>`;
    }
    // Voting on the song that just ended: time left and votes in, close early or reopen
    function voteHtml(st) {
      if (!voting) return '';
      const vs = V.voteState(st.live.vote, Date.now()), r = st.reqs.find((x) => x.id === vs.rid);
      if (!r) return `<p class="hint vote-ctl">🗳️ Voting opens by itself when a singer's first solo song ends (<b>Done ✓</b>), for ${V.cleanVoting(ev.voting).secs ? `${V.cleanVoting(ev.voting).secs} seconds` : 'as long as you like'}. Duets and later songs aren't voted on.</p>`;
      const n = votesOf(r.id), s = scoreOf(r.id), fake = ev.testing ? '<button class="btn sm launch" data-h="vfake">Pretend votes</button>' : '';
      return `<div class="vote-ctl">${vs.open
        ? `<span>🗳️ Voting on <b>${esc(r.names.join(' & '))}</b> · ${esc(r.song)}: ${vs.left != null ? `<b class="vote-left">${V.clock(vs.left)}</b> left · ` : ''}<b>${n}</b> vote${n === 1 ? '' : 's'}</span>
          <button class="btn sm" data-h="vclose">Close voting</button>${fake}`
        : `<span class="muted">Voting closed on <b>${esc(r.names.join(' & '))}</b> · ${esc(r.song)}: ${n} vote${n === 1 ? '' : 's'}${n ? `, average ${V.fmtScore(s.audienceAvg, 2)}` : ''}.</span>
          <button class="btn sm" data-h="vreopen">Reopen voting</button>`}</div>`;
    }
    // Scores: every voted song, best first, with the audience's average, each judge's score and the final score
    function scoresHtml(st) {
      const ranked = V.ranking(st.live.voted || [], st.reqs, scoreOf), sh = V.weightShares(ev.voting, judges);
      const notes = ranked.flatMap(({ r, s }) => s.judges.filter((j) => j.note).map((j) => `<li><b>${esc(j.name)}</b> on ${esc(r.names.join(' & '))}: ${esc(j.note)}</li>`));
      return `${st.live.reveal?.on ? '' : revealHtml(st)}<section class="panel"><h2>Best performance</h2>
        <p class="hint">Each singer's first solo song. Final score = the weighted average of the audience's average (${sh.audience}%)${judges.map((j) => ` and ${esc(j.name)} (${sh[j.id]}%)`).join('')}; a judge who skipped a song doesn't count for it. Only votes from people still checked in count.</p>
        ${ranked.length ? `<div class="table-wrap"><table class="score-table"><thead><tr><th>#</th><th>Singer</th><th>Audience</th>${judges.map((j) => `<th>${esc(j.name)}</th>`).join('')}<th>Final</th></tr></thead>
          <tbody>${ranked.map(({ r, s }, i) => `<tr${r.status === 'now' ? ' class="now"' : ''}><td>${s.final == null ? '' : i + 1}</td><td><b>${esc(r.names.join(' & '))}</b><small>${esc(r.song)}${r.status === 'now' ? ' · on stage' : ''}</small></td>
            <td>${V.fmtScore(s.audienceAvg, 2)}<small>${s.audienceVotes} vote${s.audienceVotes === 1 ? '' : 's'}</small></td>
            ${s.judges.map((j) => `<td${j.note ? ` title="${esc(j.note)}"` : ''}>${V.fmtScore(j.score)}${j.note ? ' 💬' : ''}</td>`).join('')}<td><b>${V.fmtScore(s.final, 2)}</b></td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted">No songs voted on yet.</p>'}
        ${notes.length ? `<details><summary>Judges' notes (${notes.length})</summary><ul class="j-notes">${notes.join('')}</ul></details>` : ''}</section>`;
    }
    // The winner reveal: start it (Scores tab), then step the big screen through it (at the top of every tab while it's on)
    function revealHtml(st) {
      if (!voting && !dressing) return '';
      const rv = st.live.reveal || {};
      if (!rv.on) {
        return `<section class="panel reveal-panel"><h2>Winner reveal 🏆</h2>
          <p class="hint">On the big screen: “${esc(S.screenText(ev, 'soon'))}”, then ${[dressing && 'best dressed', voting && '3rd, 2nd and 1st place'].filter(Boolean).join(', then ')} (one click shows the slide, the next who won it), with confetti and The Voice's celebration song for the last winner, then a thank-you slide. Starting it locks in the winners as they are now and closes any open voting.</p>
          <button class="btn primary" data-h="rstart">Start the winner reveal</button></section>`;
      }
      const steps = V.revealSteps(sc.lock), i = Math.min(rv.step || 0, steps.length - 1), k = rv.shown || 0, nxt = V.revealNext(sc.lock, i, k, nameOfRid);
      return `<section class="panel reveal-panel live"><h2>Winner reveal 🏆</h2>
        <p>On the big screen: <b>${esc(V.revealNow(sc.lock, i, k, nameOfRid))}</b> <span class="muted">(slide ${i + 1} of ${steps.length})</span></p>
        <div class="row">${nxt ? `<button class="btn primary" data-h="rnext">${esc(nxt)} ▶</button>` : '<span class="muted">That\'s the end of the reveal.</span>'}
          <button class="btn sm" data-h="rback"${i || k ? '' : ' disabled'}>◀ Back</button>
          ${V.winnerOut(sc.lock, i, k) ? `<button class="btn sm" data-h="rmusic">${rv.music === 'off' ? '▶ Play the celebration song' : 'Fade out the celebration song'}</button>` : ''}
          <button class="btn sm" data-h="rend">End the reveal</button></div>
        <p class="hint">The celebration song plays from the big screen's computer. Click the big screen once first (⛶ Full screen does it), or the browser won't let it play sound.</p></section>`;
    }
    // Best dressed: everyone's photo (only hosts see them all), the shortlist, and the voting
    function dressedHtml(st) {
      const d = st.live.dressed || {}, vs = dressVs(st), short = shortlist(), counts = V.dressedCounts(sc.dvotes, short, voters());
      const total = [...counts.values()].reduce((a, b) => a + b, 0), showCounts = d.locked || vs.open;
      const test = ev.testing ? `<button class="btn sm launch" data-h="dfakeimg">Add test photos</button>${vs.open ? '<button class="btn sm launch" data-h="dfake">Pretend votes</button>' : ''}` : '';
      const ctl = vs.open ? `<span>🗳️ Best dressed voting is open: <b>${total}</b> vote${total === 1 ? '' : 's'}.</span><button class="btn sm" data-h="dclose">Close voting</button>`
        : d.locked ? `<span class="muted">Voting closed: ${total} vote${total === 1 ? '' : 's'}.</span><button class="btn sm" data-h="dopen">Reopen voting</button><button class="linkish" data-h="dunlock">Let guests change photos again</button>`
        : `<button class="btn primary" data-h="dopen"${short.length < 2 ? ' disabled title="Shortlist at least 2 photos first"' : ''}>Open best dressed voting</button>`;
      return `${st.live.reveal?.on ? '' : revealHtml(st)}<section class="panel"><h2>Best dressed</h2>
        <p class="hint">Checked-in guests upload one photo on the event page; only hosts see them. ⭐ the ones for the shortlist (at least 2), then open voting whenever you like (after the show is best): guests pick one favourite, not themselves, until you close it. Photos can't change once voting opens.</p>
        <div class="vote-ctl">${ctl}${test}</div>
        ${sc.outfits.length ? `<p class="muted">${sc.outfits.length} photo${sc.outfits.length === 1 ? '' : 's'} · ${short.length} on the shortlist</p>
        <ul class="dress-host">${sc.outfits.map((o) => `<li class="${o.shortlisted ? 'on' : ''}"><img src="${esc(o.photo)}" alt="" loading="lazy">
          <div><b>${esc(o.name)}</b>${showCounts && o.shortlisted ? ` · ${counts.get(o.uid) || 0} vote${counts.get(o.uid) === 1 ? '' : 's'}` : ''}</div>
          <div class="row"><button class="btn sm${o.shortlisted ? ' primary' : ''}" data-h="dshort" data-uid="${esc(o.uid)}"${vs.open ? ' disabled' : ''}>${o.shortlisted ? '⭐ Shortlisted' : '☆ Shortlist'}</button>
            <button class="linkish danger" data-h="ddrop" data-uid="${esc(o.uid)}">Remove</button></div></li>`).join('')}</ul>`
          : '<p class="muted">No photos yet.</p>'}</section>`;
    }
    // Test mode: a made-up outfit photo for a pretend guest
    function testPhoto(name) {
      const c = Object.assign(document.createElement('canvas'), { width: 360, height: 480 }), g = c.getContext('2d'), h = Math.floor(Math.random() * 360);
      const grad = g.createLinearGradient(0, 0, 360, 480);
      grad.addColorStop(0, `hsl(${h} 80% 60%)`); grad.addColorStop(1, `hsl(${(h + 60) % 360} 70% 35%)`);
      g.fillStyle = grad; g.fillRect(0, 0, 360, 480);
      g.font = '150px serif'; g.textAlign = 'center'; g.fillText(['👗', '🕺', '🤵', '👠', '🎩', '🧥', '👑', '🕶️'][Math.floor(Math.random() * 8)], 180, 260);
      g.font = 'bold 34px sans-serif'; g.fillStyle = '#fff'; g.fillText(name, 180, 420);
      return c.toDataURL('image/jpeg', 0.8);
    }
    // Performers: everyone in tonight's queue, with their details and songs
    function peopleHtml(st) {
      const uids = [...new Set(st.reqs.flatMap((r) => r.performers))];
      const need = uids.filter((x) => !members.has(x) && !x.startsWith('test-') && !L.isDeletedId(x));
      if (need.length) {
        Promise.all(need.map((x) => fs.getDoc(fs.doc(db, 'members', x)).then((s) => members.set(x, s.data() || {})).catch(() => members.set(x, {})))).then(draw);
        return '<p class="loading"><i></i><i></i><i></i><span>Loading the performers…</span></p>';
      }
      const order = Q.queueOrder(st.reqs);
      return `<section class="panel"><h2>Performers (${uids.length})</h2><ul class="people">${uids.map((x) => {
        const h = st.here.find((y) => y.uid === x) || {}, m = L.isDeletedId(x) ? { first: L.DELETED_NAME } : { first: h.first, last: h.last, ...(members.get(x) || {}) }, songs = st.reqs.filter((r) => r.performers.includes(x));
        const photo = m.photo ? `<img class="avatar" src="${esc(m.photo)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar none">${esc(((m.first || '?')[0] + ((m.last || '')[0] || '')).toUpperCase())}</span>`;
        return `<li>${photo}<div><b>${esc(m.first || '')} ${esc(m.last || '')}</b>
          <div class="muted">${[m.phone, m.instagram && `@${m.instagram}`, m.email].filter(Boolean).map(esc).join(' · ')}</div>
          <ul>${songs.map((r) => { const i = order.findIndex((o) => o.id === r.id); return `<li>${esc(r.song)} <span class="muted">· ${esc(r.artist)}${r.performers.length > 1 ? ` · with ${esc(r.names.filter((n, k) => r.performers[k] !== x).join(', '))}` : ''} · ${r.status === 'now' ? 'on stage' : r.status === 'sung' ? 'sung' : `#${i + 1}`}</span></li>`; }).join('')}</ul></div></li>`;
      }).join('') || '<li class="muted">No one has requested a song yet.</li>'}</ul></section>`;
    }

    const err = (e) => { const el = main.querySelector('.night-err'); if (el) el.textContent = `Couldn't save: ${e.code || e.message}`; };
    main.onclick = async (e) => {
      const li = e.target.closest('#hostSuggest li');
      if (li) {
        const x = li.parentElement._items[li.dataset.k], fm = $('hostAddForm');
        fm.song.value = x.title; fm.artist.value = x.artist; li.parentElement.hidden = true;
        return;
      }
      const b = e.target.closest('[data-h]');
      if (!b || !location.hash.startsWith('#host/')) return;
      const id = b.dataset.id, st = last, lf = live.lf;
      try {
        if (b.dataset.h === 'tab') { tab = b.dataset.t; sessionStorage.setItem(`hostTab:${eid}`, tab); draw(); }
        else if (b.dataset.h === 'fbopen') {
          b.disabled = true;
          await fs.updateDoc(fs.doc(db, 'clubEvents', eid), { feedbackOpen: !ev.feedbackOpen, updatedAt: fs.serverTimestamp(), updatedBy: c.user().email });
          ev.feedbackOpen = !ev.feedbackOpen; draw();
        } else if (b.dataset.h === 'fbcsv') FB.csvFor(ev, sc.feedback);
        else if (b.dataset.h === 'fbtest') {
          const batch = lf.writeBatch(live.ldb);
          FB.testSheets(ev, 5).forEach((answers) => batch.set(lf.doc(lf.collection(live.ldb, 'clubEvents', eid, 'feedback')), { answers, at: lf.serverTimestamp() }));
          await batch.commit();
        }
        else if (b.dataset.h === 'who') {
          const u = b.dataset.uid;
          add.who = add.who.includes(u) ? add.who.filter((x) => x !== u) : add.who.length < Q.MAX_PERFORMERS ? [...add.who, u] : add.who;
          drawWho();
        } else if (b.dataset.h === 'fake') { b.disabled = true; await addFakes(Number(b.dataset.n)); b.disabled = false; }
        else if (b.dataset.h === 'open') await lf.setDoc(lf.doc(live.ldb, 'clubEventLive', eid), { requestsOpen: !st.live.requestsOpen }, { merge: true });
        else if (b.dataset.h === 'up') {
          const batch = lf.writeBatch(live.ldb), cur = nowReq(st.reqs), r = st.reqs.find((x) => x.id === id);
          let upd = {};
          if (cur) { batch.update(ref(cur.id), { status: 'sung', sungAt: lf.serverTimestamp() }); upd = voteOnEnd(cur, st, upd); } // skipped Done: voting on it opens now
          batch.update(ref(id), { status: 'now', startedAt: lf.serverTimestamp(), pinAfter: lf.deleteField() });
          if (st.live.screen?.kf) upd.screen = Q.screenState(false); // the big screen shows who's up
          // a singer's first solo song: judges can score it from now
          const ending = upd.vote ? [cur.id] : [], after = [...(st.live.voted || []), ...ending];
          if (voting && r && V.voteFor(r, st.reqs, after) === 'ok') upd.voted = lf.arrayUnion(...new Set([...ending, id]));
          if (Object.keys(upd).length) batch.set(liveRef(), upd, { merge: true });
          await batch.commit();
        } else if (b.dataset.h === 'done') {
          const batch = lf.writeBatch(live.ldb), r = st.reqs.find((x) => x.id === id);
          batch.update(ref(id), { status: 'sung', sungAt: lf.serverTimestamp() });
          batch.set(liveRef(), voteOnEnd(r, st, { screen: Q.screenState(false) }), { merge: true }); // back to the big screen, and the vote opens
          await batch.commit();
        } else if (b.dataset.h === 'dshort') {
          const o = sc.outfits.find((x) => x.uid === b.dataset.uid);
          if (o) await lf.updateDoc(lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid), { shortlisted: !o.shortlisted });
        } else if (b.dataset.h === 'ddrop') {
          const o = sc.outfits.find((x) => x.uid === b.dataset.uid);
          if (o && await ask(`Remove ${o.name}'s best dressed photo? They can upload another until voting opens.`, { ok: 'Remove' })) await lf.deleteDoc(lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid));
        } else if (b.dataset.h === 'dopen') await lf.setDoc(liveRef(), { dressed: { open: true, locked: true, endsAt: null }, screen: Q.screenState(false) }, { merge: true });
        else if (b.dataset.h === 'dclose') await lf.setDoc(liveRef(), { dressed: { open: false } }, { merge: true });
        else if (b.dataset.h === 'dunlock') await lf.setDoc(liveRef(), { dressed: { open: false, locked: false } }, { merge: true });
        else if (b.dataset.h === 'dfakeimg') { // test mode: photos for the pretend guests who don't have one
          const who = st.here.filter((h) => h.uid.startsWith('test-') && !sc.outfits.some((o) => o.uid === h.uid)), batch = lf.writeBatch(live.ldb);
          if (!who.length) { toast('Every test guest has a photo. Add more test guests in the Queue tab.', 'bad'); return; }
          who.forEach((h) => batch.set(lf.doc(live.ldb, 'clubEvents', eid, 'outfits', h.uid), { photo: testPhoto(shortOf(h)), name: shortOf(h), at: lf.serverTimestamp() }));
          await batch.commit();
        } else if (b.dataset.h === 'dfake') { // test mode: picks from the pretend guests
          const short = shortlist(), batch = lf.writeBatch(live.ldb);
          st.here.filter((h) => h.uid.startsWith('test-')).forEach((h) => {
            const opts = short.filter((o) => o.uid !== h.uid);
            if (opts.length) batch.set(lf.doc(live.ldb, 'clubEvents', eid, 'dressedVotes', h.uid), { pick: opts[Math.floor(Math.random() * opts.length)].uid, at: lf.serverTimestamp() });
          });
          await batch.commit();
        } else if (b.dataset.h === 'rstart') {
          const ranked = voting ? V.ranking(st.live.voted || [], st.reqs, scoreOf) : [], places = V.revealPlaces(ranked);
          const dr = dressing ? dressedRank() : [], best = dr[0]?.n ? dr[0].o : null;
          if (!places.length && !best) { toast('No one has votes or scores yet.', 'bad'); return; }
          const warn = [...(voting ? V.revealWarnings(ranked, V.voteState(st.live.vote, Date.now()).open) : []), ...(dressing ? V.dressedWarnings(dr, dressVs(st).open) : [])];
          const what = [best && 'best dressed', places.length && `the top ${places.length}`].filter(Boolean).join(' and ');
          if (!await ask(`Start the winner reveal? This locks in ${what} as they are now, closes any open voting and switches the projector to the big screen.${warn.length ? ` ${warn.join(' ')}` : ''}`, { ok: 'Start the reveal' })) return;
          await lf.setDoc(revealRef(), { places, dressed: best?.uid || null, dressedName: best?.name || '', at: lf.serverTimestamp() });
          await lf.setDoc(liveRef(), { reveal: { on: true, step: 0, shown: 0, music: null }, ...(voting ? { vote: { open: false } } : {}), ...(dressing ? { dressed: { open: false } } : {}), screen: Q.screenState(false) }, { merge: true });
        } else if (b.dataset.h === 'rnext' || b.dataset.h === 'rback') {
          const rv = st.live.reveal || {}, r = V.revealMove(sc.lock, rv.step, rv.shown, b.dataset.h === 'rnext' ? 1 : -1);
          if (r) await lf.setDoc(liveRef(), { reveal: { ...r, music: null } }, { merge: true }); // the song plays again if 1st is revealed again
        } else if (b.dataset.h === 'rmusic') await lf.setDoc(liveRef(), { reveal: { music: st.live.reveal?.music === 'off' ? null : 'off' } }, { merge: true });
        else if (b.dataset.h === 'rend') { if (await ask('End the winner reveal? The big screen goes back to the night.', { ok: 'End it' })) await lf.setDoc(liveRef(), { reveal: { on: false } }, { merge: true }); }
        else if (b.dataset.h === 'vclose') await lf.setDoc(liveRef(), { vote: { open: false } }, { merge: true });
        else if (b.dataset.h === 'vreopen') {
          const ends = V.voteEnds(V.cleanVoting(ev.voting).secs, Date.now());
          await lf.setDoc(liveRef(), { vote: { open: true, endsAt: ends ? lf.Timestamp.fromMillis(ends) : null, at: lf.serverTimestamp() } }, { merge: true });
        } else if (b.dataset.h === 'vfake') { // test mode: votes from the pretend guests
          const rid = st.live.vote?.rid, r = st.reqs.find((x) => x.id === rid), batch = lf.writeBatch(live.ldb);
          const who = st.here.filter((h) => h.uid.startsWith('test-') && !r?.performers.includes(h.uid));
          if (!r || !who.length) { toast('Add some test guests first (Add a song box).', 'bad'); return; }
          who.forEach((h) => batch.set(lf.doc(live.ldb, 'clubEvents', eid, 'votes', `${rid}_${h.uid}`), { rid, uid: h.uid, score: 4 + Math.floor(Math.random() * 7), at: lf.serverTimestamp() }));
          await batch.commit();
        } else if (b.dataset.h === 'scr') await lf.setDoc(liveRef(), { screen: Q.screenState(!!b.dataset.kf, !!b.dataset.play) }, { merge: true });
        else if (b.dataset.h === 'preshow') await lf.setDoc(liveRef(), { preshow: b.checked }, { merge: true });
        else if (b.dataset.h === 'back') {
          const batch = lf.writeBatch(live.ldb);
          batch.update(ref(id), { status: 'queued', pinAfter: '', startedAt: lf.deleteField() });
          if ((st.live.voted || []).includes(id) && st.live.vote?.rid !== id) batch.set(liveRef(), { voted: lf.arrayRemove(id) }, { merge: true }); // not sung after all
          await batch.commit();
        }
        else if (b.dataset.h === 'clear') {
          if (!await ask('Clear everything from this test? All songs, check-ins (and the event in those people\'s profiles), votes, judges\' scores and best dressed photos and feedback are deleted, and requests close.', { ok: 'Clear it all' })) return;
          b.disabled = true;
          const fbDocs = await Promise.all(['feedback', 'feedbackDone'].map((k) => lf.getDocs(lf.collection(live.ldb, 'clubEvents', eid, k)).then((q) => q.docs.map((d) => d.ref)).catch(() => [])));
          const docs = [...st.reqs.map((r) => ref(r.id)), ...st.lookups.map((l) => lookupRef(l.id)), ...st.here.flatMap((h) => [lf.doc(live.ldb, 'clubEvents', eid, 'checkins', h.uid), lf.doc(live.ldb, 'members', h.uid, 'attended', eid)]),
            ...sc.votes.map((v) => lf.doc(live.ldb, 'clubEvents', eid, 'votes', `${v.rid}_${v.uid}`)), ...sc.scores.map((x) => lf.doc(live.ldb, 'clubEvents', eid, 'scores', `${x.rid}_${x.jid}`)),
            ...sc.outfits.map((o) => lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid)), ...sc.dvotes.map((v) => lf.doc(live.ldb, 'clubEvents', eid, 'dressedVotes', v.uid)),
            ...(sc.lock.at ? [revealRef()] : []), ...fbDocs.flat(), lf.doc(live.ldb, 'clubEventLive', eid)];
          for (let i = 0; i < docs.length; i += 400) { const batch = lf.writeBatch(live.ldb); docs.slice(i, i + 400).forEach((d) => batch.delete(d)); await batch.commit(); }
        } else if (b.dataset.h === 'kfon' || b.dataset.h === 'kfoff') {
          kf.on = b.dataset.h === 'kfon';
          if (kf.on) localStorage.setItem('kfHelper', '1'); else localStorage.removeItem('kfHelper');
          Object.assign(kf, { ok: null, st: null, err: '' });
          clearTimeout(kfTimer); draw(); pollHelper();
        } else if (b.dataset.h === 'kfcopy') {
          navigator.clipboard.writeText(helperCmd()).then(() => toast('Copied. Paste it in Terminal and press Return.'), () => toast('Couldn\'t copy: select the command and copy it.', 'bad'));
        } else if (b.dataset.h === 'kfall') { b.disabled = true; await toKaraFun(); }
        else if (b.dataset.h === 'kf1') { b.disabled = true; await toKaraFun(id); }
        else if (b.dataset.h === 'kfrm') { b.disabled = true; await helperPost('/remove', [{ id: `kf:${b.dataset.t}:${b.dataset.s}`, title: b.dataset.t, singer: b.dataset.s }]); pollHelper(); }
        else if (b.dataset.h === 'kfsync') { b.disabled = true; kf.syncErr = ''; kf.syncSig = JSON.stringify(kfWant().map((w) => w.id)); await helperPost('/sync', kfWant()); pollHelper(); }
        else if (b.dataset.h === 'kfre') {
          const r = last.reqs.find((x) => x.id === id);
          if (r) { b.disabled = true; await helperPost('/queue', [{ id: r.id, song: r.song, artist: r.artist, singer: Q.kfSinger(r) }]); pollHelper(); }
        }
        else if (b.dataset.h === 'kfretry') { kf.sent.delete(id); kf.err = ''; pollHelper(); }
        else if (b.dataset.h === 'kfnone') await lf.updateDoc(lookupRef(id), { status: 'none', msg: 'A host marked it as not on KaraFun.' });
        else if (b.dataset.h === 'kfdrop') { if (await ask('Remove this song? The guest can ask for it again.', { ok: 'Remove' })) await lf.deleteDoc(lookupRef(id)); }
        else if (b.dataset.h === 'kftxt') await downloadCommunity();
        else if (b.dataset.h === 'unpin') await lf.updateDoc(ref(id), { pinAfter: lf.deleteField() });
        else if (b.dataset.h === 'remove') {
          const r = st.reqs.find((x) => x.id === id);
          if (await ask(`Remove “${r?.song}” from the queue? (Someone can request it again.)`, { ok: 'Remove' })) await lf.deleteDoc(ref(id));
        }
      } catch (ex) { err(ex); }
    };

    // Drag to reorder (mouse, finger or pen): grab ⠿, drop where it should go
    main.onpointerdown = (e) => {
      if (!e.target.closest('.q-handle')) return;
      const h = e.target.closest('.q-handle');
      if (!h) return;
      e.preventDefault();
      const row = h.closest('.q-row');
      dragging = { row, id: row.dataset.id, pointer: e.pointerId };
      row.classList.add('dragging');
      h.setPointerCapture(e.pointerId);
    };
    main.onpointermove = (e) => {
      if (!dragging || e.pointerId !== dragging.pointer) return;
      const list = $('qHost'), rows = [...list.querySelectorAll('.q-row')];
      const over = rows.find((r) => { if (r === dragging.row) return false; const b = r.getBoundingClientRect(); return e.clientY >= b.top && e.clientY <= b.bottom; });
      if (over) list.insertBefore(dragging.row, rows.indexOf(over) > rows.indexOf(dragging.row) ? over.nextSibling : over);
    };
    const drop = async (e) => {
      if (!dragging || e.pointerId !== dragging.pointer) return;
      const d = dragging;
      dragging = null;
      d.row.classList.remove('dragging');
      const ids = [...$('qHost').querySelectorAll('.q-row')].map((r) => r.dataset.id);
      const order = Q.queueOrder(last.reqs), to = ids.indexOf(d.id);
      if (order.findIndex((r) => r.id === d.id) === to) { draw(); return; }
      try { await live.lf.updateDoc(ref(d.id), { pinAfter: Q.pinFor(order, d.id, to) }); } catch (ex) { draw(); err(ex); }
    };
    main.onpointerup = drop;
    main.onpointercancel = drop;
  }

  // ---------------------------------------------------------------- the big screen: #screen/ID (phase 3c)
  // In a browser window on the projector, on the KaraFun Mac. The host page swaps the projector between KaraFun (while a
  // song plays) and this page (between songs) through the KaraFun helper.
  async function showScreen(eid) {
    stop();
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the big screen…</span></p><p class="night-err bad"></p>';
    let ev;
    try { ev = (await fs.getDoc(fs.doc(db, 'clubEvents', eid))).data(); } catch (e) { main.innerHTML = `<p class="bad">${esc(e.code || e.message)}</p>`; return; }
    if (!ev) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p>'; return; }
    c.theme(ev);
    document.body.classList.add('screen-mode');
    const slides = Q.preshowSlides(ev), url = `${location.origin}/events/?e=${encodeURIComponent(eid)}`;
    let qr = '';
    c.loadQr().then(() => { qr = c.qrSvg(url); shown = ''; draw(); });
    // Profile photos (organizers can read members), fetched once each
    const photos = new Map();
    const photoOf = (uid) => {
      if (photos.has(uid)) return photos.get(uid);
      photos.set(uid, '');
      if (!uid.startsWith('test-') && !L.isDeletedId(uid)) {
        fs.getDoc(fs.doc(db, 'members', uid)).then((d) => { const p = d.data()?.photo; if (p) { photos.set(uid, L.bigPhoto(p)); shown = ''; draw(); } }).catch(() => {});
      }
      return '';
    };
    const initials = (name) => esc(String(name || '?').replace(/\./g, '').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase());
    const pics = (r, cls) => `<div class="scr-pics ${cls} n${Math.min(r.performers.length, 4)}">${r.performers.slice(0, 4).map((uid, i) => {
      const p = photoOf(uid);
      return `<span class="scr-pic" style="--i:${i}">${p ? `<img src="${esc(p)}" alt="" referrerpolicy="no-referrer">` : `<b>${initials(r.names[i])}</b>`}</span>`;
    }).join('')}</div>`;
    const names = (r) => esc(r.names.join(' & '));
    const ICON = {
      note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v11.6A3.5 3.5 0 1 0 11 18V8h8V3z"/></svg>',
      person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4.5"/><path d="M3 22c0-5 4-8 9-8s9 3 9 8z"/></svg>',
    };
    const logo = (cls) => (ev.logo ? `<img class="${cls}" src="${esc(ev.logo)}" alt="${esc(ev.name)}">` : `<h1 class="${cls} scr-title">${esc(ev.name)}</h1>`);
    const T = (k) => esc(S.screenText(ev, k)); // the event's wording for a heading, else today's
    const nameSize = (r) => (Q.nameVh(r.names.join(' & ')) * S.screenScale(ev, 'name')).toFixed(2);
    const nextHtml = (r) => (r ? `<div class="scr-next"><span class="k">${T('next')}</span>${pics(r, 'sm')}<b>${names(r)}</b><span class="scr-song">${esc(r.song)} · ${esc(r.artist)}</span></div>` : '');
    const qrBox = (big, title = 'Request a song', sub = 'Check in at the door, then scan') => (qr ? `<aside class="scr-qr${big === true ? ' big' : big ? ` ${big}` : ''}"><div class="qr">${qr}</div><div><b>${title}</b><span>${sub}</span></div></aside>` : '');
    // Votes in on the song being voted on (organizers read them all)
    const voting = !!ev.prizes?.performance;
    let votes = [];
    const votesIn = (rid) => votes.filter((v) => v.rid === rid && last.here.some((h) => h.uid === v.uid)).length;
    // The winner reveal: the locked-in top 3 (organizers only), the slides, and the celebration song when 1st is out
    let lock = {}, lastRev = null, wasOut = false, fade = 0;
    // Best dressed: the shortlisted photos and the picks so far
    const dressing = !!ev.prizes?.bestDressed;
    let outfits = [], dvotes = [];
    const shortlist = () => outfits.filter((o) => o.shortlisted);
    const cel = new Audio(V.songSrc(ev, CELEBRATION)); // the event's own song, else The Voice's
    cel.preload = 'auto';
    function fadeOut() {
      if (fade || cel.paused) return;
      const from = cel.volume, t0 = performance.now();
      fade = setInterval(() => {
        const f = Math.min(1, (performance.now() - t0) / 3000);
        cel.volume = from * (1 - f);
        if (f >= 1) { clearInterval(fade); fade = 0; cel.pause(); }
      }, 50);
    }
    const play = () => { clearInterval(fade); fade = 0; cel.volume = 0.9; cel.play().catch(() => {}); };
    function music() {
      const rv = last?.live.reveal, out = !!rv?.on && V.winnerOut(lock, rv.step, rv.shown);
      if (out && !wasOut) { cel.currentTime = 0; if (rv.music !== 'off') play(); }
      else if (out && rv.music === 'off') fadeOut();
      else if (out && cel.paused && !cel.ended && cel.currentTime > 0) play(); // the host turned it back on
      else if (!out && wasOut) fadeOut();
      wasOut = out;
    }
    stops.push(() => { clearInterval(fade); cel.pause(); });
    function revealSlide(rv) {
      const steps = V.revealSteps(lock), i = Math.min(rv.step || 0, steps.length - 1), k = rv.shown || 0, step = steps[i];
      // Only what was just revealed animates in: redraws for other reasons (a photo loading) don't replay it
      const entering = !lastRev || lastRev[0] !== i, fresh = !entering && k > lastRev[1];
      lastRev = [i, k];
      if (step === 'soon' || step === 'thanks') {
        return `<div class="scr scr-rev rev-${step}${entering ? ' enter' : ''}"><div class="scr-center">${logo('scr-logo')}<h1 class="rev-big">${T(step)}</h1></div></div>`;
      }
      if (step === 'bd') { // best dressed: their outfit photo
        const o = outfits.find((x) => x.uid === lock.dressed), last1 = !steps.includes('p1');
        return `<div class="scr scr-rev rev-place rev-bd${last1 ? ' place-1' : ''}${entering ? ' enter' : ''}${last1 && fresh ? ' win-shake' : ''}">
          <div class="rev-cup">${trophySvg(1)}<span class="rev-rank">BEST<br>DRESSED</span></div>
          <div class="rev-winner${k ? (fresh ? ' pop' : '') : ' hidden'}">${last1 && k ? '<div class="win-rays" aria-hidden="true"></div>' : ''}
            ${k ? `${o?.photo ? `<img class="rev-outfit" src="${esc(o.photo)}" alt="">` : ''}<span class="rev-name">${esc(lock.dressedName || o?.name || '')}</span>` : '<span class="rev-q">?</span>'}</div>
          ${k && (last1 || fresh) ? `<i class="confetti-mark" data-level="${last1 ? 1 : 2}" hidden></i>` : ''}</div>`;
      }
      const n = Number(step[1]), r = last.reqs.find((x) => x.id === V.revealRid(lock, step));
      return `<div class="scr scr-rev rev-place place-${n}${entering ? ' enter' : ''}${n === 1 && fresh ? ' win-shake' : ''}">
        <div class="rev-cup">${trophySvg(n)}<span class="rev-rank">${V.PLACE[n].toUpperCase()}</span></div>
        <div class="rev-winner${k ? (fresh ? ' pop' : '') : ' hidden'}">${n === 1 && k ? '<div class="win-rays" aria-hidden="true"></div>' : ''}
          ${k && r ? `${pics(r, 'lg')}<span class="rev-name">${names(r)}</span><span class="rev-song">${esc(r.song)} · ${esc(r.artist)}</span>` : '<span class="rev-q">?</span>'}</div>
        ${k && (n === 1 || fresh) ? `<i class="confetti-mark" data-level="${n}" hidden></i>` : ''}</div>`;
    }
    function slideHtml(id) {
      if (id === 'welcome') return `<div class="scr-center">${logo('scr-logo')}<p class="scr-when">${esc(L.eventWhen(ev))}${ev.location ? ` · ${esc(ev.location)}` : ''}</p>${ev.short ? `<p class="scr-lede">${esc(ev.short)}</p>` : ''}</div>`;
      if (id === 'prizes') {
        const list = [ev.prizes?.performance && ['🎤', 'Best performance', 'Voted by you (and our judges)'], ev.prizes?.bestDressed && ['✨', 'Best dressed', 'Voted by you after the show']].filter(Boolean);
        return `<div class="scr-center"><h1 class="scr-head">${T('prizes')}</h1><ul class="scr-prizes">${list.map(([e, t, s]) => `<li><span>${e}</span><b>${t}</b><small>${s}</small></li>`).join('')}</ul></div>`;
      }
      return `<div class="scr-center scr-scan"><h1 class="scr-head">${T('scan')}</h1>${qrBox(true)}<p class="scr-lede">Check in at the door, then scan to request songs${ev.prizes?.performance ? ' and vote' : ''}.</p></div>`;
    }
    let last = null, shown = '';
    function draw() {
      if (!location.hash.startsWith('#screen/') || !last) return;
      const now = Date.now();
      let sc = voting ? V.withVote(Q.screenScene(last.reqs, last.live, slides), last.live, last.reqs, now) : Q.screenScene(last.reqs, last.live, slides);
      if (dressing) sc = V.withDressed(sc, last.live, shortlist(), now);
      const short = sc.kind === 'dressed' ? shortlist() : [];
      const slide = sc.kind === 'preshow' ? Q.slideAt(slides, now) : '', n = sc.kind === 'vote' ? votesIn(sc.r.id) : sc.kind === 'dressed' ? [...V.dressedCounts(dvotes, short, new Set(last.here.map((h) => h.uid))).values()].reduce((a, b) => a + b, 0) : 0;
      const rv = last.live.reveal;
      const key = rv?.on ? JSON.stringify(['reveal', rv.step, rv.shown, lock.places, lock.dressed, !!outfits.find((o) => o.uid === lock.dressed)])
        : JSON.stringify([sc.kind, slide, sc.cur && [sc.cur.id, sc.cur.names], sc.next && [sc.next.id, sc.next.names], qr.length, sc.r && [sc.r.id, sc.r.names], sc.left, n, short.map((o) => o.uid)]);
      music();
      if (key === shown) return;
      shown = key;
      let html;
      if (rv?.on) {
        $('scrStage').innerHTML = revealSlide(rv);
        startConfetti($('scrStage'));
        return;
      }
      lastRev = null;
      if (sc.kind === 'now') {
        const r = sc.cur;
        html = `<div class="scr scr-now">${logo('scr-corner')}<h1 class="scr-head">${T('now')}</h1>
          <div class="scr-body">${pics(r, 'lg')}<div class="scr-info"><div class="scr-name" style="font-size:${nameSize(r)}vh">${names(r)}</div>
            <ul><li>${ICON.note}<span>${esc(r.song)}</span></li><li>${ICON.person}<span>${esc(r.artist)}</span></li></ul></div></div>
          ${nextHtml(sc.next)}</div>`;
      } else if (sc.kind === 'vote') {
        const r = sc.r;
        html = `<div class="scr scr-vote">${logo('scr-corner')}<h1 class="scr-head">${T('vote')}</h1>
          <div class="scr-body">${pics(r, 'lg')}<div class="scr-info"><div class="scr-name" style="font-size:${nameSize(r)}vh">${names(r)}</div>
            <ul><li>${ICON.note}<span>${esc(r.song)}</span></li></ul>
            <p class="scr-count">${sc.left != null ? `<b>${V.clock(sc.left)}</b> left · ` : ''}${n} vote${n === 1 ? '' : 's'} in</p></div>${qrBox('vote', 'Vote 1 to 10', 'Scan, or open the event page')}</div>
          ${nextHtml(sc.next)}</div>`;
      } else if (sc.kind === 'dressed') {
        html = `<div class="scr scr-dressed">${logo('scr-corner')}<h1 class="scr-head">${T('dressed')}</h1>
          <div class="scr-body"><div class="scr-outfits n${Math.min(short.length, 12)}">${short.slice(0, 12).map((o) => `<figure><img src="${esc(o.photo)}" alt=""><figcaption>${esc(o.name)}</figcaption></figure>`).join('')}</div>
            <div class="scr-dress-side">${qrBox('vote', 'Pick your favourite', 'Scan, or open the event page')}<p class="scr-count">${sc.left != null ? `<b>${V.clock(sc.left)}</b> left · ` : ''}${n} vote${n === 1 ? '' : 's'} in</p></div></div></div>`;
      } else if (sc.kind === 'preshow') html = `<div class="scr scr-pre scr-${slide}">${slide !== 'welcome' ? logo('scr-corner') : ''}${slideHtml(slide)}</div>`;
      else html = `<div class="scr scr-between"><div class="scr-center">${logo('scr-logo')}${sc.next ? '' : `<p class="scr-lede">${T('start')}</p>`}</div>${nextHtml(sc.next)}${qrBox(false)}</div>`;
      $('scrStage').innerHTML = html;
    }
    main.innerHTML = `<div id="scrStage" class="scr-stage ${esc(S.screenClasses(ev))}"></div><div class="scr-tools"><button class="btn sm" data-s="fs">⛶ Full screen</button><a class="btn sm" href="#host/${encodeURIComponent(eid)}">← Host view</a></div><p class="night-err bad"></p>`;
    Object.entries(S.screenVars(ev)).forEach(([k, v]) => $('scrStage').style.setProperty(k, v)); // its text sizes
    main.onclick = (e) => {
      const b = e.target.closest('[data-s="fs"]');
      if (b) document.documentElement.requestFullscreen?.().catch(() => {});
    };
    // The buttons hide after a few seconds without the mouse moving
    let idle = 0;
    const wake = () => { document.body.classList.remove('scr-idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('scr-idle'), 3000); };
    main.onpointermove = wake; wake();
    stops.push(() => { clearTimeout(idle); document.body.classList.remove('scr-idle'); });
    const w = await watch(eid, (st) => { last = st; draw(); });
    if (voting) {
      stops.push(w.lf.onSnapshot(w.lf.collection(w.ldb, 'clubEvents', eid, 'votes'), (q) => { votes = q.docs.map((d) => d.data()); draw(); }, (e) => console.warn(e)));
    }
    if (voting || dressing) stops.push(w.lf.onSnapshot(w.lf.doc(w.ldb, 'clubEvents', eid, 'private', 'reveal'), (d) => { lock = d.data() || {}; draw(); }, (e) => console.warn(e)));
    if (dressing) {
      stops.push(w.lf.onSnapshot(w.lf.collection(w.ldb, 'clubEvents', eid, 'outfits'), (q) => { outfits = q.docs.map((d) => ({ uid: d.id, ...d.data() })).sort((a, b) => msOf(a.at) - msOf(b.at)); shown = ''; draw(); }, (e) => console.warn(e)));
      stops.push(w.lf.onSnapshot(w.lf.collection(w.ldb, 'clubEvents', eid, 'dressedVotes'), (q) => { dvotes = q.docs.map((d) => ({ uid: d.id, ...d.data() })); draw(); }, (e) => console.warn(e)));
    }
    tick = setInterval(draw, 1000); // the pre-show slides and the vote's clock move on by the clock
  }

  return { guestPanel, showHost, showScreen, stop };
}
