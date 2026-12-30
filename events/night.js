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
import * as Q from './queue-logic.js?v=8';
import * as V from './vote-logic.js?v=6';
import * as P from './prize-logic.js?v=3';
import { trophySvg, startConfetti, CELEBRATION } from './celebrate.js?v=1';
import * as L from './events-logic.js?v=9';
import { parseSongList, findSong, suggestFor } from '../the-voice/form-logic.js?v=5';
import { fbLive } from '../assets/fb.js?v=2';
import { toast, ask } from '../assets/ui.js?v=1';
import * as FB from './feedback.js?v=2';
import * as S from './screen-logic.js?v=3';
import * as T from './test-data.js?v=1';
import * as FL from './feedback-logic.js?v=2';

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
      if (st.live.queueShown === false) { qb.innerHTML = `<h2>Tonight's queue</h2>${cur ? `<p class="now-line">🎤 Now: <b>${esc(cur.song)}</b> · ${esc(cur.names.join(' & '))}</p>` : ''}<p class="muted">The hosts are keeping the order a surprise. Your own songs are above.</p>`; return; }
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
  async function showHost(eid, tab = sessionStorage.getItem(`hostTab:${eid}`) || 'live') {
    stop();
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the night…</span></p><p class="night-err bad"></p>';
    let ev;
    try { ev = (await fs.getDoc(fs.doc(db, 'clubEvents', eid))).data(); } catch (e) { main.innerHTML = `<p class="bad">${esc(e.code || e.message)}</p>`; return; }
    if (!ev) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p>'; return; }
    if (!location.hash.startsWith('#host/')) return; // they left while it loaded
    if (tab === 'checkin') tab = 'live'; // (an old tab: the check-in desk is a link now)
    c.theme(ev);
    document.body.classList.add('run-mode'); // the night's own header, like The Voice's host page // the night's pages in the event's own colours, fonts and logo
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
          <span class="muted">Pretend people, no Google account. <b>Setup → Clear test data</b> removes them.</span></div>` : ''}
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
      if (e.target.id === 'histSearch' || e.target.id === 'histSort') { hist[e.target.id === 'histSearch' ? 'q' : 'sort'] = e.target.value; draw(); return; }
      if (e.target.id === 'attSearch' || e.target.id === 'attSort') { att[e.target.id === 'attSearch' ? 'q' : 'sort'] = e.target.value; draw(); return; }
      if (e.target.id === 'voteSeconds') { const n = Math.round(Number(e.target.value)); if (Number.isFinite(n) && n >= 0 && n <= 600) voteSeconds = n; return; }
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
    const voting = !!ev.prizes?.performance, judges = V.cleanJudges(ev.judges), sc = { votes: [], scores: [], lock: {}, outfits: [], dvotes: [], feedback: [], prizes: {} };
    const dressing = !!ev.prizes?.bestDressed, voters = () => new Set(last.here.map((h) => h.uid));
    const shortlist = () => sc.outfits.filter((o) => o.shortlisted);
    const dressedRank = () => V.dressedRanking(shortlist(), V.dressedCounts(sc.dvotes, shortlist(), voters()));
    const dressVs = (st) => { const d = st.live.dressed || {}; return V.voteState(d.open ? { rid: 'dressed', ...d } : null, Date.now()); };
    const revealRef = () => live.lf.doc(live.ldb, 'clubEvents', eid, 'private', 'reveal');
    const prizesRef = () => live.lf.doc(live.ldb, 'clubEvents', eid, 'private', 'prizes'); // { dressed: uid }: whose profile has best dressed
    // Prizes on profiles (members/{uid}/attended/{eid} place / dressed). list: [{ uid, place? , dressed? }], null takes one
    // off. Someone who hasn't signed in yet (inv-…) gets theirs with their check-in, when they do. Never while test data is loaded.
    async function savePrizes(list) {
      const who = list.filter((x) => last.here.some((h) => h.uid === x.uid) && !/^(test|deleted)-/.test(x.uid));
      if (!who.length || testSaved) return;
      const lf = live.lf, batch = lf.writeBatch(live.ldb);
      const inv = who.some((x) => x.uid.startsWith('inv-')) ? (await lf.getDocs(lf.collection(live.ldb, 'inviteCheckins'))).docs : [];
      for (const { uid, ...won } of who) {
        const data = Object.fromEntries(Object.entries(won).map(([k, v]) => [k, v ?? lf.deleteField()]));
        if (!uid.startsWith('inv-')) { batch.set(lf.doc(live.ldb, 'members', uid, 'attended', eid), { name: ev.name || '', date: ev.date || '', ...data }, { merge: true }); continue; }
        const d = inv.find((x) => x.data().events?.[eid]?.id === uid);
        if (d) batch.set(d.ref, { events: { [eid]: data } }, { merge: true });
      }
      await batch.commit();
    }
    // Once 1st place is out on the big screen, the top 3 go on the winners' profiles
    const placesOut = (reveal) => (V.resultsOut(sc.lock, reveal.step, reveal.shown) ? savePrizes(V.placeWinners(sc.lock, last.reqs)) : null);
    const placesOff = () => savePrizes(V.placeWinners(sc.lock, last.reqs).map((x) => ({ ...x, place: null })));
    const savedRef = () => live.lf.doc(live.ldb, 'clubEvents', eid, 'private', 'testSaved'); // test data: the real setup
    let testSaved = false;
    const nameOfRid = (rid) => { const r = last.reqs.find((x) => x.id === rid); return r ? r.names.join(' & ') : '?'; };
    const votesOf = (rid) => V.voteCounts(sc.votes, rid, new Set(last.here.map((h) => h.uid))).reduce((a, b) => a + b, 0);
    const scoreOf = (rid) => V.scoreFor(rid, { ...sc, judges, voting: ev.voting, voters: new Set(last.here.map((h) => h.uid)) });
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
          <p class="hint">Start it with the helper command above.</p>
          <div class="row"><button class="linkish" data-h="kfoff">Not this computer</button></div>`;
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
    stops.push(live.lf.onSnapshot(savedRef(), (d) => { testSaved = d.exists() ? (d.data().state || true) : false; if (last) draw(); }, (e) => console.warn(e)));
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
        stops.push(lf.onSnapshot(prizesRef(), (d) => { sc.prizes = d.data() || {}; if (last) draw(); }, warn));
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

    // ---- The Live tab, as The Voice's: the show's section, who's on stage, the voting controls, Next and Clear stage,
    // then the Music and KaraFun rows; the scores under it. Voting opens by hand ("Song's over: open audience voting").
    const vsecs = V.cleanVoting(ev.voting).secs;
    let timerOn = vsecs > 0, voteSeconds = vsecs || 60;
    const jlist = judges; // the event's judges (their scores and the intro's judges slide)
    const isteps = () => Q.introSteps(ev, jlist.length);
    const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4.2" height="15" rx="1.3"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.3"/></svg>';
    const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4c0 .9 1 1.4 1.7.9l10.4-7.2c.6-.4.6-1.4 0-1.8L9.7 3.9C9 3.4 8 3.9 8 4.8z"/></svg>';
    const PHASE_LABEL = { performing: 'Performing', voting: 'Voting open', closed: 'Voting closed', finale: 'Results finale', intro: 'Show intro' };
    const timerLabel = (on, act = 'vtimer') => `<span class="timer-lbl">Timer<button type="button" class="timer-onoff" data-h="${act}" aria-pressed="${on}" aria-label="Voting timer ${on ? 'on' : 'off'}: switch it ${on ? 'off' : 'on'}"><span${on ? ' class="on"' : ''}>ON</span>/<span${on ? '' : ' class="on"'}>OFF</span></button></span>`;
    const voteTimerText = () => (!timerOn ? 'no timer: you close it' : voteSeconds ? 'then voting closes itself' : 'no timer: you close it');
    const timerPick = () => `<span class="break-group"><span class="break-len">${timerLabel(timerOn)} <input id="voteSeconds" type="number" inputmode="numeric" min="0" max="600" step="5" value="${voteSeconds}" aria-label="Voting timer in seconds"${timerOn ? '' : ' disabled'}> sec</span>
      <span class="break-ends">${voteTimerText()}</span></span>`;
    const phaseOf = (st, cur) => (!cur ? '' : st.live.vote?.rid === cur.id ? (V.voteState(st.live.vote, Date.now()).open ? 'voting' : 'closed') : 'performing');
    const avatarOf = (uid, name, size) => {
      const m = members.get(uid);
      if (m === undefined && !uid.startsWith('test-') && !L.isDeletedId(uid)) { members.set(uid, null); fs.getDoc(fs.doc(db, 'members', uid)).then((s) => { members.set(uid, s.data() || {}); draw(); }).catch(() => members.set(uid, {})); }
      const ini = esc(String(name || '?').replace(/\./g, '').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase());
      return m?.photo ? `<img class="avatar ${size}" src="${esc(m.photo)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar ${size}">${ini}</span>`;
    };
    const actAvatar = (r, size) => `<span class="act-pics">${r.performers.slice(0, 4).map((uid, i) => avatarOf(uid, r.names[i], size)).join('')}</span>`;
    // The big screen's pre-show slide right now (the screen works it out the same way: Q.slideNow)
    function preshowControls(st) {
      const on = Q.slideNow(slides, Date.now(), st.live.slide, st.live.slideSecs), paused = !!st.live.slide?.paused;
      return `<div class="ps-row">
          <button class="ps-play" data-h="slpause" aria-label="${paused ? 'Play the slides' : 'Pause on this slide'}" title="${paused ? 'Play' : 'Pause'}">${paused ? ICON_PLAY : ICON_PAUSE}</button>
          <div class="seg slide-seg" data-seg="slide" role="group" aria-label="Jump to a slide"><span class="seg-pill" aria-hidden="true"><i data-ps-bar></i></span>
            ${Q.PRESHOW_ALL.map(([id, label]) => `<button class="${id === on?.id ? 'on' : ''}" data-h="slgo" data-id="${id}"${slides.includes(id) ? '' : ' disabled title="Not ticked in the event form, or nothing to show on it"'}>${esc(label)}</button>`).join('')}
          </div></div>${slides.length ? '' : '<p class="muted">No pre-show slides are ticked for this event (Edit event → Big screen slides).</p>'}`;
    }
    function introControls(st) {
      const steps = isteps(), it = st.live.intro || {}, i = Math.min(it.step || 0, Math.max(0, steps.length - 1)), k = it.shown || 0;
      if (!steps.length) return '<p class="muted">No show intro slides are ticked for this event (Edit event → Big screen slides).</p>';
      const nx = Q.introMove(steps, jlist.length, i, k, 1), bk = Q.introMove(steps, jlist.length, i, k, -1);
      const label = !nx ? '' : nx.step === i ? `Reveal ${jlist[k]?.name || 'the next judge'}` : `Next: ${Q.INTRO_LABEL[steps[nx.step]]}`;
      const on = steps[i] === 'judges' ? `Judges (${k} of ${jlist.length} shown)` : Q.INTRO_LABEL[steps[i]];
      return `<p class="fin-now">On screen: <b>${esc(on)}</b></p>
        ${nx ? `<button class="btn primary big-btn" data-h="inext">${esc(label)} ▶</button>` : '<p class="muted">That\'s the end of the show intro. Go to <b>Show</b> when you\'re ready.</p>'}
        <button class="btn" data-h="iback"${bk ? '' : ' disabled'}>◀ Back</button>
        <div class="ps-row fin-row"><div class="seg slide-seg" data-seg="intro" role="group" aria-label="Jump to a show intro slide"><span class="seg-pill" aria-hidden="true"></span>
          ${steps.map((id, j) => `<button class="${j === i ? 'on' : ''}" data-h="igo" data-step="${j}">${esc(Q.INTRO_LABEL[id])}</button>`).join('')}</div></div>`;
    }
    const FIN_SHORT = { soon: 'Coming shortly', top10: 'Top 10', top5: 'Top 5', p3: '3rd', p2: '2nd', p1: '1st', thanks: 'Thank you', bd: 'Best dressed' };
    function finaleControls(st) {
      const rv = st.live.reveal || {}, steps = V.revealSteps(sc.lock), i = Math.min(rv.step || 0, steps.length - 1), k = rv.shown || 0;
      const nxt = V.revealNext(sc.lock, i, k, nameOfRid);
      const upRid = k < (/^p\d$/.test(steps[i]) ? 1 : 0) ? V.revealRid(sc.lock, steps[i]) : null, up = upRid && last.reqs.find((x) => x.id === upRid);
      const upCard = up ? `<div class="fin-up">${actAvatar(up, 'md')}<div><span class="k">Next reveal · ${V.PLACE[steps[i][1]]} place</span><b class="fin-up-name">${esc(up.names.join(' & '))}</b><span class="fin-up-song">“${esc(up.song)}” by ${esc(up.artist)}</span></div></div>` : '';
      return `<p class="fin-now">On screen: <b>${esc(V.revealNow(sc.lock, i, k, nameOfRid))}</b> <span class="muted">(slide ${i + 1} of ${steps.length})</span></p>${upCard}
        ${nxt ? `<button class="btn primary big-btn" data-h="rnext">${esc(nxt)} ▶</button>` : '<p class="muted">That\'s the end of the finale.</p>'}
        <button class="btn" data-h="rback"${i === 0 && k === 0 ? ' disabled' : ''}>◀ Back</button>
        <div class="ps-row fin-row"><div class="seg slide-seg" data-seg="fin" role="group" aria-label="Jump to a finale slide"><span class="seg-pill" aria-hidden="true"></span>
          ${steps.map((s, j) => `<button class="${j === i ? 'on' : ''}" data-h="rgo" data-step="${j}">${esc(FIN_SHORT[s] || s)}</button>`).join('')}</div></div>
        <button class="btn${!nxt && !ev.feedbackOpen ? ' primary' : ''}" data-h="fbopen" title="Everyone checked in sees it on the event page">${ev.feedbackOpen ? 'Close the feedback form' : '📝 Open the feedback form'}</button>
        ${V.winnerOut(sc.lock, i, k) ? `<button class="btn" data-h="rmusic">${rv.music === 'off' ? '▶ Play celebration music' : 'Fade out celebration music'}</button>` : ''}`;
    }
    // ♪ The Music app on the big screen's Mac (the big screen passes the host's buttons on to the helper, as The Voice does)
    function musicStatus(st) {
      const m = st.live.music, seen = msOf(m?.seen) || 0;
      return m && m.seen && Date.now() - seen < 75000 ? m : null;
    }
    function musicRow(st) {
      const m = musicStatus(st), mc = st.live.musicCmd?.cmd;
      const note = (t) => `<div class="music-row"><span class="np-mini muted">♪ ${t}</span></div>`;
      if (!m) return note('Music: open the big screen on the Mac with the music to connect.');
      if (!m.helper) return note('Music: the helper isn\'t running on the big-screen Mac.');
      if (m.error) return note(`Music: the helper is running but can't read the Music app. ${esc(m.error)}`);
      if (!m.title) return note('Music: connected. Nothing playing in the Music app.');
      return m.playing
        ? `<div class="music-row"><span class="np-mini">♪ <b>${esc(m.title)}</b>${m.artist ? ` · ${esc(m.artist)}` : ''}</span>
          <button class="btn" data-h="mu" data-c="next"${m.fading ? ' disabled' : ''}>${m.fading && mc === 'next' ? 'Skipping…' : 'Skip song ⏭'}</button>
          <button class="btn" data-h="mu" data-c="fade-out"${m.fading ? ' disabled' : ''}>${m.fading ? ({ 'fade-in': 'Fading in…', next: 'Fade out music' })[mc] || 'Fading out…' : 'Fade out music'}</button></div>`
        : `<div class="music-row"><span class="np-mini muted">♪ Paused: ${esc(m.title)}</span>
          <button class="btn" data-h="mu" data-c="next">Skip song ⏭</button>
          <button class="btn" data-h="mu" data-c="fade-in">Fade music in</button></div>`;
    }
    // 🎤 KaraFun: the projector switch, Play, and Update KaraFun's queue (the KaraFun helper on this Mac)
    function kfRow(st, order, cur) {
      const onKf = !!st.live.screen?.kf, todo = kf.ok ? Q.toKaraFun(order, cur, kfBusy()).length : 0;
      const state = !kf.on ? '<span class="muted">· not connected on this computer</span>' : kf.ok ? `${kf.st?.running ? '' : ' · <b class="bad">KaraFun isn\'t open</b>'}${kf.st?.busy ? ' <span class="muted">· working…</span>' : ''}` : ' <span class="muted">· the helper isn\'t running on this computer</span>';
      return `<div class="music-row kf-row"><span class="np-mini">🎤 KaraFun${state} · projector: <b>${onKf ? 'KaraFun' : 'event screen'}</b></span>
        <div class="seg scr-seg" data-seg="scr" role="group" aria-label="What the projector shows"><span class="seg-pill" aria-hidden="true"></span>
          <button class="${onKf ? '' : 'on'}" data-h="scr" data-kf="">Event screen</button><button class="${onKf ? 'on' : ''}" data-h="scr" data-kf="1">KaraFun</button></div>
        ${cur ? '<button class="btn" data-h="scr" data-kf="1" data-play="1" title="Shows KaraFun on the projector and plays the song">▶ Play in KaraFun</button>' : ''}
        ${!kf.on ? '<button class="btn sm" data-h="kfon">Connect on this computer</button>' : kf.ok ? `<button class="btn" data-h="kfall"${todo ? '' : ' disabled'}>Update KaraFun queue${todo ? ` (${todo})` : ''}</button>` : ''}
        ${kf.scrErr ? `<p class="kf-last err">⚠ ${esc(kf.scrErr)}</p>` : ''}</div>`;
    }
    function liveHtml(st, order, cur) {
      const sec = Q.liveSection(st.live), phase = phaseOf(st, cur), next = order[0] || null;
      const elig = cur && voting ? V.voteFor(cur, st.reqs, (st.live.voted || []).filter((x) => x !== cur.id)) : null;
      const segBtn = (id, label, extra = '') => `<button class="${sec === id ? 'on' : ''}" data-h="sec" data-s="${id}" aria-pressed="${sec === id}"${extra}>${label}</button>`;
      const noFinale = !(st.live.voted || []).length ? 'Once someone has been voted on' : phase === 'voting' ? 'Close voting first' : '';
      const modeSeg = `<div class="seg mode-seg" data-seg="mode" role="group" aria-label="Show section"><span class="seg-pill" aria-hidden="true"></span>
        ${segBtn('preshow', 'Pre-show')}${segBtn('intro', 'Show intro')}${segBtn('show', 'Show')}${voting ? segBtn('finale', 'Results finale', noFinale && sec !== 'finale' ? ` disabled title="${noFinale}"` : '') : ''}</div>`;
      const why = closedWhy(ev, st, Q.startTimes(order, { now: Date.now(), current: cur, lens: Q.lensOf(st.reqs) }));
      const pills = `${sec === 'show' ? `<span class="phase phase-${phase || 'empty'}">${cur ? PHASE_LABEL[phase] : 'Stage empty'}</span>` : sec === 'intro' || sec === 'finale' ? `<span class="phase phase-finale">${PHASE_LABEL[sec]}</span>` : ''}
        <span class="phase ${why ? '' : 'phase-closed'}">Requests ${why === 'closed' ? 'closed' : why === 'full' ? 'full' : 'open'}</span>${ev.testing ? '<span class="phase test-pill">Test mode</span>' : ''}`;
      let controls = '';
      if (sec === 'preshow') controls = preshowControls(st);
      else if (sec === 'intro') controls = introControls(st);
      else if (sec === 'finale') controls = finaleControls(st);
      else if (!cur) controls = order.length ? '<p class="muted">Nobody\'s on stage. Start with the first song in the queue when you\'re ready.</p>' : '<p class="muted">No songs in the queue yet. Add songs in <b>Queue</b>, or open requests.</p>';
      else if (!voting) controls = '';
      else if (elig !== 'ok' && phase === 'performing') controls = `<p class="muted">${esc(V.VOTE_WHY[elig])}</p>`;
      else if (phase === 'performing') controls = `<button class="btn primary big-btn" data-h="vopen">Song's over: open audience voting</button>${timerPick()}`;
      else if (phase === 'voting') {
        const vs = V.voteState(st.live.vote, Date.now());
        controls = `<button class="btn danger big-btn" data-h="vclose">Close voting</button>
          ${vs.left != null ? `<span class="countdown big-count vote-left">${V.clock(vs.left)}</span>` : ''}
          <span class="break-group">${timerLabel(vs.left != null, 'vleftoff')}<label class="break-len">Time left <input id="setLeft" type="number" inputmode="numeric" min="0" max="600" step="5" placeholder="${vs.left != null ? 'sec' : 'none'}" aria-label="Set voting time left in seconds"> sec</label>
            <button class="btn sm" data-h="setleft" title="Restart the countdown from this many seconds (0 = no timer: you close it)">Set</button></span><button class="btn ghost" data-h="vback" title="The big screen goes back to the singer's slide from before voting opened. Votes already in are kept.">◀ Back to performing</button>
          ${ev.testing ? '<button class="btn sm launch" data-h="vfake">Pretend votes</button>' : ''}`;
      } else if (phase === 'closed') controls = `<button class="btn" data-h="vreopen">Reopen voting</button>${timerPick()}<button class="btn ghost" data-h="vback" title="The big screen goes back to the singer's slide from before voting opened. Votes already in are kept.">◀ Back to performing</button>`;
      const nextBtn = next ? `<button class="btn ${cur && phase !== 'closed' && !(phase === 'performing' && elig !== 'ok') ? '' : 'primary'}" data-h="up" data-id="${esc(next.id)}">Next: ${esc(next.names.join(' & '))} ▶</button>` : '';
      const clearBtn = cur ? '<button class="btn ghost" data-h="stageclear" title="The big screen shows the logo and who\'s next">Clear stage</button><button class="btn ghost" data-h="back" data-id="' + esc(cur.id) + '" title="Puts the song back in the queue">◀ Back to the queue</button>'
        : sec === 'finale' ? '<button class="btn ghost" data-h="sec" data-s="show" title="Back to the show with an empty stage">End finale</button>' : '';
      const who = sec === 'show' ? `<div class="now-who">${cur ? actAvatar(cur, 'lg') : ''}<h2 class="now-name">${cur ? esc(cur.names.join(' & ')) : next ? `Next up: ${esc(next.names.join(' & '))}` : '—'}</h2></div>
          ${cur ? `<p class="now-song">“${esc(cur.song)}” · ${esc(cur.artist)}${kfMark(cur)}</p>` : ''}`
        : sec === 'intro' ? '<div class="now-who"><h2 class="now-name">Show intro</h2></div>' : sec === 'finale' ? '<div class="now-who"><h2 class="now-name">The results</h2></div>' : '';
      let stats = '';
      if (sec === 'show' && cur && voting && (elig === 'ok' || phase !== 'performing')) {
        const s = scoreOf(cur.id), here = st.here.filter((h) => !cur.performers.includes(h.uid)).length;
        const counts = V.voteCounts(sc.votes, cur.id, voters()), max = Math.max(1, ...counts);
        stats = `<article class="card live-card"><div class="stats">
          <div class="stat"><span class="k">Audience</span><span class="v">${V.fmtScore(s.audienceAvg, 2)}</span><span class="d">${s.audienceVotes} of ${here} voted</span></div>
          ${s.judges.map((j) => `<div class="stat"><span class="k">${esc(j.name)}</span><span class="v">${V.fmtScore(j.score)}</span><span class="d">${j.score == null ? 'not scored yet' : `weight ${j.weight}`}</span></div>`).join('')}
          <div class="stat total"><span class="k">Final</span><span class="v">${V.fmtScore(s.final, 2)}</span><span class="d">${s.judges.every((j) => j.score != null) && s.audienceVotes ? 'all in' : 'so far'}</span></div></div>
          <div class="hist" aria-label="Audience votes by score">${counts.slice(1).map((n, i) => `<div class="bar" title="${n} voted ${i + 1}"><span style="height:${(n / max) * 100}%"></span><em>${i + 1}</em></div>`).join('')}</div></article>`;
      }
      return `<article class="card live-card now">
          <div class="now-head">${modeSeg}${pills}</div>
          ${who}
          <div class="actions${sec === 'preshow' ? ' ps-actions' : ''}">${controls}</div>
          ${sec === 'show' ? `<div class="actions sub-actions">${nextBtn}${clearBtn}</div>` : sec === 'finale' ? `<div class="actions sub-actions">${clearBtn}</div>` : ''}
          ${musicRow(st)}${kfRow(st, order, cur)}
          ${(kf.on && !kf.ok) || !musicStatus(st)?.helper ? '<p class="helper-note muted">One helper runs KaraFun and the music, on the Mac with KaraFun and the big screen: <button class="btn sm" data-h="kfcopy">Copy the helper command</button> then paste it in Terminal there.</p>' : ''}
        </article>${stats}`;
    }
    // ---- The Queue tab (The Voice's Show order): the queue, shown to or hidden from guests, KaraFun, and Add a song
    function queueHtml(st, order, cur, times, tier, sung, voteTag, why) {
      const shown = st.live.queueShown !== false, todo = kf.ok ? Q.toKaraFun(order, cur, kfBusy()).length : 0;
      return `<article class="card live-card"><div class="q-top"><div>
          <p class="${why ? 'bad' : 'muted'}" style="margin:0">${why === 'closed' ? 'Song requests are closed. Guests can\'t add songs.' : why === 'full' ? `Requests are open but the queue is full: no more songs fit before ${esc(L12(ev.end))}.` : `Song requests are open: checked-in guests add songs on the <a href="./?e=${encodeURIComponent(eid)}" target="_blank" rel="noopener">event page</a>${ev.testing ? ' (test mode: any day)' : ev.date === L.todayStr() ? '' : ' (the request box only shows on the event\'s date)'}.`}</p>
          <p class="muted" style="margin:4px 0 0">${order.length} waiting · ${sung.length} sung${order.length ? ` · queue ends about ${Q.fmtClock(times[times.length - 1])}` : ''} · ${shown ? 'guests can see the queue' : 'the queue is <b>hidden</b> from guests (they still see their own songs)'}</p></div>
          <div class="row"><button class="btn ${st.live.requestsOpen ? '' : 'primary'}" data-h="open">${st.live.requestsOpen ? 'Close requests' : 'Open requests'}</button>
            <button class="btn" data-h="qshow">${shown ? 'Hide the queue from guests' : 'Show the queue to guests'}</button>
            ${kf.ok ? `<button class="btn" data-h="kfall"${todo ? '' : ' disabled'}>Update KaraFun queue${todo ? ` (${todo})` : ''}</button>` : ''}</div></div></article>
        <section class="panel"><h2>Queue</h2><p class="hint">Drag ⠿ to move a song: it stays under the song you put it under. New requests slot in by the rules (first songs first).</p>
          <ol class="q-host" id="qHost">${order.map((r, i) => `<li class="q-row" data-id="${esc(r.id)}">
            <button class="q-handle" aria-label="Drag to move" title="Drag to move">⠿</button>
            <span class="q-pos">${i + 1}</span>${actAvatar(r, 'sm')}
            <div class="q-main"><b>${esc(r.names.join(' & '))}</b> <span class="muted">· ${esc(r.song)} · ${esc(r.artist)}</span>
              <div><small class="q-tag">${esc(Q.tierLabel(tier.get(r.id)))}${r.pinAfter != null ? ' · moved' : ''}</small>${kfMark(r)}${voteTag(r)}</div></div>
            <span class="q-time">~${Q.fmtClock(times[i])}</span>
            <div class="row"><button class="btn sm" data-h="up" data-id="${esc(r.id)}">Start</button>
              ${kfOne(r)}${r.pinAfter != null ? `<button class="linkish" data-h="unpin" data-id="${esc(r.id)}" title="Let the rules place it again">Unpin</button>` : ''}
              <button class="linkish danger" data-h="remove" data-id="${esc(r.id)}">Remove</button></div></li>`).join('') || '<li class="muted">No songs waiting.</li>'}</ol></section>
        ${historyHtml(sung)}`;
    }
    // ---- Setup: links, the helper, community songs, test data
    // Queue history: the songs sung tonight, searchable and sortable like Attendees, in a dropdown that stays open
    const hist = { q: '', sort: 'sung-desc', open: false };
    function historyHtml(sung) {
      if (!sung.length) return '';
      const avg = (rid) => { const v = sc.votes.filter((y) => y.rid === rid && Number.isInteger(y.score) && y.score >= 1 && y.score <= 10); return v.length ? v.reduce((a, y) => a + y.score, 0) / v.length : null; };
      const all = sung.map((r) => ({ r, at: r.sungAt ? msOf(r.sungAt) : 0, avg: voting ? avg(r.id) : null, who: r.names.join(' & ') }));
      const q = hist.q.trim().toLowerCase(), [key, dir] = hist.sort.split('-'), sign = dir === 'asc' ? 1 : -1;
      const rows = all.filter((x) => !q || `${x.r.song} ${x.r.artist} ${x.who}`.toLowerCase().includes(q)).sort((a, b) =>
        key === 'song' ? sign * a.r.song.localeCompare(b.r.song)
          : key === 'singer' ? sign * a.who.localeCompare(b.who)
            : key === 'avg' ? ((a.avg == null) - (b.avg == null)) || sign * ((a.avg || 0) - (b.avg || 0)) || b.at - a.at // no votes: last
              : sign * (a.at - b.at));
      const opt = (v, t) => `<option value="${v}"${hist.sort === v ? ' selected' : ''}>${t}</option>`;
      return `<details class="panel q-history"${hist.open ? ' open' : ''}><summary><b>Queue history (${sung.length})</b></summary>
        <div class="filter aud-filter"><input id="histSearch" placeholder="Search by song, artist or singer" aria-label="Search the queue history" value="${esc(hist.q)}">
          <select id="histSort" aria-label="Sort the queue history">${opt('sung-desc', 'Sung (latest first)')}${opt('sung-asc', 'Sung (first first)')}${voting ? `${opt('avg-desc', 'Average (highest first)')}${opt('avg-asc', 'Average (lowest first)')}` : ''}${opt('song-asc', 'Song (A–Z)')}${opt('song-desc', 'Song (Z–A)')}${opt('singer-asc', 'Singer (A–Z)')}${opt('singer-desc', 'Singer (Z–A)')}</select></div>
        <ol class="q-list">${rows.map(({ r, at, avg: a, who }) => `<li><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span><small>${esc(who)}${at ? ` · ${Q.fmtClock(at)}` : ''}${a != null ? ` · average vote ${a.toFixed(1)}` : ''}</small></li>`).join('') || '<li class="muted">No song matches that.</li>'}</ol></details>`;
    }
    function setupHtml(order, cur) {
      const E = encodeURIComponent(eid);
      return `<section class="panel"><h2>Links</h2><div class="row"><a class="btn" href="./?e=${E}" target="_blank" rel="noopener">Guest page ↗</a><a class="btn" href="#checkin/${E}">Check-in desk</a><a class="btn" href="#screen/${E}" target="_blank" rel="noopener">Big screen ↗</a><a class="btn" href="#edit/${E}">Edit event</a></div></section>
        <section class="panel"><h2>Helper on the KaraFun Mac</h2><p class="hint">One helper does KaraFun (queue, song lengths, community songs, the projector switch) and the Music app (the big screen's Now playing card, Fade out / Fade in / Skip song). On the Mac with KaraFun and the big screen, open Terminal, paste this and press Return. The first time, switch on Terminal in System Settings › Privacy &amp; Security › Accessibility and Automation (Music). If the browser asks to reach devices on your local network, allow it.</p>
          <pre class="cmd"><code>${esc(helperCmd())}</code></pre><div class="row"><button class="btn sm" data-h="kfcopy">Copy command</button>${kf.on ? '<button class="linkish" data-h="kfoff">This computer isn\'t the KaraFun Mac</button>' : '<button class="btn sm" data-h="kfon">This is the KaraFun Mac: connect</button>'}</div></section>
        ${slides.length ? `<section class="panel"><h2>Pre-show slides</h2><p class="hint">How long each slide stays up before the big screen moves on to the next one.</p>
          <div class="slide-secs">${Q.PRESHOW_ALL.filter(([id]) => slides.includes(id)).map(([id, label]) => `<label class="break-len"><b>${esc(label)}</b> <input id="ss-${id}" type="number" inputmode="numeric" min="${Q.SLIDE_MIN}" max="${Q.SLIDE_MAX}" step="1" value="${Q.slideSecs(last.live.slideSecs, id)}"> sec</label>`).join('')}
          <button class="btn sm" data-h="slsecs">Save</button></div></section>` : ''}
        ${kfHtml(order, cur)}
        <section class="panel"><h2>Reset</h2>${testSaved ? `<p class="test-note">Test data is loaded: test guests, songs, votes${judges.length ? ', judges\' scores' : ''}${testSaved === 'after' ? ' and feedback' : ''}.</p>` : ''}<p class="hint">Use this after a rehearsal. It deletes every audience vote and judge score, and clears the stage's voting and the results finale. Songs stay.</p>
          <label class="check reset-here"><input type="checkbox" id="resetHere"> Also remove everyone who checked in</label>
          <div class="row"><button class="btn danger" data-h="reset">Reset votes and scores</button></div>
          <p class="hint" style="margin-top:16px">To practise the night: <b>Load test data</b> adds pretend guests (marked 🧪), songs, audience votes${judges.length ? ', judges\' scores' : ''} and feedback for where the night is. Your real check-ins, songs and votes stay, but guests on the event page see the test data too while it's loaded. Pick where the night is:</p>
          <ul class="test-states">${T.TEST_STATES.map(([, label, what]) => `<li><b>${esc(label)}</b><small>${esc(what)}</small></li>`).join('')}</ul>
          <p class="hint">What's on the big screen and the feedback form's open/closed are saved first, and <b>Put my setup back</b> restores them and removes every bit of test data.${testSaved ? ` Loaded now: <b>${esc(T.TEST_STATES.find(([id]) => id === testSaved)?.[1] || 'test data')}</b>.` : ''}${voting && !judges.length ? ' (This event has no judges, so there are no judges\' scores.)' : ''}</p>
          <div class="row">${T.TEST_STATES.map(([id, label]) => `<button class="btn${testSaved === id ? ' primary' : ''}" data-h="tload" data-s="${id}">🧪 ${esc(label)}</button>`).join('')}
            ${testSaved ? '<button class="btn" data-h="trestore">Put my setup back</button>' : ''}</div>
          ${ev.testing ? '<p class="hint" style="margin-top:16px">Test mode: <b>Clear everything</b> deletes every song, check-in, vote, score, photo and feedback answer, real or test, and closes requests.</p><button class="btn danger" data-h="clear">Clear everything</button>' : ''}</section>`;
    }
    // Inputs keep what's being typed across redraws (live updates redraw the tab)
    function keepInputs(root, fn) {
      const vals = [...root.querySelectorAll('input[id]')].map((x) => [x.id, x.value]), foc = document.activeElement?.id;
      fn();
      for (const [id, v] of vals) { const x = root.querySelector(`#${id}`); if (x && id !== 'voteSeconds') x.value = v; }
      if (foc) root.querySelector(`#${foc}`)?.focus();
    }
    // The pill behind a switch's chosen button (The Voice's placeSegs)
    const segAt = {};
    function placeSegs(root = main) {
      for (const seg of root.querySelectorAll('.seg[data-seg]')) {
        const pill = seg.querySelector('.seg-pill'), on = seg.querySelector('button.on');
        if (!pill) continue;
        if (!on || !seg.offsetWidth) { pill.style.opacity = '0'; continue; }
        const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight }, from = segAt[seg.dataset.seg];
        const put = (r) => { pill.style.transform = `translate(${r.x}px, ${r.y}px)`; pill.style.width = `${r.w}px`; pill.style.height = `${r.h}px`; };
        pill.style.opacity = '1';
        if (from && (from.x !== to.x || from.y !== to.y || from.w !== to.w)) { pill.style.transition = 'none'; put(from); void pill.offsetWidth; pill.style.transition = ''; put(to); }
        else { pill.style.transition = 'none'; put(to); void pill.offsetWidth; pill.style.transition = ''; }
        segAt[seg.dataset.seg] = to;
      }
    }
    // Every second: the pre-show slide the screen is on (and how far into it), and the vote's clock
    const clockT = setInterval(() => {
      if (!last || tab !== 'live') return;
      const seg = main.querySelector('[data-seg="slide"]');
      if (seg && Q.liveSection(last.live) === 'preshow') {
        const on = Q.slideNow(slides, Date.now(), last.live.slide, last.live.slideSecs);
        const b = on && seg.querySelector(`button[data-id="${on.id}"]`);
        if (b && !b.classList.contains('on')) { seg.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); placeSegs(seg.parentElement); }
        const bar = seg.querySelector('[data-ps-bar]');
        if (bar) bar.style.width = `${(on && !on.paused ? on.into : 0) * 100}%`;
      }
    }, 1000);
    stops.push(() => clearInterval(clockT));

    function draw() {
      if (!location.hash.startsWith('#host/') || dragging) return;
      const st = last, order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs), tier = Q.tiers(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur, lens: Q.lensOf(st.reqs) });
      const why = closedWhy(ev, st, times);
      const sung = st.reqs.filter((r) => r.status === 'sung').sort((a, b) => msOf(b.sungAt) - msOf(a.sungAt));
      const votes = voting ? V.willVote([cur, ...order], st.reqs, st.live.voted || []) : new Set();
      const voteTag = (r) => (votes.has(r.id) ? ' <small class="q-tag vote" title="A singer\'s first solo song: voted on">🗳️ vote</small>' : '');
      if (!$('hostView')) {
        const u = c.user() || {};
        main.innerHTML = `<header class="run-top"><a class="run-logo" href="#" title="All events">${ev.logo ? `<img src="${esc(ev.logo)}" alt="${esc(ev.name)}">` : `<b>${esc(ev.name)}</b>`}</a>
            <div class="run-me">${u.photoURL ? `<img class="run-pic" src="${esc(u.photoURL)}" alt="" referrerpolicy="no-referrer">` : ''}<div><b>${esc(u.displayName || '')}</b><small>${esc(u.email || '')}</small></div>
              <a class="linkish" href="#">All events</a><button class="linkish" data-a="signout">Sign out</button></div></header>
          <div id="runTabs"></div><div id="hostView"></div><section class="panel" id="hostAdd"></section>`;
      }
      const E = encodeURIComponent(eid), tb = (t, label) => `<button role="tab" aria-selected="${tab === t}" class="${tab === t ? 'on' : ''}" data-h="tab" data-t="${t}">${label}</button>`;
      $('runTabs').innerHTML = `<div class="tabs run-tabs" role="tablist">${tb('live', 'Live')}${tb('queue', `Queue <span class="count">${order.length || ''}</span>`)}${tb('people', `Attendees <span class="count">${st.here.length || ''}</span>`)}${voting ? tb('scores', 'Scores') : ''}${dressing ? tb('dressed', `Best dressed <span class="count">${sc.outfits.length || ''}</span>`) : ''}${tb('feedback', `Feedback <span class="count">${sc.feedback.length || ''}</span>`)}${tb('setup', 'Setup')}
          <span class="tablinks"><a class="tablink" href="#edit/${E}">Edit event</a><a class="tablink gold" href="#screen/${E}" target="_blank" rel="noopener" title="Open it on the KaraFun Mac, on the projector">Open big screen ↗</a></span></div>`;
      $('hostAdd').hidden = tab !== 'queue';
      if (!$('hostAdd').dataset.drawn) drawAdd();
      else drawWho();
      const view = $('hostView');
      keepInputs(view, () => {
        view.innerHTML = `<p class="night-err bad"></p>${tab === 'live' ? liveHtml(st, order, cur) : tab === 'queue' ? queueHtml(st, order, cur, times, tier, sung, voteTag, why)
          : tab === 'setup' ? setupHtml(order, cur) : tab === 'scores' && voting ? scoresHtml(st) : tab === 'dressed' && dressing ? dressedHtml(st) : tab === 'feedback' ? FB.hostTabHtml({ ev, list: sc.feedback, esc, eid }) : peopleHtml(st)}`;
      });
      placeSegs();
    }
    // Scores: every voted song, best first, with the audience's average, each judge's score and the final score
    function scoresHtml(st) {
      const ranked = V.ranking(st.live.voted || [], st.reqs, scoreOf), sh = V.weightShares(ev.voting, judges);
      const notes = ranked.flatMap(({ r, s }) => s.judges.filter((j) => j.note).map((j) => `<li><b>${esc(j.name)}</b> on ${esc(r.names.join(' & '))}: ${esc(j.note)}</li>`));
      return `<section class="panel"><h2>Best performance</h2>
        <p class="hint">Each singer's first solo song. Final score = the weighted average of the audience's average (${sh.audience}%)${judges.map((j) => ` and ${esc(j.name)} (${sh[j.id]}%)`).join('')}; a judge who skipped a song doesn't count for it. Only votes from people still checked in count.</p>
        ${ranked.length ? `<div class="table-wrap"><table class="score-table"><thead><tr><th>#</th><th>Singer</th><th>Audience</th>${judges.map((j) => `<th>${esc(j.name)}</th>`).join('')}<th>Final</th></tr></thead>
          <tbody>${ranked.map(({ r, s }, i) => `<tr${r.status === 'now' ? ' class="now"' : ''}><td>${s.final == null ? '' : i + 1}</td><td><b>${esc(r.names.join(' & '))}</b><small>${esc(r.song)}${r.status === 'now' ? ' · on stage' : ''}</small></td>
            <td>${V.fmtScore(s.audienceAvg, 2)}<small>${s.audienceVotes} vote${s.audienceVotes === 1 ? '' : 's'}</small></td>
            ${s.judges.map((j) => `<td${j.note ? ` title="${esc(j.note)}"` : ''}>${V.fmtScore(j.score)}${j.note ? ' 💬' : ''}</td>`).join('')}<td><b>${V.fmtScore(s.final, 2)}</b></td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted">No songs voted on yet.</p>'}
        ${notes.length ? `<details><summary>Judges' notes (${notes.length})</summary><ul class="j-notes">${notes.join('')}</ul></details>` : ''}</section>`;
    }
    // Best dressed: everyone's photo (only hosts see them all), the shortlist, and the voting
    function dressedHtml(st) {
      const d = st.live.dressed || {}, vs = dressVs(st), short = shortlist(), counts = V.dressedCounts(sc.dvotes, short, voters());
      const total = [...counts.values()].reduce((a, b) => a + b, 0), showCounts = d.locked || vs.open;
      const test = ev.testing ? `<button class="btn sm launch" data-h="dfakeimg">Add test photos</button>${vs.open ? '<button class="btn sm launch" data-h="dfake">Pretend votes</button>' : ''}` : '';
      const ctl = vs.open ? `<span>🗳️ Best dressed voting is open: <b>${total}</b> vote${total === 1 ? '' : 's'}.</span><button class="btn sm" data-h="dclose">Close voting</button>`
        : d.locked ? `<span class="muted">Voting closed: ${total} vote${total === 1 ? '' : 's'}.</span><button class="btn sm" data-h="dopen">Reopen voting</button><button class="linkish" data-h="dunlock">Let guests change photos again</button>`
        : `<button class="btn primary" data-h="dopen"${short.length < 2 ? ' disabled title="Shortlist at least 2 photos first"' : ''}>Open best dressed voting</button>`;
      return `<section class="panel"><h2>Best dressed</h2>
        <p class="hint">Checked-in guests upload one photo on the event page; only hosts see them. ⭐ the ones for the shortlist (at least 2), then open voting after the show: guests who checked in pick one favourite, not themselves, until you close it. Photos can't change once voting opens. The winner isn't revealed on the big screen: announce it yourself, then click <b>🏆 Winner</b> on their photo to put the prize on their profile.</p>
        <div class="vote-ctl">${ctl}${test}</div>
        ${sc.outfits.length ? `<p class="muted">${sc.outfits.length} photo${sc.outfits.length === 1 ? '' : 's'} · ${short.length} on the shortlist</p>
        <ul class="dress-host">${sc.outfits.map((o) => `<li class="${o.shortlisted ? 'on' : ''}"><img src="${esc(o.photo)}" alt="" loading="lazy">
          <div><b>${esc(o.name)}</b>${showCounts && o.shortlisted ? ` · ${counts.get(o.uid) || 0} vote${counts.get(o.uid) === 1 ? '' : 's'}` : ''}</div>
          <div class="row"><button class="btn sm${o.shortlisted ? ' primary' : ''}" data-h="dshort" data-uid="${esc(o.uid)}"${vs.open ? ' disabled' : ''}>${o.shortlisted ? '⭐ Shortlisted' : '☆ Shortlist'}</button>
            ${d.locked && !vs.open && o.shortlisted ? `<button class="btn sm${sc.prizes.dressed === o.uid ? ' primary' : ''}" data-h="dprize" data-uid="${esc(o.uid)}" aria-pressed="${sc.prizes.dressed === o.uid}">${sc.prizes.dressed === o.uid ? '🏆 Winner: on their profile' : '🏆 Winner'}</button>` : ''}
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
    // Attendees: everyone checked in, with their details (their songs are in Queue and Scores). Someone an organizer added
    // who hasn't signed in yet is checked in as inv-…: their details come from invitedMembers, through inviteCheckins.
    let invById = null, invLoading = false; const invTried = new Set(), att = { q: '', sort: 'joined-desc' };
    function loadInvites(st) {
      if (invLoading) return;
      invLoading = true;
      Promise.all([fs.getDocs(fs.collection(db, 'inviteCheckins')), fs.getDocs(fs.collection(db, 'invitedMembers'))]).then(([ic, im]) => {
        const byEmail = new Map(im.docs.map((d) => [d.id, d.data()]));
        invById = new Map(ic.docs.map((d) => [d.data().events?.[eid]?.id, { email: d.id, ...(byEmail.get(d.id) || {}) }]).filter(([k]) => k));
      }).catch(() => { invById = new Map(); }).finally(() => { invLoading = false; draw(); });
    }
    function peopleHtml(st) {
      const uids = st.here.map((h) => h.uid);
      const need = uids.filter((x) => !members.has(x) && !x.startsWith('test-') && !x.startsWith('inv-') && !L.isDeletedId(x));
      const invs = uids.filter((x) => x.startsWith('inv-'));
      // (load again when someone new was checked in at the desk; once per new id, so a missing one doesn't loop)
      const fresh = invs.filter((x) => !invTried.has(x));
      if (fresh.length && !invLoading) { fresh.forEach((x) => invTried.add(x)); loadInvites(st); }
      if (invs.length && !invById) return '<p class="loading"><i></i><i></i><i></i><span>Loading the attendees…</span></p>';
      if (need.length) {
        need.forEach((x) => members.set(x, null));
        Promise.all(need.map((x) => fs.getDoc(fs.doc(db, 'members', x)).then((d) => members.set(x, d.data() || {})).catch(() => members.set(x, {})))).then(draw);
        return '<p class="loading"><i></i><i></i><i></i><span>Loading the attendees…</span></p>';
      }
      if (uids.some((x) => members.get(x) === null)) return '<p class="loading"><i></i><i></i><i></i><span>Loading the attendees…</span></p>';
      // Join # is the order they checked in; the average is of every vote they've given tonight
      const joined = [...st.here].sort((a, b) => msOf(a.at) - msOf(b.at)).map((h) => h.uid);
      const avgOf = (uid) => { const v = sc.votes.filter((y) => y.uid === uid && Number.isInteger(y.score) && y.score >= 1 && y.score <= 10); return v.length ? { avg: v.reduce((a, y) => a + y.score, 0) / v.length, n: v.length } : null; };
      const all = st.here.map((h) => {
        const x = h.uid, inv = x.startsWith('inv-') ? invById?.get(x) : null;
        const m = L.isDeletedId(x) ? { first: L.DELETED_NAME } : { first: h.first, last: h.last, ...(inv || members.get(x) || {}) };
        return { x, h, m, inv: x.startsWith('inv-'), no: joined.indexOf(x) + 1, v: avgOf(x), name: `${m.first || ''} ${m.last || ''}`.trim() };
      });
      const q = att.q.trim().toLowerCase();
      const [key, dir] = att.sort.split('-'), sign = dir === 'asc' ? 1 : -1;
      const rows = all.filter((r) => !q || `${r.name} ${r.m.email || ''}`.toLowerCase().includes(q)).sort((a, b) =>
        key === 'name' ? sign * a.name.localeCompare(b.name)
          : key === 'avg' ? (!a.v - !b.v) || sign * ((a.v?.avg || 0) - (b.v?.avg || 0)) || a.no - b.no // no votes: last
            : sign * (a.no - b.no));
      const opt = (v, t) => `<option value="${v}"${att.sort === v ? ' selected' : ''}>${t}</option>`;
      return `<section class="panel">
        <div class="filter aud-filter"><input id="attSearch" placeholder="Search by name or email" aria-label="Search attendees by name or email" value="${esc(att.q)}">
          <select id="attSort" aria-label="Sort the attendees">${opt('joined-desc', 'Join # (newest first)')}${opt('joined-asc', 'Join # (first to join first)')}${opt('avg-desc', 'Average (highest first)')}${opt('avg-asc', 'Average (lowest first)')}${opt('name-asc', 'Name (A–Z)')}${opt('name-desc', 'Name (Z–A)')}</select></div>
        <ul class="people">${rows.map(({ x, h, m, inv, no, v }) => {
          const photo = m.photo ? `<img class="avatar md" src="${esc(m.photo)}" alt="" referrerpolicy="no-referrer">` : `<span class="avatar md">${esc(((m.first || '?')[0] + ((m.last || '')[0] || '')).toUpperCase())}</span>`;
          return `<li>${photo}<button class="btn sm ghost checkout" data-h="checkout" data-id="${esc(x)}">Check out</button><div><b>${esc(m.first || '')} ${esc(m.last || '')}</b> <span class="muted">· #${no}${v ? ` · average vote ${v.avg.toFixed(1)} (${v.n})` : ''} · checked in ${h.at ? Q.fmtClock(msOf(h.at)) : ''}${x.startsWith('test-') ? ' · test' : ''}${inv ? ' · account not activated yet' : ''}</span>
            <div class="muted">${[m.phone, m.instagram && `@${m.instagram}`, m.email].filter(Boolean).map(esc).join(' · ')}</div></div></li>`;
        }).join('') || `<li class="muted">${all.length ? 'No one matches that.' : 'No one has checked in yet.'}</li>`}</ul></section>`;
    }

    // Results finale: lock in the results as they are now (organizers only can read them), then the big screen steps
    // through the event's ticked finale slides
    // ---- Test data (test-data.js): load one of four points in the night, or put the real setup back ----
    async function writeAll(ops) { // [(batch) => void]
      for (let i = 0; i < ops.length; i += 400) { const b = live.lf.writeBatch(live.ldb); ops.slice(i, i + 400).forEach((op) => op(b)); await b.commit(); }
    }
    async function clearTest(st) {
      const lf = live.lf, D = (...p) => lf.doc(live.ldb, 'clubEvents', eid, ...p);
      const fb = await lf.getDocs(lf.collection(live.ldb, 'clubEvents', eid, 'feedback')).catch(() => ({ docs: [] }));
      await writeAll([
        ...st.here.filter((h) => T.isTestId(h.uid)).map((h) => (b) => b.delete(D('checkins', h.uid))),
        ...st.reqs.filter((r) => r.test || r.performers.some(T.isTestId)).map((r) => (b) => b.delete(ref(r.id))),
        ...sc.votes.filter((v) => T.isTestId(v.uid)).map((v) => (b) => b.delete(D('votes', `${v.rid}_${v.uid}`))),
        ...sc.scores.filter((x) => x.uid === 'test').map((x) => (b) => b.delete(D('scores', `${x.rid}_${x.jid}`))),
        ...sc.outfits.filter((o) => T.isTestId(o.uid)).map((o) => (b) => b.delete(D('outfits', o.uid))),
        ...sc.dvotes.filter((v) => T.isTestId(v.uid)).map((v) => (b) => b.delete(D('dressedVotes', v.uid))),
        ...fb.docs.filter((d) => d.data().test).map((d) => (b) => b.delete(d.ref)),
      ]);
    }
    async function loadTest(st, state) {
      const lf = live.lf, D = (...p) => lf.doc(live.ldb, 'clubEvents', eid, ...p), TS = (ms) => lf.Timestamp.fromMillis(ms);
      const label = T.TEST_STATES.find(([id]) => id === state)[1];
      if (!await ask(`Load the “${label}” test data? Pretend guests, songs and votes are added beside your real ones${ev.published ? ', and guests on the event page see them' : ''}. Put my setup back removes them.`, { ok: 'Load test data' })) return;
      const saved = await lf.getDoc(savedRef());
      if (!saved.exists()) { // the real setup, saved once (loading another state keeps the first save)
        const [lv, rv] = await Promise.all([lf.getDoc(liveRef()), lf.getDoc(revealRef())]);
        await lf.setDoc(savedRef(), { live: lv.data() || {}, reveal: rv.data() || null, feedbackOpen: !!ev.feedbackOpen, at: lf.serverTimestamp() });
      }
      await lf.setDoc(savedRef(), { state }, { merge: true }); // which one is loaded
      await clearTest(st);
      const d = T.buildTestData({ state, now: Date.now(), ev, judges, taken: new Set(st.reqs.filter((r) => !r.test).map((r) => r.id)), testAnswers: (rand) => FL.testAnswers(ev, rand) });
      const t = (r) => ({ ...r, at: TS(r.at), ...(r.startedAt ? { startedAt: TS(r.startedAt) } : {}), ...(r.sungAt ? { sungAt: TS(r.sungAt) } : {}) });
      await writeAll([
        ...d.checkins.map((h) => (b) => b.set(D('checkins', h.uid), { first: h.first, last: h.last, at: TS(h.at), by: 'test', test: true })),
        ...d.requests.map(({ id, ...r }) => (b) => b.set(ref(id), { ...t(r), by: c.user().uid })),
        ...d.votes.map((v) => (b) => b.set(D('votes', `${v.rid}_${v.uid}`), t(v))),
        ...d.scores.map((x) => (b) => b.set(D('scores', `${x.rid}_${x.jid}`), t(x))),
        ...d.feedback.map((f) => (b) => b.set(lf.doc(lf.collection(live.ldb, 'clubEvents', eid, 'feedback')), { ...f, at: lf.serverTimestamp() })),
      ]);
      const lv = { ...d.live, ...(d.live.vote ? { vote: { ...d.live.vote, at: TS(d.live.vote.at) } } : {}) };
      await lf.setDoc(liveRef(), { reveal: { on: false }, vote: { open: false }, screen: Q.screenState(false), ...lv }, { merge: true });
      if (d.reveal) await lf.setDoc(revealRef(), { ...d.reveal, at: lf.serverTimestamp() }); else await lf.deleteDoc(revealRef()).catch(() => {});
      if (!!ev.feedbackOpen !== d.feedbackOpen) { await fs.updateDoc(fs.doc(db, 'clubEvents', eid), { feedbackOpen: d.feedbackOpen }); ev.feedbackOpen = d.feedbackOpen; }
      testSaved = state;
      toast(`Loaded the “${label}” test data.`);
    }
    async function restoreTest(st) {
      const lf = live.lf, saved = await lf.getDoc(savedRef());
      if (!await ask('Put your setup back? Every bit of test data is removed, and the big screen, voting, finale and feedback form go back to how they were.', { ok: 'Put it back' })) return;
      await clearTest(st);
      if (saved.exists()) {
        const s = saved.data();
        await lf.setDoc(liveRef(), s.live || {}); // as it was, whole
        if (s.reveal) await lf.setDoc(revealRef(), s.reveal); else await lf.deleteDoc(revealRef()).catch(() => {});
        if (!!ev.feedbackOpen !== !!s.feedbackOpen) { await fs.updateDoc(fs.doc(db, 'clubEvents', eid), { feedbackOpen: !!s.feedbackOpen }); ev.feedbackOpen = !!s.feedbackOpen; }
        await lf.deleteDoc(savedRef());
      }
      testSaved = false;
      toast('Your setup is back.');
    }
    async function resetVotes(st, alsoHere) {
      if (!await ask(`Delete every audience vote and judge score${alsoHere ? ', and remove everyone who checked in' : ''}? This can't be undone.`, { ok: 'Reset' })) return;
      const lf = live.lf, D = (...p) => lf.doc(live.ldb, 'clubEvents', eid, ...p);
      await placesOff();
      await writeAll([
        ...sc.votes.map((v) => (b) => b.delete(D('votes', `${v.rid}_${v.uid}`))),
        ...sc.scores.map((x) => (b) => b.delete(D('scores', `${x.rid}_${x.jid}`))),
        ...(alsoHere ? st.here.flatMap((h) => [(b) => b.delete(D('checkins', h.uid)), ...(T.isTestId(h.uid) || h.uid.startsWith('inv-') ? [] : [(b) => b.delete(lf.doc(live.ldb, 'members', h.uid, 'attended', eid))])]) : []),
      ]);
      await lf.setDoc(liveRef(), { voted: [], vote: { open: false, rid: lf.deleteField() }, reveal: { on: false } }, { merge: true });
      await lf.deleteDoc(revealRef()).catch(() => {});
      toast(alsoHere ? 'Votes, scores and check-ins are cleared.' : 'Votes and scores are cleared.');
    }
    async function startFinale(st) {
      const lf = live.lf, ranked = V.ranking(st.live.voted || [], st.reqs, scoreOf), places = V.revealPlaces(ranked);
      if (!places.length) { toast('No one has votes or scores yet.', 'bad'); return; }
      const top = ranked.filter((x) => x.s.final != null).slice(0, 10).map((x) => x.r.id);
      const warn = V.revealWarnings(ranked, V.voteState(st.live.vote, Date.now()).open);
      if (!await ask(`Start the results finale? This locks in the top ${places.length} as they are now, closes any open voting and switches the projector to the big screen.${warn.length ? ` ${warn.join(' ')}` : ''}`, { ok: 'Start the finale' })) return;
      await placesOff(); // (a finale started again: the last one's places come off)
      await lf.setDoc(revealRef(), { places, top, slides: ev.slides?.finale || V.FINALE_ORDER, dressed: null, dressedName: '', at: lf.serverTimestamp() });
      await lf.setDoc(liveRef(), { reveal: { on: true, step: 0, shown: 0, music: null }, section: 'show', preshow: false, vote: { open: false }, screen: Q.screenState(false) }, { merge: true });
    }
    const err = (e) => { const el = main.querySelector('.night-err'); if (el) el.textContent = `Couldn't save: ${e.code || e.message}`; };
    main.onclick = async (e) => {
      const hs = e.target.closest('.q-history > summary');
      if (hs) { hist.open = !hs.parentElement.open; return; } // (it opens or closes after this)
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
        else if (b.dataset.h === 'up') { // Next ▶ / Start: whoever's on stage is done, this song goes on (as The Voice's Next)
          const batch = lf.writeBatch(live.ldb), cur = nowReq(st.reqs), r = st.reqs.find((x) => x.id === id);
          const upd = { section: 'show', preshow: false };
          if (cur) batch.update(ref(cur.id), { status: 'sung', sungAt: lf.serverTimestamp() });
          if (V.voteState(st.live.vote, Date.now()).open) upd.vote = { open: false };
          batch.update(ref(id), { status: 'now', startedAt: lf.serverTimestamp(), pinAfter: lf.deleteField() });
          if (st.live.screen?.kf) upd.screen = Q.screenState(false); // the big screen shows who's up
          if (voting && r && V.voteFor(r, st.reqs, st.live.voted || []) === 'ok') upd.voted = lf.arrayUnion(id); // a singer's first solo song: judges can score it from now
          batch.set(liveRef(), upd, { merge: true });
          await batch.commit();
        } else if (b.dataset.h === 'stageclear') {
          const cur = nowReq(st.reqs), batch = lf.writeBatch(live.ldb);
          if (cur) batch.update(ref(cur.id), { status: 'sung', sungAt: lf.serverTimestamp() });
          batch.set(liveRef(), { screen: Q.screenState(false), ...(V.voteState(st.live.vote, Date.now()).open ? { vote: { open: false } } : {}) }, { merge: true });
          await batch.commit();
        } else if (b.dataset.h === 'sec') { // the show's section (The Voice's Pre-show / Show intro / Show / Results finale)
          const to = b.dataset.s, from = Q.liveSection(st.live);
          if (to === from) return;
          if (to === 'finale') { await startFinale(st); return; }
          if (from === 'finale' && !await ask('End the results finale? The big screen goes back to the night.', { ok: 'End it' })) return;
          await lf.setDoc(liveRef(), { section: to, preshow: to === 'preshow', ...(to === 'intro' ? { intro: { step: 0, shown: 0 } } : {}), ...(from === 'finale' ? { reveal: { on: false } } : {}),
            ...(to !== 'show' && st.live.screen?.kf ? { screen: Q.screenState(false) } : {}) }, { merge: true });
        } else if (b.dataset.h === 'slgo') await lf.setDoc(liveRef(), { slide: { id: b.dataset.id, at: Date.now(), paused: !!st.live.slide?.paused } }, { merge: true });
        else if (b.dataset.h === 'slpause') {
          const on = Q.slideNow(slides, Date.now(), st.live.slide, st.live.slideSecs);
          if (on) await lf.setDoc(liveRef(), { slide: { id: on.id, at: Date.now(), paused: !st.live.slide?.paused } }, { merge: true });
        } else if (b.dataset.h === 'inext' || b.dataset.h === 'iback') {
          const it = st.live.intro || {}, m = Q.introMove(isteps(), jlist.length, it.step, it.shown, b.dataset.h === 'inext' ? 1 : -1);
          if (m) await lf.setDoc(liveRef(), { intro: m }, { merge: true });
        } else if (b.dataset.h === 'igo') await lf.setDoc(liveRef(), { intro: { step: Number(b.dataset.step), shown: 0 } }, { merge: true });
        else if (b.dataset.h === 'rgo') {
          const r = { step: Number(b.dataset.step), shown: 0 };
          await lf.setDoc(liveRef(), { reveal: { ...r, music: null } }, { merge: true });
          await placesOut(r);
        }
        else if (b.dataset.h === 'vopen' || b.dataset.h === 'vreopen') { // Song's over: open audience voting (with the timer, or until closed)
          const cur = nowReq(st.reqs);
          if (!cur) return;
          const ends = timerOn && voteSeconds > 0 ? lf.Timestamp.fromMillis(Date.now() + voteSeconds * 1000) : null;
          await lf.setDoc(liveRef(), { vote: { rid: cur.id, open: true, endsAt: ends, at: lf.serverTimestamp() }, voted: lf.arrayUnion(cur.id), screen: Q.screenState(false) }, { merge: true });
        } else if (b.dataset.h === 'vback') await lf.setDoc(liveRef(), { vote: lf.deleteField() }, { merge: true }); // the singer's slide again; their votes are kept
        else if (b.dataset.h === 'setleft' || b.dataset.h === 'vleftoff') {
          const n = b.dataset.h === 'vleftoff' ? (V.voteState(st.live.vote, Date.now()).left != null ? 0 : voteSeconds) : Math.round(Number($('setLeft')?.value));
          if (!Number.isFinite(n) || n < 0 || n > 600) { toast('Type 0 to 600 seconds.', 'bad'); return; }
          await lf.setDoc(liveRef(), { vote: { endsAt: n ? lf.Timestamp.fromMillis(Date.now() + n * 1000) : null } }, { merge: true });
        } else if (b.dataset.h === 'vtimer') { timerOn = !timerOn; draw(); }
        else if (b.dataset.h === 'checkout') { // like the desk's Undo: they're no longer checked in (their songs stay in the queue)
          const h = st.here.find((y) => y.uid === id);
          if (!h || !await ask(`Check out ${h.first} ${h.last}? They can't request songs or vote until they check in again. Songs they've requested stay in the queue.`, { ok: 'Check out' })) return;
          const batch = fs.writeBatch(db);
          batch.delete(fs.doc(db, 'clubEvents', eid, 'checkins', id));
          if (id.startsWith('inv-')) { // someone added by an organizer who hasn't signed in: forget it for when they do
            const inv = await fs.getDocs(fs.collection(db, 'inviteCheckins'));
            inv.docs.filter((d) => d.data().events?.[eid]?.id === id).forEach((d) => batch.update(d.ref, { [`events.${eid}`]: fs.deleteField() }));
          } else batch.delete(fs.doc(db, 'members', id, 'attended', eid));
          await batch.commit();
          toast(`${h.first} is checked out.`);
        } else if (b.dataset.h === 'slsecs') {
          const secs = {};
          for (const id of slides) {
            const n = Math.round(Number($(`ss-${id}`)?.value));
            if (!Number.isFinite(n) || n < Q.SLIDE_MIN || n > Q.SLIDE_MAX) { toast(`Each slide: ${Q.SLIDE_MIN} to ${Q.SLIDE_MAX} seconds.`, 'bad'); return; }
            secs[id] = n;
          }
          await lf.setDoc(liveRef(), { slideSecs: secs }, { merge: true });
          toast('Saved: the big screen uses the new times now.');
        } else if (b.dataset.h === 'qshow') await lf.setDoc(liveRef(), { queueShown: st.live.queueShown === false }, { merge: true });
        else if (b.dataset.h === 'mu') await lf.setDoc(liveRef(), { musicCmd: { cmd: b.dataset.c, seconds: b.dataset.c === 'next' ? 1 : 3, at: lf.serverTimestamp() } }, { merge: true });
        else if (b.dataset.h === 'dshort') {
          const o = sc.outfits.find((x) => x.uid === b.dataset.uid);
          if (o) await lf.updateDoc(lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid), { shortlisted: !o.shortlisted });
        } else if (b.dataset.h === 'ddrop') {
          const o = sc.outfits.find((x) => x.uid === b.dataset.uid);
          if (o && await ask(`Remove ${o.name}'s best dressed photo? They can upload another until voting opens.`, { ok: 'Remove' })) await lf.deleteDoc(lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid));
        } else if (b.dataset.h === 'dprize') { // puts best dressed on their profile (again: takes it off)
          const uid = b.dataset.uid, was = sc.prizes.dressed || null, now = was === uid ? null : uid;
          if (testSaved) { toast('Test data is loaded: prizes aren\'t saved to profiles.', 'bad'); return; }
          await savePrizes([...(was ? [{ uid: was, dressed: null }] : []), ...(now ? [{ uid: now, dressed: true }] : [])]);
          await lf.setDoc(prizesRef(), { dressed: now });
        } else if (b.dataset.h === 'dopen') await lf.setDoc(liveRef(), { dressed: { open: true, locked: true, endsAt: null } }, { merge: true });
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
        } else if (b.dataset.h === 'rnext' || b.dataset.h === 'rback') {
          const rv = st.live.reveal || {}, r = V.revealMove(sc.lock, rv.step, rv.shown, b.dataset.h === 'rnext' ? 1 : -1);
          if (r) {
            await lf.setDoc(liveRef(), { reveal: { ...r, music: null } }, { merge: true }); // the song plays again if 1st is revealed again
            await placesOut(r);
          }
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
        else if (b.dataset.h === 'tload') { b.disabled = true; try { await loadTest(st, b.dataset.s); } finally { b.disabled = false; } }
        else if (b.dataset.h === 'trestore') { b.disabled = true; try { await restoreTest(st); } finally { b.disabled = false; } }
        else if (b.dataset.h === 'reset') await resetVotes(st, !!$('resetHere')?.checked);
        else if (b.dataset.h === 'clear') {
          if (!await ask('Clear everything from this test? All songs, check-ins (and the event in those people\'s profiles), votes, judges\' scores and best dressed photos and feedback are deleted, and requests close.', { ok: 'Clear it all' })) return;
          b.disabled = true;
          const fbDocs = await Promise.all(['feedback', 'feedbackDone'].map((k) => lf.getDocs(lf.collection(live.ldb, 'clubEvents', eid, k)).then((q) => q.docs.map((d) => d.ref)).catch(() => [])));
          const docs = [...st.reqs.map((r) => ref(r.id)), ...st.lookups.map((l) => lookupRef(l.id)), ...st.here.flatMap((h) => [lf.doc(live.ldb, 'clubEvents', eid, 'checkins', h.uid), lf.doc(live.ldb, 'members', h.uid, 'attended', eid)]),
            ...sc.votes.map((v) => lf.doc(live.ldb, 'clubEvents', eid, 'votes', `${v.rid}_${v.uid}`)), ...sc.scores.map((x) => lf.doc(live.ldb, 'clubEvents', eid, 'scores', `${x.rid}_${x.jid}`)),
            ...sc.outfits.map((o) => lf.doc(live.ldb, 'clubEvents', eid, 'outfits', o.uid)), ...sc.dvotes.map((v) => lf.doc(live.ldb, 'clubEvents', eid, 'dressedVotes', v.uid)),
            ...(sc.lock.at ? [revealRef()] : []), prizesRef(), ...fbDocs.flat(), lf.doc(live.ldb, 'clubEventLive', eid)];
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
      if (!uid.startsWith('test-') && !uid.startsWith('judge-') && !L.isDeletedId(uid)) {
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
    const qrBox = (big, title = 'Request a song', sub = 'Check in at the door, then scan') => (qr ? `<aside class="scr-qr${big === true ? ' big' : big ? ` ${big}` : ''}"><div class="qr">${qr}</div><div><b>${title}</b><span>${sub}</span></div></aside>` : '');
    // ---- The Voice's big screen, in this event's look: "SUO Karaoke Club presents…" over the event's logo, the QR code
    // in the top corner, the logo in the other, and a singer's slide with "Vote now on your phone" when voting opens
    const KC_LINE = '/assets/logos/general/kc-line-white-1000.png';
    const CAMERA = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="12" r="4.3" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="17.6" cy="6.4" r="1.4"/></svg>';
    const presents = () => `<p class="vs-presents"><img src="${KC_LINE}" alt="SUO Karaoke Club"><span>presents…</span></p>`;
    const bigLogo = () => `<h1 class="vs-logo">${ev.logo ? `<img src="${esc(ev.logo)}" alt="${esc(ev.name)}">` : esc(ev.name)}</h1>`;
    const brand = () => `<header class="vs-top">${ev.logo ? `<img class="vs-brand" src="${esc(ev.logo)}" alt="${esc(ev.name)}">` : `<b class="vs-brand">${esc(ev.name)}</b>`}</header>`;
    const joinBox = () => (qr ? `<aside class="vs-join"><div class="qr">${qr}</div><div><span class="k">Scan to request<br>a song</span><div class="jb-count" data-here>${last.here.length} checked in</div></div></aside>` : '');
    const follow = () => `<div class="slide-follow">Follow <img class="logo" src="${KC_LINE}" alt="SUO Karaoke Club"> : <span class="ig">${CAMERA}karaokeclub_suo</span></div>`;
    // "Vote now on your phone" as a wave of hopping letters, its timing from the clock so a redraw doesn't restart it
    const wave = (text) => { const t = (Date.now() % 2200) / 1000; return [...text].map((ch, i) => (ch === ' ' ? '<span class="sp"> </span>' : `<span aria-hidden="true" style="animation-delay:${(i * 0.045 - t).toFixed(3)}s">${esc(ch)}</span>`)).join(''); };
    const amp = (t) => t.replace(/&amp;/g, '<span class="amp">&amp;</span>'); // t: already escaped
    // The singer's number tonight (Performance #3)
    const perfNo = (r) => { const at = (x) => msOf(x.startedAt) || msOf(x.sungAt) || Infinity; return Math.max(1, last.reqs.filter((x) => (x.status === 'sung' || x.status === 'now') && at(x) <= at(r)).length); };
    const circle = (uid, name, cls = '') => { const p = photoOf(uid); return `<div class="slide-photo${cls}">${p ? `<img src="${esc(p)}" alt="" referrerpolicy="no-referrer">` : `<span>${initials(name)}</span>`}</div>`; };
    function singerSlide(r, phase, n) {
      const voteLayout = phase !== 'performing', duo = r.performers.length > 1;
      const lines = duo ? [`${r.names.slice(0, -1).join(', ')} &`, r.names[r.names.length - 1]] : [r.names[0]];
      const len = Math.max(...lines.map((x) => x.length));
      const size = (voteLayout ? 0.7 : 1) * Math.min(9.5, Math.max(7, 145 / Math.max(8, len))) * S.screenScale(ev, 'name');
      const call = phase === 'voting'
        ? `<div class="slide-vote"><span class="pulse vote-wave" aria-label="${esc(T('vote'))}">${wave(S.screenText(ev, 'vote'))}</span>
          <div class="vote-sub"><span class="countdown" data-left></span><span class="votes-in" data-votes>${n} vote${n === 1 ? '' : 's'} in</span></div></div>`
        : phase === 'closed' ? `<div class="slide-vote quiet"><span>Voting closed · thanks for voting!</span><span class="vote-total" data-votes-total>${n} total</span></div>` : follow();
      return `<div class="slide${voteLayout ? ' singer' : ''}">
        <h2 class="slide-num">${T('now').replace('{n}', perfNo(r))}</h2>
        ${voteLayout ? `<div class="slide-call">${call}</div>` : ''}
        <div class="slide-body">
          ${duo ? `<div class="slide-duo">${circle(r.performers[0], r.names[0], ' duo-cap')}${circle(r.performers[1], r.names[1], ' duo-mate')}</div>` : circle(r.performers[0], r.names[0])}
          <div class="slide-info"><div class="slide-name" style="font-size:calc(${size.toFixed(2)}vh * var(--fit))">${lines.map(esc).join('<br>')}</div>
            <ul><li>${ICON.note}<span class="dash">-</span><span>${esc(r.song)}</span></li><li>${ICON.person}<span class="dash">-</span><span>${esc(r.artist)}</span></li></ul></div>
        </div>
        ${voteLayout ? '<div class="np-room"></div>' : `<div class="slide-foot">${call}</div>`}</div>`;
    }
    // A long name shrinks until the singer's details fit beside the photo
    function fitSlide() {
      const pz = $('scrScene')?.querySelector('.vs-prizes'); // many prizes, or long names: smaller until they all fit
      if (pz) {
        // Every line the same size: smaller (to 70%) while a name wraps onto a second line, then until they all fit
        pz.querySelectorAll('img').forEach((im) => { if (!im.complete) im.onload = fitSlide; }); // its width counts too
        const wraps = () => [...pz.querySelectorAll('b')].some((b) => b.offsetHeight > parseFloat(getComputedStyle(b).fontSize) * 1.7);
        let f = 1;
        pz.style.setProperty('--fit', '1');
        for (let k = 0; k < 40 && ((f > 0.7 && wraps()) || pz.scrollHeight > pz.clientHeight + 2 || pz.scrollWidth > pz.clientWidth + 2); k++) { f *= 0.96; pz.style.setProperty('--fit', f.toFixed(3)); }
      }
      const info = $('scrScene')?.querySelector('.slide-info');
      if (!info) return;
      const body = info.parentElement;
      let f = 1;
      info.style.setProperty('--fit', '1');
      for (let k = 0; k < 24 && (info.scrollHeight > body.clientHeight + 2 || info.scrollWidth > info.clientWidth + 2); k++) { f *= 0.94; info.style.setProperty('--fit', f.toFixed(3)); }
    }
    const circles = (items) => { const n = items.length, d = n <= 3 ? 34 : n <= 6 ? 27 : n <= 10 ? 22 : n <= 16 ? 17 : 13;
      return `<ul class="circles" style="--d:${d}vh">${items.map(([uid, name, extra = ''], i) => `<li style="--i:${i}"${extra}>${circle(uid, name, ' circle')}<b>${esc(name)}</b></li>`).join('')}</ul>`; };
    // Prize pool, laid out like The Voice's: a big centred line per prize with its picture beside it, filling the slide
    function prizeRows(key) {
      const lines = P.prizeLines(ev, key), one = key === 'bestDressed' && lines.length < 2; // the only one: its picture big, its name under it
      return `<ul class="vs-prizes${one ? ' one' : ''}" style="--n:${lines.length || 1}">${lines.map((x, i) => `<li class="${x.tone ? `place-${x.tone}` : ''}" style="--i:${i}">${x.label ? `<span class="pz-place">${esc(x.label)}${x.name ? ':' : ''}</span>` : ''}${x.name ? `<b>${esc(x.name)}</b>` : ''}${x.pic ? `<img src="${esc(x.pic)}" alt="">` : ''}</li>`).join('')}</ul>`;
    }
    // The pre-show slides and the show intro's (the Voice's cycle slides)
    function cycSlide(id) {
      if (id === 'welcome') {
        // Like The Voice's: "SUO Karaoke Club presents…", the logo, then "Starts in: 102d 8h 37m" (the time ticks in place);
        // the date and place instead when the event has no show time
        const cd = S.countdown(ev, Date.now());
        const line = !cd ? `<p class="lede">${esc(L.eventWhen(ev))}${ev.location ? ` · ${esc(ev.location)}` : ''}</p>`
          : `<p class="lede cd-line">${cd.to ? `${cd.label}: <b class="cd-time" data-cd="${cd.to}">${S.untilText(cd.to, Date.now())}</b>` : cd.label}</p>`;
        return `<div class="vs-center vs-welcome">${presents()}${bigLogo()}${line}</div>`;
      }
      if (id === 'prizes') return `<div class="slide cyc-slide"><h1 class="jin-head cyc-head pz-head"><span>${esc(T('prizes'))}</span></h1>
        ${prizeRows('performance')}<div class="slide-foot">${follow()}</div></div>`;
      if (id === 'dressprize') return `<div class="slide cyc-slide"><h1 class="jin-head cyc-head pz-head dress"><span>Best dressed:</span></h1>
        ${prizeRows('bestDressed')}<p class="pz-note">Voted by you after the show</p><div class="slide-foot">${follow()}</div></div>`;
      return `<div class="slide cyc-slide scan"><h1 class="jin-head cyc-head"><span>${amp(T('scan'))}</span></h1>
        <div class="scan-body">${qr ? `<div class="qr scan-qr">${qr}</div>` : ''}<ol class="scan-steps">
          <li><b>1</b><span>Point your phone's camera at the code</span></li><li><b>2</b><span>Sign in with Google</span></li>
          <li><b>3</b><span>Check in at the door</span></li><li><b>4</b><span>Request a song${voting ? ', and vote after every singer' : ''}</span></li></ol></div>
        <div class="slide-foot">${follow()}</div></div>`;
    }
    // The show intro (the host steps through it): welcome, tonight's singers, the prizes, the judges one at a time, how to vote
    const judgesList = V.cleanJudges(ev.judges);
    function introMain(st) {
      const steps = Q.introSteps(ev, judgesList.length), it = st.live.intro || {}, i = Math.min(it.step || 0, Math.max(0, steps.length - 1)), id = steps[i] || 'intro';
      if (id === 'intro') return ['welcome', cycSlide('welcome')];
      if (id === 'prizes' || id === 'dressprize' || id === 'scan') return [id, cycSlide(id)];
      if (id === 'singers') {
        const seen = new Map();
        st.reqs.forEach((r) => r.performers.forEach((uid, k) => { if (!seen.has(uid)) seen.set(uid, r.names[k]); }));
        const list = [...seen].slice(0, 24);
        return ['singers', `<div class="slide cyc-slide"><h1 class="jin-head cyc-head"><span><span class="sing-num">${list.length} amazing</span> singer${list.length === 1 ? '' : 's'}</span></h1>${circles(list)}</div>`];
      }
      const k = it.shown || 0; // judges: one more each click
      return ['judges', `<div class="slide cyc-slide"><h1 class="jin-head cyc-head"><span>Featuring judges:</span></h1>${circles(judgesList.map((j, n) => [`judge-${n}`, j.name, n < k ? (n === k - 1 ? ' class="pop"' : '') : ' class="hidden"']))}</div>`];
    }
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
      if (step === 'top10' || step === 'top5') { // everyone in it at once, by name (not in order: the places come next)
        const rs = V.revealTop(lock, step).map((rid) => last.reqs.find((x) => x.id === rid)).filter(Boolean).sort((a, b) => names(a).localeCompare(names(b)));
        return `<div class="scr scr-rev rev-top${entering ? ' enter' : ''}">${logo('scr-corner')}<h1 class="scr-head">${step === 'top10' ? 'Top 10' : 'Top 5'}</h1>
          <div class="rev-grid n${rs.length}">${rs.map((r) => `<div class="rev-cell">${pics(r, 'md')}<span class="rev-cell-name">${names(r)}</span></div>`).join('')}</div></div>`;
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
    let last = null, shown = '', w = null;
    // ---- Now playing (The Voice's, exactly): the helper on this Mac (events/tools/karafun-helper.py, with The Voice's
    // Music code) says what the Music app is playing; the card shows only while a song really plays. The host's
    // Fade out / Fade in / Skip song go through clubEventLive.musicCmd; this screen passes them on to the helper, and
    // tells the host what's playing through clubEventLive.music.
    const FADE_SECONDS = 3;
    let np = null, npSent = '', npSentAt = 0, lastMusicAt, npBusy = false, npFadeInUntil = 0, npSkipUntil = 0, npScene = null;
    const canAnimate = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    function showNowPlaying(sc, slide) {
      if (sc) npScene = { sc, slide };
      const { sc: s = {}, slide: sl = '' } = npScene || {};
      let el = $('nowPlaying');
      if (!el) { el = Object.assign(document.createElement('aside'), { id: 'nowPlaying', className: 'np' }); document.body.append(el); }
      const rv = last?.live.reveal, rstep = rv?.on ? V.revealSteps(lock)[Math.min(rv.step || 0, V.revealSteps(lock).length - 1)] : null;
      // Where it goes: the big card between songs and on the welcome slides; a small strip on the other pre-show slides,
      // the intro's voting slide and the finale's first and last slides; a wide bar under a singer while the audience
      // votes; never over a singer, the intro's singers, prizes or judges, or the results
      const where = rv?.on ? (rstep === 'soon' || rstep === 'thanks' ? 'top' : null)
        : s.kind === 'vote' || s.phase === 'closed' ? 'wide' : s.kind === 'between' ? '' : s.kind === 'preshow' ? (sl === 'welcome' ? '' : 'compact')
          : s.kind === 'intro' ? (sl === 'welcome' ? '' : sl === 'scan' ? 'compact' : null) : null;
      const on = !!np?.playing && where !== null;
      el.classList.toggle('on', on);
      el._compact = where === 'wide' ? 'wide' : where === 'compact' || where === 'top' ? 'compact' : '';
      el.classList.toggle('top', where === 'top');
      npSize();
      const fadingIn = Date.now() < npFadeInUntil, skipping = !!np?.skipping || Date.now() < npSkipUntil;
      el.classList.toggle('fading', on && !!np?.fading && !fadingIn && !skipping);
      el.classList.toggle('fading-in', on && fadingIn);
      document.body.classList.toggle('np-on', on);
      const id = np?.id ? `${np.id}|${np.title}|${np.art}` : '';
      if (id && el.dataset.id !== id) {
        el.dataset.id = id;
        if (!el.querySelector('.np-art-box')) el.innerHTML = '<div class="np-art-box"></div><div class="np-text"></div>';
        el.querySelector('.np-text').innerHTML = `<span class="np-k"><span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>Now playing</span>
          <b class="np-line"><span class="np-scroll">${esc(np.title)}</span></b>${np.artist ? `<span class="np-line np-artist"><span class="np-scroll">${esc(np.artist)}</span></span>` : ''}`;
        npArt(el.querySelector('.np-art-box'), np.art ? `${HELPER}/art?id=${encodeURIComponent(np.id)}` : '');
      }
      npFit(el);
      npMarquee(el);
    }
    // Big card, small strip or wide bar: the words and cover fade out, the card resizes from its corner, then fades back in
    function npSize() {
      const el = $('nowPlaying');
      const mode = () => (el.classList.contains('wide') ? 'wide' : el.classList.contains('compact') ? 'compact' : '');
      if (!el || mode() === el._compact) return;
      if (el._morphTo === el._compact && el._morph?.some((a) => a.playState === 'running' || a.playState === 'pending')) return;
      el._morphTo = el._compact;
      const swap = () => { el.classList.toggle('compact', el._compact === 'compact'); el.classList.toggle('wide', el._compact === 'wide'); npMarquee(el); npFit(el); };
      el._morph?.forEach((a) => a.cancel());
      const parts = [...el.children];
      if (!canAnimate || !el.classList.contains('on') || document.hidden) { el._morph = null; parts.forEach((p) => { p.style.opacity = ''; }); return swap(); }
      const box = (cs = getComputedStyle(el)) => ({ width: cs.width, height: cs.height, padding: cs.padding, borderRadius: cs.borderRadius });
      const out = parts.map((p) => p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' }));
      el._morph = out;
      out[0]?.finished.then(() => {
        const from = box(); swap(); const to = box();
        parts.forEach((p) => { p.style.opacity = '0'; });
        out.forEach((a) => a.cancel());
        const grow = el.animate([from, to], { duration: 520, easing: 'cubic-bezier(.45, 0, .2, 1)' });
        const fadeIn = [...el.children].map((p) => p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 380, easing: 'ease-out', fill: 'backwards' }));
        el._morph = [grow, ...fadeIn];
        fadeIn[0]?.finished.then(() => { [...el.children].forEach((p) => { p.style.opacity = ''; }); }).catch(() => {});
        [...el.children].forEach((p) => { p.style.opacity = ''; });
      }).catch(() => {});
    }
    // A new album cover fades in over the old one
    function npArt(box, src) {
      const key = src || 'none', top = box.lastElementChild;
      if (top?.dataset.key === key) return;
      const art = src ? Object.assign(new Image(), { src, alt: '' }) : Object.assign(document.createElement('span'), { textContent: '♪' });
      art.className = 'np-art'; art.dataset.key = key;
      box.append(art);
      const show = () => {
        if (!art.isConnected) return;
        if (!top) { art.classList.add('in', 'now'); return; }
        requestAnimationFrame(() => art.classList.add('in'));
        setTimeout(() => { while (art.isConnected && art.previousElementSibling) art.previousElementSibling.remove(); }, 1300);
      };
      if (src) art.decode().then(show, show); else show();
    }
    // 1.3x, shrunk step by step (down to 1x) while it would cover the logo, words or the QR code
    const NP_BLOCKERS = '#scrScene img, #scrScene h1, #scrScene h2, #scrScene p, #scrScene .vs-join, #scrScene .scan-steps, #scrScene .vs-prizes, #scrScene .slide-foot';
    function npFit(el = $('nowPlaying')) {
      if (!el?.classList.contains('on')) return;
      if ((el.classList.contains('wide') ? 'wide' : el.classList.contains('compact') ? 'compact' : '') !== el._compact) return;
      el.classList.remove('blocked');
      if (el.classList.contains('wide')) return;
      const range = document.createRange(), rects = [];
      for (const b of document.querySelectorAll(NP_BLOCKERS)) {
        if (b.tagName === 'IMG' || b.classList.contains('scr-qr')) rects.push(b.getBoundingClientRect());
        else { range.selectNodeContents(b); rects.push(...range.getClientRects()); }
      }
      const cur = parseFloat(getComputedStyle(el).getPropertyValue('--s')) || 1.3;
      const left = el.offsetLeft, bottom = el.offsetTop + el.offsetHeight, top0 = el.offsetTop, w0 = el.offsetWidth / cur, h0 = el.offsetHeight / cur;
      const hitsAt = (sz) => {
        const r = el.classList.contains('top') ? { left, right: left + w0 * sz, top: top0, bottom: top0 + h0 * sz } : { left, right: left + w0 * sz, top: bottom - h0 * sz, bottom };
        return rects.some((o) => o.width && o.height && o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top);
      };
      if (el.classList.contains('compact')) { el.classList.toggle('blocked', hitsAt(cur)); return; }
      let sz = 1.3;
      while (sz > 1 && hitsAt(sz)) sz = Math.max(1, +(sz - 0.05).toFixed(2));
      el.style.setProperty('--s', sz);
    }
    // Text too long for the card slides left and back, like Apple Music
    function npMarquee(el) {
      for (const line of el.querySelectorAll('.np-line')) {
        const inner = line.firstElementChild, dist = Math.max(0, Math.ceil(inner.scrollWidth - line.clientWidth));
        if (String(dist) === line.dataset.dist) continue;
        line.dataset.dist = dist;
        line.classList.toggle('marq', dist > 2);
        line.style.setProperty('--dist', `${-dist}px`);
        line.style.setProperty('--dur', `${(6 + dist / 25).toFixed(1)}s`);
      }
    }
    const onResize = () => { const el = $('nowPlaying'); if (el) { npFit(el); npMarquee(el); } };
    addEventListener('resize', onResize);
    const onImg = (e) => { if (e.target.tagName === 'IMG') npFit(); };
    document.addEventListener('load', onImg, true);
    async function pollNowPlaying() {
      if (npBusy || !w) return;
      npBusy = true;
      let next = null;
      try { const r = await fetch(`${HELPER}/now`, { cache: 'no-store' }); if (r.ok) next = await r.json(); } catch { /* helper not running */ }
      npBusy = false;
      if (Date.now() < npFadeInUntil) {
        if (next?.title && (next.fading || !next.playing)) next = { ...next, playing: true };
        else if (next?.playing) npFadeInUntil = 0;
      }
      np = next;
      showNowPlaying();
      const m = { helper: !!next, playing: !!next?.playing, fading: !!next?.fading, title: next?.title || '', artist: next?.artist || '', error: next?.error || '' };
      const key = JSON.stringify(m);
      if (key !== npSent || Date.now() - npSentAt > 30000) {
        npSent = key; npSentAt = Date.now();
        w.lf.setDoc(w.lf.doc(w.ldb, 'clubEventLive', eid), { music: { ...m, seen: w.lf.Timestamp.now() } }, { merge: true }).catch((e) => console.warn(e));
      }
    }
    function maybeMusicCmd() {
      const cmd = last?.live.musicCmd, at = cmd?.at?.toMillis?.() ?? null, first = lastMusicAt === undefined;
      if (at === lastMusicAt) return;
      lastMusicAt = at;
      if (first || !cmd || Date.now() - at > 15000) return; // an old button press doesn't fire when the screen opens
      if (cmd.cmd === 'fade-in') { npFadeInUntil = Date.now() + (cmd.seconds || FADE_SECONDS) * 1000 + 4000; if (np?.title) { np = { ...np, playing: true }; showNowPlaying(); } }
      if (cmd.cmd === 'next') npSkipUntil = Date.now() + 3000;
      fetch(`${HELPER}/${['fade-in', 'next'].includes(cmd.cmd) ? cmd.cmd : 'fade-out'}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ seconds: cmd.seconds || FADE_SECONDS }) })
        .then(() => setTimeout(pollNowPlaying, 250)).catch(() => {});
    }
    const npT = setInterval(pollNowPlaying, 1200);
    stops.push(() => { clearInterval(npT); removeEventListener('resize', onResize); document.removeEventListener('load', onImg, true); $('nowPlaying')?.remove(); document.body.classList.remove('np-on'); });
    function draw() {
      if (!location.hash.startsWith('#screen/') || !last) return;
      const now = Date.now();
      let sc = voting ? V.withVote(Q.screenScene(last.reqs, last.live, slides), last.live, last.reqs, now) : Q.screenScene(last.reqs, last.live, slides);
      if (dressing) sc = V.withDressed(sc, last.live, shortlist(), now);
      const short = sc.kind === 'dressed' ? shortlist() : [];
      const slide = sc.kind === 'preshow' ? Q.slideNow(slides, now, last.live.slide, last.live.slideSecs)?.id || '' : '';
      // A singer: performing, voting (open), or closed (their vote is over and they're still on stage)
      const r = sc.kind === 'vote' ? sc.r : sc.kind === 'now' ? sc.cur : null;
      const phase = sc.kind === 'vote' ? 'voting' : r && voting && last.live.vote?.rid === r.id ? 'closed' : 'performing';
      sc = { ...sc, phase };
      const n = sc.kind === 'dressed' ? [...V.dressedCounts(dvotes, short, new Set(last.here.map((h) => h.uid))).values()].reduce((a, b) => a + b, 0) : r ? votesIn(r.id) : 0;
      const rv = last.live.reveal;
      const intro = sc.kind === 'intro' ? introMain(last) : null;
      const cdNow = S.countdown(ev, now)?.label || '';
      const key = rv?.on ? JSON.stringify(['reveal', rv.step, rv.shown, lock.places, lock.dressed, !!outfits.find((o) => o.uid === lock.dressed)])
        : JSON.stringify([sc.kind, phase, slide, intro && [last.live.intro, intro[0]], r && [r.id, r.names], sc.next && [sc.next.id, sc.next.names], qr.length, short.map((o) => o.uid), sc.kind === 'dressed' && [n, sc.left], cdNow]);
      music();
      showNowPlaying(sc, intro ? intro[0] : slide);
      const scene = $('scrScene');
      if (key !== shown) {
        shown = key;
        if (rv?.on) {
          scene.innerHTML = revealSlide(rv);
          startConfetti(scene);
          return;
        }
        lastRev = null;
        let html;
        if (sc.kind === 'dressed') {
          html = `<div class="scr scr-dressed">${logo('scr-corner')}<h1 class="scr-head">${T('dressed')}</h1>
            <div class="scr-body"><div class="scr-outfits n${Math.min(short.length, 12)}">${short.slice(0, 12).map((o) => `<figure><img src="${esc(o.photo)}" alt=""><figcaption>${esc(o.name)}</figcaption></figure>`).join('')}</div>
              <div class="scr-dress-side">${qrBox('vote', 'Pick your favourite', 'Scan, or open the event page')}<p class="scr-count">${sc.left != null ? `<b>${V.clock(sc.left)}</b> left · ` : ''}${n} vote${n === 1 ? '' : 's'} in</p></div></div></div>`;
        } else {
          // The Voice's frame: the logo in one top corner and the QR code in the other, around the slide
          let mainHtml, mode, corner, join;
          if (r) { mainHtml = singerSlide(r, phase, n); mode = 'slide-mode'; corner = true; join = true; }
          else if (intro) { mainHtml = intro[1]; mode = `cycle-mode cyc-${intro[0]}`; corner = intro[0] !== 'welcome'; join = false; }
          else if (sc.kind === 'preshow') { mainHtml = cycSlide(slide); mode = `cycle-mode cyc-${slide}`; corner = slide !== 'welcome'; join = slide !== 'scan'; }
          else { mainHtml = `<div class="vs-center">${presents()}${bigLogo()}<p class="lede${sc.next ? ' next-up' : ''}">${sc.next ? `${esc(T('next'))} <b>${names(sc.next)}</b>` : esc(T('start'))}</p></div>`; mode = 'between'; corner = false; join = true; }
          html = `<div class="vs ${mode}">${corner ? brand() : ''}<main class="vs-main">${mainHtml}</main>${join ? joinBox() : ''}</div>`;
        }
        scene.innerHTML = html;
        fitSlide();
      }
      // The clock, the votes and the check-ins change in place (the slide's animations don't replay)
      scene.querySelectorAll('[data-left]').forEach((x) => { x.textContent = sc.left != null ? V.clock(sc.left) : ''; });
      scene.querySelectorAll('[data-votes]').forEach((x) => { x.textContent = `${n} vote${n === 1 ? '' : 's'} in`; });
      scene.querySelectorAll('[data-votes-total]').forEach((x) => { x.textContent = `${n} total`; });
      scene.querySelectorAll('[data-cd]').forEach((x) => { x.textContent = S.untilText(Number(x.dataset.cd), Date.now()); });
      scene.querySelectorAll('[data-here]').forEach((x) => { x.textContent = `${last.here.length} checked in`; });
    }
    main.innerHTML = `<div id="scrStage" class="scr-stage ${esc(S.screenClasses(ev))}">${c.decorHtml(ev)}<div id="scrScene" class="scr-scene"></div></div><p class="night-err bad"></p>`;
    Object.entries(S.screenVars(ev)).forEach(([k, v]) => $('scrStage').style.setProperty(k, v)); // its text sizes
    const refit = () => fitSlide();
    addEventListener('resize', refit);
    document.fonts?.addEventListener?.('loadingdone', refit);
    stops.push(() => { removeEventListener('resize', refit); document.fonts?.removeEventListener?.('loadingdone', refit); });
    const onFs = () => document.body.classList.toggle('scr-full', !!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs); onFs();
    stops.push(() => { document.removeEventListener('fullscreenchange', onFs); document.body.classList.remove('scr-full'); });
    // No buttons on the screen: double-click (or press F) for full screen
    const fsToggle = () => (document.fullscreenElement ? document.exitFullscreen?.() : document.documentElement.requestFullscreen?.())?.catch?.(() => {});
    main.onclick = null;
    main.ondblclick = fsToggle;
    const onKey = (e) => { if ((e.key === 'f' || e.key === 'F') && !e.metaKey && !e.ctrlKey && !e.altKey) fsToggle(); };
    document.addEventListener('keydown', onKey);
    stops.push(() => { main.ondblclick = null; document.removeEventListener('keydown', onKey); });
    // The cursor hides after a few seconds without the mouse moving
    let idle = 0;
    const wake = () => { document.body.classList.remove('scr-idle'); clearTimeout(idle); idle = setTimeout(() => document.body.classList.add('scr-idle'), 3000); };
    main.onpointermove = wake; wake();
    stops.push(() => { clearTimeout(idle); document.body.classList.remove('scr-idle'); });
    w = await watch(eid, (st) => { last = st; maybeMusicCmd(); draw(); });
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
