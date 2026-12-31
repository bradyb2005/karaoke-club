// The event player (karaokeclubsuo.ca/events/).
//   /events/              organizers (the owner and club admins) sign in: the events, Create event, Edit, Publish
//   /events/#new, #edit/ID  the event form
//   /events/?e=ID         an event's public page (only once it's published; organizers also see drafts)
//   /events/#checkin/ID, ?join=CODE   check-in desk, a new guest's sign-up; /profile/ (this script too) your profile (accounts.js)
// Events: Firestore clubEvents/{id} (events-logic.js cleanEvent says what's in one). Uploaded fonts: Storage clubEvents/{id}/fonts/.
//   /events/#look         the club site's colours, fonts and background (organizers; site-look.js)
//   /events/#host/ID, #screen/ID  running the night (queue, KaraFun, voting) and the big screen on the KaraFun Mac (night.js)
// Best performance voting: the form's voting time and judges (club execs on Our Team with an email, and guest judges added by name and email), vote-logic.js.
// Feedback after the night: the form's Feedback form panel edits the questions (feedback-logic.js); guests answer on the
// event page once a host opens it (feedback.js). The Big screen look panel: the screen's headings, sizes, layout (screen-logic.js).
import { fb, fbAuth, SDK } from '../assets/fb.js?v=2';
import { clubRoles } from '../assets/roles.js?v=1';
import * as L from './events-logic.js?v=9';
import * as P from './prize-logic.js?v=3';
import { VOICE_EVENT } from './history-logic.js?v=1';
import { accounts, loadQr, qrSvg } from './accounts.js?v=27';
import { night } from './night.js?v=38';
import * as V from './vote-logic.js?v=7';
import { CELEBRATION } from './celebrate.js?v=1';
import { toast, ask } from '../assets/ui.js?v=1';
import * as FE from './feedback-logic.js?v=2';
import * as S from './screen-logic.js?v=3';
import { feedbackCard } from './feedback.js?v=2';
import { questionProblems } from '../the-voice/feedback-logic.js?v=4';
import { editorHtml, editInput, editClick, questionHtml } from '../the-voice/feedback-ui.js?v=2';
import { siteLook } from './site-look.js?v=1';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const main = $('app'), dlg = $('fontDialog');
const params = new URLSearchParams(location.search);
if (params.has('me')) location.replace('/profile/'); // the profile's old address
const publicId = params.get('e'), joinCode = params.get('join'), meView = document.body.dataset.view === 'me';
let acc = null, nt = null, look = null; // accounts.js: check-in desk, joining, profiles; night.js: the song queue; site-look.js

let app, fs, db, authApi, auth, user = null, isAdmin = false, isOwnerNow = false, admins = null, authKnown = false;
let events = [], draft = null, draftId = null, isNew = false, dirty = false, hadSong = false, hadFeedback = false, hadScreen = false;
const isOwner = () => !!user && isOwnerNow; // site/admins owner (assets/roles.js)
const isOrganizer = () => isOwner() || isAdmin;

// ---------------------------------------------------------------- fonts
const fontsLoaded = new Set();
// Load a font so it can be shown: a Google font by name (text: only these letters) or an uploaded file
function useFont(f, text) {
  if (!f?.family) return;
  const key = `${f.family}|${f.url || ''}|${text || ''}`;
  if (fontsLoaded.has(key)) return;
  fontsLoaded.add(key);
  if (f.url) {
    const face = new FontFace(f.family, `url("${f.url}")`);
    face.load().then((x) => document.fonts.add(x)).catch(() => {});
  } else {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = L.googleFontCss(f.family, text);
    document.head.append(link);
  }
}
const fontStack = (f) => (f?.family ? `"${f.family.replace(/"/g, '')}", ui-rounded, system-ui, sans-serif` : '');
let googleFonts = null;
const loadGoogleFonts = () => (googleFonts ||= fetch('google-fonts.json').then((r) => r.json()).catch(() => []));
const CAT = { s: 'Sans serif', r: 'Serif', d: 'Display', h: 'Handwriting', m: 'Monospace' };

// ---------------------------------------------------------------- sign in
// Sign in, your photo and Sign out are in the club's header (assets/header.js); pages here only add their own Sign in buttons
async function signIn() {
  try { await authApi.signInWithPopup(auth, new authApi.GoogleAuthProvider()); } catch (e) {
    if (!/popup-closed|cancelled-popup/.test(e.code || '')) toast(`Sign-in didn't work: ${e.code || e.message}`, 'bad');
  }
}
document.addEventListener('click', (e) => {
  const a = e.target.closest('[data-a="signin"], [data-a="signout"]');
  if (!a) return;
  e.preventDefault();
  if (a.dataset.a === 'signin') signIn(); else authApi.signOut(auth);
});

