// The night itself at a regular event (event player, phase 3a): the song queue.
//   Guests (checked in): on the event's page, request a song (KaraFun's catalogue), alone or with others who are
//   checked in, see the queue and take back their own song.
//   Hosts: #host/ID, the live queue (drag to reorder, up now, done, remove), requests open/closed, and the performers.
// Order rules: queue-logic.js. Firestore: clubEvents/{id}/requests/{songKey}, clubEventLive/{id}, clubEvents/{id}/checkins.
import * as Q from './queue-logic.js?v=1';
import * as L from './events-logic.js?v=8';
import { parseSongList, findSong, suggestFor } from '../the-voice/form-logic.js?v=5';
import { fbLive } from '../assets/fb.js?v=2';
import { toast, ask } from '../assets/ui.js?v=1';

let songsP = null;
const loadSongs = () => (songsP ||= fetch('/the-voice/karafun-songs.txt').then((r) => (r.ok ? r.text() : '')).then(parseSongList).catch(() => []));
const shortOf = (c) => `${c.first || ''}${c.last ? ` ${c.last[0].toUpperCase()}.` : ''}`.trim();
const msOf = (t) => (t?.toMillis ? t.toMillis() : Number(t) || Date.now());

export function night(c) {
  // c: { fs, db, main, $, esc, user(), isOrganizer() }
  const { fs, db, main, $, esc } = c;
  let stops = [];
  const stop = () => {
    stops.forEach((f) => f()); stops = []; clearInterval(tick); tick = 0;
    main.onclick = main.oninput = main.onsubmit = main.onpointerdown = main.onpointermove = main.onpointerup = main.onpointercancel = null; // the host view's
  };
  let tick = 0;

  // Live: the requests, the live state and who's checked in, kept up to date while the page is open
  async function watch(eid, onChange) {
    const { lf, ldb } = await fbLive();
    const st = { reqs: [], live: {}, here: [] , ready: 0 };
    const done = () => { if (st.ready >= 3) onChange(st); };
    const fail = (e) => { console.warn(e); main.querySelector('.night-err')?.replaceChildren(`Couldn't load the queue: ${e.code || e.message}`); };
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'requests'), (s) => { st.reqs = s.docs.map((d) => ({ id: d.id, ...d.data() })); if (!st.r) { st.r = 1; st.ready++; } done(); }, fail));
    stops.push(lf.onSnapshot(lf.doc(ldb, 'clubEventLive', eid), (s) => { st.live = s.data() || {}; if (!st.l) { st.l = 1; st.ready++; } done(); }, fail));
    stops.push(lf.onSnapshot(lf.collection(ldb, 'clubEvents', eid, 'checkins'), (s) => { st.here = s.docs.map((d) => ({ uid: d.id, ...d.data() })); if (!st.h) { st.h = 1; st.ready++; } done(); }, fail));
    return { lf, ldb, st };
  }
  const nowReq = (reqs) => reqs.find((r) => r.status === 'now') || null;
  const closedWhy = (ev, st, times) => Q.requestsClosed({ open: !!st.live.requestsOpen, end: ev.end, date: ev.date, finishAt: times[times.length - 1] });

  // ---------------------------------------------------------------- guests, on the event's page
  async function guestPanel(eid, ev, box) {
    stop();
    if (!box || ev.format === 'voice') return;
    const u = c.user();
    if (!u) { box.innerHTML = `<div class="night-card"><h2>Here tonight?</h2><p>Sign in to request a song once you've checked in at the door.</p><button class="cta" data-a="signin">Sign in with Google</button></div>`; return; }
    let inHere = false;
    try { inHere = (await fs.getDoc(fs.doc(db, 'clubEvents', eid, 'checkins', u.uid))).exists(); } catch { /* not checked in */ }
    if (!inHere) { box.innerHTML = '<div class="night-card"><h2>Here tonight?</h2><p>Check in at the door to request songs. Once you\'re in, reload this page.</p></div>'; return; }
    box.innerHTML = '<div class="night-card"><p>Loading the queue…</p><p class="night-err"></p></div>';
    const form = { song: '', artist: '', with: [], msg: '', busy: false };
    let songs = null, last = null;
    const live = await watch(eid, (st) => { last = st; draw(); });
    loadSongs().then((l) => { songs = l; });
    tick = setInterval(() => last && drawQueue(), 30000);

    // The form is only redrawn when it has to be (opened/closed, or forced), so live updates don't wipe what they're typing
    let shownWhy = null;
    function draw(force = false) {
      const st = last;
      const order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur });
      const why = closedWhy(ev, st, times);
      const mine = st.reqs.filter((r) => r.performers.includes(u.uid));
      if (!box.querySelector('#reqCard')) box.innerHTML = '<div class="night-card" id="reqCard"></div><div id="mineCard"></div><div class="night-card" id="queueBox"></div>';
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
      box.querySelector('#mineCard').innerHTML = `${mine.length ? `<div class="night-card"><h2>Your songs</h2><ul class="q-list">${mine.map((r) => {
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
      const times = Q.startTimes(order, { now: Date.now(), current: cur });
      qb.innerHTML = `<h2>Tonight's queue (${order.length})</h2>
        ${cur ? `<p class="now-line">🎤 Now: <b>${esc(cur.song)}</b> · ${esc(cur.names.join(' & '))}</p>` : ''}
        <ol class="q-list">${order.map((r, i) => `<li class="${r.performers.includes(u.uid) ? 'me' : ''}"><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span><small>${esc(r.names.join(' & '))} · ~${Q.fmtClock(times[i])}</small></li>`).join('') || '<li class="muted">No songs yet. Be the first!</li>'}</ol>`;
    }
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
      el._items = items;
      el.hidden = !items.length;
    }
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
      if (b.dataset.g === 'unwith') { form.with = form.with.filter((w) => w.uid !== b.dataset.uid); draw(true); }
      else if (b.dataset.g === 'cancel') {
        if (!await ask('Take this song out of the queue?', { ok: 'Take it out', cancel: 'Keep it' })) return;
        try { await live.lf.deleteDoc(live.lf.doc(live.ldb, 'clubEvents', eid, 'requests', b.dataset.id)); } catch (err) { toast(`Couldn't: ${err.code || err.message}`, 'bad'); }
      }
    });
    box.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (form.busy) return;
      const song = form.song.trim(), artist = form.artist.trim(), msg = box.querySelector('#reqMsg');
      if (!songs) songs = await loadSongs();
      const hit = findSong(songs, song, artist), key = Q.songKey(hit?.title || song, hit?.artist || artist);
      const performers = [u.uid, ...form.with.map((w) => w.uid)];
      const problem = Q.requestProblem({ song, artist, performers, found: !!hit, taken: last.reqs.some((r) => r.id === key) });
      if (problem === 'not-found') {
        msg.innerHTML = `"${esc(song)}" by ${esc(artist)} isn't in KaraFun's catalogue. Pick another song, or fill out our <a href="${Q.CUSTOM_KARAOKE_FORM}" target="_blank" rel="noopener noreferrer">custom karaoke request form</a> and sing it at a later event.`;
        return;
      }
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
  }

  // ---------------------------------------------------------------- hosts: #host/ID
  async function showHost(eid, tab = 'queue') {
    stop();
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the night…</span></p><p class="night-err bad"></p>';
    let ev;
    try { ev = (await fs.getDoc(fs.doc(db, 'clubEvents', eid))).data(); } catch (e) { main.innerHTML = `<p class="bad">${esc(e.code || e.message)}</p>`; return; }
    if (!ev) { main.innerHTML = '<p class="bad">That event doesn\'t exist.</p>'; return; }
    let last = null, dragging = null;
    // The host's own "Add a song" form (for anyone checked in), and in test mode, pretend guests to play with.
    // It's drawn once and kept, so live updates don't wipe what's being typed.
    const add = { song: '', artist: '', who: [], msg: '' };
    let songs = null;
    loadSongs().then((l) => { songs = l; });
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
        const uid = `test-${Math.random().toString(36).slice(2, 10)}`;
        batch.set(lf.doc(live.ldb, 'clubEvents', eid, 'checkins', uid), {
          first: FIRST[Math.floor(Math.random() * FIRST.length)], last: LAST[Math.floor(Math.random() * LAST.length)], at: lf.serverTimestamp(), by: 'test', test: true });
      }
      await batch.commit();
    }
    async function addSong() {
      const msg = $('hostAddMsg'), fm = $('hostAddForm');
      add.song = fm.song.value.trim(); add.artist = fm.artist.value.trim();
      if (!songs) songs = await loadSongs();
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
        el._items = items; el.hidden = !items.length;
      }
    };
    main.onsubmit = (e) => { if (e.target.id === 'hostAddForm') { e.preventDefault(); addSong().catch((ex) => { $('hostAddMsg').textContent = `Couldn't add it: ${ex.code || ex.message}`; }); } };
    const L12 = (t) => { if (!t) return ''; const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };
    const members = new Map(); // uid -> profile (for the Performers tab)
    const live = await watch(eid, (st) => { last = st; draw(); });
    tick = setInterval(() => last && draw(), 30000);
    const ref = (id) => live.lf.doc(live.ldb, 'clubEvents', eid, 'requests', id);

    function draw() {
      if (!location.hash.startsWith('#host/') || dragging) return;
      const st = last, order = Q.queueOrder(st.reqs), cur = nowReq(st.reqs), tier = Q.tiers(st.reqs);
      const times = Q.startTimes(order, { now: Date.now(), current: cur });
      const why = closedWhy(ev, st, times);
      const sung = st.reqs.filter((r) => r.status === 'sung').sort((a, b) => msOf(b.sungAt) - msOf(a.sungAt));
      if (!$('hostView')) main.innerHTML = '<div id="hostView"></div><section class="panel" id="hostAdd"></section>';
      $('hostAdd').hidden = tab !== 'queue';
      if (!$('hostAdd').dataset.drawn) drawAdd();
      else drawWho();
      $('hostView').innerHTML = `<div class="head-row"><div><a href="#" class="linkish">← Events</a><h1>${esc(ev.name)}</h1>
          <p class="muted" style="margin:0">${st.here.length} checked in · ${order.length} waiting · ${sung.length} sung${order.length ? ` · queue ends about ${Q.fmtClock(times[times.length - 1])}` : ''}</p></div>
        <div class="row"><a class="btn sm" href="./?e=${encodeURIComponent(eid)}" target="_blank" rel="noopener">Guest page ↗</a><a class="btn sm launch" href="#checkin/${encodeURIComponent(eid)}">Check-in desk</a>
          ${ev.testing ? '<button class="btn sm danger" data-h="clear">Clear test data</button>' : ''}
          <button class="btn ${st.live.requestsOpen ? '' : 'primary'}" data-h="open">${st.live.requestsOpen ? 'Close requests' : 'Open requests'}</button></div></div>
        <p class="${why ? 'bad' : 'muted'}">${why === 'closed' ? 'Song requests are closed. Guests can\'t add songs.' : why === 'full' ? `Requests are open but the queue is full: no more songs fit before ${esc(L12(ev.end))}.` : `Song requests are open: checked-in guests add songs on the <a href="./?e=${encodeURIComponent(eid)}" target="_blank" rel="noopener">event page</a>${ev.testing ? ' (test mode: any day)' : ev.date === L.todayStr() ? '' : ' (the request box only shows on the event\'s date)'}.`}</p>
        <div class="tabs"><button class="${tab === 'queue' ? 'on' : ''}" data-h="tab" data-t="queue">Queue</button><button class="${tab === 'people' ? 'on' : ''}" data-h="tab" data-t="people">Performers</button></div>
        <p class="night-err bad"></p>
        ${tab === 'queue' ? `
        <section class="panel now-panel"><h2>On stage</h2>${cur ? `<div class="q-row now"><div><b>${esc(cur.song)}</b> <span class="muted">${esc(cur.artist)}</span><div>${esc(cur.names.join(' & '))}</div></div>
            <div class="row"><button class="btn primary" data-h="done" data-id="${esc(cur.id)}">Done ✓</button><button class="btn sm" data-h="back" data-id="${esc(cur.id)}">Back to the queue</button></div></div>`
          : `<p class="muted">No one yet.${order.length ? ' Press <b>Up now</b> on the first song when they go up.' : ''}</p>`}</section>
        <section class="panel"><h2>Queue</h2><p class="hint">Drag ⠿ to move a song: it stays under the song you put it under. New requests slot in by the rules (first songs first).</p>
          <ol class="q-host" id="qHost">${order.map((r, i) => `<li class="q-row" data-id="${esc(r.id)}">
            <button class="q-handle" aria-label="Drag to move" title="Drag to move">⠿</button>
            <span class="q-pos">${i + 1}</span>
            <div class="q-main"><b>${esc(r.song)}</b> <span class="muted">${esc(r.artist)}</span>
              <div>${esc(r.names.join(' & '))} <small class="q-tag">${esc(Q.tierLabel(tier.get(r.id)))}${r.pinAfter != null ? ' · moved' : ''}</small></div></div>
            <span class="q-time">~${Q.fmtClock(times[i])}</span>
            <div class="row">${i === 0 || !cur ? `<button class="btn sm primary" data-h="up" data-id="${esc(r.id)}">Up now</button>` : ''}
              ${r.pinAfter != null ? `<button class="linkish" data-h="unpin" data-id="${esc(r.id)}" title="Let the rules place it again">Unpin</button>` : ''}
              <button class="linkish danger" data-h="remove" data-id="${esc(r.id)}">Remove</button></div></li>`).join('') || '<li class="muted">No songs waiting.</li>'}</ol></section>
        ${sung.length ? `<details class="panel"><summary><b>Sung tonight (${sung.length})</b></summary><ol class="q-list">${sung.map((r) => `<li><b>${esc(r.song)}</b> <span>${esc(r.artist)}</span><small>${esc(r.names.join(' & '))}${r.sungAt ? ` · ${Q.fmtClock(msOf(r.sungAt))}` : ''}</small></li>`).join('')}</ol></details>` : ''}`
        : peopleHtml(st)}`;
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
        if (b.dataset.h === 'tab') { tab = b.dataset.t; draw(); }
        else if (b.dataset.h === 'who') {
          const u = b.dataset.uid;
          add.who = add.who.includes(u) ? add.who.filter((x) => x !== u) : add.who.length < Q.MAX_PERFORMERS ? [...add.who, u] : add.who;
          drawWho();
        } else if (b.dataset.h === 'fake') { b.disabled = true; await addFakes(Number(b.dataset.n)); b.disabled = false; }
        else if (b.dataset.h === 'open') await lf.setDoc(lf.doc(live.ldb, 'clubEventLive', eid), { requestsOpen: !st.live.requestsOpen }, { merge: true });
        else if (b.dataset.h === 'up') {
          const batch = lf.writeBatch(live.ldb), cur = nowReq(st.reqs);
          if (cur) batch.update(ref(cur.id), { status: 'sung', sungAt: lf.serverTimestamp() });
          batch.update(ref(id), { status: 'now', startedAt: lf.serverTimestamp(), pinAfter: lf.deleteField() });
          await batch.commit();
        } else if (b.dataset.h === 'done') await lf.updateDoc(ref(id), { status: 'sung', sungAt: lf.serverTimestamp() });
        else if (b.dataset.h === 'back') await lf.updateDoc(ref(id), { status: 'queued', pinAfter: '', startedAt: lf.deleteField() });
        else if (b.dataset.h === 'clear') {
          if (!await ask('Clear everything from this test? All songs, check-ins (and the event in those people\'s profiles) are deleted, and requests close.', { ok: 'Clear it all' })) return;
          b.disabled = true;
          const docs = [...st.reqs.map((r) => ref(r.id)), ...st.here.flatMap((h) => [lf.doc(live.ldb, 'clubEvents', eid, 'checkins', h.uid), lf.doc(live.ldb, 'members', h.uid, 'attended', eid)]),
            lf.doc(live.ldb, 'clubEventLive', eid)];
          for (let i = 0; i < docs.length; i += 400) { const batch = lf.writeBatch(live.ldb); docs.slice(i, i + 400).forEach((d) => batch.delete(d)); await batch.commit(); }
        } else if (b.dataset.h === 'unpin') await lf.updateDoc(ref(id), { pinAfter: lf.deleteField() });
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

  return { guestPanel, showHost, stop };
}