async function init() {
  ({ app, fs, db } = await fb());
  ({ authApi, auth } = await fbAuth());
  acc = accounts({ fs, db, main, $, esc, user: () => user, isOrganizer, isOwner, admins: () => admins, authApi, auth, theme,
    signInButton: (text) => `<button class="btn launch big" data-a="signin">${esc(text)}</button>` });
  nt = night({ fs, db, main, $, esc, user: () => user, isOrganizer, theme, decorHtml, loadQr, qrSvg });
  look = siteLook({ fs, db, app, SDK, main, esc, user: () => user, ask, toast });
  authApi.onAuthStateChanged(auth, async (u) => {
    user = u;
    ({ owner: isOwnerNow, admin: isAdmin, admins } = await clubRoles(u)); // only the owner and the admins can read site/admins
    authKnown = true;
    route();
  });
}
window.addEventListener('hashchange', () => route());
window.addEventListener('beforeunload', (e) => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

async function route() {
  if (!authKnown) return;
  document.body.classList.remove('desk-mode', 'desk-qr', 'screen-mode', 'run-mode'); setIcons(); // the check-in desk, the big screen and the night's host page set them again
  document.querySelector('body > .decor')?.remove(); // an event's decorations (theme() puts them back)
  nt.stop(); // the queue's live updates
  if (location.hash !== '#look') look.revert(); // left the site look editor: the saved look again
  if (publicId) return showPublic(publicId);
  if (joinCode) return acc.showJoin(joinCode);
  if (meView) return acc.showProfile();
  document.body.classList.remove('themed');
  document.title = 'Events | SUO Karaoke Club';
  if (!user) {
    main.innerHTML = `<div class="center-box"><h1>Event player</h1><p class="muted">For Karaoke Club organizers. Sign in with the Google account the club gave admin access to.</p>
      <p><button class="btn launch" data-a="signin">Sign in with Google</button></p></div>`;
    return;
  }
  if (!isOrganizer()) {
    main.innerHTML = `<div class="center-box"><h1>Event player</h1><p class="muted"><b>${esc(user.email)}</b> isn't a club admin. Ask Brady to add this email to your card in <b>Our Team</b> and tick <b>Admin (host)</b>.</p>
      <p><a class="btn" href="../">← Back to the club's site</a></p></div>`;
    return;
  }
  const h = location.hash;
  if (h === '#new') return openEditor(null);
  if (h.startsWith('#edit/')) return openEditor(decodeURIComponent(h.slice(6)));
  if (h.startsWith('#host/')) { draft = null; draftId = null; return nt.showHost(decodeURIComponent(h.slice(6))); }
  if (h.startsWith('#screen/')) { draft = null; draftId = null; return nt.showScreen(decodeURIComponent(h.slice(8))); }
  if (h === '#members') { draft = null; draftId = null; return acc.showMembers(); }
  if (h === '#look') { draft = null; draftId = null; return look.show(); }
  if (h.startsWith('#member/')) { draft = null; draftId = null; return acc.showMember(decodeURIComponent(h.slice(8))); }
  if (h.startsWith('#checkin/')) { draft = null; draftId = null; return acc.showCheckin(decodeURIComponent(h.slice(9))); }
  dirty = false; draft = null; draftId = null;
  return showList();
}

// ---------------------------------------------------------------- the list
async function loadEvents() {
  const snap = await fs.getDocs(fs.collection(db, 'clubEvents'));
  events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
}
// The Voice UBCO: its own page and host tools, so its card only links there
const voiceCard = (e) => `<article class="ev-card">
    <img src="${esc(e.logo)}" alt="">
    <div><h3>${esc(e.name)}<span class="badge live">Published</span></h3>
      <div class="when">${esc(e.when)}</div><div class="when">Run from its own page</div></div>
    <div class="row"><a class="btn sm primary" href="${esc(e.href)}" target="_blank" rel="noopener">Open The Voice UBCO ↗</a></div></article>`;
function evCard(e) {
  if (e.fixed) return voiceCard(e);
  return `<article class="ev-card" data-id="${esc(e.id)}">
    ${e.logo ? `<img src="${esc(e.logo)}" alt="">` : '<span class="no-logo" aria-hidden="true">🎤</span>'}
    <div><h3>${esc(e.name || 'Untitled event')}<span class="badge ${e.published ? 'live">Published' : e.testing ? 'test">Test mode' : 'draft">Draft'}</span></h3>
      <div class="when">${esc(L.eventWhen(e) || 'No date yet')}${e.location ? ` · ${esc(e.location)}` : ''}</div>
      <div class="when">${e.format === 'voice' ? 'The Voice UBCO format' : 'Regular karaoke night'}</div></div>
    <div class="row">
      ${e.format === 'voice' ? '' : `<a class="btn sm primary" href="#host/${encodeURIComponent(e.id)}">Run the night</a>`}
      <a class="btn sm launch" href="#checkin/${encodeURIComponent(e.id)}">Check-in desk</a>
      <a class="btn sm" href="#edit/${encodeURIComponent(e.id)}">Edit</a>
      <button class="btn sm" data-l="pub">${e.published ? 'Unpublish' : 'Publish'}</button>
      ${e.published ? '' : `<button class="btn sm" data-l="test" title="Lets anyone with the link check in and request songs, any day, without putting it on the club's site">${e.testing ? 'End test mode' : 'Test mode'}</button>`}
      <a class="btn sm" href="?e=${encodeURIComponent(e.id)}" target="_blank" rel="noopener">View page ↗</a>
      ${isOrganizer() ? '<button class="btn sm danger" data-l="del">Delete</button>' : ''}
    </div></article>`;
}
async function showList(msg) {
  main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading events…</span></p>';
  try { await loadEvents(); } catch (e) { main.innerHTML = `<p class="bad">Couldn't load the events: ${esc(e.code || e.message)}</p>`; return; }
  const { upcoming, past } = L.splitEvents([...events, VOICE_EVENT]);
  main.innerHTML = `<div class="head-row"><div><h1>Event player</h1><p class="muted" style="margin:0">Create an event here and publish it to list it under Upcoming events on the club's site.</p></div>
      <div class="row"><a class="btn" href="#members">All members</a><a class="btn" href="#look">Site look</a><a class="btn primary" href="#new">＋ Create event</a></div></div>
    ${msg ? `<p class="${msg.bad ? 'bad' : 'muted'}">${esc(msg.text)}</p>` : ''}
    <div class="ev-list">${upcoming.map(evCard).join('') || '<p class="muted">No upcoming events yet. Click <b>Create event</b> to make one.</p>'}</div>
    ${past.length ? `<details class="ev-past"><summary>Past events (${past.length})</summary><div class="ev-list">${past.map(evCard).join('')}</div></details>` : ''}
    <p class="muted" style="margin-top:30px;font-size:14px">Open <b>Check-in desk</b> on the tablet at the door, <b>Run the night</b> for the song queue, and from there <b>Big screen</b> on the KaraFun Mac.</p>
    ${isOrganizer() ? '<p><button class="btn sm" data-l="voice">Import The Voice UBCO history</button> <span class="muted" style="font-size:13px">After a Voice show: adds who sang (song, place) and who checked in to their profiles.</span></p>' : ''}`;
}
main.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-l]');
  if (!b) return;
  if (b.dataset.l === 'voice') {
    b.disabled = true;
    try { const r = await acc.importVoice(); if (r) showList(r); else b.disabled = false; } catch (err) { showList({ text: `Couldn't import: ${err.code || err.message}`, bad: true }); }
    return;
  }
  const id = b.closest('[data-id]').dataset.id, ev = events.find((x) => x.id === id);
  if (!ev) return;
  try {
    if (b.dataset.l === 'pub') {
      if (!ev.published) {
        const { errors } = L.cleanEvent(ev);
        if (errors.length) { toast(`Fix these first (Edit):\n• ${errors.join('\n• ')}`, 'bad'); return; }
      }
      b.disabled = true;
      await fs.updateDoc(fs.doc(db, 'clubEvents', id), { published: !ev.published, testing: false, updatedAt: fs.serverTimestamp(), updatedBy: user.email });
      showList({ text: ev.published ? `“${ev.name}” is hidden from the site again.` : `“${ev.name}” is now on the club's site.` });
    } else if (b.dataset.l === 'test') {
      b.disabled = true;
      await fs.updateDoc(fs.doc(db, 'clubEvents', id), { testing: !ev.testing, updatedAt: fs.serverTimestamp(), updatedBy: user.email });
      showList({ text: ev.testing ? `“${ev.name}” is a plain draft again: only organizers can open it.`
        : `“${ev.name}” is in test mode: anyone with its link can check in and request songs, any day. It's not on the club's site. Use “Clear test data” in Run the night to start over.` });
    } else if (b.dataset.l === 'del') {
      if (!await ask(`Delete “${ev.name || 'this event'}” for good? This can't be undone.`, { ok: 'Delete' })) return;
      await fs.deleteDoc(fs.doc(db, 'clubEvents', id));
      showList({ text: 'Deleted.' });
    }
  } catch (err) { showList({ text: `Couldn't save: ${err.code || err.message}`, bad: true }); }
});

// ---------------------------------------------------------------- the event form
async function openEditor(id) {
  if (draft && draftId === id) return; // already open (the hash changed back)
  isNew = !id;
  if (id) {
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading…</span></p>';
    try {
      const snap = await fs.getDoc(fs.doc(db, 'clubEvents', id));
      if (!snap.exists()) { main.innerHTML = '<p class="bad">That event doesn\'t exist (it may have been deleted).</p><p><a class="btn" href="#">← Events</a></p>'; return; }
      draft = { ...L.blankEvent(), ...snap.data() };
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load it: ${esc(e.code || e.message)}</p>`; return; }
    draftId = id;
  } else {
    draft = L.blankEvent();
    draftId = fs.doc(fs.collection(db, 'clubEvents')).id; // known now, so fonts can be uploaded before the first save
  }
  draft.voting = V.cleanVoting(draft.voting);
  draft.judges = V.cleanJudges(draft.judges);
  guestEmails = new Map(); newJudge = { name: '', email: '' };
  hadSong = !!draft.song;
  hadFeedback = Array.isArray(draft.feedback) && draft.feedback.length > 0;
  draft.feedback = structuredClone(FE.questionsOf(draft)); // the questions being edited (its own, or a copy of the defaults)
  hadScreen = !!S.cleanScreen(draft.screen);
  draft.screen = { text: { ...draft.screen?.text }, size: { ...draft.screen?.size }, layout: { ...draft.screen?.layout } }; // the look being edited
  dirty = false;
  drawEditor();
  Promise.all([loadExecs(), loadGuestEmails(draftId)]).then(() => { if (draft) drawJudging(); });
}
// The club execs (Our Team cards) and their private emails (site/admins members): who can judge Best performance
let execs = null;
async function loadExecs() {
  if (execs) return;
  try {
    const snap = await fs.getDocs(fs.collection(db, 'clubTeam'));
    execs = snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || String(a.name).localeCompare(String(b.name)))
      .map((m) => ({ id: m.id, name: m.name || '', title: m.title || '', email: L.validEmail(admins?.members?.[m.id]?.email || '') ? admins.members[m.id].email.trim().toLowerCase() : '' }));
  } catch (e) { console.warn(e); execs = []; }
}
// Guest judges (for this event only): their emails, by judge id, from the event's private judges list; and the one being typed in
let guestEmails = new Map(), newJudge = { name: '', email: '' };
async function loadGuestEmails(id) {
  if (!draft.judges.some(V.isGuestJudge)) return;
  const map = guestEmails;
  try { (await fs.getDocs(fs.collection(db, 'clubEvents', id, 'judges'))).forEach((d) => { if (!map.has(d.data().id)) map.set(d.data().id, d.id); }); }
  catch (e) { console.warn(e); }
}
// Adds the guest judge typed in the form. Returns what's wrong, or ''.
function addGuestJudge() {
  const taken = new Map(draft.judges.filter((j) => guestEmails.has(j.id)).map((j) => [guestEmails.get(j.id), j.name]));
  const team = new Map((execs || []).filter((x) => x.email).map((x) => [x.email, x.name]));
  const bad = V.guestJudgeProblem(newJudge, draft.judges, taken, team);
  if (bad) return bad;
  const id = V.guestJudgeId();
  guestEmails.set(id, newJudge.email.trim().toLowerCase());
  draft.judges = V.cleanJudges([...draft.judges, { id, name: newJudge.name, weight: 1 }]);
  newJudge = { name: '', email: '' };
  dirty = true;
  return '';
}
function addJudgeClick() {
  const bad = addGuestJudge();
  if (!bad) drawJudging();
  $('njMsg').textContent = bad;
  if (!bad) main.querySelector('[data-nj="name"]').focus();
}
// A weight's share of the total, as a percent that can be typed instead of the weight
const pctBox = (key, name, sh) => `<input type="number" min="0" max="99" step="1" data-pct="${esc(key)}" value="${sh[key]}" aria-label="${esc(name)}'s percent of the score"><span class="pct">%</span>`;
// The weights and percents in the form, after one of them changed (the box being typed in is left alone)
function syncWeights(typing) {
  const sh = V.weightShares(draft.voting, draft.judges), set = (el, v) => { if (el !== typing) el.value = v; };
  main.querySelectorAll('[data-pct]').forEach((el) => set(el, sh[el.dataset.pct] ?? 0));
  main.querySelectorAll('[data-v="audience"]').forEach((el) => set(el, draft.voting.audience));
  main.querySelectorAll('[data-jw]').forEach((el) => set(el, draft.judges.find((j) => j.id === el.dataset.jw)?.weight ?? 1));
}
// Voting time, the audience's weight and the judges, under Best performance
function judgingHtml() {
  const d = draft, sh = V.weightShares(d.voting, d.judges), on = new Map(d.judges.map((j) => [j.id, j]));
  const gone = d.judges.filter((j) => execs?.length && !V.isGuestJudge(j) && !execs.some((x) => x.id === j.id)); // ticked, then taken off Our Team
  const weigh = (j) => `<span class="w-row">Weight <input type="number" min="0" max="10" step="0.5" data-jw="${esc(j.id)}" value="${esc(j.weight)}" aria-label="${esc(j.name)}'s weight">${pctBox(j.id, j.name, sh)}</span>`;
  const guests = d.judges.filter(V.isGuestJudge);
  return `<div class="judging"><div class="grid2">
      <label class="f">Voting time <small>seconds after each voted song; 0 keeps it open until you close it</small><input type="number" min="0" max="${V.MAX_VOTE_SECS}" step="5" data-v="secs" value="${esc(d.voting.secs)}"></label>
      <label class="f">Audience weight <small>the audience's average counts as one judge</small><span class="w-row"><input type="number" min="0" max="10" step="0.5" data-v="audience" value="${esc(d.voting.audience)}">${pctBox('audience', 'The audience', sh)}</span></label></div>
    <p class="hint">Voting opens by itself when the host marks a singer's first solo song Done. Duets and later songs aren't voted on.</p>
    <p class="hint">Type a weight or a percent: each changes the other. Changing one percent leaves the other weights alone, and they share what's left.</p>
    <details class="judges-box" id="judgesBox"${$('judgesBox')?.open ? ' open' : ''}><summary>Judges (${d.judges.length})<small>${d.judges.length ? d.judges.map((j) => esc(j.name || 'No name')).join(', ') : 'optional: they score each voted song 0-10 on their phone and can skip any'}</small></summary>
    ${!execs ? '<p class="muted">Loading the team…</p>' : `<ul class="judge-pick">${execs.map((x) => { const j = on.get(x.id); return `<li>
      <label class="check"><input type="checkbox" data-j="${esc(x.id)}"${j ? ' checked' : ''}${x.email ? '' : ' disabled'}><span>${esc(x.name || 'No name')}<small>${esc(x.title)}${x.email ? '' : `${x.title ? ' · ' : ''}needs their Google email on Our Team first${isOwner() ? '' : ' (the owner adds it)'}`}</small></span></label>
      ${j ? weigh(j) : ''}</li>`; }).join('') || '<li class="muted">No one is on Our Team yet.</li>'}</ul>`}
    <h4>Judges for this event only</h4>
    ${guests.length ? `<ul class="judge-pick">${guests.map((j) => `<li><span class="guest-j">${esc(j.name)}<small>${esc(guestEmails.get(j.id) || '')}</small></span>
      <span class="w-row">${weigh(j)}<button type="button" class="linkish" data-e="njdel" data-id="${esc(j.id)}" aria-label="Remove ${esc(j.name)}">✕</button></span></li>`).join('')}</ul>` : ''}
    <div class="nj-row"><input type="text" data-nj="name" value="${esc(newJudge.name)}" maxlength="80" placeholder="Name" aria-label="New judge's name" autocomplete="off">
      <input type="text" inputmode="email" data-nj="email" value="${esc(newJudge.email)}" maxlength="200" placeholder="Google email" aria-label="New judge's Google email" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button type="button" class="btn sm" data-e="njadd">＋ Add judge</button></div>
    <p class="bad" id="njMsg" role="status"></p>
    <p class="hint">They open the event page and sign in with that Google account to score. Their name shows to everyone; only organizers see their email.</p></details>
      ${gone.length ? `<p class="bad">Not on Our Team any more: ${gone.map((j) => esc(j.name)).join(', ')}. Saving takes them off the judges.</p>` : ''}</div>`;
}
function drawJudging() { const el = $('judging'); if (el) el.innerHTML = judgingHtml(); }
// The prizes for best performance or best dressed: any number, 1st place first, each with a name and an optional picture
function prizesHtml(key) {
  if (!draft.prizes[key]) return '';
  const g = P.GROUPS.find((x) => x.key === key), list = (draft.prizes[g.list] ||= P.blankRows(g.rows));
  const at = (i) => `data-g="${key}" data-i="${i}"`, name = (i) => (list.length > 1 ? `${P.ordinal(i + 1)} prize` : 'Prize');
  return `<div class="sub prize-edit" id="pz-${key}"><p class="hint">What ${key === 'performance' ? 'the best performers win' : 'the best dressed win'}, shown on ${key === 'performance' ? 'the Prize pool slide' : 'its own slide after the Prize pool'}. Rows left empty aren't shown.</p>
    <ol>${list.map((x, i) => `<li><b>${list.length > 1 ? P.ordinal(i + 1) : '🏆'}</b>
      <input type="text" data-pz="${key}" data-i="${i}" value="${esc(x.name)}" maxlength="${P.NAME_MAX}" placeholder="e.g. $25 gift card" aria-label="${name(i)}">
      ${x.pic ? `<img src="${esc(x.pic)}" alt="">` : ''}<button type="button" class="btn sm" data-e="pzpic" ${at(i)} aria-label="${name(i)}: ${x.pic ? 'change' : 'add a'} picture">${x.pic ? 'Change' : '+ Picture'}</button>
      ${x.pic ? `<button type="button" class="linkish" data-e="pznopic" ${at(i)}>Remove picture</button>` : ''}
      <button type="button" class="linkish" data-e="pzup" ${at(i)}${i ? '' : ' disabled'} aria-label="Move ${name(i)} up">↑</button>
      <button type="button" class="linkish" data-e="pzdel" ${at(i)} aria-label="Remove ${name(i)}">✕</button></li>`).join('')}</ol>
    ${list.length < P.MAX_PRIZES ? `<button type="button" class="btn sm" data-e="pzadd" data-g="${key}">＋ Add prize</button>` : ''} <span id="pzMsg-${key}" role="status"></span></div>`;
}
function drawPrizes(key) { const el = $(`pz-${key}`); if (el) el.outerHTML = prizesHtml(key); }
function prizeClick(b) {
  const key = b.dataset.g, i = Number(b.dataset.i), list = draft.prizes[`${key}List`], act = b.dataset.e;
  if (act === 'pzpic') { prizePic(key, list[i]); return; }
  if (act === 'pzadd') list.push(...P.blankRows(1));
  else if (act === 'pzdel') list.splice(i, 1);
  else if (act === 'pznopic') list[i].pic = '';
  else if (act === 'pzup' && i) list.splice(i - 1, 0, ...list.splice(i, 1));
  dirty = true; drawPrizes(key);
  if (act === 'pzadd') $(`pz-${key}`).querySelector('li:last-child input').focus();
}
// A prize's picture, made small enough to save with the event (see-through backgrounds are kept)
function prizePic(key, prize) {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const img = await readImage(f).catch(() => { throw new Error(`Couldn't open ${f.name}. Use a PNG or JPEG, downloaded to this device.`); });
      const big = Math.max(img.naturalWidth, img.naturalHeight);
      let url = '';
      for (const size of [640, 480, 360, 260, 180, 120]) {
        const k = Math.min(1, size / big), c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(img.naturalWidth * k)), height: Math.max(1, Math.round(img.naturalHeight * k)) });
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
        url = c.toDataURL('image/webp', 0.85); // (a PNG in browsers that can't make WebP)
        if (url.length <= P.PIC_MAX) break;
      }
      URL.revokeObjectURL(img.src);
      if (url.length > P.PIC_MAX) throw new Error('That picture is too big even after shrinking it.');
      prize.pic = url; dirty = true;
      if (draft) drawPrizes(key);
    } catch (err) { const m = $(`pzMsg-${key}`); if (m) { m.textContent = err.message; m.className = 'bad'; } }
  };
  input.click();
}
// The celebration song for the winner reveal: The Voice's, or one uploaded for this event
function songHtml() {
  const s = V.cleanSong(draft.song);
  return `<b>Celebration song</b> <small class="muted">plays on the big screen when the last winner is revealed</small>
    <div class="row song-pick"><span>🎵 ${s ? esc(s.name) : 'The Voice\'s: Celebration (Kool &amp; The Gang)'}</span>
      <audio controls preload="none" src="${esc(s?.url || CELEBRATION)}"></audio>
      <button type="button" class="btn sm" data-e="song">${s ? 'Upload a different song' : 'Upload your own'}</button>
      ${s ? '<button type="button" class="linkish" data-e="nosong">Use The Voice\'s song</button>' : ''}<span id="songMsg" role="status"></span></div>`;
}
function drawSong() { const el = $('songRow'); if (el) el.innerHTML = songHtml(); }
function uploadSong() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*' });
  input.onchange = async () => {
    const f = input.files?.[0], msg = () => $('songMsg');
    if (!f) return;
    if (!/^audio\//.test(f.type)) { msg().textContent = 'That isn\'t an audio file.'; msg().className = 'bad'; return; }
    if (f.size > 30 * 1024 * 1024) { msg().textContent = 'That song is over 30 MB.'; msg().className = 'bad'; return; }
    msg().textContent = 'Uploading…'; msg().className = 'muted';
    try {
      const st = await import(`${SDK}/firebase-storage.js`), storage = st.getStorage(app);
      const safe = f.name.replace(/[^\w.-]+/g, '-').slice(-80), r = st.ref(storage, `clubEvents/${draftId}/audio/${safe}`);
      await st.uploadBytes(r, f, { contentType: f.type });
      draft.song = { url: await st.getDownloadURL(r), name: f.name.replace(/\.[a-z0-9]{2,4}$/i, '').slice(0, 120) };
      dirty = true;
      drawSong();
      say('Song uploaded. Save to keep it.');
    } catch (err) { msg().textContent = `Couldn't upload: ${err.code || err.message}`; msg().className = 'bad'; }
  };
  input.click();
}
const inp = (k, label, type = 'text', extra = '') => `<label class="f">${label}<input type="${type}" data-k="${k}" value="${esc(draft[k])}" ${extra}></label>`;
function drawEditor() {
  const d = draft, hasPrizes = d.prizes.performance || d.prizes.bestDressed;
  main.innerHTML = `<div class="head-row"><div><a href="#" class="linkish" data-e="back">← Events</a><h1>${isNew ? 'Create event' : 'Edit event'}</h1></div></div>
  <form class="form" id="evForm" novalidate>
    <section class="panel"><h2>Details</h2>
      <div class="grid2">
        ${inp('name', 'Event name', 'text', `maxlength="${L.LIMITS.name}" required`)}
        ${inp('location', 'Location', 'text', `maxlength="${L.LIMITS.location}"`)}
      </div>
      <div class="grid2" style="margin-top:14px">
        ${inp('mapAddress', 'Map address <small>optional: what Google Maps looks up. Blank uses the location at UBC Okanagan.</small>', 'text', `maxlength="${L.LIMITS.mapAddress}" placeholder="e.g. 3272 University Way, Kelowna, BC"`)}
        <div class="f" style="align-self:end"><a class="btn" id="mapCheck" target="_blank" rel="noopener noreferrer" href="${esc(L.mapLinks(d)?.link || '#')}">Check it on Google Maps ↗</a></div>
      </div>
      <div class="grid2" style="margin-top:14px">
        ${inp('date', 'Date', 'date', 'required')}
        ${inp('doors', 'Doors open', 'time')}
        ${inp('show', 'Show starts', 'time', 'required')}
        ${inp('end', 'Ends <small>optional: song requests close when the queue would run past it</small>', 'time')}
      </div>
      <div style="margin-top:14px;display:grid;gap:14px">
        ${inp('short', `Short description <small>one line for the event's card on the club's site</small>`, 'text', `maxlength="${L.LIMITS.short}"`)}
        <label class="f">Description <small>the event's page. A blank line starts a new paragraph.</small><textarea data-k="description" maxlength="${L.LIMITS.description}">${esc(d.description)}</textarea></label>
        ${inp('rubric', 'Rubric link <small>optional, for tickets or RSVPs</small>', 'url', 'placeholder="https://campus.hellorubric.com/…"')}
      </div>
    </section>

    <section class="panel"><h2>Look</h2>
      <p class="hint">Upload the logo first: the colours fill in from it, and you can change any of them after.</p>
      <div class="logo-box">
        <div class="logo" id="logoBox" style="${d.logo ? `background-image:url('${esc(d.logo)}')` : ''}">${d.logo ? '' : 'No logo yet'}</div>
        <div class="row"><button type="button" class="btn" data-e="logo">${d.logo ? 'Change logo' : 'Upload logo'}</button>
          ${d.logo ? '<button type="button" class="btn" data-e="fromlogo">Colours from logo again</button><button type="button" class="linkish" data-e="nologo">Remove logo</button>' : ''}</div>
      </div>
      <div class="swatches">${L.PALETTE_KEYS.map(([k, label]) => `<div class="swatch">${label}<div class="pair">
        <input type="color" data-c="${k}" value="${esc(d.palette[k])}" aria-label="${label} colour"><input type="text" data-c="${k}" value="${esc(d.palette[k])}" maxlength="7" aria-label="${label} colour code"></div></div>`).join('')}
        <div class="swatch">&nbsp;<button type="button" class="btn sm" data-e="brand">Club colours</button></div></div>
      <div class="grid2" style="margin-top:18px">
        ${['fontHeading', 'fontBody'].map((k) => `<div class="font-pick"><b style="font-size:14px">${k === 'fontHeading' ? 'Heading font' : 'Body font'}</b>
          <button type="button" class="btn" data-font="${k}" style="font-family:${esc(fontStack(d[k]) || 'inherit')}">${esc(d[k]?.family || 'Club default')}<span aria-hidden="true">▾</span></button></div>`).join('')}
      </div>
      <h3 style="margin:20px 0 8px;font-size:14px;color:var(--peach);text-transform:uppercase;letter-spacing:.05em">Preview</h3>
      <div class="preview" id="preview"></div>
    </section>

    <section class="panel"><h2>Format</h2>
      <label class="check"><input type="checkbox" data-x="voice"${d.format === 'voice' ? ' checked' : ''}><span>The Voice UBCO format<small>Singer sign-ups, judges and a set show order. Leave it off for a regular karaoke night, where checked-in guests request songs into a queue.</small></span></label>
      <label class="check"><input type="checkbox" data-x="prizes"${hasPrizes ? ' checked' : ''}><span>This event has prizes</span></label>
      <div class="sub"${hasPrizes ? '' : ' hidden'} id="prizeOpts">
        <label class="check"><input type="checkbox" data-x="performance"${d.prizes.performance ? ' checked' : ''}><span>Best performance<small>From the audience's votes (and judges', if there are any).</small></span></label>
        ${prizesHtml('performance')}
        ${d.prizes.performance ? `<div class="sub" id="judging">${judgingHtml()}</div>` : ''}
        <label class="check"><input type="checkbox" data-x="bestDressed"${d.prizes.bestDressed ? ' checked' : ''}><span>Best dressed<small>Guests upload one photo of themselves; hosts shortlist, and the audience votes after the show.</small></span></label>
        ${prizesHtml('bestDressed')}
        <div class="song-row" id="songRow">${songHtml()}</div>
      </div>
    </section>

    <section class="panel"><h2>Big screen slides</h2>
      <p class="hint">The slides this event uses, from The Voice UBCO's show. Untick the ones you don't need.</p>
      <div class="slide-groups">${L.SLIDE_GROUPS.map(([g, label, list]) => `<div><h3>${label}<button type="button" class="linkish" data-all="${g}">${list.every(([id]) => d.slides[g].includes(id)) ? 'None' : 'All'}</button></h3>
        ${list.map(([id, name]) => `<label class="check"><input type="checkbox" data-s="${g}" value="${id}"${d.slides[g].includes(id) ? ' checked' : ''}><span>${esc(name)}</span></label>`).join('')}</div>`).join('')}</div>
    </section>

    <section class="panel scr-look" id="scrPanel"${d.format === 'voice' ? ' hidden' : ''}><h2>Big screen look</h2>
      <p class="hint">How the big screen (<b>Run the night</b> → <b>Big screen</b>) looks at this event. Leave a box blank for the usual wording and size.</p>
      <h3>Headings</h3>
      <div class="grid2">${S.TEXTS.map(([k, label, def]) => `<label class="f">${esc(label)}<input type="text" data-sc="text.${k}" maxlength="${S.TEXT_MAX}" placeholder="${esc(def)}" value="${esc(d.screen.text[k] ?? '')}"></label>`).join('')}</div>
      <h3>Text sizes <small>percent of the usual size, ${S.SIZE_MIN} to ${S.SIZE_MAX}</small></h3>
      <div class="scr-sizes">${S.SIZES.map(([k, label]) => `<label class="f">${esc(label)}<input type="number" data-sc="size.${k}" min="${S.SIZE_MIN}" max="${S.SIZE_MAX}" step="5" placeholder="100" value="${esc(d.screen.size[k] ?? '')}"></label>`).join('')}</div>
      <h3>Layout</h3>
      <div class="scr-sizes">${S.LAYOUTS.map(([k, label, opts]) => `<label class="f">${esc(label)}<select data-sc="layout.${k}">${opts.map(([v, l]) => `<option value="${v}"${S.screenLayout(d, k) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`).join('')}</div>
      <p style="margin:14px 0 0"><button type="button" class="linkish" data-e="scrreset">Back to the usual look</button></p>
    </section>

    <section class="panel" id="fbPanel"${d.format === 'voice' ? ' hidden' : ''}><h2>Feedback form</h2>
      <p class="hint">After the night, a host opens it from <b>Run the night</b> → <b>Feedback</b>, and guests who checked in fill it in on the event page. It's anonymous. Change, add or reorder the questions here.</p>
      <div id="fbEdit">${editorHtml(d.feedback, esc)}</div>
      <details class="fb-prev"><summary>Preview the form</summary><div class="fb-form" id="fbPrev"></div></details>
    </section>

    <div class="save-bar">
      <button type="submit" class="btn primary">${d.published ? 'Save' : 'Save draft'}</button>
      ${d.published ? '' : '<button type="button" class="btn launch" data-e="publish">Save and publish</button>'}
      <a href="#" class="btn" data-e="back">Cancel</a>
      <span class="msg" id="saveMsg" role="status"></span>
    </div>
  </form>`;
  drawPreview();
  drawFbPreview();
}
function drawFbEdit() { const el = $('fbEdit'); if (el) el.innerHTML = editorHtml(draft.feedback, esc); }
function drawFbPreview() {
  const el = $('fbPrev');
  if (el) el.innerHTML = FE.questionsOf({ feedback: draft.feedback }).map((q) => questionHtml(q, esc, { preview: true })).join('');
}

function drawPreview() {
  const d = draft, p = d.palette, box = $('preview');
  if (!box) return;
  useFont(d.fontHeading); useFont(d.fontBody);
  box.style.background = p.background;
  box.style.color = p.text;
  box.style.fontFamily = fontStack(d.fontBody) || 'inherit';
  box.innerHTML = `${d.logo ? `<img src="${esc(d.logo)}" alt="">` : '<img src="../img/logo-mic.png" alt="">'}
    <div><span class="p-tag" style="background:${esc(p.accent)};color:${esc(L.textOn(p.accent))}">${esc(L.eventWhen(d) || 'Date · Doors · Show')}</span>
      <div class="p-name" style="font-family:${esc(fontStack(d.fontHeading) || 'inherit')};color:${esc(p.secondary)};text-shadow:2px 2px 0 ${esc(p.primary)};font-weight:900">${esc(d.name || 'Event name')}</div>
      <div>${esc(d.short || 'The short description goes here.')}</div>
      <span class="p-btn" style="background:${esc(p.primary)};color:${esc(L.textOn(p.primary))}">Get tickets</span></div>`;
}
const say = (t, bad) => { const m = $('saveMsg'); if (m) { m.textContent = t; m.className = `msg ${bad ? 'bad' : 'muted'}`; } };

main.addEventListener('input', (e) => {
  if (!draft || !$('evForm')) return;
  const t = e.target;
  if (t.dataset.k) {
    draft[t.dataset.k] = t.value; dirty = true; drawPreview();
    const m = $('mapCheck');
    if (m) m.href = L.mapLinks(draft)?.link || '#';
  }
  else if (t.dataset.sc) {
    const [g, k] = t.dataset.sc.split('.');
    draft.screen[g][k] = t.value; dirty = true;
  }
  else if (t.dataset.fq) {
    const r = editInput(draft.feedback, t);
    dirty = true;
    if (r === 'redraw') drawFbEdit();
    drawFbPreview();
  }
  else if (t.dataset.pz) { draft.prizes[`${t.dataset.pz}List`][t.dataset.i].name = t.value; dirty = true; }
  else if (t.dataset.nj) { newJudge[t.dataset.nj] = t.value; dirty = true; $('njMsg').textContent = ''; }
  else if (t.dataset.v || t.dataset.jw) {
    if (t.dataset.v) draft.voting[t.dataset.v] = t.value;
    else { const j = draft.judges.find((x) => x.id === t.dataset.jw); if (j) j.weight = t.value; }
    dirty = true;
    syncWeights(t);
  }
  else if (t.dataset.c) {
    const v = t.value.trim().toLowerCase(), k = t.dataset.c;
    if (!L.isHex(v)) return;
    draft.palette[k] = v; dirty = true;
    main.querySelectorAll(`[data-c="${k}"]`).forEach((x) => { if (x !== t) x.value = v; });
    drawPreview();
  }
});
main.addEventListener('change', (e) => {
  if (!draft || !$('evForm')) return;
  const t = e.target;
  if (t.dataset.pct) { // a percent, once it's all typed: sets the weight
    const w = V.weightsForShare(draft.voting, draft.judges, t.dataset.pct, t.value);
    draft.voting.audience = w.audience;
    draft.judges.forEach((j) => { j.weight = w[j.id] ?? j.weight; });
    dirty = true; syncWeights();
  } else if (t.dataset.s) {
    const g = t.dataset.s, set = new Set(draft.slides[g]);
    if (t.checked) set.add(t.value); else set.delete(t.value);
    draft.slides[g] = L.SLIDE_GROUPS.find(([x]) => x === g)[2].map(([id]) => id).filter((id) => set.has(id));
    dirty = true;
  } else if (t.dataset.x === 'voice') { draft.format = t.checked ? 'voice' : 'regular'; dirty = true; $('fbPanel').hidden = $('scrPanel').hidden = draft.format === 'voice'; }
  else if (t.dataset.x === 'prizes') {
    draft.prizes = { ...draft.prizes, ...(t.checked ? { performance: true } : { performance: false, bestDressed: false }) };
    dirty = true;
    drawEditor();
  } else if (t.dataset.x === 'performance' || t.dataset.x === 'bestDressed') { draft.prizes[t.dataset.x] = t.checked; dirty = true; drawEditor(); }
  else if (t.dataset.j) {
    const x = execs?.find((m) => m.id === t.dataset.j);
    draft.judges = draft.judges.filter((j) => j.id !== t.dataset.j);
    if (t.checked && x) draft.judges.push({ id: x.id, name: x.name, weight: 1 });
    draft.judges = V.cleanJudges(draft.judges);
    dirty = true; drawJudging();
  }
});
main.addEventListener('click', async (e) => {
  if (!draft || !$('evForm')) return;
  const b = e.target.closest('[data-e], [data-font], [data-all], [data-fqa]');
  if (!b) return;
  if (b.dataset.font) { openFontPicker(b.dataset.font); return; }
  if (b.dataset.fqa) {
    if (b.dataset.fqa === 'reset') {
      if (!await ask('Put back the default questions? Your changes to the questions are lost.', { ok: 'Use the defaults', cancel: 'Keep mine' })) return;
      draft.feedback = structuredClone(FE.questionsOf({}));
    } else if (!editClick(draft.feedback, b)) return;
    dirty = true; drawFbEdit(); drawFbPreview();
    if (b.dataset.fqa === 'add') $('fbEdit').querySelector('.fq:last-child [data-fq="label"]')?.focus();
    return;
  }
  if (b.dataset.all) {
    const g = b.dataset.all, list = L.SLIDE_GROUPS.find(([x]) => x === g)[2].map(([id]) => id);
    draft.slides[g] = list.every((id) => draft.slides[g].includes(id)) ? [] : list;
    dirty = true; drawEditor(); return;
  }
  const act = b.dataset.e;
  if (act === 'back') {
    e.preventDefault();
    if (dirty && !await ask('Leave without saving your changes?', { ok: 'Leave', cancel: 'Keep editing' })) return;
    dirty = false; draft = null; draftId = null;
    if (location.hash) location.hash = ''; else route();
  } else if (act === 'logo') pickLogo();
  else if (act === 'nologo') { draft.logo = ''; dirty = true; drawEditor(); }
  else if (act === 'fromlogo') coloursFromLogo(draft.logo).then(() => drawEditor());
  else if (act === 'brand') { draft.palette = { ...L.BRAND }; dirty = true; drawEditor(); }
  else if (act === 'publish') save(true);
  else if (act === 'njadd') addJudgeClick();
  else if (act === 'njdel') { draft.judges = draft.judges.filter((j) => j.id !== b.dataset.id); guestEmails.delete(b.dataset.id); dirty = true; drawJudging(); }
  else if (act.startsWith('pz')) prizeClick(b);
  else if (act === 'song') uploadSong();
  else if (act === 'nosong') { draft.song = null; dirty = true; drawSong(); }
  else if (act === 'scrreset') { draft.screen = { text: {}, size: {}, layout: {} }; dirty = true; drawEditor(); }
});
main.addEventListener('keydown', (e) => { // Enter in the new judge's boxes adds them, instead of saving the event
  if (e.key === 'Enter' && !e.isComposing && draft && e.target.dataset?.nj) { e.preventDefault(); addJudgeClick(); }
});
main.addEventListener('submit', (e) => { e.preventDefault(); save(false); });

async function save(publish) {
  const { data, errors } = L.cleanEvent({ ...draft, published: publish || draft.published });
  data.prizes = P.cleanPrizes(draft.prizes);
  errors.push(...P.prizeProblems(draft.prizes));
  if (draft.voting.secs !== '' && !(Number(draft.voting.secs) >= 0 && Number(draft.voting.secs) <= V.MAX_VOTE_SECS)) errors.push(`The voting time should be 0 to ${V.MAX_VOTE_SECS} seconds.`);
  if (data.format !== 'voice') errors.push(...questionProblems(draft.feedback).map((x) => `Feedback form: ${x}`), ...S.screenProblems(draft.screen));
  if (data.prizes.performance && (newJudge.name.trim() || newJudge.email.trim())) { // typed in, but Add wasn't pressed
    const bad = addGuestJudge();
    if (bad) { errors.push(`New judge: ${bad}`); $('judgesBox').open = true; } else drawJudging();
  }
  if (errors.length) { say(errors.join(' '), true); return; }
  // Judges: guests, and only execs still on Our Team with an email (if the team didn't load, keep them as they are)
  if (data.prizes.performance) await loadExecs();
  if (execs?.length) draft.judges = draft.judges.filter((j) => V.isGuestJudge(j) || execs.some((x) => x.id === j.id && x.email));
  // Only events with Best performance (or that had judges to clear) save these, so the rest save as before
  const judging = data.prizes.performance || draft.judges.length > 0;
  if (draft.song || hadSong) data.song = V.cleanSong(draft.song); // only events that have (or had) their own song send it
  const fbq = FE.feedbackToSave(draft.feedback);
  if (fbq || hadFeedback) data.feedback = fbq || []; // only events with their own questions (or that had them) send them
  const scr = S.cleanScreen(draft.screen);
  if (scr || hadScreen) data.screen = scr || {}; // the same for the big screen's look
  if (judging) Object.assign(data, { voting: V.cleanVoting(draft.voting), judges: data.prizes.performance ? V.cleanJudges(draft.judges) : [] });
  say('Saving…');
  try {
    const meta = { updatedAt: fs.serverTimestamp(), updatedBy: user.email };
    if (isNew) Object.assign(meta, { createdAt: fs.serverTimestamp(), createdBy: user.email });
    await fs.setDoc(fs.doc(db, 'clubEvents', draftId), { ...data, ...meta }, { merge: true });
    if (judging) await saveJudgeAccess(draftId, data.judges);
    dirty = false;
    const name = data.name;
    draft = null; draftId = null;
    location.hash = '';
    showList({ text: publish ? `“${name}” is saved and on the club's site.` : `“${name}” is saved${data.published ? '' : ' as a draft'}.` });
  } catch (err) { say(`Couldn't save: ${err.code || err.message}`, true); }
}

// Who may judge: clubEvents/{id}/judges/{email} { id, name }, private (judges find theirs when they open the event page)
async function saveJudgeAccess(id, judges) {
  const col = fs.collection(db, 'clubEvents', id, 'judges'), have = await fs.getDocs(col), batch = fs.writeBatch(db);
  const known = new Map([...(execs || []).map((x) => [x.id, x.email]), ...guestEmails]);
  const want = V.judgeAccess(judges, known, have.docs.map((d) => ({ email: d.id, id: d.data().id })));
  have.docs.forEach((d) => { if (!want.has(d.id)) batch.delete(d.ref); });
  want.forEach((j, em) => batch.set(fs.doc(col, em), { id: j.id, name: j.name }));
  await batch.commit();
}

// ---- Logo: kept as large and sharp as fits in the event's record (see-through kept), saved with the event
function readImage(file) {
  return new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = rej; img.src = URL.createObjectURL(file); });
}
function pickLogo() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/svg+xml' });
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      if (/heic|heif/i.test(f.type) || /\.hei[cf]$/i.test(f.name)) throw new Error('That image is HEIC (iPhone format). Export it as a PNG or JPEG first.');
      const img = await readImage(f).catch(() => { throw new Error(`Couldn't open ${f.name}. If it's in OneDrive or iCloud, download it to the Mac first.`); });
      // As big and sharp as fits in the event (the big screen shows it large): lossless first, then high-quality WebP,
      // then smaller. Never bigger than the file itself.
      let url = '';
      const big = Math.max(img.naturalWidth || 600, img.naturalHeight || 600);
      for (const size of [1600, 1200, 1000, 800, 600, 480]) {
        if (size > big && size !== 1600) continue; // tried at its own size already
        const k = Math.min(1, size / big);
        const c = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round((img.naturalWidth || 600) * k)), height: Math.max(1, Math.round((img.naturalHeight || 600) * k)) });
        const g = c.getContext('2d');
        g.imageSmoothingQuality = 'high';
        g.drawImage(img, 0, 0, c.width, c.height);
        for (const [type, q] of [['image/png'], ['image/webp', 1], ['image/webp', 0.95], ['image/webp', 0.9]]) {
          url = c.toDataURL(type, q);
          if (!url.startsWith(`data:${type}`)) continue; // this browser can't make WebP
          if (url.length <= L.LIMITS.logo) break;
        }
        if (url.length <= L.LIMITS.logo) break;
      }
      if (url.length > L.LIMITS.logo) throw new Error('That logo is too big even after shrinking it.');
      draft.logo = url; dirty = true;
      await coloursFromLogo(url);
      drawEditor();
      say('Logo added, and the colours filled in from it. Change any of them below.');
    } catch (err) { say(err.message, true); }
  };
  input.click();
}
async function coloursFromLogo(url) {
  if (!url) return;
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  const c = Object.assign(document.createElement('canvas'), { width: 120, height: Math.max(1, Math.round(120 * img.naturalHeight / img.naturalWidth)) });
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, 0, 0, c.width, c.height);
  draft.palette = L.paletteFromPixels(g.getImageData(0, 0, c.width, c.height).data);
  dirty = true;
}

// ---- Font picker: the club's picks, a search of every Google font, or upload a font file (each shown in its own font)
let fontFor = null;
const fontOpt = (f, cat) => { useFont(f, f.url ? '' : f.family); return `<button type="button" class="font-opt${draft[fontFor]?.family === f.family ? ' on' : ''}" data-fam="${esc(f.family)}" data-url="${esc(f.url || '')}" style="font-family:${esc(fontStack(f))}">${esc(f.family)}${cat ? `<small>${esc(cat)}</small>` : ''}</button>`; };
function openFontPicker(k) {
  fontFor = k;
  dlg.innerHTML = `<div class="fd-head"><div class="row" style="justify-content:space-between"><h2 style="margin:0">${k === 'fontHeading' ? 'Heading font' : 'Body font'}</h2><button type="button" class="btn sm" data-fd="close">Close</button></div>
    <input type="search" id="fontSearch" placeholder="Search all ${'Google'} fonts…" autocomplete="off"></div>
    <div class="fd-body"><div id="fontResults"></div>
      <h3>Club picks</h3><div class="fonts"><button type="button" class="font-opt${draft[k] ? '' : ' on'}" data-fam="">Club default<small>The club site's rounded font</small></button>${L.CURATED_FONTS.map((f) => fontOpt({ family: f })).join('')}</div>
      <h3>Your own font</h3><div class="row"><button type="button" class="btn" data-fd="upload">Upload a font file</button><span class="muted" style="font-size:13px">.ttf, .otf, .woff or .woff2, up to 3 MB</span><span id="fontMsg" role="status"></span></div>
    </div>`;
  dlg.showModal();
  $('fontSearch').focus();
}
dlg.addEventListener('input', async (e) => {
  if (e.target.id !== 'fontSearch') return;
  const q = e.target.value.trim().toLowerCase(), out = $('fontResults');
  if (!q) { out.innerHTML = ''; return; }
  const all = await loadGoogleFonts();
  if (e.target.value.trim().toLowerCase() !== q) return; // they kept typing
  const starts = all.filter(([n]) => n.toLowerCase().startsWith(q)), has = all.filter(([n]) => !n.toLowerCase().startsWith(q) && n.toLowerCase().includes(q));
  const hits = [...starts, ...has].slice(0, 24);
  out.innerHTML = `<h3>Google fonts</h3>${hits.length ? `<div class="fonts">${hits.map(([n, c]) => fontOpt({ family: n }, CAT[c] || '')).join('')}</div>` : '<p class="muted">No Google font by that name.</p>'}`;
});
dlg.addEventListener('click', async (e) => {
  if (e.target === dlg) { dlg.close(); return; } // clicked outside
  const b = e.target.closest('[data-fam], [data-fd]');
  if (!b) return;
  if (b.dataset.fd === 'close') { dlg.close(); return; }
  if (b.dataset.fd === 'upload') { uploadFont(); return; }
  draft[fontFor] = b.dataset.fam ? { family: b.dataset.fam, url: b.dataset.url || '' } : null;
  dirty = true;
  dlg.close();
  drawEditor();
});
function uploadFont() {
  const input = Object.assign(document.createElement('input'), { type: 'file', accept: '.ttf,.otf,.woff,.woff2' });
  input.onchange = async () => {
    const f = input.files?.[0], msg = $('fontMsg');
    if (!f) return;
    if (!L.FONT_FILE.test(f.name)) { msg.textContent = 'That isn\'t a font file.'; msg.className = 'bad'; return; }
    if (f.size > 3 * 1024 * 1024) { msg.textContent = 'That font is over 3 MB.'; msg.className = 'bad'; return; }
    msg.textContent = 'Uploading…'; msg.className = 'muted';
    try {
      const st = await import(`${SDK}/firebase-storage.js`), storage = st.getStorage(app);
      const safe = f.name.replace(/[^\w.-]+/g, '-').slice(-80);
      const r = st.ref(storage, `clubEvents/${draftId}/fonts/${safe}`);
      await st.uploadBytes(r, f, { contentType: f.type || 'font/' + safe.split('.').pop().toLowerCase() });
      const url = await st.getDownloadURL(r);
      const family = f.name.replace(L.FONT_FILE, '').replace(/[-_]+/g, ' ').replace(/[^\w ]/g, '').trim().slice(0, L.LIMITS.family) || 'Uploaded font';
      draft[fontFor] = { family, url };
      dirty = true;
      dlg.close();
      drawEditor();
      say(`Font “${family}” uploaded. Save to keep it.`);
    } catch (err) { msg.textContent = `Couldn't upload: ${err.code || err.message}`; msg.className = 'bad'; }
  };
  input.click();
}

// ---------------------------------------------------------------- an event's public page
// The event's colours and fonts (its public page and the big screen)
// Decorations around the edges of the event's pages and its big screen (Big screen look → Decorations)
const DECOR = {
  winter: ['snowflake-purple', 'snowflake-teal', 'snowflake-light', 'snowflake-teal', 'snowflake-light', 'snowflake-purple', 'notes-double', 'note-single',
    'notes-double', 'note-single', 'dot-1', 'dot-2', 'dot-3', 'dot-4', 'dot-2', 'dot-3'].map((n) => `/assets/icons/winter-o-welcome/${n}.png`),
};
// An event's look can bring its own tab icon (and home-screen icon); every other page keeps the club's
const ICONS = { winter: ['/assets/icons/winter-o-welcome/favicon-64.png', '/assets/icons/winter-o-welcome/favicon-180.png'] };
const CLUB_ICONS = [document.querySelector('link[rel="icon"]')?.getAttribute('href'), document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href')];
function setIcons([icon, touch] = CLUB_ICONS) {
  const a = document.querySelector('link[rel="icon"]'), b = document.querySelector('link[rel="apple-touch-icon"]');
  if (a && a.getAttribute('href') !== icon) { a.setAttribute('href', icon); a.type = /\.svg$/.test(icon) ? 'image/svg+xml' : 'image/png'; }
  if (b && touch && b.getAttribute('href') !== touch) b.setAttribute('href', touch);
}
function decorHtml(ev) {
  const set = DECOR[S.screenLayout(ev, 'decor')];
  return set ? `<div class="decor decor-${S.screenLayout(ev, 'decor')}" aria-hidden="true">${set.map((src, i) => `<img class="d${i + 1}" src="${src}" alt="">`).join('')}</div>` : '';
}
// The soft shadow behind all text over the background (events.css): the opposite of the text, so it reads over anything
const legible = (text) => ({ '--ev-legible-c': L.contrast(text, '#000000') < L.contrast(text, '#ffffff') ? 'rgba(255, 255, 255, .6)' : 'rgba(0, 0, 0, .55)' });
function theme(ev) {
  const p = { ...L.BRAND, ...ev.palette };
  document.querySelector('body > .decor')?.remove();
  document.body.insertAdjacentHTML('afterbegin', decorHtml(ev));
  document.title = `${ev.name} | SUO Karaoke Club`;
  setIcons(ICONS[S.screenLayout(ev, 'decor')]);
  document.body.classList.add('themed');
  const root = document.body.style;
  Object.entries({ '--ev-primary': p.primary, '--ev-secondary': p.secondary, '--ev-accent': p.accent, '--ev-bg': p.background, '--ev-text': p.text,
    '--ev-on-primary': L.textOn(p.primary), '--ev-on-secondary': L.textOn(p.secondary), '--ev-on-accent': L.textOn(p.accent), ...legible(p.text) }).forEach(([k, v]) => root.setProperty(k, v));
  document.querySelector('meta[name="theme-color"]').content = p.background;
  useFont(ev.fontHeading); useFont(ev.fontBody);
  // set or cleared, so another event's fonts don't stay on
  if (ev.fontHeading) root.setProperty('--ev-heading', fontStack(ev.fontHeading)); else root.removeProperty('--ev-heading');
  if (ev.fontBody) root.setProperty('--ev-body', fontStack(ev.fontBody)); else root.removeProperty('--ev-body');
}
async function showPublic(id) {
  let ev;
  try {
    const snap = await fs.getDoc(fs.doc(db, 'clubEvents', id));
    ev = snap.exists() ? snap.data() : null;
  } catch { ev = null; } // a draft: only organizers can read it
  if (!ev) {
    main.innerHTML = `<div class="center-box"><h1>Event not found</h1><p class="muted">This event isn't published yet, or the link is wrong.</p><p><a class="btn" href="../#events">See upcoming events</a></p></div>`;
    return;
  }
  theme(ev);
  const map = L.mapLinks(ev);
  const paras = String(ev.description || '').split(/\n\s*\n/).map((x) => x.trim()).filter(Boolean);
  main.innerHTML = `<article class="event-page">
    ${ev.published ? '' : ev.testing ? '<p class="bad">Test mode: anyone with this link can use this page, but it isn\'t on the club\'s site.</p>' : '<p class="bad">Draft: only organizers can see this page until it\'s published.</p>'}
    <div class="hero">${ev.logo ? `<img src="${esc(ev.logo)}" alt="${esc(ev.name)} logo">` : '<img src="../img/logo-mic.png" alt="">'}
      <div><span class="when">${esc(L.eventWhen(ev))}</span><h1>${esc(ev.name)}</h1>
        ${ev.location ? `<p class="where">📍 ${map ? `<a href="${esc(map.link)}" target="_blank" rel="noopener noreferrer">${esc(ev.location)}</a>` : esc(ev.location)}${ev.end ? ` · until ${esc(L.fmtTime(ev.end))}` : ''}</p>` : ''}
        ${ev.short ? `<p class="short">${esc(ev.short)}</p>` : ''}
        ${ev.rubric ? `<a class="cta" href="${esc(ev.rubric)}" target="_blank" rel="noopener noreferrer">Get tickets on Rubric ↗</a>` : ''}</div></div>
    <div class="guest-box" id="fbBox"></div>
    <div class="guest-box" id="guestBox"></div>
    <div class="desc">${paras.map((x) => `<p>${esc(x).replace(/\n/g, '<br>')}</p>`).join('')}</div>
    ${map ? `<div class="map"><iframe src="${esc(map.embed)}" title="Map: ${esc(ev.location || ev.mapAddress)}" loading="lazy" referrerpolicy="no-referrer-when-downgrade" allowfullscreen></iframe>
      <a href="${esc(map.link)}" target="_blank" rel="noopener noreferrer">Open in Google Maps ↗</a></div>` : ''}
    <p style="margin-top:30px"><a href="../#events">← All upcoming events</a> · <a href="/profile/">Your profile</a>${isOrganizer() ? ` · <a href="./#edit/${encodeURIComponent(id)}">Edit event</a>` : ''}</p>
  </article>`;
  // On the night (or until 6 AM after it), checked-in guests request songs here
  const t = new Date(Date.now() - 6 * 3600000);
  if (ev.testing || ev.date === `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`) nt.guestPanel(id, ev, $('guestBox'));
  // After the night, once a host opens it: the feedback form (any day)
  feedbackCard({ fs, db, esc, user, organizer: isOrganizer(), eid: id, ev, box: $('fbBox'), toast }).catch((e) => console.warn(e));
}

init().catch((e) => { main.innerHTML = `<p class="bad">The page didn't load: ${esc(e.message)}</p>`; });
