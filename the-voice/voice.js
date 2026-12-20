// The Voice UBCO 2027: live audience + judge voting.
//
// Firestore (rules in /misc/firestore.rules enforce all of this):
//   voice/config          { performers: [{id, name, song, artist, hometown}], instagram, judges: [{id, name, weight, title}],
//                           audienceWeight, joinOpen, judgingLocked }                     public read, host write
//   voice/live            { current: pid|null, phase: preshow|performing|voting|closed|intermission|finale, opened: [pid], endsAt,
//                           resumeAt (when an intermission should end), soundAt (bumped to play the intermission sound),
//                           singers = the big screen shows every singer's photo around "N amazing singers"
//                           step, shown (results finale: which slide, and how many things on it the host has revealed) }
//                                                                                          public read, host write
//   voice/secret          { code, codeSetAt, prevCode, prevUntil, rotate, banned: [uid], bannedInfo: {uid: {name, email}},
//                           finale: {top10: [pid], top5: [pid], places: [1st, 2nd, 3rd]} }  venue code, results finale   host only
//                         The code changes every minute while check-in is open (unless rotate is false); the previous
//                         one keeps working for 30 more seconds so nobody gets caught mid-typing.
//   voiceAudience/{uid}   { name, email, code, joinedAt }  checked-in audience members    self + host read
//   voiceSingerAccess/{email} { pid, first, last }  singers the host added by email        self + host read
//   voiceJudgeAccess/{email}  { id }  a judge's sign-in email -> their judge id (so emails stay out of voice/config)  self + host read
//   voiceSingers/{pid}    sign-up form answers (student number etc.)                       self + host read
//   voiceSingerPhotos/{pid}-1       their photo for the introduction (one each)              self + host read
//   voiceVotes/{pid_uid}  { pid, uid, score 1-10, at }  only while voting is open        self + host read
//   voiceJudgeScores/{pid_uid} { pid, uid, email, score 0-10, note, at }                  self + host read
//   voiceFeedback/{auto}  { role, answers, at }  the feedback form after the show: anonymous (no uid or email)   host read
//   voiceFeedbackDone/{uid} { done }  that person has answered (not linked to their answers)     self + host read
//                         (the questions: voice/config feedbackSections if the hosts edited them on the Feedback tab, else feedback-logic.js)
//   voiceTiebreakVotes/{tb_uid} { tb, uid, pid, at }  "who was better?" in a tiebreaker round   self + host read
//                         (voice/live.tiebreak { id, pids, open } is the round on now; voice/secret.tiebreaks [{ id, pids }] every round run)
//   voicePhotos/{id}      { data: "data:image/jpeg;base64,…", updatedAt }  photo of a singer (performer id) or judge
//                         (judge id). Shrunk in the browser so it fits in a document.           public read, host write
//                         {judge id}-walkon holds "data:audio/wav;base64,…": the few seconds played as that judge is revealed
//
// No scores are ever shown to the room. The show ends with a results finale on the big screen (top 10 and top 5 in
// running order, then 3rd, 2nd and 1st), which the host steps through one reveal at a time.
//
// Final score = weighted average of each judge's score and the audience's average (which counts as one judge).
// With every weight at 1 and four judges, that's (J1 + J2 + J3 + J4 + audience average) / 5.
import { firebaseConfig } from './firebase-config.js';
import { rolesOf, adminsWrite } from '../assets/roles-logic.js?v=1';
import { isQuotaError, quotaMessage } from '../quota.js?v=2';
import * as L from './show-logic.js?v=26';
import * as FB from './feedback-logic.js?v=4';
import * as FU from './feedback-ui.js?v=2';
import { splitName, isOldDefault, keyNum, tempoNum, keyText, tempoText, parseSongList, findSong, suggestFor, igCheck, igClean, parseImport as parseImportText, checkTrackFile, fileSize, TRACK_MAX_MB, pickLength, lengthWarning, musicBrainzUrl, GROUP_SIZES, CAPTAIN_ANSWERS, CAPTAIN_YES, NO_CAPTAIN_MSG, teamProblems, kfQueueArgs } from './form-logic.js?v=5';

// The ?v= number index.html loads this file with (bumped with every change, CSS-only ones included). The host can turn on
// "Current Version: V58" under Host / Sign out (Setup → Page version) to tell whether the browser has the latest change.
const PAGE_VERSION = new URL(import.meta.url).searchParams.get('v') || '?';
const versionOn = () => localStorage.getItem('voice-show-version') === '1';
function showPageVersion() {
  const el = $('pageVersion');
  if (!el) return;
  el.hidden = !(isOwner() && versionOn());
  el.textContent = `Current Version: V${PAGE_VERSION}`;
}
const SDK = 'https://www.gstatic.com/firebasejs/10.14.1';
const QR_LIB = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const params = new URLSearchParams(location.search);
const SCREEN = params.has('screen');
// Phones: a text field you tap moves up into the part of the screen the keyboard leaves free, with room under it to
// see what you type. The keyboard takes a moment to open, so this waits for the visible area to shrink (or 400 ms).
if (matchMedia('(pointer: coarse)').matches) {
  const TYPED = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]):not([type=button]):not([type=submit]), textarea';
  document.addEventListener('focusin', (e) => {
    const f = e.target;
    if (!f.matches?.(TYPED) || f.closest('.crop-modal')) return;
    const vv = window.visualViewport;
    const show = () => {
      if (document.activeElement !== f) return;
      const r = f.getBoundingClientRect(), top = vv ? vv.offsetTop : 0, h = vv ? vv.height : innerHeight;
      // Already comfortably in view (not under the keyboard, not under the top edge): leave it
      if (r.top >= top + 12 && r.bottom <= top + h - 24) return;
      scrollBy({ top: r.top - top - h * 0.3, behavior: 'smooth' });
    };
    vv?.addEventListener('resize', () => setTimeout(show, 60), { once: true });
    setTimeout(show, 400);
  });
}
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // letters only, no I/L/O (they look like 1 and 0)

let fs, db, authApi, authObj, fbApp;
let user = null;
let config = {}, live = {}, secret = null;
// Host only
let audience = [], votes = [], jscores = [], tvotes = []; // tvotes: tiebreaker votes
let myComments = {}; // audience/singer: { pid: their comment on that singer }
// Judge / audience: their own docs
let myJoin = undefined; // undefined = loading, null = not checked in
let myVotes = {}; // pid -> score
let myTb = {}; // tiebreaker round id -> the pid they picked
let myScores = {}; // pid -> {score, note}
let stops = []; // listeners for the signed-in role

let tab = 'live';
let voteSeconds = 60; // starts at 60 on every load; changes last until the page reloads
let timerOn = true; // host: the voting timer's ON/OFF switch (before voting opens)
let tbTimerOn = true, tbSecs = 60; // host: the tiebreaker vote's timer (Results tab), the same way
localStorage.removeItem('voice-vote-seconds');

// ---------------------------------------------------------------- helpers
let noticeTimer = 0;
// A timed message fades out while the space it took closes up, so the page below glides up instead of jumping
// Notifications drop in from the top of the screen, like the judges' "scoring locked" banner, and slide away again.
// Without a time given they stay 5 seconds (errors 9); one with a button in it stays until it's replaced. Tap to dismiss.
function fadeNotice() { notice(''); }
function notice(html, kind = '', ttl = 0) {
  clearTimeout(noticeTimer);
  if (isQuotaError(html)) { html = esc(quotaMessage()); watchQuota(); }
  const n = $('notice');
  if (!html) {
    n.classList.remove('in'); n._shown = '';
    noticeTimer = setTimeout(() => { if (!n.classList.contains('in')) { n.hidden = true; n.innerHTML = ''; } }, 450);
    return;
  }
  const same = n._shown === html && n.classList.contains('in');
  n._shown = html;
  n.className = `toast ${kind}${same ? ' in' : ''}`;
  n.innerHTML = html;
  n.hidden = false;
  if (!same) requestAnimationFrame(() => requestAnimationFrame(() => n.classList.add('in')));
  else if (navigator.userActivation?.isActive) { n.classList.remove('toast-nudge'); void n.offsetWidth; n.classList.add('toast-nudge'); } // the same message again after a click
  const stay = ttl || (/<button/.test(html) ? 0 : kind === 'err' ? 9000 : 5000);
  if (stay) noticeTimer = setTimeout(fadeNotice, stay);
}
$('notice').addEventListener('click', (e) => { if (!e.target.closest('button, a')) fadeNotice(); });
// After a limit error, check once a minute whether Firebase answers again, then offer a reload (the page's live connections stopped at the error)
let quotaWatch = 0;
function watchQuota() {
  if (quotaWatch || !fs || !db) return;
  quotaWatch = setInterval(async () => {
    try { await fs.getDocFromServer(fs.doc(db, 'voice', 'config')); } catch (err) { return; }
    clearInterval(quotaWatch); quotaWatch = 0;
    notice('Firebase is working again. <button class="btn sm" id="quotaReload">Reload</button> to reconnect.', 'ok');
    $('quotaReload')?.addEventListener('click', () => location.reload());
  }, 60000);
}
// A new message scrolls into view if it's off screen (it sits at the top of the page), with a quick pulse to catch the eye
const fail = (what) => (err) => notice(`${what}: ${esc(err.code || err.message)}`, 'err');
// Only touch the DOM when the markup actually changed, so buttons aren't swapped out under someone's finger.
function setHtml(el, html) {
  if (el._html === html) return;
  el._html = html;
  // If you're typing in a box that gets redrawn, keep the cursor in it
  const a = document.activeElement, keep = a && a.id && el.contains(a) ? a.id : null;
  el.innerHTML = html;
  if (keep) document.getElementById(keep)?.focus();
}
// Smooth changes between phases. When the scene key changes (a new singer, voting opening, the score going up,
// the intermission...), the browser fades from the old view to the new one. If the same singer stays on stage
// their photo and name glide into place. Small updates (vote counts, timers) never animate.
// Browsers without view transitions just swap, and so does anyone who asked their device for reduced motion.
const COARSE = matchMedia('(pointer: coarse)').matches;
const canAnimate = typeof document.startViewTransition === 'function' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
let sceneTurn = 0;
let npHold = false; // a finale slide change is animating (the card has no live layer then): it keeps its size until the new slide is in, then reshapes (npSize)
function setScene(el, html, scene, after) {
  const prev = el._scene;
  el._scene = scene;
  const run = () => { setHtml(el, html); after?.(); if (SCREEN) { npSize(); requestAnimationFrame(() => npFit()); setTimeout(() => npFit(), 1300); } };
  // While the old screen is tumbling out, later redraws of the same scene just wait their turn
  if (el._exitTimer) {
    if (prev === scene) { el._pending = run; return; }
    clearTimeout(el._exitTimer); el._exitTimer = null;
  }
  // Going to the singers slide: what's on screen tumbles away piece by piece (like the Canva deck), then the photos come in
  if (canAnimate && el.id === 'screen' && /^singers\|/.test(scene) && prev !== undefined && prev !== scene && !document.hidden) {
    const items = [...el.querySelectorAll('main > * > *, .join-box, .screen-top')].filter((x) => x.offsetWidth);
    items.forEach((x, i) => { x.style.setProperty('--k', i); x.classList.add('tumble-out', i % 2 ? 'tl' : 'tr'); });
    el._pending = run;
    el._exitTimer = setTimeout(() => { el._exitTimer = null; const go = el._pending; el._pending = null; go(); }, 450 + items.length * 110 + 300);
    return;
  }
  if (!canAnimate || prev === undefined || prev === scene || document.hidden) return run();
  // Phones: the audience/singer card just changes, no animation. (iPhone browsers draw a view transition's snapshot in
  // the wrong place on a scrolled page, so the card jumped down and right for a moment, then snapped back.)
  if (el.id === 'stage' && COARSE) return run();
  // Judge to judge: "Introducing your judges:" and the footer stay put; only the judge changes
  const kind = /^pre-/.test(prev) && /^pre-/.test(scene) ? 'vt-cycle' : /^finale-/.test(prev) || /^finale-/.test(scene) ? 'vt-snap' : /^judges-[1-9]/.test(prev) && /^judges-[1-9]/.test(scene) ? 'vt-judges'
    : prev.split('|')[0] === scene.split('|')[0] ? 'vt-phase' : 'vt-swap';
  const root = document.documentElement, turn = ++sceneTurn;
  root.classList.remove('vt-phase', 'vt-swap', 'vt-snap', 'vt-judges', 'vt-cycle');
  root.classList.add(kind);
  if (el.id === 'screen' && kind === 'vt-snap') npHold = true;
  const vt = document.startViewTransition(run);
  vt.ready.catch(() => {}); // a newer scene cut this one short: not an error
  vt.finished.finally(() => {
    if (turn !== sceneTurn) return;
    root.classList.remove(kind);
    if (npHold) { npHold = false; npSize(); }
  });
}
const performers = () => config.performers || [];
const judgeId = L.judgeId;
// Judges' emails aren't in the public voice/config: each one has a private voiceJudgeAccess/{email} { id }.
// Hosts read them all; a judge reads only their own. (Setups saved before that still have email on the judge.)
let judgeDoc = undefined, judgeStop = null; // my own voiceJudgeAccess doc: undefined = loading, null = not a judge
let judgeAccess = [], judgeAccessLoaded = false; // host: [{ email, id }]
const judgeEmailOf = (j) => j.email || judgeAccess.find((a) => a.id === judgeId(j))?.email
  || (judgeDoc && judgeDoc.id === judgeId(j) ? (user?.email || '').toLowerCase() : '');
const judges = () => (config.judges || []).map((j) => ({ ...j, email: judgeEmailOf(j) }));
const perfById = (id) => performers().find((p) => p.id === id);
// The acts that go on stage and get scored: every singer but the teammates (their captain's act is the one scored)
const acts = () => L.acts(performers());
const actName = (p) => L.actName(performers(), p);
// A round picture for an act: a duo shows the captain's with their teammate's smaller, down and to the right
function actAvatar(p, cls = '') {
  const mate = L.teammatesOf(performers(), p.id)[0];
  return mate ? `<span class="duo-av ${cls}">${avatar(p.id, p.name, cls)}${avatar(mate.id, mate.name, `${cls} duo-av-mate`)}</span>` : avatar(p.id, p.name, cls);
}
// The main hosts (the club site's owner and admins: site/admins, assets/roles-logic.js) plus anyone they add in
// Setup → Hosts. Everything host-only checks isOwner(); only the main hosts can change who the hosts are.
let clubAdmins = null, clubRole = { owner: false, admin: false }, clubStop = null; // site/admins: only the owner and the admins can read it
const isMainHost = () => !!user && (clubRole.owner || clubRole.admin);
let hostEmails = null, hostOk = false, hostStop = null; // voice/hosts { emails, club, owner }, readable by hosts only
const isOwner = () => isMainHost() || (!!user && hostOk);
const myEmail = () => (user?.email || '').toLowerCase();
const isJudge = () => !!user && !isOwner() && (!!judgeDoc || (config.judgeEmails || []).includes(myEmail()));
// Singers: the host adds a singer's Google email in Performers. That saves voiceSingerAccess/{email} { pid, first, last },
// which only hosts and that singer can read (emails stay out of the public voice/config).
let singerDoc = undefined, singerStop = null; // my access doc: undefined = loading, null = not a singer
const isSinger = () => !!user && !isOwner() && !isJudge() && !!singerDoc?.pid && (!!perfById(singerDoc.pid) || !!(singerDoc.captain && perfById(singerDoc.captain)));
// Host: "View as" another role. Scores and notes made as a judge save as that judge; audience votes stay on this screen.
let viewAs = ''; // '' = host, 'judge:<email>', 'singer:<pid>', 'audience'
let previewVotes = {}; // audience votes the host tried in a preview, never saved
let winnerUp = ''; // host: upload progress of the winner's song
let liveDoorsAt = null; // the same for "Doors open"
let liveShowAt = null; // host: the Live tab's "Show starts" while it's being changed (null = what's saved)
const viewRole = () => (isOwner() && !SCREEN && viewAs ? viewAs.split(':')[0] : '');
// Viewing as the audience or a singer: the host's votes and comments save as their own (they're checked in on their first vote)
const viewUid = () => (viewRole() === 'audience' || viewRole() === 'singer' ? user?.uid || '' : '');
const viewId = () => viewAs.slice(viewAs.indexOf(':') + 1);
const myPid = () => (viewRole() === 'singer' ? viewId() : viewRole() ? null : isSinger() ? singerDoc.pid : null);
// Duos: a teammate's team captain (their act is the captain's), '' for everyone else
const myCaptain = () => { const pid = myPid(); if (!pid) return ''; const c = viewRole() === 'singer' ? perfById(pid)?.captain : singerDoc?.captain; return c && perfById(c) ? c : ''; };
const myActId = () => myCaptain() || myPid();
const judgeEmail = () => (viewRole() === 'judge' ? viewId() : myEmail());
const judgeScores = () => (viewRole() !== 'judge' ? myScores
  : newestByPid(jscores.filter((j) => j.email === viewId())));
const newestByPid = (list) => Object.fromEntries([...new Set(list.map((j) => j.pid))].map((pid) => [pid, L.newest(list.filter((j) => j.pid === pid))]));
const votesMine = () => (viewUid() ? Object.fromEntries(votes.filter((v) => v.uid === viewUid()).map((v) => [v.pid, v.score])) : viewRole() ? previewVotes : myVotes);
const commentsMine = () => (viewUid() ? Object.fromEntries(votes.filter((v) => v.uid === viewUid()).map((v) => [v.pid, v.comment || ''])) : viewRole() ? {} : myComments);
let myDetails = undefined; // singer: voiceSingers/{pid}, their sign-up answers (undefined = loading, null = not filled in yet)
let editingDetails = false;
let orderTab = false; // singer: the Show Order tab is open (before the show)
let formPreview = false; // host: Setup > Preview the sign-up form (nothing is saved)
const myPhotos = {}; // singer: n -> data URL
let singerAccess = [], singerAccessLoaded = false, singerAccessErr = ''; // host: [{ email, pid, first, last }]
let singerDetails = {}; // host: pid -> sign-up answers
let notes = []; // voiceNotes: host sees every change notice; a singer sees the ones about them
let feedback = []; // host: the feedback form's answer sheets [{ role, answers, at }]
let fbDone = undefined; // audience, singer or judge: undefined = loading, true = they've answered, null = not yet
let fbExpanded = false; // the feedback form is open (not just its "Tell us what you thought" card)
let fbRole = ''; // host's Feedback tab: '' (everyone), audience, singer or judge
let formHighlight = new Set(); // singer: answers to highlight on their form (from "View details" on a change notice)
const singerEmailFor = (pid) => singerAccess.find((a) => a.pid === pid)?.email || '';
// The sign-up form's singer email: the host's "View as" singer, else whoever's signed in
const formEmail = () => (viewRole() === 'singer' ? singerEmailFor(viewId()) : myEmail());
// Everyone whose audience votes count: checked-in audience, plus singers (they vote on everyone else)
const voterIds = () => new Set([...audience.map((a) => a.id), ...Object.values(singerDetails).map((d) => d.uid).filter(Boolean)]);
const fmt = L.fmt;
const r2 = L.r2;
const fmtScore = (n) => (n == null ? '–' : Number.isInteger(n) ? String(n) : n.toFixed(1));
const newId = () => Math.random().toString(36).slice(2, 10).replace(/[^a-z0-9]/g, 'x');
// ?emulator&fast (tests only): the timers run 5 times quicker, so tests don't sit waiting on the real clock
const FAST = params.has('emulator') && params.has('fast');
// How long each venue code lasts: Audience tab → "Change it every … seconds" (config.codeSecs, 60 by default)
const codeSecs = () => Math.min(600, Math.max(10, Math.round(Number(config.codeSecs) || 60)));
const ROTATE_MS_FN = () => (FAST ? 12 : codeSecs()) * 1000;
const GRACE_MS_FN = () => Math.min((FAST ? 6 : 30) * 1000, ROTATE_MS_FN()); // the old code still works this long after it changes
const everyText = () => (codeSecs() === 60 ? 'every minute' : codeSecs() % 60 === 0 ? `every ${codeSecs() / 60} minutes` : `every ${codeSecs()} seconds`);
const newCode = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => CODE_CHARS[n % CODE_CHARS.length]).join('');
// ---- photos: loaded on demand and kept live; renders pick them up when they arrive
const photos = {}; // id -> data URL ('' = none)
let photosVersion = 0;
function photo(id) {
  if (!id || !fs) return '';
  if (!(id in photos)) {
    photos[id] = '';
    fs.onSnapshot(fs.doc(db, 'voicePhotos', id), (snap) => {
      const data = snap.data()?.data || '';
      if (data === photos[id]) return;
      photos[id] = data;
      photosVersion++;
      scheduleRender();
    }, () => {});
  }
  return photos[id];
}
// A round picture, or initials when there's no photo yet
function avatar(id, name, cls = '') {
  const src = photo(id);
  const initials = String(name || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  return src ? `<img class="avatar ${cls}" src="${src}" alt="">` : `<span class="avatar initials ${cls}" aria-hidden="true">${esc(initials)}</span>`;
}
// ---- flags: "Penticton, BC" -> 🇨🇦, "Punjab, India" -> 🇮🇳 (from the last part of the hometown)
const PROVINCES = ['bc', 'ab', 'sk', 'mb', 'on', 'qc', 'nb', 'ns', 'pe', 'pei', 'nl', 'yt', 'nt', 'nu', 'british columbia', 'alberta',
  'saskatchewan', 'manitoba', 'ontario', 'quebec', 'québec', 'new brunswick', 'nova scotia', 'prince edward island',
  'newfoundland', 'newfoundland and labrador', 'yukon', 'northwest territories', 'nunavut'];
let regionCodes = null;
function regionCode(place) {
  if (!regionCodes) {
    regionCodes = { usa: 'US', us: 'US', america: 'US', uk: 'GB', england: 'GB', scotland: 'GB', wales: 'GB', korea: 'KR', 'south korea': 'KR' };
    try {
      const dn = new Intl.DisplayNames(['en'], { type: 'region' });
      for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        try { const n = dn.of(code); if (n && n !== code) regionCodes[n.toLowerCase()] ??= code; } catch { /* not a region */ }
      }
    } catch { /* old browser: no auto flags */ }
    for (const p of PROVINCES) regionCodes[p] = 'CA';
  }
  const last = String(place || '').split(',').pop().trim().toLowerCase().replace(/\.$/, '');
  return regionCodes[last] || '';
}
const hasFlag = L.hasFlag;
// A flag at the end never wraps onto a line of its own: it stays with the word before it ("AB 🇨🇦")
const FLAG_END = /(\S+)\s+((?:[\u{1F1E6}-\u{1F1FF}]{2}|\u{1F3F4}[\u{E0060}-\u{E007F}]+))$/u;
const keepFlag = (text) => { const m = String(text).match(FLAG_END); return m ? `${esc(text.slice(0, m.index))}<span class="nowrap">${esc(m[1])} ${m[2]}</span>` : esc(text); };
function flagFor(place) {
  if (!place || hasFlag(place)) return '';
  const code = regionCode(place);
  return code ? codeToFlag(code) : '';
}
const codeToFlag = L.codeToFlag;
// A performer's flag: the country picked in the Singers tab ('none' hides it), else guessed from the hometown
const performerFlag = (p) => (p?.flag === 'none' ? '' : p?.flag ? codeToFlag(p.flag) : flagFor(p?.hometown));
const placeWithFlag = (p) => { const f = performerFlag(p); return p?.hometown ? `${p.hometown}${f ? ` ${f}` : ''}` : ''; };
// Every country for the Setup flag picker: [{ code, name, flag, terms }]
let countryList = null;
function countries() {
  if (countryList) return countryList;
  const skip = new Set(['EU', 'EZ', 'UN', 'XA', 'XB', 'QO', 'ZZ', 'AC', 'CP', 'CQ', 'DG', 'EA', 'IC', 'TA']);
  const extra = { US: 'usa america', GB: 'uk england scotland wales britain', KR: 'korea', AE: 'uae emirates', CZ: 'czech republic' };
  countryList = [];
  try {
    const dn = new Intl.DisplayNames(['en'], { type: 'region' });
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (skip.has(code)) continue;
      let name; try { name = dn.of(code); } catch { continue; }
      if (!name || name === code) continue;
      countryList.push({ code, name, flag: codeToFlag(code), terms: `${name} ${extra[code] || ''} ${code}`.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '') });
    }
  } catch { /* old browser */ }
  countryList.sort((x, y) => x.name.localeCompare(y.name));
  return countryList;
}
function searchCountries(q) {
  q = q.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (!q) return countries();
  const rank = (c) => {
    const words = c.terms.split(/[\s(),.-]+/);
    return words.includes(q) ? 0 : c.name.toLowerCase().startsWith(q) ? 1 : words.some((w) => w.startsWith(q)) ? 2 : c.terms.includes(q) ? 3 : 9;
  };
  return countries().map((c) => [rank(c), c]).filter(([r]) => r < 9).sort((x, y) => x[0] - y[0]).map(([, c]) => c);
}
const perfNumber = (id) => acts().findIndex((p) => p.id === id) + 1; // place in the running order (teammates share their captain's)
// "“Song” · Artist" for small spots (phones, judge cards)
const songLine = (p) => [p.song ? `“${esc(p.song)}”` : '', p.artist ? esc(p.artist) : ''].filter(Boolean).join(' · ');

const joinUrl = (code) => `${location.origin}${location.pathname}?code=${encodeURIComponent(code || '')}`;
const secondsLeft = () => L.secondsLeft(live.phase, live.endsAt?.toMillis?.(), Date.now());
const countdownText = () => { const s = secondsLeft(); return s == null ? '' : L.mmss(s); };

const PHASE_LABEL = { preshow: 'Before the show', performing: 'Performing', voting: 'Audience voting open', closed: 'Voting closed', intermission: 'Intermission', between: 'Between singers', finale: 'Results finale', tiebreak: 'Tiebreaker vote', singers: 'Singers slide', prizes: 'Prize pool slide', judges: 'Introducing the judges', intro: 'Show intro', scan: 'Voting instructions slide' };
const cleanBreakMins = L.cleanBreakMins;
let breakMins = cleanBreakMins(localStorage.getItem('voice-break-mins')) || 5;
const clockAt = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const breakEndsText = () => { const n = cleanBreakMins($('breakMins')?.value ?? breakMins); return n ? `ends at ${clockAt(Date.now() + n * 60000)}` : 'enter 1–90 minutes'; };
// Intermission: "We'll resume the show in about 5 minutes!", counting down by itself
const resumeLeftMs = () => (live.phase === 'intermission' && live.resumeAt ? Math.max(0, live.resumeAt.toMillis() - Date.now()) : null);
const resumeText = () => L.resumeText(resumeLeftMs());
const resumeClock = () => L.mmss(Math.ceil((resumeLeftMs() ?? 0) / 1000));
const onBreak = () => !live.current && live.phase === 'intermission';
const onSingers = () => !live.current && live.phase === 'singers'; // the "31 amazing singers" slide
const onTiebreak = () => !live.current && live.phase === 'tiebreak' && !!live.tiebreak?.pids?.length; // "who was better?" 
const onPrizes = () => !live.current && live.phase === 'prizes'; // the "Prize pool:" slide
// "Introducing your judges": step 0 is the heading on its own, then one click per judge (in the Judges tab's order)
const onJudges = () => !live.current && live.phase === 'judges';
// Stage cleared once the show is going: the big screen shows the logo and who's next (not the pre-show slides)
const onBetween = () => !live.current && live.phase === 'between';
const onIntroWelcome = () => !live.current && live.phase === 'intro'; // the show intro's first slide: the pre-show welcome slide
// The show intro's slides, in order (a judge slide steps through the judges one click at a time)
const INTRO_STEPS = [['intro', 'Welcome'], ['singers', 'Singers'], ['prizes', 'Prize pool'], ['judges', 'Judges'], ['scan', 'Voting instructions']];
const introHas = (id) => (id === 'singers' ? performers().length > 0 : id === 'prizes' ? prizeList().length > 0 : id === 'judges' ? judgeList().length > 0 : true);
// Where Next / Back go from here: another judge, or the next (previous) slide that has something on it
function introMove(dir) {
  const i = INTRO_STEPS.findIndex(([id]) => id === live.phase), js = judgeList().length, step = live.step || 0;
  if (live.phase === 'judges' && (dir > 0 ? step < js : step > 0)) return { judge: true };
  for (let j = i + dir; j >= 0 && j < INTRO_STEPS.length; j += dir) if (introHas(INTRO_STEPS[j][0])) return { id: INTRO_STEPS[j][0], label: INTRO_STEPS[j][1] };
  return null;
}
const introGo = (id, back = false) => setLive({ current: null, phase: id, step: id === 'judges' ? (back ? judgeList().length : 0) : null, endsAt: null, resumeAt: null, shown: null });
// The Live tab's "Show intro" section: the welcome slide (phase intro), then the judges, singers, prize pool and voting
// instructions slides, before anyone sings
const onScan = () => !live.current && live.phase === 'scan';
const liveSection = () => (preshowMode() ? 'preshow' : inFinale() ? 'finale'
  : !live.current && ['intro', 'judges', 'singers', 'prizes', 'scan'].includes(live.phase) ? 'intro' : 'show');
// Pre-show mode: nobody on stage and the slides looping (the Live tab's Pre-show / Show switch)
const preshowMode = () => !live.current && (live.phase || 'preshow') === 'preshow';
const judgeList = () => judges().filter((j) => (j.name || '').trim()).map((j) => ({ ...j, id: judgeId(j) }));
function judgesMove(dir) {
  const i = L.judgesStep(judgeList().length, live.step, dir);
  if (i != null) setLive({ step: i });
}
// The prizes set in Setup → Prize pool: one per place that has a name or a picture
const prizeTitle = () => (config.prizeTitle ?? '').trim() || 'Prize pool:';
const prizeList = () => [1, 2, 3].map((n) => ({ n, name: (config.prizes?.[n - 1]?.name || '').trim(), pic: photo(`prize${n}`) })).filter((p) => p.name || p.pic);

// ---------------------------------------------------------------- scoring (host)
// The host can leave out one vote, or all of one person's votes (voice/secret ignoredVotes / ignoredVoters, Audience tab).
// They stay in the database, so the voter still sees what they voted; they just don't count here.
const ignoredVotes = () => secret?.ignoredVotes || [], ignoredVoters = () => secret?.ignoredVoters || [];
const counted = () => L.countedVotes(votes, { ignoredVotes: ignoredVotes(), ignoredVoters: ignoredVoters() });
const voteIgnored = (v) => ignoredVoters().includes(v.uid) || ignoredVotes().includes(`${v.pid}_${v.uid}`);
// Everyone whose votes count (tiebreaker picks too)
const countingVoters = () => { const s = voterIds(); for (const u of ignoredVoters()) s.delete(u); return s; };
function scoreFor(pid) {
  return L.scoreFor(pid, { votes: counted(), jscores, judges: judges(), audienceWeight: config.audienceWeight, voters: voterIds() });
}

// ---------------------------------------------------------------- host actions
const setLive = (data) => fs.setDoc(fs.doc(db, 'voice', 'live'), data, { merge: true }).catch(fail("Couldn't update the stage"));
const setConfig = (data) => fs.setDoc(fs.doc(db, 'voice', 'config'), data, { merge: true }).catch(fail("Couldn't save"));

function startPerformer(pid) {
  if (!(live.opened || []).includes(pid)) noteSchedule(pid); // the first time they go on, not when brought back
  const opened = [...new Set([...(live.opened || []), pid])];
  return setLive({ current: pid, phase: 'performing', opened, endsAt: null, resumeAt: null, performAt: fs.Timestamp.now(), votingAt: null });
}
function openVoting() {
  // KaraFun on the big screen: back to the show so everyone sees the voting slide
  const kfBack = musicStatus()?.kf?.front ? { karafunCmd: { cmd: 'back', at: fs.Timestamp.now() } } : {};
  return setLive({ ...kfBack, phase: 'voting', endsAt: timerOn && voteSeconds ? fs.Timestamp.fromMillis(Date.now() + voteSeconds * 1000) : null, ...(live.votingAt ? {} : { votingAt: fs.Timestamp.now() }) });
}
const closeVoting = () => setLive({ phase: 'closed', endsAt: null });
// Host, while voting is open: the countdown restarts from any number of seconds (0 takes the timer away)
function setTimeLeft() {
  const input = $('setLeft'), n = cleanVoteSecs(input?.value);
  if (n == null || !(live.phase === 'voting' || (onTiebreak() && live.tiebreak.open))) { input?.focus(); return; }
  fs.setDoc(fs.doc(db, 'voice', 'live'), { endsAt: n ? fs.Timestamp.fromMillis(Date.now() + n * 1000) : null }, { merge: true })
    .then(() => { input.value = ''; notice(n ? `Voting now closes in ${n} seconds.` : 'Timer removed: close voting when you are ready.', '', 3000); })
    .catch(fail("Couldn't change the timer"));
}
// The welcome screen's line when check-in is closed: before anyone has sung it's the start of the show;
// once the show is under way (the stage was just cleared), it names who's singing next, and says nothing once everyone has sung
function upNextText() {
  if (!(live.opened || []).length) return 'The show is about to begin.';
  const nxt = nextPerformer();
  return nxt ? `Up next: ${esc(actName(nxt))}` : '';
}
const nextPerformer = () => L.nextPerformer(acts(), live.current, live.opened || []);

// ---------------------------------------------------------------- results finale
// The host locks in the ranking when the finale starts (kept in voice/secret, which only the host can read), so a late
// score change can't reshuffle it mid-reveal. The top 10 and top 5 are shown in running order, so they give nothing away.
const inFinale = () => !live.current && live.phase === 'finale';
const PLACE = L.PLACE;
const rawRanking = () => L.ranking(acts(), live.opened || [], scoreFor);
// ---- tiebreaker: an exact tie between any singers, at any place, is flagged once each of them is finished (their
// audience voting is closed and every judge has scored them); the host can open a "who was better?" audience vote
// between the tied singers. Its votes reorder just that group (when the scores still tie exactly the same singers).
const tbCounts = (tb) => L.tiebreakCounts(tvotes, tb, countingVoters());
const ranking = () => L.applyTiebreaks(rawRanking(), secret?.tiebreaks || [], tbCounts);
const tieReady = (r) => r.s.complete && !(live.phase === 'voting' && live.current === r.p.id);
const tiesNow = () => L.topTies(rawRanking(), Infinity, tieReady);
const tiesToSettle = () => L.unsettledTies(rawRanking(), secret?.tiebreaks || [], tbCounts, Infinity, tieReady);
async function startTiebreak(pids) {
  const secs = tbTimerOn ? tbSecs : 0;
  if (!confirm(`Open a tiebreaker vote between ${pids.map(finaleName).join(' and ')}?\n\nThe big screen and everyone's phones ask "Who was better?" ${secs ? `for ${secs} seconds.` : 'until you close it.'}`)) return;
  const id = `tb${Date.now().toString(36)}`;
  try {
    await fs.setDoc(fs.doc(db, 'voice', 'secret'), { tiebreaks: fs.arrayUnion({ id, pids }) }, { merge: true });
    await setLive({ current: null, phase: 'tiebreak', tiebreak: { id, pids, open: true }, endsAt: secs ? fs.Timestamp.fromMillis(Date.now() + secs * 1000) : null, resumeAt: null, step: null, shown: null });
  } catch (err) { fail("Couldn't start the tiebreaker")(err); }
}
// Test data: every test fan picks one of the tied singers at random (sometimes that ties too: then run another)
async function addTestTiebreakPicks() {
  const tb = live.tiebreak, b = fs.writeBatch(db);
  audience.filter((a) => a.id.startsWith('test-')).forEach((a) => b.set(fs.doc(db, 'voiceTiebreakVotes', `${tb.id}_${a.id}`),
    { tb: tb.id, uid: a.id, pid: tb.pids[Math.floor(Math.random() * tb.pids.length)], at: fs.serverTimestamp() }));
  await b.commit().catch(fail("Couldn't add the test picks"));
}
// The host's flag for ties (Results tab, and the Live tab between singers). "Tiebreaker decided" shows only on the Results tab.
function tieCard(onLive = false) {
  const ties = tiesNow();
  if (!ties.length) return '';
  const tbs = secret?.tiebreaks || [], busy = live.phase === 'voting' || onTiebreak();
  const open = new Set(tiesToSettle().map((g) => g.join('|')));
  const items = ties.map((g) => {
    const names = g.map((pid) => `<b>${esc(finaleName(pid))}</b>`).join(' and '), final = fmt(scoreFor(g[0]).final);
    if (!open.has(g.join('|'))) {
      if (onLive) return '';
      const { c, order } = tbResult(g), nm = (pid) => `<b>${esc(finaleName(pid))}</b>`;
      return `<div class="tb-done"><span class="tb-done-k">⚖️ Tiebreaker decided</span>
        <p class="tb-done-main">${order.length === 2 ? `${nm(order[0])} goes ahead of ${nm(order[1])}` : `${order.map(nm).join(', then ')}`}</p>
        <p class="tb-done-sub">They tied on ${final}. Tiebreaker votes: ${order.map((pid) => `${esc(finaleName(pid))} <b>${c[pid] || 0}</b>`).join(' · ')}</p></div>`;
    }
    const ran = tbs.some((t) => L.sameSet(t.pids, g));
    return `<p>⚠️ Exact tie (${final}): ${names}.${ran ? ' The tiebreaker vote was tied too.' : ''}
      <button class="btn sm" data-tb-start="${esc(g.join(','))}"${busy ? ` disabled title="${onTiebreak() ? 'A tiebreaker is on now' : 'Close voting first'}"` : ''}>⚖️ ${ran ? 'Run another' : 'Open a'} tiebreaker vote</button>${busy ? '' : tbTimerPick()}</p>`;
  }).join('');
  return items ? `<div class="tie-card">${items}</div>` : '';
}
// A settled tie: its newest tiebreaker's counts and the order it decided (most votes first)
function tbResult(g) {
  const c = tbCounts([...(secret?.tiebreaks || [])].reverse().find((t) => L.sameSet(t.pids, g)));
  return { c, order: [...g].sort((a, b) => (c[b] || 0) - (c[a] || 0)) };
}
// pid -> its settled tiebreaker (for the Results table's marker)
function tbByPid() {
  const open = new Set(tiesToSettle().map((g) => g.join('|'))), out = {};
  for (const g of tiesNow()) if (!open.has(g.join('|'))) { const r = tbResult(g); for (const pid of g) out[pid] = r; }
  return out;
}
// "Won tiebreaker 13–11" / "Lost tiebreaker 11–13" (three or more: "Tiebreaker: 2nd of 3 (11 votes)"); with vs, the others' names too
function tbLabel(pid, r, vs = false) {
  const i = r.order.indexOf(pid), n = r.c[pid] || 0, rest = r.order.filter((x) => x !== pid);
  const against = vs ? ` vs ${rest.map(finaleName).join(', ')}` : '';
  return r.order.length === 2 ? `${i === 0 ? 'Won' : 'Lost'} tiebreaker ${n}–${r.c[rest[0]] || 0}${against}`
    : `Tiebreaker: ${PLACE[i + 1] || i + 1} of ${r.order.length} (${n} vote${n === 1 ? '' : 's'})${against}`;
}
const tbTimerPick = () => `<span class="break-group tb-timer"><span class="break-len">${timerLabel(tbTimerOn, 'tb-timer-toggle')} <input class="tb-secs" type="number" inputmode="numeric" min="0" max="600" step="5" value="${tbSecs}" aria-label="Tiebreaker timer in seconds"${tbTimerOn ? '' : ' disabled'}> sec</span></span>`;
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-tb-start]');
  if (b && isOwner()) startTiebreak(b.dataset.tbStart.split(','));
  if (e.target.closest('[data-act="tb-timer-toggle"]') && isOwner()) { tbTimerOn = !tbTimerOn; render(); }
});
document.addEventListener('input', (e) => {
  if (!e.target.classList?.contains('tb-secs')) return;
  const n = cleanVoteSecs(e.target.value);
  if (n != null) tbSecs = n;
});
// After the show: each singer's own place and total score (voiceSingerResults/{act id}; only that singer, their
// teammate and the hosts can read it). Saved when the host opens the feedback form.
async function publishResults(list = ranking().map((r) => ({ pid: r.p.id, score: r.s.final }))) {
  const old = await fs.getDocs(fs.collection(db, 'voiceSingerResults')).catch(() => null);
  const b = fs.writeBatch(db);
  old?.docs.forEach((d) => { if (!list.some((x) => x.pid === d.id)) b.delete(d.ref); });
  list.forEach((x, i) => b.set(fs.doc(db, 'voiceSingerResults', x.pid), { place: i + 1, of: list.length, score: x.score ?? null, at: fs.serverTimestamp() }));
  await b.commit();
}
const openFeedback = (on) => setConfig({ feedbackOpen: on }).then(() => on && publishResults()).catch(fail("Couldn't save the singers' results"));
const buildFinale = () => L.buildFinale(acts().map((p) => p.id), ranking().map((r) => r.p.id));
// Slides: results coming shortly, top 10, top 5, 3rd, 2nd, 1st, thank you (the top lists only when there are more singers than that)
const finaleSteps = () => L.finaleSteps(secret?.finale);
// The finale's first slide, "Results coming shortly"
const finaleSoon = () => inFinale() && finaleSteps()[live.step || 0] === 'soon';
// Special thanks for the finale (Setup → Results finale), kept with the ranking when the finale starts
const finThanks = () => (config.finThanks || []).filter((x) => String(x.title || '').trim()).map((x) => ({ id: x.id, title: x.title.trim(), sub: String(x.sub || '').trim() }));
const finaleItems = (step) => L.finaleItems(secret?.finale, step);
const finalePid = (step, k) => L.finalePid(secret?.finale, step, k);
const finaleName = (pid) => { const p = perfById(pid); return p ? actName(p) : '?'; };
const finaleStepLabel = (step, shown) => L.finaleStepLabel(secret?.finale, step, shown, finaleName);
const finaleNextLabel = () => L.finaleNextLabel(secret?.finale, live.step, live.shown, finaleName);
async function startFinale() {
  const ranked = ranking();
  const raw = rawRanking(), open = L.unsettledTies(raw, secret?.tiebreaks || [], tbCounts, raw.length);
  const warn = L.finaleWarnings(ranked, live.phase === 'voting', (x, y) => !open.some((g) => g.includes(x) && g.includes(y)));
  for (const g of tiesToSettle()) warn.unshift(`Exact tie not settled yet: ${g.map(finaleName).join(' and ')}. You can open a tiebreaker vote from the Results tab first.`);
  if (!confirm(`Start the results finale? This locks in the ranking as it is now.${warn.length ? `\n\n${warn.join('\n')}` : ''}`)) return;
  try {
    await fs.updateDoc(fs.doc(db, 'voice', 'secret'), { finale: { ...buildFinale(), thanks: finThanks() } });
    await setLive({ current: null, phase: 'finale', step: 0, shown: 0, endsAt: null, resumeAt: null, winnerMusic: null });
  } catch (err) { fail("Couldn't start the finale")(err); }
}
// One click = one reveal (a name on the top lists, the winner on a place slide), then on to the next slide
function finaleMove(dir) {
  const r = L.finaleMove(secret?.finale, live.step, live.shown, dir);
  if (r) setLive({ ...r, winnerMusic: null }); // the celebration music plays again if 1st place is revealed again
}

// The big screen's finale slides
const TROPHY = { 1: ['#fff7cf', '#f7c948', '#b07a12', '#5e3d05'], 2: ['#ffffff', '#d9dde2', '#8f969e', '#4a4f56'], 3: ['#ffe1c7', '#d98d55', '#8a4b22', '#4a2410'] };
function trophySvg(n) {
  const [hi, mid, lo, dk] = TROPHY[n];
  return `<svg class="fin-trophy" viewBox="0 0 200 250" aria-hidden="true"><defs>
    <linearGradient id="tg${n}" x1="0" x2="1"><stop offset="0" stop-color="${lo}"/><stop offset=".28" stop-color="${hi}"/><stop offset=".5" stop-color="${mid}"/><stop offset=".72" stop-color="${hi}"/><stop offset="1" stop-color="${dk}"/></linearGradient>
    <linearGradient id="tb${n}" x1="0" x2="1"><stop offset="0" stop-color="#1c1312"/><stop offset=".5" stop-color="#4a3530"/><stop offset="1" stop-color="#140d0c"/></linearGradient></defs>
    <path d="M50 40 C8 38 10 112 64 120" fill="none" stroke="url(#tg${n})" stroke-width="11" stroke-linecap="round"/>
    <path d="M150 40 C192 38 190 112 136 120" fill="none" stroke="url(#tg${n})" stroke-width="11" stroke-linecap="round"/>
    <path d="M42 22 H158 V58 C158 112 128 140 100 142 C72 140 42 112 42 58 Z" fill="url(#tg${n})"/>
    <ellipse cx="100" cy="23" rx="58" ry="6" fill="${dk}" opacity=".55"/>
    <path d="M91 140 H109 L113 176 H87 Z" fill="url(#tg${n})"/>
    <rect x="64" y="174" width="72" height="12" rx="3" fill="url(#tg${n})"/>
    <rect x="52" y="186" width="96" height="52" rx="4" fill="url(#tb${n})"/>
    <rect x="76" y="200" width="48" height="22" rx="2" fill="url(#tg${n})"/></svg>`;
}
let lastShown = null; // [slide, shown] last drawn
function finaleSlide() {
  if (!secret?.finale) return '<div class="slide fin"></div>';
  const steps = finaleSteps(), i = Math.min(live.step || 0, steps.length - 1), k = live.shown || 0, step = steps[i];
  // Only what was just revealed animates in; redraws for other reasons (a photo loading) don't replay it
  const entering = !lastShown || lastShown[0] !== i;
  const fresh = !entering && k > lastShown[1] ? k - 1 : -1;
  if (!lastShown || lastShown[0] !== i || lastShown[1] !== k) lastShown = [i, k];
  // From the top 10 to 1st place there's no footer: the reveal gets the room
  const foot = `<div class="slide-foot">${followFoot()}</div>`;
  if (step === 'st') {
    const list = secret.finale.thanks || [];
    // Picture on the left, name (a word per line) and the line under it on the right, the pair centred
    const card = (x, cls) => (x ? `<div class="st-card ${cls}${photo(`ft-${x.id}`) ? ' has-pic' : ''}">${photo(`ft-${x.id}`) ? `<img class="st-pic" src="${photo(`ft-${x.id}`)}" alt="">` : ''}
      <div class="st-text"><h1 class="st-title">${esc(x.title)}</h1>${x.sub ? `<p class="st-sub">${esc(x.sub)}</p>` : ''}</div></div>` : '');
    // The heading stays put; the last person fades away as the next one stomps in
    return `<div class="slide fin fin-st${entering ? ' enter' : ''}">
      <h2 class="fin-head st-head">But first,<br>some special thanks:</h2>
      <div class="st-stage${fresh >= 0 ? ' stomped' : ''}">${fresh >= 1 ? card(list[fresh - 1], 'out') : ''}${k ? card(list[k - 1], fresh === k - 1 ? 'stomp' : '') : ''}</div></div>`;
  }
  if (step === 'soon' || step === 'thanks') {
    return `<div class="slide fin fin-${step}${entering ? ' enter' : ''}"><div class="fin-center">
      <img class="fin-logo" src="img/voice-ubco-2027-logo.png" alt="The Voice UBCO 2027">
      <h1 class="fin-big">${step === 'soon' ? 'Results coming shortly' : 'Thank you for attending'}</h1></div>${foot}</div>`;
  }
  if (step === 'top10' || step === 'top5') {
    const list = secret.finale[step];
    return `<div class="slide fin fin-top n${list.length}${entering ? ' enter' : ''}">
      <h2 class="fin-head">The top ${list.length} <span>(unordered)</span></h2>
      <div class="fin-grid">${list.map((pid, j) => {
        const p = perfById(pid);
        if (j >= k || !p) return '<div class="fin-cell hidden"><span class="fin-pic q">?</span><span class="fin-name">&nbsp;</span></div>';
        return `<div class="fin-cell${j === fresh ? ' pop' : ''}">${avatar(p.id, p.name, 'fin-pic')}<span class="fin-name">${esc(actName(p))}</span></div>`;
      }).join('')}</div></div>`;
  }
  const n = Number(step[1]), p = perfById(finalePid(step, 0));
  const trophy = photo(`trophy${n}`) ? `<img class="fin-trophy" src="${photo(`trophy${n}`)}" alt="">` : trophySvg(n);
  const prize = photo(`prize${n}`) ? `<img class="fin-prize" src="${photo(`prize${n}`)}" alt="">` : '';
  return `<div class="slide fin fin-place place-${n}${entering ? ' enter' : ''}${n === 1 && fresh === 0 ? ' win-shake' : ''}">
    <div class="fin-podium">
      <div class="fin-cup">${trophy}<span class="fin-rank">${PLACE[n].toUpperCase()}</span></div>${prize}
    </div>
    <div class="fin-winner${k ? (fresh === 0 ? ' pop' : '') : ' hidden'}">
      ${n === 1 && k ? '<div class="win-rays" aria-hidden="true"></div>' : ''}${k && p ? `${avatar(p.id, p.name, 'fin-win-pic')}<span class="fin-win-name">${esc(actName(p))}</span>` : '<span class="fin-win-pic q">?</span><span class="fin-win-name">&nbsp;</span>'}
    </div>
    ${k && (n === 1 || fresh === 0) ? `<i class="confetti-mark" data-level="${n}" hidden></i>` : ''}
  </div>`;
}
// The winner's celebration, for as long as the slide is up: confetti cannons from both bottom corners, fireworks,
// streamers, and a constant heavy fall of confetti
function startConfetti() {
  // The slide holds a marker; the canvas itself sits on <body> so the slide's shake and scene change can't shrink or box it in
  const mark = document.querySelector('#screen .confetti-mark');
  if (!mark || mark._running) return;
  // 1st: non-stop for as long as the slide is up. 2nd: one big burst. 3rd: a smaller one.
  const level = Number(mark.dataset.level) || 1, once = level > 1;
  mark._running = true;
  const c = document.createElement('canvas');
  c.className = 'confetti'; c.setAttribute('aria-hidden', 'true');
  document.body.append(c);
  const ctx = c.getContext('2d');
  const colors = ['#ff2d55', '#ffd60a', '#30d158', '#0a84ff', '#bf5af2', '#ff9f0a', '#64d2ff', '#ffffff', '#f7c948', '#ff375f'];
  const pick = () => colors[Math.floor(Math.random() * colors.length)];
  const R = Math.random;
  let W = 0, H = 0;
  // Drawn at 1 pixel per screen point: confetti doesn't need retina sharpness, and it's 4× less work
  const size = () => { W = c.width = innerWidth; H = c.height = innerHeight; };
  size();
  const P = [];
  const MAX = 1100;
  const piece = (x, y, vx, vy) => P.length < MAX && P.push({ k: 'c', x, y, vx, vy, spin: R() * 6.28, vs: (R() - 0.5) * 16, sway: R() * 6.28,
    w: 7 + R() * 9, h: R() < 0.2 ? 30 + R() * 26 : 11 + R() * 10, color: pick(), age: 0, life: 9 });
  const cannon = (side, n = 140) => {
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (side ? -1 : 1) * (0.12 + R() * 0.55), sp = H * (1.25 + R() * 1.05);
      piece(side ? W * 1.01 : -W * 0.01, H * 1.02, Math.cos(a) * sp, Math.sin(a) * sp);
    }
  };
  const firework = () => {
    const x = W * (0.12 + R() * 0.76), y = H * (0.1 + R() * 0.38), col = pick(), n = 60 + Math.floor(R() * 30);
    for (let i = 0; i < n && P.length < MAX; i++) {
      const a = (i / n) * 6.283 + R() * 0.08, sp = H * (0.28 + R() * 0.42);
      P.push({ k: 's', x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, color: R() < 0.2 ? '#ffffff' : col, age: 0, life: 1.1 + R() * 0.7 });
    }
    P.push({ k: 'r', x, y, color: col, age: 0, life: 0.55 });
  };
  const streamer = () => P.length < MAX && P.push({ k: 't', x: W * R(), y: -H * 0.08, vx: 0, vy: H * (0.22 + R() * 0.22), color: pick(), wob: R() * 6.28,
    len: H * (0.1 + R() * 0.1), age: 0, life: 9 });
  const rain = (n) => { for (let i = 0; i < n; i++) piece(W * R(), -H * (0.02 + R() * 0.5), (R() - 0.5) * H * 0.1, H * (0.05 + R() * 0.15)); };
  // The opening blast
  const blast = level === 1 ? 200 : level === 2 ? 130 : 70;
  cannon(0, blast); cannon(1, blast); if (level === 1) rain(160);
  for (let i = 0; i < (level === 1 ? 4 : level === 2 ? 2 : 0); i++) setTimeout(() => c.isConnected && firework(), 150 + i * 220);
  for (let i = 0; i < (level === 1 ? 10 : level === 2 ? 6 : 3); i++) streamer();
  let last = performance.now(), tCannon = 1.2, tFire = 0.9, tStream = 0.5, side = 0;
  const frame = (now) => {
    // 1st place's runs while its slide is up; a 2nd/3rd burst plays out to the end even if the slide redraws
    if (!mark.isConnected || (once && !P.length)) { c.remove(); return; } // gone when the slide changes, so 2nd's burst doesn't fall on 1st's "?"
    if (innerWidth !== W || innerHeight !== H) size();
    const dt = Math.min(50, now - last) / 1000; last = now;
    // Keep it going (1st place only)
    if (!once && (tCannon -= dt) <= 0) { cannon(side ^= 1, 90); tCannon = 1.1 + R() * 0.6; }
    if (!once && (tFire -= dt) <= 0) { firework(); if (R() < 0.3) firework(); tFire = 0.55 + R() * 0.5; }
    if (!once && (tStream -= dt) <= 0) { streamer(); tStream = 0.35; }
    if (!once && P.length < 500) rain(10);
    ctx.clearRect(0, 0, W, H);
    const s = H / 900, g = H * 1.15;
    for (let i = P.length - 1; i >= 0; i--) {
      const p = P[i];
      p.age += dt;
      if (p.k === 'c') {
        p.vy += g * dt; const drag = Math.pow(0.12, dt); p.vx *= drag; p.vy = Math.min(p.vy * drag + g * 0.02 * dt, H * 0.32);
        p.sway += dt * 3; p.spin += p.vs * dt;
        p.x += (p.vx + Math.sin(p.sway) * H * 0.04) * dt; p.y += p.vy * dt;
        if (p.y > H * 1.08 || p.age > 14) { P.splice(i, 1); continue; }
        const co = Math.cos(p.spin), si = Math.sin(p.spin), fl = Math.cos(p.spin * 1.3);
        ctx.setTransform(co * fl, si * fl, -si, co, p.x, p.y);
        ctx.fillStyle = p.color; ctx.fillRect(-p.w * s / 2, -p.h * s / 2, p.w * s, p.h * s);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
      } else if (p.k === 't') {
        p.wob += dt * 4; p.y += p.vy * dt; p.x += Math.sin(p.wob) * H * 0.03 * dt;
        if (p.y - p.len > H) { P.splice(i, 1); continue; }
        ctx.strokeStyle = p.color; ctx.lineWidth = 5 * s; ctx.lineCap = 'round'; ctx.beginPath();
        for (let q = 0; q <= 12; q++) { const yy = p.y - (q / 12) * p.len; const xx = p.x + Math.sin(p.wob + q * 0.9) * 14 * s; q ? ctx.lineTo(xx, yy) : ctx.moveTo(xx, yy); }
        ctx.stroke();
      } else {
        if (p.age > p.life) { P.splice(i, 1); continue; }
        const f = 1 - p.age / p.life;
        ctx.globalCompositeOperation = 'lighter';
        if (p.k === 's') {
          const drag = Math.pow(0.25, dt); p.vx *= drag; p.vy = p.vy * drag + H * 0.45 * dt;
          p.x += p.vx * dt; p.y += p.vy * dt;
          ctx.globalAlpha = f; ctx.fillStyle = p.color; ctx.beginPath(); ctx.arc(p.x, p.y, (2 + 2.5 * f) * s, 0, 6.283); ctx.fill();
        } else { // the flash ring of a firework
          ctx.globalAlpha = f * 0.8; ctx.strokeStyle = p.color; ctx.lineWidth = 6 * s * f;
          ctx.beginPath(); ctx.arc(p.x, p.y, H * 0.2 * (1 - f * f), 0, 6.283); ctx.stroke();
        }
        ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'source-over';
      }
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// The command that downloads and starts the Music helper on the big-screen Mac
const helperCmd = () => `cd ~/Downloads && curl -fsSLO ${location.origin}${location.pathname}tools/now-playing.py && python3 now-playing.py`;
// The Music app on the big screen's Mac: what's playing, and smooth fades
function musicRow() {
  const m = musicStatus();
  const note = (t) => `<div class="music-row"><span class="np-mini muted">♪ ${t}</span></div>`;
  // Not connected: one click copies the command that starts the Music helper (also in Setup → Music on the big screen)
  const copy = '<button class="btn sm" data-act="copy-helper">Copy command (paste in Terminal)</button>';
  if (!m) return `<div class="music-row"><span class="np-mini muted">♪ Music: open the big screen on the Mac to connect.</span>${copy}</div>`;
  if (!m.helper) return `<div class="music-row"><span class="np-mini muted">♪ Music: the helper isn't running on the big-screen Mac.</span>${copy}</div>`;
  if (m.error) return note(`Music: the helper is running but can't read the Music app. ${esc(m.error)}`);
  if (!m.title) return note('Music: connected. Nothing playing in the Music app.');
  return m.playing
    ? `<div class="music-row"><span class="np-mini">♪ <b>${esc(m.title)}</b>${m.artist ? ` · ${esc(m.artist)}` : ''}</span>
      <button class="btn" data-act="music-next"${m.fading ? ' disabled' : ''}>${m.fading && live.musicCmd?.cmd === 'next' ? 'Skipping…' : 'Skip song ⏭'}</button>
      <button class="btn" data-act="music-out"${m.fading ? ' disabled' : ''}>${m.fading ? ({ 'fade-in': 'Fading in…', next: 'Fade out music' })[live.musicCmd?.cmd] || 'Fading out…' : 'Fade out music'}</button></div>`
    : `<div class="music-row"><span class="np-mini muted">♪ Paused: ${esc(m.title)}</span>
      <button class="btn" data-act="music-next">Skip song ⏭</button>
      <button class="btn" data-act="music-in">Fade music in</button></div>`;
}

// KaraFun on the big screen's Mac (the same helper works KaraFun's menus): switch the screen to KaraFun and back,
// play, pause, next song, and queue the singer on stage's song with their name, key and tempo. Commands go through
// voice/live.karafunCmd to the big screen, which passes them on; what KaraFun is doing comes back in live.music.kf.
function kfRow(cur) {
  const m = musicStatus();
  if (!m?.helper) return ''; // the Music row already says how to start the helper
  const k = m.kf, row = (inner) => `<div class="music-row kf-row">${inner}</div>`;
  if (!k) return row('<span class="np-mini muted">🎤 KaraFun: stop the helper on the big-screen Mac (Ctrl+C) and paste the command again to get the KaraFun buttons.</span>');
  if (!k.running) return row('<span class="np-mini muted">🎤 KaraFun isn\'t open on the big-screen Mac.</span><button class="btn sm" data-act="kf" data-cmd="show">Open KaraFun</button>');
  const busy = k.busy ? ' disabled' : '';
  const q = cur ? kfQueueArgs(singerDetails[cur.id], cur, actName(cur), SQ.karafun[1]) : null;
  const last = k.last && Date.now() / 1000 - k.last.t < 90
    ? `<p class="kf-last ${k.last.ok ? 'ok' : 'err'}">${k.last.ok ? '✓' : '⚠'} ${esc(k.last.msg)}</p>` : '';
  return row(`<span class="np-mini">🎤 KaraFun${k.busy ? ' <span class="muted">· working…</span>' : k.playing ? ' · <b>playing</b>' : ''}${k.front ? ' · <b>on the big screen</b>' : ''}</span>
    ${k.error ? `<span class="np-mini muted">${esc(k.error)}</span>` : ''}
    ${q ? `<button class="btn" data-act="kf" data-cmd="queue"${busy} title="Finds the song in KaraFun and adds it to the queue with their name${q.key || q.tempo ? ', key and tempo' : ''}">＋ Queue “${esc(q.song)}”</button>` : ''}
    ${k.front ? `<button class="btn" data-act="kf" data-cmd="back"${busy}>◀ Back to the show</button>` : `<button class="btn" data-act="kf" data-cmd="show"${busy}>Show KaraFun</button>`}
    ${k.playing ? `<button class="btn" data-act="kf" data-cmd="pause"${busy}>⏸ Pause</button>` : `<button class="btn" data-act="kf" data-cmd="play"${busy} title="Shows KaraFun on the big screen and plays">▶ Play</button>`}
    <button class="btn sm ghost" data-act="kf" data-cmd="next"${busy} title="KaraFun's Play Next Song">Next song ⏭</button>${last}`);
}

// ---------------------------------------------------------------- host: Live tab
// Voting timer in seconds, typed like the intermission length; 0 = no timer, the host closes it
const cleanVoteSecs = L.cleanVoteSecs;
const voteTimerText = () => { if (!timerOn) return 'no timer: you close it'; const n = cleanVoteSecs($('voteSeconds')?.value ?? voteSeconds); return n == null ? 'enter 0–600 seconds' : n ? 'then voting closes itself' : 'no timer: you close it'; };
// "Timer" with a small ON/OFF switch under it; the one in force is bold
const timerLabel = (on, act = 'timer-toggle') => `<span class="timer-lbl">Timer<button type="button" class="timer-onoff" data-act="${act}" aria-pressed="${on}" aria-label="Voting timer ${on ? 'on' : 'off'}: switch it ${on ? 'off' : 'on'}"><span${on ? ' class="on"' : ''}>ON</span>/<span${on ? '' : ' class="on"'}>OFF</span></button></span>`;
const timerPick = () => `<span class="break-group"><span class="break-len">${timerLabel(timerOn)} <input id="voteSeconds" type="number" inputmode="numeric" min="0" max="600" step="5" value="${voteSeconds}" aria-label="Voting timer in seconds"${timerOn ? '' : ' disabled'}> sec</span>
      <span class="break-ends" data-vote-timer>${voteTimerText()}</span></span>`;
const ICON_PAUSE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="4.5" width="4.2" height="15" rx="1.3"/><rect x="13.8" y="4.5" width="4.2" height="15" rx="1.3"/></svg>';
const ICON_PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8v14.4c0 .9 1 1.4 1.7.9l10.4-7.2c.6-.4.6-1.4 0-1.8L9.7 3.9C9 3.4 8 3.9 8 4.8z"/></svg>';
// Results finale: the same switch as the pre-show slides (no autoplay), to jump straight to any of its slides
const FIN_SHORT = { soon: 'Coming shortly', st: 'Special thanks', top10: 'Top 10', top5: 'Top 5', p3: '3rd', p2: '2nd', p1: '1st', thanks: 'Thank you' };
function finaleSeg(steps, i) {
  return `<div class="ps-row fin-row"><div class="seg slide-seg" data-seg="fin" role="group" aria-label="Jump to a finale slide"><span class="seg-pill" aria-hidden="true"></span>
    ${steps.map((st, j) => `<button class="${j === i ? 'on' : ''}" data-act="fin-go" data-step="${j}">${esc(FIN_SHORT[st] || st)}</button>`).join('')}</div></div>`;
}
function preshowControls() {
  const list = cycleList(), on = cycleNow(), paused = !!live.slidePaused;
  const why = (id) => (config.slideOff || []).includes(id) ? 'Switched off in Setup → Pre-show slides' : 'Nothing to show on it yet';
  return `<div class="ps-row">
      <button class="ps-play" data-act="slide-pause" aria-label="${paused ? 'Play the slides' : 'Pause on this slide'}" title="${paused ? 'Play' : 'Pause'}">${paused ? ICON_PLAY : ICON_PAUSE}</button>
      <div class="seg slide-seg" data-seg="slide" role="group" aria-label="Jump to a slide"><span class="seg-pill" aria-hidden="true"><i data-ps-bar></i></span>
        ${SLIDES.map(([id, label]) => {
          const ok = list.some((x) => x.id === id);
          return `<button class="${id === on.id ? 'on' : ''}" data-act="slide-go" data-id="${id}"${ok ? '' : ` disabled title="${why(id)}"`}>${esc(label)}</button>`;
        }).join('')}
      </div>
    </div>`;
}
// A rounded "pill" behind the chosen button of a switch, gliding from the old choice to the new one
const segAt = {};
function placeSegs(root = document) {
  for (const seg of root.querySelectorAll('.seg[data-seg]')) {
    const pill = seg.querySelector('.seg-pill'), on = seg.querySelector('button.on');
    if (!pill) continue;
    if (!on || !seg.offsetWidth) { pill.style.opacity = '0'; continue; }
    const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
    const from = segAt[seg.dataset.seg];
    const put = (r) => { pill.style.transform = `translate(${r.x}px, ${r.y}px)`; pill.style.width = `${r.w}px`; pill.style.height = `${r.h}px`; };
    pill.style.opacity = '1';
    if (from && (from.x !== to.x || from.y !== to.y || from.w !== to.w) && canAnimate) {
      pill.style.transition = 'none'; put(from); void pill.offsetWidth; pill.style.transition = ''; put(to);
    } else { pill.style.transition = 'none'; put(to); void pill.offsetWidth; pill.style.transition = ''; }
    segAt[seg.dataset.seg] = to;
  }
}
// Clicked: the pill moves at once, before the change comes back from the database
function segMove(b) {
  const seg = b.closest('.seg');
  if (!seg) return;
  for (const x of seg.querySelectorAll('button')) x.classList.toggle('on', x === b);
  placeSegs(seg.parentElement);
}
addEventListener('resize', () => placeSegs());
// The host's slide switch follows the big screen round the loop, and its pill fills up as each slide plays
function syncSlideSeg() {
  const seg = document.querySelector('#liveNow .slide-seg');
  if (!seg || !preshowMode()) return;
  const on = cycleNow();
  const cur = seg.querySelector('button.on');
  if (cur?.dataset.id !== on.id) {
    const b = seg.querySelector(`button[data-id="${on.id}"]`);
    if (b) { for (const x of seg.querySelectorAll('button')) x.classList.toggle('on', x === b); placeSegs(seg.parentElement); }
  }
  const bar = seg.querySelector('[data-ps-bar]');
  if (bar) bar.style.width = `${(on.paused ? 0 : on.into) * 100}%`;
}

// Host only: a key or tempo change the singer asked for (from their form), as chips; nothing when it's the original
function keyTempoChips(pid) {
  const d = singerDetails[pid];
  if (!d) return '';
  const k = keyNum(d.key), t = tempoNum(d.tempo);
  return `${k ? `<span class="kt-chip" title="Key change">Key ${keyText(k)}</span>` : ''}${t ? `<span class="kt-chip" title="Tempo change">Tempo ${tempoText(t)}</span>` : ''}`;
}
// Who in this act wrote something in "About them"
const bioIds = (p) => [p, ...L.teammatesOf(performers(), p.id)].filter((x) => String(singerDetails[x.id]?.about || '').trim()).map((x) => x.id);
// Just the bio (About them) of whoever's on stage, big and easy to read out
function openBio(pid) {
  const p = perfById(pid);
  if (!p) return;
  const people = bioIds(p).map((id) => { const d = singerDetails[id], x = perfById(id);
    return `<section class="bio-one"><h3>${esc(`${d.first || ''} ${d.last || ''}`.trim() || x?.name || 'Singer')}</h3><p>${esc(String(d.about).trim())}</p></section>`; }).join('');
  const wrap = document.createElement('div');
  wrap.className = 'crop-modal';
  wrap.innerHTML = `<div class="crop-box bio-box" role="dialog" aria-modal="true" aria-label="Bio">${people}
    <div class="actions"><span class="spacer"></span><button class="btn primary" data-close>Close</button></div></div>`;
  document.body.append(wrap);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
  wrap.querySelector('[data-close]').focus();
}
// The name of whoever's on stage: each singer's name opens what they filled in (their bio, song, details)
function nowNameLinks(p) {
  return [p, ...L.teammatesOf(performers(), p.id)].map((x) => singerDetails[x.id]
    ? `<button class="name-link" data-details="${esc(x.id)}" title="See ${esc(x.name || 'their')}'s details"><b>${esc(x.name || 'Teammate')}</b></button>`
    : esc(x.name || 'Teammate')).join(' &amp; ');
}
function renderLive() {
  const el = $('tab-live');
  if (!el.querySelector('#liveNow')) el.innerHTML = '<div id="liveNow"></div><div id="liveStats"></div><div id="liveOrder"></div>';
  const cur = perfById(live.current);
  const phase = live.phase || 'preshow';
  const next = nextPerformer();
  const pre = preshowMode();
  // The show's sections, in order: Pre-show, Show intro, Show, Results finale
  const sec = liveSection(), intro = sec === 'intro', showSec = sec === 'show';
  const noFinale = !(live.opened || []).length ? 'Once someone has sung' : phase === 'voting' ? 'Close voting first' : onTiebreak() && live.tiebreak.open ? 'Close the tiebreaker first' : '';
  const segBtn = (id, act, label, extra = '') => `<button class="${sec === id ? 'on' : ''}" data-act="${act}" aria-pressed="${sec === id}"${extra}>${label}</button>`;
  const modeSeg = `<div class="seg mode-seg" data-seg="mode" role="group" aria-label="Show section"><span class="seg-pill" aria-hidden="true"></span>
    ${segBtn('preshow', 'mode-preshow', 'Pre-show')}${segBtn('intro', 'mode-intro', 'Show intro')}${segBtn('show', 'mode-show', 'Show')}${segBtn('finale', 'finale', 'Results finale', noFinale && sec !== 'finale' ? ` disabled title="${noFinale}"` : '')}</div>`;

  let controls = '';
  if (pre) {
    controls = preshowControls();
  } else if (inFinale()) {
    const steps = finaleSteps(), i = live.step || 0, k = live.shown || 0;
    const nxt = finaleNextLabel();
    // Who the next click reveals, so the host can say it out loud (only on this screen)
    const upPid = k < finaleItems(steps[i]) ? finalePid(steps[i], k) : null, up = upPid && perfById(upPid);
    const upCard = up ? `<div class="fin-up">${avatar(up.id, up.name, 'md')}<div><span class="k">Next reveal${/^p\d$/.test(steps[i]) ? ` · ${PLACE[steps[i][1]]} place` : ''}</span>
      <b class="fin-up-name">${esc(up.name)}</b>${up.song || up.artist ? `<span class="fin-up-song">${up.song ? `“${esc(up.song)}”` : ''}${up.artist ? ` by ${esc(up.artist)}` : ''}</span>` : ''}</div></div>` : '';
    controls = `<p class="fin-now">On screen: <b>${esc(finaleStepLabel(steps[i], k))}</b> <span class="muted">(slide ${i + 1} of ${steps.length})</span></p>${upCard}
      ${nxt ? `<button class="btn primary big-btn" data-act="fin-next">${esc(nxt)} ▶</button>` : '<p class="muted">That\'s the end of the finale.</p>'}
      <button class="btn" data-act="fin-back"${i === 0 && k === 0 ? ' disabled' : ''}>◀ Back</button>
      ${finaleSeg(steps, i)}
      <button class="btn${!nxt && !config.feedbackOpen ? ' primary' : ''}" data-act="fb-toggle" title="Everyone signed in sees it at the top of their page">${config.feedbackOpen ? 'Close the feedback form' : '📝 Open the feedback form'}</button>
      ${winnerRevealed() ? `<button class="btn" data-act="winner-music">${live.winnerMusic === 'off' ? '▶ Play celebration music' : 'Fade out celebration music'}</button>` : ''}`;
  } else if (onTiebreak()) {
    const tb = live.tiebreak, c = tbCounts(tb), total = Object.values(c).reduce((a, n) => a + n, 0);
    controls = `<p class="fin-now">Tiebreaker: <b>${tb.pids.map((pid) => esc(finaleName(pid))).join(' vs ')}</b> · ${tb.open ? 'voting open' : 'voting closed'}</p>
      <ul class="tb-counts">${(() => {
        // Once voting closes, a green check by the one with the most votes (none while it's still tied)
        const top = Math.max(...tb.pids.map((pid) => c[pid] || 0)), lead = tb.pids.filter((pid) => (c[pid] || 0) === top);
        const winner = !tb.open && top > 0 && lead.length === 1 ? lead[0] : null;
        return tb.pids.map((pid) => { const p = perfById(pid); return `<li>${p ? actAvatar(p, 'sm') : ''}<b>${esc(finaleName(pid))}</b><span class="num">${c[pid] || 0}</span>${pid === winner ? '<span class="tb-win" title="Won the tiebreaker" aria-label="Winner">✓</span>' : ''}</li>`; }).join('');
      })()}</ul>
      <p class="muted small">${total} vote${total === 1 ? '' : 's'} in. Only you see the counts.</p>
      ${tb.open ? `<button class="btn danger big-btn" data-act="tb-close">Close tiebreaker voting</button>
      ${live.endsAt ? '<span class="countdown big-count" data-countdown></span>' : ''}
      <span class="break-group">${timerLabel(!!live.endsAt)}<label class="break-len">Time left <input id="setLeft" type="number" inputmode="numeric" min="0" max="600" step="5" placeholder="${live.endsAt ? 'sec' : 'none'}" aria-label="Set tiebreaker time left in seconds"> sec</label>
        <button class="btn sm" data-act="set-left" title="Restart the countdown from this many seconds (0 = no timer: you close it)">Set</button></span>`
      : `<button class="btn" data-act="tb-open">Reopen tiebreaker voting</button>${tbTimerPick()}`}
      ${config.testData && tb.open ? '<button class="btn sm" data-act="tb-test" title="Each test fan picks one of the tied singers at random">🧪 Add test fans\' picks</button>' : ''}`;
  } else if (onBreak()) {
    controls = `<span class="countdown big-count" data-resume-clock></span>
      <span class="break-group"><label class="break-len">Time left <input id="setBreakLeft" type="text" inputmode="decimal" placeholder="m:ss" maxlength="5" aria-label="Set the time left on the break, in minutes and seconds (like 2:30)"></label>
        <button class="btn sm" data-act="set-break-left" title="Restart the break's countdown from this (2:30, 2.5 or 0 minutes)">Set</button></span>
      <button class="btn" data-act="sound" title="Plays on the big screen">🔊 Play sound again</button>`;
  } else if (intro) {
    // Show intro: a big Next, Back, and the slides to jump to underneath
    const nx = introMove(1), bk = introMove(-1), js = judgeList(), jstep = Math.min(live.step || 0, js.length);
    const nxLabel = !nx ? '' : nx.judge ? `Reveal ${js[jstep].name}` : `Next: ${nx.label}`;
    const on = live.phase === 'judges' ? `Judges (${jstep} of ${js.length} shown)` : INTRO_STEPS.find(([id]) => id === live.phase)?.[1] || '';
    controls = `<p class="fin-now">On screen: <b>${esc(on)}</b></p>
      ${nx ? `<button class="btn primary big-btn" data-act="intro-next">${esc(nxLabel)} ▶</button>` : '<p class="muted">That\'s the end of the show intro. Go to <b>Show</b> when you\'re ready.</p>'}
      <button class="btn" data-act="intro-back"${bk ? '' : ' disabled'}>◀ Back</button>
      <div class="ps-row fin-row"><div class="seg slide-seg" data-seg="intro" role="group" aria-label="Jump to a show intro slide"><span class="seg-pill" aria-hidden="true"></span>
        ${INTRO_STEPS.map(([id, label]) => `<button class="${id === live.phase ? 'on' : ''}" data-act="intro-go" data-id="${id}"${introHas(id) ? '' : ' disabled title="Nothing to show on it yet"'}>${esc(label)}</button>`).join('')}</div></div>`;
  } else if (onBetween()) {
    controls = `<p class="muted">The big screen shows the welcome slide${next ? ` with <b>Next up: ${esc(actName(next))}</b>` : ''}.</p>`;
    if (!performers().length) controls = `<p class="muted">Add your performers in <b>Performers</b> first.</p>`;
  } else if (!cur) {
    controls = acts().length
      ? `<p class="muted">Nobody's on stage. Start with the first singer when you're ready.</p><p class="muted small">Until then the big screen cycles through the pre-show slides (Setup → Pre-show slides).</p>`
      : `<p class="muted">Add your performers in <b>Performers</b> first.</p>`;
  } else if (phase === 'performing') {
    controls = `<button class="btn primary big-btn" data-act="open">Song's over: open audience voting</button>${timerPick()}`;
  } else if (phase === 'voting') {
    controls = `<button class="btn danger big-btn" data-act="close">Close voting</button>
      ${live.endsAt ? '<span class="countdown big-count" data-countdown></span>' : ''}
      <span class="break-group">${timerLabel(!!live.endsAt)}<label class="break-len">Time left <input id="setLeft" type="number" inputmode="numeric" min="0" max="600" step="5" placeholder="${live.endsAt ? 'sec' : 'none'}" aria-label="Set voting time left in seconds"> sec</label>
        <button class="btn sm" data-act="set-left" title="Restart the countdown from this many seconds (0 = no timer: you close it)">Set</button></span><button class="btn ghost" data-act="performing" title="The big screen goes back to the singer's slide from before voting opened. Votes already in are kept.">◀ Back to performing</button>`;
  } else if (phase === 'closed') {
    controls = `<button class="btn" data-act="open">Reopen voting</button>${timerPick()}<button class="btn ghost" data-act="performing" title="The big screen goes back to the singer's slide from before voting opened. Votes already in are kept.">◀ Back to performing</button>`;
  }
  if (showSec && !onTiebreak() && !onBreak() && (!cur || phase === 'closed')) controls += tieCard(true);
  // An intermission from the Show order tab after this act (or the last one, once the stage is cleared)
  const dueId = cur ? cur.id : !onBreak() && !inFinale() ? (live.opened || []).at(-1) : null;
  const dueMins = showSec && dueId && secret?.breakTaken !== dueId ? Number(config.showOrder?.breaks?.[dueId]) || 0 : 0;
  const dueNow = dueMins > 0 && (!cur || phase === 'closed');
  const nextBtn = next ? `<button class="btn ${(cur && phase !== 'closed') || dueNow ? '' : 'primary'}" data-act="start" data-pid="${next.id}">Next: ${esc(actName(next))} ▶</button>` : '';
  const dueBtn = dueNow ? `<button class="btn primary" data-act="intermission" data-mins="${dueMins}" data-after="${esc(dueId)}" title="From the Show order tab">☕ Scheduled intermission (${dueMins} min)</button>` : '';
  const dueNote = dueMins > 0 && !dueNow ? `<p class="sched-due">☕ The show order has a ${dueMins}-minute intermission after this singer.</p>` : '';
  const toPreshow = inFinale() ? '<button class="btn ghost" data-act="clear" title="Back to the show with an empty stage">End finale</button>'
    : cur || onBreak() || onTiebreak() ? `<button class="btn ghost" data-act="clear" title="The big screen shows the logo and who's next">${onBreak() ? 'End intermission' : onTiebreak() ? 'End tiebreaker' : 'Clear stage'}</button>` : '';
  const breakBtn = onBreak() || inFinale() || phase === 'voting' || !acts().length ? '' : `<span class="break-group"><button class="btn" data-act="intermission">Intermission ☕</button>
      <label class="break-len"><input id="breakMins" type="number" inputmode="numeric" min="1" max="90" step="1" value="${breakMins}" aria-label="Intermission length in minutes"> min</label>
      <span class="break-ends" data-break-ends>${breakEndsText()}</span></span>`;

  setScene($('liveNow'), `<article class="card now">
      <div class="now-head">${modeSeg}
        ${pre ? '' : `<span class="phase phase-${phase}">${cur || onBreak() || inFinale() || onTiebreak() || onSingers() || onPrizes() || onJudges() || onBetween() || onScan() ? PHASE_LABEL[phase] : 'Stage empty'}</span>`}${config.testData ? '<span class="phase test-pill">Test data</span>' : ''}
        ${pre ? '' : schedPill()}
        ${pre ? `<label class="live-show-at muted small">Show starts <input type="datetime-local" id="liveShowAt" value="${esc(liveShowAt ?? localInputValue(showMs()))}"></label>
        <label class="live-show-at muted small">Doors open <input type="datetime-local" id="liveDoorsAt" value="${esc(liveDoorsAt ?? localInputValue(doorsMs()))}"></label>` : ''}
      </div>
      ${pre ? '' : `<div class="now-who">${cur ? actAvatar(cur, 'lg') : ''}<h2 class="now-name">${cur ? nowNameLinks(cur) : onBreak() ? 'Intermission time' : inFinale() ? 'The results' : onTiebreak() ? 'Tiebreaker vote' : onSingers() ? `${performers().length} amazing singer${performers().length === 1 ? '' : 's'}` : onPrizes() ? esc(prizeTitle().replace(/:$/, '')) : onJudges() ? 'Introducing your judges' : onScan() ? 'Voting instructions' : intro ? 'Show intro' : onBetween() && next ? `Next up: ${esc(actName(next))}` : '—'}</h2></div>`}
      ${cur && songLine(cur) ? `<p class="now-song">${songLine(cur)}</p>` : ''}
      ${cur && (keyTempoChips(cur.id) || bioIds(cur).length) ? `<p class="now-extra">${keyTempoChips(cur.id)}${bioIds(cur).length ? `<button class="btn sm" data-bio="${esc(cur.id)}">📝 Bio</button>` : ''}</p>` : ''}
      <div class="actions${pre ? ' ps-actions' : ''}">${controls}</div>
      ${cur ? trackRow() : ''}
      ${pre ? '' : `${showSec ? dueNote : ''}<div class="actions sub-actions">${intro ? '' : showSec ? `${dueBtn}${nextBtn}${breakBtn}${toPreshow}` : toPreshow}</div>`}
      ${musicRow()}${kfRow(cur)}
    </article>`, `${pre ? 'preshow' : inFinale() ? 'finale' : onTiebreak() ? 'tiebreak' : onBreak() ? 'break' : onSingers() ? 'singers' : onPrizes() ? 'prizes' : onJudges() ? 'judges' : onScan() ? 'scan' : cur?.id || (intro ? 'intro' : 'empty')}|${phase}`, placeSegs);
  placeSegs();

  // Live numbers for whoever's on stage
  if (cur) {
    const s = scoreFor(cur.id);
    setHtml($('liveStats'), `<article class="card">
      <div class="stats">
        <div class="stat"><span class="k">Audience</span><span class="v">${fmt(s.audienceAvg)}</span><span class="d">${s.audienceVotes} of ${audience.length} voted</span></div>
        ${s.judges.map((j) => `<div class="stat"><span class="k">${esc(j.name)}</span><span class="v">${fmtScore(j.score)}</span><span class="d">${j.score == null ? 'not scored yet' : `weight ${j.weight}`}</span></div>`).join('')}
        <div class="stat total"><span class="k">Final</span><span class="v">${fmt(s.final)}</span><span class="d">${s.complete ? 'all in' : 'so far'}</span></div>
      </div>
      ${histogram(cur.id)}
    </article>`);
  } else setHtml($('liveStats'), '');

  // The list scrolls inside its card; a redraw keeps where you'd scrolled to, and when what's happening changes it
  // jumps to it (whoever's on stage, else what's next: a singer or the intermission), like the public show order
  const keepOrder = $('liveOrder').querySelector('ol.order')?.scrollTop || 0;
  const orderFocus = `${live.current || ''}|${(live.opened || []).length}|${live.phase}|${secret?.breakTaken || ''}`;
  setHtml($('liveOrder'), `<article class="card">
    <h3>Running order</h3>
    <ol class="order">${acts().map((p, i, all) => {
      const done = (live.opened || []).includes(p.id);
      // A scheduled intermission after this act (Show order tab): over once it's been started or the next act has gone on
      const brk = Number(config.showOrder?.breaks?.[p.id]) || 0, brkDone = secret?.breakTaken === p.id || (live.opened || []).includes(all[i + 1]?.id);
      const brkRow = !brk ? '' : `<li class="order-brk${brkDone ? ' done' : ''}"><span class="who-name">☕ <b>Intermission</b> <span class="muted">· ${brk} min</span></span>
        ${onBreak() || brkDone ? '' : `<button class="btn sm" data-act="intermission" data-mins="${brk}" data-after="${esc(p.id)}">Start</button>`}</li>`;
      const now = p.id === live.current;
      const s = done ? scoreFor(p.id) : null;
      return `<li class="${now ? 'now' : done ? 'done' : ''}">
        ${avatar(p.id, p.name, 'sm')}<span class="who-name">${singerDetails[p.id]?.submittedAt
          ? `<button class="name-link" data-details="${esc(p.id)}" title="See what they filled in"><b>${esc(p.name)}</b></button>` : `<b>${esc(p.name)}</b>`}${L.teammatesOf(performers(), p.id).map((t) => `<b> &amp; ${esc(t.name || 'teammate')}</b>`).join('')}${p.song ? `<span class="muted"> · ${esc(p.song)}</span>` : ''}</span>
        ${keyTempoChips(p.id)}
        <span class="mini">${now ? 'On stage' : done ? `${fmt(s.final)}${s.complete ? '' : '*'}` : ''}</span>
        ${now ? '' : `<button class="btn sm" data-act="start" data-pid="${p.id}">${done ? 'Bring back' : 'Start'}</button>`}
      </li>${brkRow}`;
    }).join('')}</ol>
    <p class="hint">* still waiting on a judge or the audience.</p>
  </article>`);
  const box = $('liveOrder').querySelector('ol.order'), wrapEl = $('liveOrder');
  if (box) {
    // (what it last jumped to and the space added at its end live on the card, which isn't redrawn)
    box._full = box.clientHeight; box.style.maxHeight = wrapEl._pad || ''; if (wrapEl._pad) fitListOnScroll(box);
    box.scrollTop = keepOrder;
    if (wrapEl._focus !== orderFocus && box.offsetParent) { // (only once it's on screen: a hidden tab has no positions)
      wrapEl._focus = orderFocus;
      const at = box.querySelector(':scope > li.now') || box.querySelector(':scope > li:not(.done)');
      scrollListTo(box, at && box.querySelector(':scope > li.done') ? at : null, 4);
      wrapEl._pad = box.style.maxHeight;
    }
  }
}

function histogram(pid) {
  const members = voterIds();
  const counts = L.voteCounts(counted(), pid, members);
  const max = Math.max(1, ...counts);
  return `<div class="hist" aria-label="Audience votes by score">${counts.slice(1).map((c, i) =>
    `<div class="bar" title="${c} voted ${i + 1}"><span style="height:${(c / max) * 100}%"></span><em>${i + 1}</em></div>`).join('')}</div>`;
}

$('tab-live').addEventListener('click', (e) => {
  // A singer's name in the running order opens what they filled in
  const n = e.target.closest('[data-details]');
  if (n) { openDetails(n.dataset.details); return; }
  const bio = e.target.closest('[data-bio]');
  if (bio) { openBio(bio.dataset.bio); return; }
  const b = e.target.closest('button[data-act]');
  if (!b) return;
  const act = b.dataset.act;
  if (act === 'start') {
    if (live.phase === 'voting' && !confirm('Voting is still open for the current singer. Close it and move on?')) return;
    startPerformer(b.dataset.pid);
  } else if (act === 'open') openVoting();
  else if (act === 'performing') setLive({ phase: 'performing', endsAt: null }); // back to before voting opened; votes are kept
  else if (act === 'close') closeVoting();
  else if (act === 'set-left') setTimeLeft();
  else if (act === 'copy-helper') {
    navigator.clipboard.writeText(helperCmd())
      .then(() => notice('✓ Copied. On the big-screen Mac, open Terminal, paste it and press Return.', 'ok'))
      .catch(() => notice(`Couldn't copy. In Terminal, run: <code>${esc(helperCmd())}</code>`, 'err'));
  }
  else if (act === 'timer-toggle') {
    if (live.phase === 'voting' || (onTiebreak() && live.tiebreak.open)) { // switch the running countdown off, or start it again from the timer's seconds
      const on = !live.endsAt, n = (live.phase === 'voting' ? voteSeconds : tbSecs) || 60;
      fs.setDoc(fs.doc(db, 'voice', 'live'), { endsAt: on ? fs.Timestamp.fromMillis(Date.now() + n * 1000) : null }, { merge: true })
        .then(() => notice(on ? `Timer on: voting closes in ${n} seconds.` : 'Timer off: close voting when you are ready.', '', 3000))
        .catch(fail("Couldn't change the timer"));
    } else { timerOn = !timerOn; render(); }
  }
  else if (act === 'singers') setLive({ current: null, phase: 'singers', endsAt: null, resumeAt: null, step: null, shown: null });
  else if (act === 'judges') setLive({ current: null, phase: 'judges', step: 0, endsAt: null, resumeAt: null, shown: null });
  else if (act === 'judges-next') judgesMove(1);
  else if (act === 'judges-back') judgesMove(-1);
  else if (act === 'prizes') setLive({ current: null, phase: 'prizes', endsAt: null, resumeAt: null, step: null, shown: null });
  else if (act === 'intro-go') { if (b.dataset.id !== live.phase) { segMove(b); introGo(b.dataset.id); } }
  else if (act === 'intro-next' || act === 'intro-back') {
    const dir = act === 'intro-next' ? 1 : -1, m = introMove(dir);
    if (m?.judge) judgesMove(dir); else if (m) introGo(m.id, dir < 0);
  }
  else if (act === 'scan') setLive({ current: null, phase: 'scan', endsAt: null, resumeAt: null, step: null, shown: null });
  else if (act === 'mode-intro') {
    if (liveSection() === 'intro') return;
    if (live.phase === 'voting' && live.current && !confirm('Voting is still open for the current singer. Close it and go to the show intro?')) return;
    segMove(b);
    setLive({ current: null, phase: 'intro', endsAt: null, resumeAt: null, step: null, shown: null });
  }
  else if (act === 'clear' || act === 'mode-show') {
    // Show mode with nobody on stage: the logo and who's next
    if (act === 'mode-show' && liveSection() === 'show') return;
    if (act === 'mode-show') segMove(b);
    setLive({ current: null, phase: 'between', endsAt: null, resumeAt: null, step: null, shown: null });
  } else if (act === 'preshow' || act === 'mode-preshow') {
    if (act === 'mode-preshow') {
      if (preshowMode()) return;
      if (live.phase === 'voting' && !confirm('Voting is still open for the current singer. Close it and go back to the pre-show slides?')) return;
      segMove(b);
    }
    setLive({ current: null, phase: 'preshow', endsAt: null, resumeAt: null, step: null, shown: null, preshowAt: fs.Timestamp.now(), slidePaused: null });
  } else if (act === 'slide-pause') {
    const list = cycleList(), on = cycleNow();
    // Playing again starts the paused slide over, then carries on round the loop
    if (live.slidePaused) setLive({ slidePaused: null, preshowAt: fs.Timestamp.fromMillis(L.cycleStartFor(list, on.id, Date.now(), SLIDE_UNIT)) });
    else setLive({ slidePaused: on.id });
  } else if (act === 'slide-go') {
    segMove(b);
    const id = b.dataset.id;
    if (live.slidePaused) setLive({ slidePaused: id });
    else setLive({ preshowAt: fs.Timestamp.fromMillis(L.cycleStartFor(cycleList(), id, Date.now(), SLIDE_UNIT)) });
  }
  else if (act === 'finale') { if (!inFinale()) startFinale(); }
  else if (act === 'fb-toggle') openFeedback(!config.feedbackOpen);
  else if (act === 'tb-test') { if (onTiebreak()) addTestTiebreakPicks(); }
  else if (act === 'tb-close' || act === 'tb-open') {
    if (onTiebreak()) setLive({ tiebreak: { ...live.tiebreak, open: act === 'tb-open', closedAt: act === 'tb-open' ? null : fs.Timestamp.now() }, endsAt: act === 'tb-open' && tbTimerOn && tbSecs ? fs.Timestamp.fromMillis(Date.now() + tbSecs * 1000) : null });
  }
  else if (act === 'kf') {
    const cmd = b.dataset.cmd, cur = perfById(live.current);
    const q = cmd === 'queue' ? cur && kfQueueArgs(singerDetails[cur.id], cur, actName(cur), SQ.karafun[1]) : {};
    if (!q) return notice('Nobody on stage has a KaraFun song to queue.', 'err', 4000);
    if (cmd === 'queue' && !confirm(`Queue “${q.song}” for ${q.singer} in KaraFun?\n\nKaraFun comes to the front on the big screen for about a second to pick the song, then the show comes back by itself. Don't touch the big-screen Mac's mouse or keyboard for about 5 seconds.`)) return;
    setLive({ karafunCmd: { ...q, cmd, ...(cmd === 'play' ? { show: true } : {}), at: fs.Timestamp.now() } });
  }
  else if (act === 'track') setLive({ track: { pid: live.current, cmd: b.dataset.cmd, n: (live.track?.n || 0) + 1, at: fs.Timestamp.now() } });
  else if (act === 'music-out' || act === 'music-in' || act === 'music-next') setLive({ musicCmd: { cmd: ({ 'music-out': 'fade-out', 'music-in': 'fade-in', 'music-next': 'next' })[act], seconds: act === 'music-next' ? 1 : FADE_SECONDS, at: fs.Timestamp.now() } });
  else if (act === 'fin-next') finaleMove(1);
  else if (act === 'fin-go') {
    // Back to an earlier slide: shown in full. On to a later one: from its start, nothing revealed yet
    const j = Number(b.dataset.step), i = live.step || 0;
    if (j === i) return;
    segMove(b);
    setLive({ step: j, shown: j < i ? finaleItems(finaleSteps()[j]) : 0, winnerMusic: null });
  }
  else if (act === 'winner-music') setLive({ winnerMusic: live.winnerMusic === 'off' ? null : 'off' });
  else if (act === 'fin-back') finaleMove(-1);
  else if (act === 'intermission') {
    if (live.phase === 'voting' && !confirm('Voting is still open for the current singer. Close it and start the intermission?')) return;
    const mins = Number(b.dataset.mins) || breakMins; // the show order's intermission, or the length typed here
    if (b.dataset.after) fs.setDoc(fs.doc(db, 'voice', 'secret'), { breakTaken: b.dataset.after }, { merge: true }).catch(() => {});
    // breakAfter: the public show order knows this intermission has happened (its times re-estimate from it)
    setLive({ current: null, phase: 'intermission', endsAt: null, resumeAt: fs.Timestamp.fromMillis(Date.now() + mins * 60000),
      soundAt: fs.Timestamp.now(), breakAfter: b.dataset.after || live.current || (live.opened || []).at(-1) || null });
  } else if (act === 'sound') {
    setLive({ soundAt: fs.Timestamp.now() });
  } else if (act === 'set-break-left') {
    const secs = L.parseBreakLeft($('setBreakLeft')?.value);
    if (secs == null) { notice('Enter the time left like 2:30 (or 0), up to 90 minutes.', 'err', 3000); return; }
    setLive({ resumeAt: fs.Timestamp.fromMillis(Date.now() + secs * 1000) });
  } else if (act === 'more-break') {
    const base = Math.max(Date.now(), live.resumeAt?.toMillis?.() ?? Date.now());
    setLive({ resumeAt: fs.Timestamp.fromMillis(base + 60000) });
  }
});
$('tab-live').addEventListener('keydown', (e) => { if (e.target.id === 'setLeft' && e.key === 'Enter') { e.preventDefault(); setTimeLeft(); } });
$('tab-live').addEventListener('input', (e) => {
  if (e.target.id === 'liveShowAt') { liveShowAt = e.target.value; return; }
  if (e.target.id === 'liveDoorsAt') { liveDoorsAt = e.target.value; return; }
  if (e.target.id === 'voteSeconds') {
    const n = cleanVoteSecs(e.target.value);
    if (n != null) voteSeconds = n;
    for (const el of document.querySelectorAll('[data-vote-timer]')) el.textContent = voteTimerText();
    return;
  }
  if (e.target.id !== 'breakMins') return;
  const n = cleanBreakMins(e.target.value);
  if (n) { breakMins = n; localStorage.setItem('voice-break-mins', n); }
  for (const el of document.querySelectorAll('[data-break-ends]')) el.textContent = breakEndsText();
});
$('tab-live').addEventListener('keydown', (e) => {
  if (e.target.id === 'breakMins' && e.key === 'Enter') document.querySelector('[data-act="intermission"]')?.click();
  if (e.target.id === 'voteSeconds' && e.key === 'Enter') { e.target.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('[data-act="open"]')?.click(); }
});
$('tab-live').addEventListener('change', (e) => {
  if (e.target.id === 'liveDoorsAt') { // saved straight away (Setup → The show has the same date)
    const v = e.target.value;
    fs.setDoc(fs.doc(db, 'voice', 'config'), { doorsAt: v ? fs.Timestamp.fromDate(new Date(v)) : null }, { merge: true })
      .then(() => { liveDoorsAt = null; if (draft && !draftDirty) draft.doorsAt = v; notice(v ? (doorsMs() ? `Doors open ${esc(clockAt(doorsMs()))}.` : 'That\'s not before the show starts, so there\'s no doors time.') : 'No doors time.', '', 3000); })
      .catch(fail("Couldn't save the doors time"));
    return;
  }
  if (e.target.id === 'liveShowAt') { // saved straight away (Setup → The show has the same date)
    const v = e.target.value;
    fs.setDoc(fs.doc(db, 'voice', 'config'), { showAt: v ? fs.Timestamp.fromDate(new Date(v)) : null }, { merge: true })
      .then(() => { liveShowAt = null; if (draft && !draftDirty) draft.showAt = v; notice(v ? `Show starts ${esc(showWhenText())}.` : 'No start time set.', '', 3000); })
      .catch(fail("Couldn't save the start time"));
    return;
  }
  if (e.target.id === 'breakMins') {
    const n = cleanBreakMins(e.target.value);
    if (n) e.target.value = n;
    else e.target.value = breakMins;
    for (const el of document.querySelectorAll('[data-break-ends]')) el.textContent = breakEndsText();
    return;
  }
  if (e.target.id !== 'voteSeconds') return;
  const n = cleanVoteSecs(e.target.value);
  if (n != null) voteSeconds = n;
  e.target.value = voteSeconds;
  for (const el of document.querySelectorAll('[data-vote-timer]')) el.textContent = voteTimerText();
});

// ---------------------------------------------------------------- host: Results tab
// Results: sorted by any column (click a heading; again to flip). # is the running-order number, not the placing.
let resSort = { col: 'final', dir: -1 };
const perfOpen = new Set(); // phones: performer and judge rows opened up to edit
function renderResults() {
  const val = (r) => (resSort.col === 'num' ? perfNumber(r.p.id) : resSort.col === 'name' ? r.p.name.toLowerCase() : resSort.col === 'final' ? r.s.final
    : resSort.col === 'aud' ? r.s.audienceAvg : r.s.judges[Number(resSort.col.slice(1))]?.score);
  const tbs = tbByPid(), rk = Object.fromEntries(ranking().map((r, i) => [r.p.id, i]));
  const tbOrder = (a, b) => (resSort.col === 'final' ? ((rk[a.p.id] ?? 0) - (rk[b.p.id] ?? 0)) * -resSort.dir : 0); // tied on Final: the tiebreaker's order
  const rows = acts().map((p) => ({ p, s: scoreFor(p.id), opened: (live.opened || []).includes(p.id) }))
    .filter((r) => r.opened)
    .sort((a, b) => { const x = val(a), y = val(b); return (x == null) - (y == null) || (x < y ? -1 : x > y ? 1 : 0) * resSort.dir || tbOrder(a, b) || perfNumber(a.p.id) - perfNumber(b.p.id); }); // no score yet: last
  const tbChip = (pid) => { const r = tbs[pid]; if (!r) return '';
    return `<span class="tb-chip${r.order[0] === pid ? ' win' : ''}" title="Tied on the final score; the audience's tiebreaker vote decided the order">⚖️ ${tbLabel(pid, r)}</span>`; };
  const th = (col, label) => `<th${resSort.col === col ? ` aria-sort="${resSort.dir > 0 ? 'ascending' : 'descending'}"` : ''}><button class="th-sort" data-sort="${col}">${label}${resSort.col === col ? (resSort.dir > 0 ? ' ▲' : ' ▼') : ''}</button></th>`;
  setHtml($('tab-results'), `
    <article class="card">
      <div class="toggles">
        <label class="switch"><input type="checkbox" id="lockToggle"${config.judgingLocked ? ' checked' : ''}> Lock judges' scores</label>
      </div>
      <p class="hint">Final = weighted average of each judge and the audience average (the audience counts as one judge, weight ${esc(config.audienceWeight ?? 1)}). Change weights in Judges.</p>
      ${tieCard()}
    </article>
    ${rows.length ? `<div class="table-wrap"><table class="results">
      <thead><tr>${th('num', '#')}${th('name', 'Singer')}${th('final', 'Final')}${th('aud', 'Audience')}${judges().map((j, i) => th(`j${i}`, esc(j.name))).join('')}</tr></thead>
      <tbody>${rows.map(({ p, s }) => `<tr>
        <td>${perfNumber(p.id)}</td><td><b>${esc(actName(p))}</b>${p.song ? `<div class="muted small">${esc(p.song)}</div>` : ''}</td>
        <td class="num strong">${fmt(s.final)}${s.complete ? '' : '*'}${tbChip(p.id)}</td>
        <td class="num">${fmt(s.audienceAvg)} <span class="muted small">(${s.audienceVotes})</span>${(() => { const n = commentsFor(p.id).length; return n ? ` <button class="btn sm ghost" data-comments="${esc(p.id)}" title="Audience comments">💬 ${n}</button>` : ''; })()}</td>
        ${s.judges.map((j) => `<td class="num" title="${esc(j.note)}">${fmtScore(j.score)}${j.note ? ' 📝' : ''}</td>`).join('')}
      </tr>`).join('')}</tbody></table></div>
      <p class="hint">* still waiting on a judge or the audience. Hover a judge's score to see their note; 💬 shows the audience's comments. Only you see these: the room never sees a score.</p>
      <button class="btn" id="csv">Download CSV</button>`
    : '<p class="hint">Scores show up here once singers have been on stage.</p>'}`);
}

$('tab-results').addEventListener('click', (e) => {
  const b = e.target.closest('[data-sort]');
  if (!b) return;
  const col = b.dataset.sort;
  // A new column starts with what's most useful: scores highest first, # and names in order
  resSort = resSort.col === col ? { col, dir: -resSort.dir } : { col, dir: col === 'num' || col === 'name' ? 1 : -1 };
  renderResults();
});
$('tab-results').addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 'lockToggle') setConfig({ judgingLocked: t.checked });
});
const commentsFor = (pid) => counted().filter((v) => v.pid === pid && (v.comment || '').trim())
  .map((v) => ({ name: audience.find((a) => a.id === v.uid)?.name || 'Someone', score: v.score, comment: v.comment.trim() }));
function openComments(pid) {
  const p = perfById(pid), list = commentsFor(pid);
  const wrap = document.createElement('div');
  wrap.className = 'crop-modal';
  wrap.innerHTML = `<div class="crop-box details-box" role="dialog" aria-modal="true" aria-label="Audience comments">
    <h3>${esc(p?.name || 'Singer')} <span class="muted small">${list.length} comment${list.length === 1 ? '' : 's'} from the audience</span></h3>
    <div class="d-body"><ul class="comment-list">${list.map((c) => `<li><b>${esc(c.name)}</b> <span class="muted small">gave ${c.score}</span><p>${esc(c.comment)}</p></li>`).join('')}</ul></div>
    <div class="actions d-actions"><span class="spacer"></span><button class="btn primary" data-close>Close</button></div></div>`;
  document.body.append(wrap);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-close]')) close(); });
}
$('tab-results').addEventListener('click', (e) => {
  const cb = e.target.closest('[data-comments]');
  if (cb) return openComments(cb.dataset.comments);
  if (e.target.id !== 'csv') return;
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const tbs = tbByPid(), place = Object.fromEntries(ranking().filter((r) => r.s.final != null).map((r, i) => [r.p.id, i + 1]));
  const head = ['Place', 'Singer', 'Song', 'Final', 'Tiebreaker', 'Audience average', 'Audience votes', ...judges().flatMap((j) => [j.name, `${j.name} note`]), 'Audience comments'];
  const lines = acts().filter((p) => (live.opened || []).includes(p.id)).map((p) => {
    const s = scoreFor(p.id);
    return [place[p.id] || '', actName(p), p.song, r2(s.final), tbs[p.id] ? tbLabel(p.id, tbs[p.id], true) : '', r2(s.audienceAvg), s.audienceVotes, ...s.judges.flatMap((j) => [j.score, j.note]),
      commentsFor(p.id).map((c) => `${c.name} (${c.score}): ${c.comment}`).join(' | ')].map(q).join(',');
  });
  const blob = new Blob([[head.map(q).join(','), ...lines].join('\n')], { type: 'text/csv' });
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: 'the-voice-ubco-results.csv' });
  a.click();
  URL.revokeObjectURL(a.href);
});

// ---------------------------------------------------------------- host: Audience tab
let audFilter = '', audSort = 'joined-desc', audMenu = null; // audMenu: whose ⋮ menu is open
let audWho = 'all'; // the switch over the list: all, audience or performers
// A–Z by name, numbers in order ("Test fan 2" before "Test fan 10")
const byName = (dir) => (a, b) => dir * String(a.name || '').localeCompare(String(b.name || ''), undefined, { numeric: true, sensitivity: 'base' });
const audAvg = (uid) => { const mine = votes.filter((v) => v.uid === uid); return mine.length ? mine.reduce((s, v) => s + v.score, 0) / mine.length : null; };
function renderAudience() {
  $('audCount').textContent = audience.length || '';
  const code = secret?.code || '';
  const list = audience
    .filter((a) => !audFilter || `${a.name} ${a.email}`.toLowerCase().includes(audFilter))
    .sort((a, b) => (b.joinedAt?.toMillis?.() || 0) - (a.joinedAt?.toMillis?.() || 0));
  // Join number: 1 = the first to check in (of those still here)
  const joinNo = new Map([...audience].sort((a, b) => (a.joinedAt?.toMillis?.() ?? Infinity) - (b.joinedAt?.toMillis?.() ?? Infinity)).map((a, i) => [a.id, i + 1]));
  const avgOf = new Map(list.map((a) => [a.id, audAvg(a.id)]));
  const byAvg = (dir) => (a, b) => (avgOf.get(a.id) == null) - (avgOf.get(b.id) == null) || dir * ((avgOf.get(a.id) ?? 0) - (avgOf.get(b.id) ?? 0)); // no votes go last
  if (audSort === 'joined-asc') list.sort((a, b) => joinNo.get(a.id) - joinNo.get(b.id));
  else if (audSort === 'joined-desc') list.sort((a, b) => joinNo.get(b.id) - joinNo.get(a.id));
  else if (audSort === 'avg-desc') list.sort(byAvg(-1));
  else if (audSort === 'avg-asc') list.sort(byAvg(1));
  else if (audSort === 'name-asc') list.sort(byName(1));
  else if (audSort === 'name-desc') list.sort(byName(-1));
  const voteCount = (uid) => votes.filter((v) => v.uid === uid).length;
  const top = `<article class="card">
      <div class="code-row">
        <div><span class="k">Venue code</span><div class="code">${esc(code || '····')}</div>
          ${rotating() ? '<div class="rotate-note">New code in <span data-rotate></span></div>' : ''}</div>
        <div class="actions">
          <button class="btn" id="newCode">New code now</button>
          <label class="switch"><input type="checkbox" id="joinToggle"${config.joinOpen ? ' checked' : ''}> Check-in open</label>
          <label class="switch"><input type="checkbox" id="rotateToggle"${secret?.rotate !== false ? ' checked' : ''}> Change it every</label>
          <label class="code-secs"><input id="codeSecs" type="number" inputmode="numeric" min="10" max="600" step="5" value="${codeSecs()}" aria-label="Seconds each code lasts"> seconds</label>
        </div>
      </div>
      <p class="hint">The code is only shown on the big screen and here. While check-in is open it changes ${everyText()}, so a code or link sent to someone who isn't here soon stops working (the previous code keeps working for ${Math.round(GRACE_MS_FN() / 1000)} more seconds after it changes).
      People who already checked in always stay in. The code only changes while this page or the big screen is open.</p>
      <p class="hint">Check-in link (it fills in the code): <a href="${esc(joinUrl(code))}" target="_blank">${esc(joinUrl(code))}</a></p>
    </article>`;
  const perf = performerVoters(voteCount);
  const audHtml = `${list.length ? `<ul class="people aud-people">${list.map((a) => `<li>
        <span class="join-no muted small">#${joinNo.get(a.id)}</span>
        <span class="who-name"><b>${esc(a.name)}${offChip(a.id)}</b><span class="muted small aud-email">${esc(a.email)}</span></span>
        <span class="aud-avg" title="Their average vote">${avgOf.get(a.id) == null ? '<span class="muted">–</span>' : L.fmt(avgOf.get(a.id))}</span>
        <button class="btn sm ghost" data-votes="${a.id}" aria-expanded="${audOpen.has(a.id)}">${voteCount(a.id)} vote${voteCount(a.id) === 1 ? '' : 's'} ${audOpen.has(a.id) ? '▴' : '▾'}</button>
        <span class="more-wrap">
          <button class="btn sm ghost more-btn" data-more="${a.id}" aria-label="More for ${esc(a.name)}" aria-expanded="${audMenu === a.id}">⋮</button>
          ${audMenu === a.id ? `<span class="more-menu" role="menu">
            <button class="btn sm ghost" role="menuitem" data-remove="${a.id}" title="Checks them out. They can check in again with the venue code.">Remove</button>
            <button class="btn sm ghost danger" role="menuitem" data-block="${a.id}" title="Checks them out and stops them checking in again">Block</button>
          </span>` : ''}
        </span>${audOpen.has(a.id) ? audVotes(a.id) : ''}
      </li>`).join('')}</ul>` : `<p class="hint">${audience.length ? 'Nobody matches.' : 'Nobody has checked in yet.'}</p>`}`;
  const perfHtml = perf.html || `<p class="hint">${perf.total ? 'Nobody matches.' : 'No performers have signed in yet.'}</p>`;
  const head = (t, n) => (audWho === 'all' ? `<h4 class="aud-head">${t} <span class="muted">${n}</span></h4>` : '');
  const body = `${audWho !== 'performers' ? `${head('Audience', audience.length)}${audHtml}` : ''}
    ${audWho !== 'audience' ? `<div class="aud-sec">${head('Performers', perf.total)}${perfHtml}</div>` : ''}
    ${audWho !== 'performers' ? blockedList() : ''}`;
  if (!$('audTop')) {
    $('tab-audience').innerHTML = `<div id="audTop"></div><article class="card">
      <div class="aud-who"><div class="seg" data-seg="audwho" role="group" aria-label="Whose votes to show"><span class="seg-pill" aria-hidden="true"></span>
        <button class="on" data-aud-who="all">All</button><button data-aud-who="audience">Audience <span class="seg-n" id="audWhoA"></span></button><button data-aud-who="performers">Performers <span class="seg-n" id="audWhoP"></span></button></div></div>
      <div class="filter aud-filter"><input id="audSearch" placeholder="Search by name or email" aria-label="Search audience by name or email">
        <select id="audSort" aria-label="Sort the audience">
          <option value="joined-desc">Join # (newest first)</option><option value="joined-asc">Join # (first to join first)</option>
          <option value="avg-desc">Average (highest first)</option><option value="avg-asc">Average (lowest first)</option>
          <option value="name-asc">Name (A–Z)</option><option value="name-desc">Name (Z–A)</option>
        </select></div><div id="audBody"></div></article>`;
  }
  setHtml($('audTop'), top);
  setHtml($('audBody'), body);
  $('audWhoA').textContent = audience.length; $('audWhoP').textContent = perf.total;
  placeSegs($('tab-audience'));
}

// Performers vote on the other singers from their own sign-in (and those votes count in the audience average):
// listed like the audience, in running order (or by average), with the same vote list
function performerVoters(voteCount) {
  const all = performers().map((p, i) => ({ p, n: i + 1, d: singerDetails[p.id] })).filter((r) => r.d?.uid)
    .map((r) => ({ ...r, id: r.d.uid, name: r.p.name || `${r.d.first || ''} ${r.d.last || ''}`.trim() || 'A singer', email: r.d.loginEmail || r.d.email || '' }));
  const rows = all.filter((r) => !audFilter || `${r.name} ${r.email}`.toLowerCase().includes(audFilter));
  if (!rows.length) return { html: '', total: all.length };
  const byAvg = (dir) => (a, b) => (audAvg(a.id) == null) - (audAvg(b.id) == null) || dir * ((audAvg(a.id) ?? 0) - (audAvg(b.id) ?? 0)); // no votes go last
  if (audSort === 'avg-desc') rows.sort(byAvg(-1)); else if (audSort === 'avg-asc') rows.sort(byAvg(1));
  else if (audSort === 'name-asc') rows.sort(byName(1)); else if (audSort === 'name-desc') rows.sort(byName(-1));
  return { total: all.length, html: `<ul class="people aud-people">${rows.map((r) => { const avg = audAvg(r.id), n = voteCount(r.id); return `<li>
      <span class="join-no muted small" title="Their place in the running order">${r.n}</span>
      <span class="who-name"><b>${esc(r.name)}${offChip(r.id)}</b><span class="muted small aud-email">${esc(r.email)}</span></span>
      <span class="aud-avg" title="Their average vote">${avg == null ? '<span class="muted">–</span>' : L.fmt(avg)}</span>
      <button class="btn sm ghost" data-votes="${esc(r.id)}" aria-expanded="${audOpen.has(r.id)}">${n} vote${n === 1 ? '' : 's'} ${audOpen.has(r.id) ? '▴' : '▾'}</button>
      ${audOpen.has(r.id) ? audVotes(r.id, r.p) : ''}</li>`; }).join('')}</ul>` };
}
// Host: one person's votes as a grid of tiles in running order (the bar under each score shows how high it is),
// with a dimmed "–" for anyone who has sung that they didn't vote on, then their comments.
// A performer's own act isn't shown (they can't vote on it).
const audOpen = new Set();
const offChip = (uid) => (ignoredVoters().includes(uid) ? ' <span class="off-chip" title="None of their votes count">Not counted</span>' : '');
function audVotes(uid, me = null) {
  const mine = new Map(votes.filter((v) => v.uid === uid).map((v) => [v.pid, v]));
  const ownAct = me ? (me.captain || me.id) : null;
  const sung = new Set(live.opened || []);
  const list = acts().map((p, i) => ({ p, n: i + 1, v: mine.get(p.id) })).filter((x) => x.p.id !== ownAct && (x.v || sung.has(x.p.id)));
  const gone = [...mine.values()].filter((v) => !perfById(v.pid)); // votes for a singer who was removed
  if (!list.length && !gone.length) return '<div class="vote-sheet muted small">No votes yet.</div>';
  const scores = [...mine.values()].map((v) => v.score);
  const missed = list.filter((x) => !x.v).length;
  const allOff = ignoredVoters().includes(uid);
  const offOne = [...mine.values()].filter((v) => !allOff && ignoredVotes().includes(`${v.pid}_${v.uid}`)).length;
  // Each vote: ✕ leaves it out of the scores, ↺ counts it again (while the whole person is left out, only the row's button applies)
  const tile = (name, n, v) => { const off = v && voteIgnored(v), id = v ? `${v.pid}_${v.uid}` : '';
    return `<div class="vs-tile${v ? '' : ' none'}${off ? ' off' : ''}${v?.comment ? ' has-c' : ''}"${v ? ` style="--v:${(v.score / 10).toFixed(2)}"` : ''} title="${esc(name)}${v ? `: ${v.score}${off ? ' (not counted)' : ''}` : ': no vote'}">
      <span class="vs-n">${n}</span><span class="vs-name">${esc(name)}</span>
      <span class="vs-score">${v ? v.score : '–'}</span>${v ? '<i class="vs-bar"></i>' : ''}
      ${v && !allOff ? `<button class="vs-x" data-vote-off="${esc(id)}" title="${off ? 'Count this vote again' : "Don't count this vote"}" aria-label="${off ? 'Count' : "Don't count"} their vote for ${esc(name)}">${off ? '↺' : '✕'}</button>` : ''}${v?.comment ? `<p class="vs-cmt">${esc(v.comment)}</p>` : ''}</div>`; };
  return `<div class="vote-sheet">
    <div class="vs-head"><p class="vs-sum">${scores.length} vote${scores.length === 1 ? '' : 's'}${scores.length ? ` · highest ${Math.max(...scores)} · lowest ${Math.min(...scores)}` : ''}${missed ? ` · missed ${missed}` : ''}${allOff ? ' · <b>none of them count</b>' : offOne ? ` · <b>${offOne} not counted</b>` : ''}</p>
      ${scores.length || allOff ? `<button class="btn sm ${allOff ? '' : 'ghost'}" data-voter-off="${esc(uid)}" title="${allOff ? 'Their votes count in the scores again' : "Their votes stay on their phone, but none of them count in the scores (tiebreaker picks too)"}">${allOff ? '↺ Count their votes again' : "Don't count any of their votes"}</button>` : ''}</div>
    <div class="vs-grid">${list.map((x) => tile(actName(x.p), x.n, x.v)).join('')}${gone.map((v) => tile('Removed singer', '', v)).join('')}</div>
  </div>`;
}

// Blocked people, with a way to let them back in
function blockedList() {
  const ids = secret?.banned || [];
  if (!ids.length) return '';
  const info = secret?.bannedInfo || {};
  return `<div class="blocked"><h4>Blocked (${ids.length})</h4><ul class="people">${ids.map((uid) => `<li>
      <span class="who-name"><b>${esc(info[uid]?.name || 'Unknown')}</b> <span class="muted small">${esc(info[uid]?.email || '')}</span></span>
      <button class="btn sm ghost" data-unblock="${esc(uid)}">Unblock</button></li>`).join('')}</ul></div>`;
}
$('tab-audience').addEventListener('click', async (e) => {
  const mb = e.target.closest('[data-more]');
  if (mb) { audMenu = audMenu === mb.dataset.more ? null : mb.dataset.more; renderAudience(); return; }
  if (audMenu && !e.target.closest('.more-menu')) { audMenu = null; renderAudience(); }
  const ob = e.target.closest('[data-vote-off], [data-voter-off]');
  if (ob) {
    const one = ob.dataset.voteOff, who = ob.dataset.voterOff;
    const [key, id, list] = one ? ['ignoredVotes', one, ignoredVotes()] : ['ignoredVoters', who, ignoredVoters()];
    fs.setDoc(fs.doc(db, 'voice', 'secret'), { [key]: list.includes(id) ? fs.arrayRemove(id) : fs.arrayUnion(id) }, { merge: true }).catch(fail("Couldn't change that"));
    return;
  }
  const wb = e.target.closest('[data-aud-who]');
  if (wb) { audWho = wb.dataset.audWho; segMove(wb); renderAudience(); return; }
  const vb = e.target.closest('[data-votes]');
  if (vb) { const id = vb.dataset.votes; audOpen.has(id) ? audOpen.delete(id) : audOpen.add(id); renderAudience(); return; }
  if (e.target.id === 'newCode') rotateCode(true);
  const { remove, block, unblock } = e.target.dataset || {};
  const uid = remove || block;
  if (uid) audMenu = null; // the menu closes once used (a removed person who checks in again starts with it closed)
  const a = uid && audience.find((x) => x.id === uid);
  if (remove) {
    if (!confirm(`Remove ${a?.name || 'this person'}? They're checked out and their votes stop counting. They can check in again with the venue code, and their votes count again if they do.`)) return;
    try { await fs.deleteDoc(fs.doc(db, 'voiceAudience', uid)); } catch (err) { fail("Couldn't remove them")(err); }
  } else if (block) {
    if (!confirm(`Block ${a?.name || 'this person'}? They're checked out, their votes stop counting, and they can't check in again (you can unblock them below).`)) return;
    try {
      await fs.setDoc(fs.doc(db, 'voice', 'secret'),
        { banned: fs.arrayUnion(uid), bannedInfo: { [uid]: { name: a?.name || '', email: a?.email || '' } } }, { merge: true });
      await fs.deleteDoc(fs.doc(db, 'voiceAudience', uid));
    } catch (err) { fail("Couldn't block them")(err); }
  } else if (unblock) {
    try {
      await fs.updateDoc(fs.doc(db, 'voice', 'secret'), { banned: fs.arrayRemove(unblock), [`bannedInfo.${unblock}`]: fs.deleteField() });
    } catch (err) { fail("Couldn't unblock them")(err); }
  }
});
$('tab-audience').addEventListener('change', (e) => {
  if (e.target.id === 'audSort') { audSort = e.target.value; renderAudience(); return; }
  if (e.target.id === 'joinToggle') setConfig({ joinOpen: e.target.checked });
  if (e.target.id === 'codeSecs') {
    const n = Math.round(Number(e.target.value));
    if (!(n >= 10 && n <= 600)) { notice('Pick between 10 and 600 seconds.', 'err'); e.target.value = codeSecs(); return; }
    setConfig({ codeSecs: n });
  }
  if (e.target.id === 'rotateToggle') {
    fs.setDoc(fs.doc(db, 'voice', 'secret'), { rotate: e.target.checked }, { merge: true }).catch(fail("Couldn't save"));
  }
});
$('tab-audience').addEventListener('input', (e) => {
  if (e.target.id !== 'audSearch') return;
  audFilter = e.target.value.trim().toLowerCase();
  renderAudience();
});

// ---------------------------------------------------------------- host: Singers, Judges and Setup tabs
let draft = null, draftDirty = false, setupStatus = '';
function draftFromConfig() {
  return {
    performers: performers().map((p) => { const [first, last] = splitName(p.name); return { ...p, first: p.first ?? first, last: p.last ?? last, email: singerAccessLoaded ? singerEmailFor(p.id) : undefined }; }),
    judges: judges().length ? judges().map((j) => ({ ...j, id: judgeId(j) })) : [1, 2, 3, 4].map((n) => ({ id: newId(), name: `Judge ${n}`, email: '', weight: 1 })),
    audienceWeight: config.audienceWeight ?? 1,
    instagram: config.instagram ?? 'karaokeclub_suo',
    prizeTitle: config.prizeTitle ?? '',
    showAt: localInputValue(showMs()),
    doorsAt: localInputValue(config.doorsAt?.toMillis?.() ?? null),
    prizes: [0, 1, 2].map((k) => ({ name: config.prizes?.[k]?.name || '' })),
    singerInfo: singerInfoText(),
    slideSecs: Object.fromEntries([['all', slideAll()], ...SLIDES.map(([id]) => [id, config.slideSecs?.[id] ?? ''])]),
    slideOff: [...(config.slideOff || [])],
    sponsors: (config.sponsors || []).map((x) => ({ ...x })),
    thanks: (config.thanks || []).map((x) => ({ ...x })),
    finThanks: (config.finThanks || []).map((x) => ({ ...x })),
  };
}
// ---- hosts (main host only): saved straight away, not with Save setup
let hostStatus = '';
async function setHosts(emails, msg) {
  try {
    // with the copy of the club's admins and owner the Storage rules use (misc/firestore.rules checks it's right)
    await fs.setDoc(fs.doc(db, 'voice', 'hosts'), { emails, ...(clubAdmins ? adminsWrite(clubAdmins).voice : {}) }, { merge: true });
    hostStatus = msg;
  } catch (err) { hostStatus = `Couldn't save hosts: ${err.code || err.message}`; }
  redrawSetup(); render();
}
$('tab-setup').addEventListener('submit', (e) => {
  if (!e.target.matches('[data-host-add]')) return;
  e.preventDefault();
  const em = $('hostEmail').value.trim().toLowerCase();
  const list = hostEmails || [];
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { hostStatus = 'That doesn\'t look like an email.'; return redrawSetup(), render(); }
  if (em === myEmail() || list.includes(em)) { hostStatus = `${em} is already a host.`; return redrawSetup(), render(); }
  if (judges().some((j) => j.email === em)) { hostStatus = `${em} is a judge. Remove them from the judges first.`; return redrawSetup(), render(); }
  setHosts([...list, em], `✓ ${em} is now a host`);
});
$('tab-setup').addEventListener('click', (e) => {
  const b = e.target.closest('[data-host-del]');
  if (!b) return;
  const em = b.dataset.hostDel;
  if (confirm(`Remove ${em} as a host?`)) setHosts((hostEmails || []).filter((x) => x !== em), `✓ ${em} is no longer a host`);
});

// ---- performers and judges: drag the grip to change the order (mouse or touch), or focus it and use the arrow keys
const GRIP = '<svg viewBox="0 0 12 18" width="12" height="18" aria-hidden="true">' + [3, 9].flatMap((x) => [3, 9, 15].map((y) => `<circle cx="${x}" cy="${y}" r="1.6"/>`)).join('') + '</svg>';
const TRASH = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>';
let dragRow = null; // set while a row is being dragged, so redraws wait
const DRAG_TAB = { performers: 'tab-singers', judges: 'tab-judges' };
function moveRow(kind, from, to) {
  const arr = draft[kind];
  if (from === to || to < 0 || to >= arr.length) return;
  const [p] = arr.splice(from, 1);
  arr.splice(to, 0, p);
  draftDirty = true; setupStatus = '';
  redrawSetup();
  $(DRAG_TAB[kind]).querySelector(`[data-drag="${to}"]`)?.focus();
}
// Only the draggable rows (the judges list ends with the fixed Audience row)
const dragRows = (list) => [...list.children].filter((r) => r.hasAttribute('data-row'));
function renumberRows(list) { let k = 0; dragRows(list).forEach((li) => { const n = li.querySelector('.order-num'); if (n && n.textContent !== '+') n.textContent = ++k; }); } // a teammate (+) shares their captain's number
function startRowDrag(e, handle) {
  const li = handle.closest('li'), list = li.parentElement, kind = handle.dataset.kind || 'performers';
  const rows = dragRows(list);
  const from = rows.indexOf(li);
  const startY = e.clientY;
  const rects = rows.map((r) => r.getBoundingClientRect());
  let to = from;
  dragRow = li;
  li.classList.add('dragging');
  handle.setPointerCapture(e.pointerId);
  const move = (ev) => {
    const dy = ev.clientY - startY;
    li.style.transform = `translateY(${dy}px)`;
    // Where the row's centre now sits among the others
    const mid = rects[from].top + rects[from].height / 2 + dy;
    to = rects.filter((rc, k) => k !== from && mid > rc.top + rc.height / 2).length;
    const h = rects[from].height + 8;
    rows.forEach((r, k) => {
      if (k === from) return;
      const shift = from < to && k > from && k <= to ? -h : from > to && k >= to && k < from ? h : 0;
      r.style.transform = shift ? `translateY(${shift}px)` : '';
    });
    rows.forEach((r, k) => { const n = r.querySelector('.order-num'); if (!n) return;
      n.textContent = k === from ? to + 1 : (from < to && k > from && k <= to ? k : from > to && k >= to && k < from ? k + 2 : k + 1); });
  };
  const end = () => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    rows.forEach((r) => { r.style.transform = ''; });
    li.classList.remove('dragging');
    dragRow = null;
    if (to !== from) moveRow(kind, from, to); else renumberRows(list);
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}
for (const tab of Object.values(DRAG_TAB)) {
  $(tab).addEventListener('pointerdown', (e) => {
    const h = e.target.closest('[data-drag]');
    if (!h || e.button !== 0) return;
    e.preventDefault();
    startRowDrag(e, h);
  });
  $(tab).addEventListener('keydown', (e) => {
    const h = e.target.closest('[data-drag]');
    if (!h || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    e.preventDefault();
    const i = Number(h.dataset.drag);
    moveRow(h.dataset.kind || 'performers', i, i + (e.key === 'ArrowUp' ? -1 : 1));
  });
}

function flagButton(p, i) {
  const f = performerFlag(p);
  const tip = p.flag === 'none' ? 'No flag' : p.flag ? countries().find((c) => c.code === p.flag)?.name || p.flag : f ? 'Flag guessed from the hometown' : 'Pick a flag';
  return `<button class="flag-btn${p.flag ? '' : ' auto'}" data-flag-pick="${i}" title="${esc(tip)}" aria-label="Flag: ${esc(tip)}">${f || '<span>Flag</span>'}</button>`;
}
// Setup → Performers: a random running order grouped by each singer's "when do you want to perform?" answer (show-logic.js).
// A duo goes by its captain's answer and its teammate stays right after them. Song times come from the Show order tab.
function shuffleByPreference() {
  const capOf = (p) => (p.captain ? draft.performers.find((x) => x.id === p.captain && !x.captain) : null);
  const heads = draft.performers.filter((p) => !capOf(p));
  if ((live.opened || []).length && !confirm('The show has started. Shuffle the running order anyway?')) return;
  const order = L.preferenceOrder(heads.map((p) => ({ id: p.id, timing: singerDetails[p.id]?.timing, secs: L.songSecs(showOrder(), p.id).secs })));
  const byId = new Map(draft.performers.map((p) => [p.id, p]));
  const next = order.flatMap((id) => [byId.get(id), ...draft.performers.filter((x) => capOf(x)?.id === id)]);
  draft.performers = [...next, ...draft.performers.filter((p) => !next.includes(p))];
  const n = [0, 0, 0, 0];
  for (const p of heads) n[L.timingGroup(singerDetails[p.id]?.timing)]++;
  draftDirty = true;
  setupStatus = `🔀 Shuffled: ${n[1]} near the beginning, ${n[2]} in the middle, ${n[3]} near the end, ${n[0]} no preference. Save setup to keep it.`;
  redrawSetup();
}
function renderSetup() {
  if (!draft || !draftDirty) draft = draftFromConfig();
  const totalW = draft.judges.reduce((s, j) => s + (Number(j.weight) || 0), 0) + (Number(draft.audienceWeight) || 0);
  const pct = (w) => (totalW ? `${Math.round(((Number(w) || 0) / totalW) * 100)}%` : '–');
  const saveBar = `<div class="actions sticky-save">
      <button class="btn primary" data-setup="save">Save setup</button>
      ${draftDirty ? '<button class="btn ghost" data-setup="discard">Discard changes</button>' : ''}
      <span class="save-status" role="status">${esc(setupStatus)}</span>
    </div>`;
  const changes = notes.filter((n) => n.from === 'singer' && !n.seen).sort((a, b) => noteMs(b) - noteMs(a));
  const who = (pid) => { const p = perfById(pid), d = singerDetails[pid]; return p?.name || `${d?.first || ''} ${d?.last || ''}`.trim() || 'A singer'; };
  // Duos: a teammate sits under their captain, numbered with them (+)
  const teamOf = (p) => (p.captain ? draft.performers.find((x) => x.id === p.captain && !x.captain) : null);
  const actNum = (i) => draft.performers.slice(0, i + 1).filter((x) => !teamOf(x)).length;
  const teamCount = draft.performers.filter(teamOf).length;
  const lk = lockAt(), localVal = lk ? new Date(lk - new Date(lk).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
  setHtml($('tab-singers'), `
    ${changes.length ? `<article class="card changes-card">
      <h3>🔔 Singer changes <span class="muted small">${changes.length} new</span></h3>
      <ul class="change-list">${changes.map((n) => `<li>
        <span class="change-what"><b>${esc(who(n.pid))}</b> changed ${esc(listLabels(n.fields || []))}</span>
        <span class="muted small">${esc(whenText(noteMs(n)))}</span>
        ${singerDetails[n.pid] ? `<button class="btn sm" data-details="${esc(n.pid)}" data-hl="${esc((n.fields || []).join(','))}">Details</button>` : ''}
        <button class="btn sm ghost" data-note-dismiss="${esc(n.id)}">Dismiss</button></li>`).join('')}</ul>
      ${changes.length > 1 ? '<button class="btn sm ghost" data-note-dismiss="all">Dismiss all</button>' : ''}
    </article>` : ''}
    <article class="card">
      <h3>Performers <span class="muted small">in running order · ${draft.performers.length} singer${draft.performers.length === 1 ? '' : 's'}${teamCount ? `, ${teamCount} of them teammate${teamCount === 1 ? '' : 's'} in a duo` : ''}</span></h3>
      <div class="lock-row">
        <label>Singers can change their details until <input type="datetime-local" id="singerLock" value="${localVal}"></label>
        <button class="btn sm" data-lock="save">Save date</button>${lk ? '<button class="btn sm ghost" data-lock="clear">No deadline</button>' : ''}
        <span class="muted small">${lk ? (singerLocked() ? `🔒 Locked since ${esc(whenText(lk))}` : `Open until ${esc(whenText(lk))}`) : 'No deadline: singers can change their details any time.'}</span>
      </div>
      <p class="hint">Tap <b>+ Photo</b> to add a picture. Photos save right away and show on the big screen, on phones and for the judges.
        Add a singer's Google email and they can sign in, fill in the sign-up form and vote on the other singers. <b>✓ Details</b> shows what they filled in.
        A duo's team captain enters their teammate's email on their form, which adds the teammate here (🤝) right after them: they count as a singer, but only the captain's act is voted on and scored.</p>
      ${draft.performers.filter((x) => !teamOf(x)).length > 1 ? `<div class="shuffle-row"><button class="btn sm" data-setup="shuffle">🔀 Randomize order</button>
        <span class="muted small">Shuffles by when each singer asked to perform: near the beginning, then half the "don't care" singers, the middle, the other half (about the same total song time), then near the end. No answer counts as "don't care". Duos stay together. Save setup to keep it.</span></div>` : ''}
      ${singerAccessErr ? `<p class="notice">Singer emails can't load (${esc(singerAccessErr)}). Have the new Firestore rules been published?</p>` : ''}
      <ol class="edit-list perf-list">${draft.performers.map((p, i) => `<li data-row="${i}"${perfOpen.has(p.id) ? ' class="open"' : ''}>
        <button class="drag-handle" data-drag="${i}" data-kind="performers" title="Drag to reorder (or use the arrow keys)" aria-label="Move ${esc(p.name || 'performer')}: drag, or press the up and down arrow keys">${GRIP}</button>
        <span class="order-num" aria-hidden="true">${teamOf(p) ? '+' : actNum(i)}</span>
        <span class="perf-sum"><button class="perf-sum-name" data-perf-open="${esc(p.id)}" aria-expanded="${perfOpen.has(p.id)}">${esc([p.first, p.last].filter(Boolean).join(' ') || p.name || 'New performer')} <span aria-hidden="true">${perfOpen.has(p.id) ? '▴' : '▾'}</span></button>${detailsChip(p)}${teamOf(p) ? `<span class="team-chip" title="Sings with their team captain. Counts as a singer; only the captain's act is voted on and scored.">🤝 Teammate of ${esc(teamOf(p).name || 'their captain')}</span>` : ''}</span>
        <span class="photo-slot"><button class="photo-btn" data-photo="${p.id}" title="${photo(p.id) ? 'Change photo' : 'Add a photo'}">${photo(p.id) ? `<img src="${photo(p.id)}" alt="">` : '<span>+ Photo</span>'}</button>${photo(p.id) ? `<button class="photo-del" data-photo-del="${p.id}" title="Remove photo" aria-label="Remove photo">✕</button>` : ''}</span>
        <div class="perf-fields">
          <div class="perf-line">
            <input data-k="performers" data-i="${i}" data-f="first" value="${esc(p.first || '')}" placeholder="First name" maxlength="30" aria-label="First name">
            <input data-k="performers" data-i="${i}" data-f="last" value="${esc(p.last || '')}" placeholder="Last name" maxlength="30" aria-label="Last name">
            <input class="perf-email" data-k="performers" data-i="${i}" data-f="email" value="${esc(p.email || '')}" type="email" placeholder="Google email (lets them sign in)" maxlength="120" aria-label="Singer's Google email"${p.email === undefined ? ' disabled' : ''} title="Optional. With an email, the singer can sign in, fill in their details and vote on the other singers.">
            ${detailsChip(p)}
          </div>
          <div class="perf-line">
            <input data-k="performers" data-i="${i}" data-f="song" value="${esc(p.song || '')}" placeholder="Song" maxlength="80" aria-label="Song">
            <input data-k="performers" data-i="${i}" data-f="artist" value="${esc(p.artist || '')}" placeholder="Original artist" maxlength="60" aria-label="Original artist">
            <input data-k="performers" data-i="${i}" data-f="hometown" value="${esc(p.hometown || '')}" placeholder="Hometown, e.g. Penticton, BC" maxlength="60" aria-label="Hometown">
            ${flagButton(p, i)}
          </div>
        </div>
        <button class="btn sm ghost trash" data-del="performers" data-i="${i}" title="Delete" aria-label="Delete ${esc(p.name || 'performer')}">${TRASH}</button>
      </li>`).join('')}</ol>
      <div class="actions"><button class="btn" data-add="performers">+ Add performer</button>
        <button class="btn" data-setup="import"${singerAccessLoaded ? '' : ' disabled title="Singer emails haven\'t loaded"'}>Import emails</button></div>
    </article>
    ${saveBar}`);
  setHtml($('tab-judges'), `
    <article class="card">
      <h3>Judges and weights</h3>
      <p class="hint">Judges sign in with Google using the email you put here. Weight is how much each one counts. The audience's average counts as one more judge. Title and logo are for the "Introducing your judges" slides.</p>
      <ol class="edit-list judges perf-list">${draft.judges.map((j, i) => `<li data-row="${i}"${perfOpen.has(j.id) ? ' class="open"' : ''}>
        <button class="drag-handle" data-drag="${i}" data-kind="judges" title="Drag to reorder (or use the arrow keys). This is the order they're introduced in." aria-label="Move ${esc(j.name || 'judge')}: drag, or press the up and down arrow keys">${GRIP}</button>
        <span class="order-num" aria-hidden="true">${i + 1}</span>
        <span class="perf-sum"><button class="perf-sum-name" data-perf-open="${esc(j.id)}" aria-expanded="${perfOpen.has(j.id)}">${esc(j.name || 'New judge')} <span aria-hidden="true">${perfOpen.has(j.id) ? '▴' : '▾'}</span></button></span>
        <span class="photo-slot"><button class="photo-btn" data-photo="${j.id}" title="${photo(j.id) ? 'Change photo' : 'Add a photo'}">${photo(j.id) ? `<img src="${photo(j.id)}" alt="">` : '<span>+ Photo</span>'}</button>${photo(j.id) ? `<button class="photo-del" data-photo-del="${j.id}" title="Remove photo" aria-label="Remove photo">✕</button>` : ''}</span>
        <input data-k="judges" data-i="${i}" data-f="name" value="${esc(j.name)}" placeholder="Name (optional)" maxlength="40" aria-label="Judge ${i + 1} name">
        <input data-k="judges" data-i="${i}" data-f="email" value="${esc(j.email)}" placeholder="Google email" type="email" maxlength="120" aria-label="Judge ${i + 1} email">
        <input data-k="judges" data-i="${i}" data-f="title" value="${esc(j.title || '')}" placeholder="Title, e.g. VP Events, SUO Music Club" maxlength="60" title="Shown under their name when they're introduced" aria-label="Judge ${i + 1} title">
        <span class="photo-slot"><button class="photo-btn logo jlogo" data-photo="${j.id}-logo" title="${photo(`${j.id}-logo`) ? 'Change logo' : 'Add a logo shown next to their name when they are introduced (optional)'}">${photo(`${j.id}-logo`) ? `<img src="${photo(`${j.id}-logo`)}" alt="">` : '<span>+ Logo</span>'}</button>${photo(`${j.id}-logo`) ? `<button class="photo-del" data-photo-del="${j.id}-logo" title="Remove logo" aria-label="Remove logo">✕</button>` : ''}</span>
        <span class="walkon-slot">${walkonButtons(j.id)}</span>
        <label class="w">Weight <input data-k="judges" data-i="${i}" data-f="weight" value="${esc(j.weight)}" type="number" min="0" step="0.5"></label>
        <span class="pct">${pct(j.weight)}</span>
        <button class="btn sm ghost trash" data-del="judges" data-i="${i}" title="Delete" aria-label="Delete ${esc(j.name || 'judge')}">${TRASH}</button>
      </li>`).join('')}
      <li class="aud-row"><span class="who-name"><b>Audience</b> <span class="muted small">average of every vote</span></span>
        <label class="w">Weight <input data-k="audienceWeight" value="${esc(draft.audienceWeight)}" type="number" min="0" step="0.5"></label>
        <span class="pct">${pct(draft.audienceWeight)}</span><span class="spacer"></span></li>
      </ol>
      <button class="btn" data-add="judges">+ Add judge</button>
    </article>
    ${saveBar}`);
  setHtml($('tab-setup'), `
    ${isMainHost() ? `<article class="card">
      <h3>Hosts</h3>
      <p class="hint">People who can run the show with you: everything you can do here, from the Live tab to the big screen, except change this list. They sign in with Google using this email.</p>
      <ul class="edit-list host-list">${(hostEmails || []).map((em) => `<li><span class="host-email">${esc(em)}</span>
        <button class="btn sm ghost trash" data-host-del="${esc(em)}" title="Remove host" aria-label="Remove ${esc(em)} as a host">${TRASH}</button></li>`).join('')
        || '<li class="muted small">No other hosts yet.</li>'}</ul>
      <form class="host-add" data-host-add><input type="email" id="hostEmail" placeholder="name@gmail.com" maxlength="120" aria-label="New host's email"><button class="btn">+ Add host</button></form>
      ${hostStatus ? `<p class="small muted">${esc(hostStatus)}</p>` : ''}
    </article>` : ''}
    <article class="card">
      <h3>The show</h3>
      <p class="hint">When the show starts. Before then, singers, judges and the audience see a countdown when they sign in, and so does the big screen.</p>
      <label class="w show-at">Show starts <input type="datetime-local" data-k="showAt" value="${esc(draft.showAt || '')}"></label>
      <label class="w show-at">Doors open <input type="datetime-local" data-k="doorsAt" value="${esc(draft.doorsAt || '')}"></label>
      <p class="hint">The poster shows both times, and the countdowns say “Doors open in” until the doors open. Leave doors empty to count straight to the show.</p>
    </article>
    <article class="card">
      <h3>Pre-show slides</h3>
      <p class="hint">Before the show (when nobody's on stage), the big screen cycles through these slides in this order, with the check-in QR code always in the corner. A slide with nothing on it yet is skipped. Leave a slide's seconds empty to use the usual length.</p>
      <label class="w slide-all">Each slide shows for <input type="number" inputmode="numeric" min="3" max="600" data-k="slideAll" value="${esc(draft.slideSecs.all)}" aria-label="Usual slide length in seconds"> seconds</label>
      <ul class="edit-list slide-list">${SLIDES.map(([id, label], i) => `<li>
        <label class="switch"><input type="checkbox" data-k="slideOn" data-f="${id}"${draft.slideOff.includes(id) ? '' : ' checked'}> <span>${i + 1}. ${esc(label)}</span></label>
        <span class="muted small slide-note">${esc(slideNote(id))}</span>
        <label class="w slide-secs"><input type="number" inputmode="numeric" min="3" max="600" data-k="slideSecs" data-f="${id}" value="${esc(draft.slideSecs[id] ?? '')}" placeholder="${esc(draft.slideSecs.all)}" aria-label="${esc(label)}: seconds"> s</label>
      </li>`).join('')}</ul>
      <h4 class="sub-head">Brought to you by</h4>
      <p class="hint">Sponsor logos for slide 2, each cropped to a circle. The name is only for you.</p>
      <ul class="edit-list">${draft.sponsors.map((x, i) => `<li>${photoSlot(`sp-${x.id}`, 'Logo')}
        <input data-k="sponsors" data-i="${i}" data-f="name" value="${esc(x.name || '')}" placeholder="Sponsor name" maxlength="60" aria-label="Sponsor name">
        <button class="btn sm ghost trash" data-del="sponsors" data-i="${i}" title="Remove" aria-label="Remove this sponsor">${TRASH}</button></li>`).join('')}</ul>
      <div class="actions"><button class="btn sm" data-add="sponsors">+ Add a sponsor logo</button></div>
      <h4 class="sub-head">Special thanks</h4>
      <p class="hint">Slide 6: a column each, like "PRIZES · Provided by: [logo]". Picture and logo are cropped to circles.</p>
      <ul class="edit-list thx-list">${draft.thanks.map((x, i) => `<li>${photoSlot(`th-${x.id}`, 'Picture')}
        <input data-k="thanks" data-i="${i}" data-f="what" value="${esc(x.what || '')}" placeholder="${['Prizes', 'Food', 'Drinks'][i % 3]}" maxlength="24" aria-label="What they provided">
        ${photoSlot(`th-${x.id}-logo`, 'Logo')}
        <input data-k="thanks" data-i="${i}" data-f="by" value="${esc(x.by || '')}" placeholder="Who (only for you)" maxlength="60" aria-label="Who provided it">
        <button class="btn sm ghost trash" data-del="thanks" data-i="${i}" title="Remove" aria-label="Remove this thank-you">${TRASH}</button></li>`).join('')}</ul>
      <div class="actions"><button class="btn sm" data-add="thanks">+ Add a thank-you</button></div>
    </article>
    <article class="card">
      <h3>Big screen</h3>
      <p class="hint">Shown along the bottom of each singer's slide: "FOLLOW [logo] : @handle". The SUO Karaoke Club logo is built in; upload a different one here only if you want to replace it.</p>
      <ul class="edit-list"><li class="screen-row">
        <span class="photo-slot"><button class="photo-btn logo" data-photo="logo" title="${photo('logo') ? 'Change logo' : 'Replace the club logo'}">${photo('logo') ? `<img src="${photo('logo')}" alt="">` : '<img src="img/kc-logo-wide-red.png" alt="">'}</button>${photo('logo') ? '<button class="photo-del" data-photo-del="logo" title="Remove logo" aria-label="Remove logo">✕</button>' : ''}</span>
        <label class="w grow">Instagram @<input data-k="instagram" value="${esc(draft.instagram)}" placeholder="karaokeclub_suo" maxlength="40"></label>
      </li></ul>
    </article>
    <article class="card">
      <h3>Prize pool</h3>
      <p class="hint">The prizes for the <b>Prize pool slide</b> (a button on the Live tab), and the pictures on the 3rd, 2nd and 1st place slides of the results finale. Everything is optional: without a trophy picture the screen draws a gold, silver or bronze one. PNGs with see-through backgrounds look best.</p>
      <label class="w prize-title">Slide title<input data-k="prizeTitle" value="${esc(draft.prizeTitle)}" placeholder="Prize pool:" maxlength="40"></label>
      <ul class="edit-list">${[1, 2, 3].map((n) => `<li class="screen-row prize-row"><b class="place-k">${PLACE[n]}</b>
        <input data-k="prizes" data-i="${n - 1}" data-f="name" value="${esc(draft.prizes[n - 1].name)}" placeholder="${['Nintendo Switch 2', 'AirPods Pro', 'Soundcore speaker'][n - 1]}" maxlength="50" aria-label="${PLACE[n]} place prize">
        ${[['trophy', 'Trophy'], ['prize', 'Prize']].map(([kind, label]) => { const id = `${kind}${n}`; return `<span class="photo-slot"><button class="photo-btn logo" data-photo="${id}" title="${photo(id) ? `Change ${label.toLowerCase()} picture` : `Add a ${label.toLowerCase()} picture`}">${photo(id) ? `<img src="${photo(id)}" alt="">` : `<span>+ ${label}</span>`}</button>${photo(id) ? `<button class="photo-del" data-photo-del="${id}" title="Remove" aria-label="Remove">✕</button>` : ''}</span>`; }).join('')}
      </li>`).join('')}</ul>
    </article>
    <article class="card">
      <h3>Results finale: special thanks</h3>
      <p class="hint">Straight after "Results coming shortly": the screen says "But first, some special thanks", then each click stomps in the next one. A title is needed; the circle picture and the line under it are optional. They're locked in when you start the finale.</p>
      <ul class="edit-list thx-list ft-list">${draft.finThanks.map((x, i) => `<li>${photoSlot(`ft-${x.id}`, 'Picture')}
        <input data-k="finThanks" data-i="${i}" data-f="title" value="${esc(x.title || '')}" placeholder="${['Mike Ouellet', 'UBCO Students\' Union'][i % 2]}" maxlength="50" aria-label="Title">
        <input data-k="finThanks" data-i="${i}" data-f="sub" value="${esc(x.sub || '')}" placeholder="${['for providing an amazing venue!', 'for the sound system'][i % 2]}" maxlength="80" aria-label="Line under the title (optional)">
        <button class="btn sm ghost trash" data-del="finThanks" data-i="${i}" title="Remove" aria-label="Remove this special thanks">${TRASH}</button></li>`).join('')}</ul>
      <div class="actions"><button class="btn sm" data-add="finThanks">+ Add a special thanks</button></div>
      <h4 class="sub-head">Winner's song</h4>
      <p class="hint">Plays on the big screen the moment 1st place is revealed (set its volume in Audio balance).</p>
      <div class="actions">${secret?.winnerSong?.url ? `<span class="muted small">♪ ${esc(secret.winnerSong.name || 'Song uploaded')}</span>` : '<span class="muted small">♪ Celebration (built in)</span>'}
        <button class="btn sm" data-setup="winner-song"${winnerUp ? ' disabled' : ''}>${winnerUp ? `Uploading… ${winnerUp}` : secret?.winnerSong?.url ? 'Replace the song' : 'Use a different song'}</button>
        ${secret?.winnerSong?.url ? '<button class="btn sm ghost" data-setup="winner-song-del">Back to Celebration</button>' : ''}</div>
    </article>
    <article class="card">
      <h3>Singer sign-up form</h3>
      <p class="hint">The info at the top of the form singers fill in the first time they sign in. A line that's just <code>[judges]</code> becomes the list of judges and their titles; <code>## </code> starts a heading, <code>- </code> a bullet, <code>**bold**</code> is bold and <code>__underline__</code> is underlined.</p>
      <textarea data-k="singerInfo" rows="14" aria-label="Sign-up form info">${esc(draft.singerInfo)}</textarea>
      <div class="actions"><button class="btn sm" data-setup="form-preview">Preview the sign-up form</button><button class="btn sm ghost" data-setup="info-reset">Put back the original text</button></div>
    </article>
    <article class="card">
      <h3>Page version</h3>
      <p class="hint">Shows which version of this page your browser is running, under Host and Sign out. If it's lower than the one Claude says a change is in, reload. Only you see it, and only on this browser.</p>
      <label class="switch"><input type="checkbox" id="showVersion"${versionOn() ? ' checked' : ''}> Show "Current Version: V${esc(PAGE_VERSION)}"</label>
    </article>
    <article class="card">
      <h3>Music on the big screen</h3>
      <p class="hint">Plays from the Music app on the Mac that runs the big screen. While a song is playing, the screen shows a "Now playing" card, and the Live tab gets <b>Skip song</b> and <b>Fade out music</b> buttons. If the helper was started before v261, stop it (Ctrl+C) and paste the command again to get Skip song. Before the show, open Terminal on that Mac and paste:</p>
      <pre class="cmd"><code>${esc(helperCmd())}</code></pre>
      <p class="hint">Leave that window open during the show. The first time, macOS asks to let Terminal control Music (click OK), and the browser may ask to allow access to your local network or apps on this device (allow it). In Brave, if it never asks: click the lion icon in the address bar on the big screen and turn Shields off for this site, then reload.</p>
      <p class="hint"><b>KaraFun</b>: the same helper gives the Live tab KaraFun buttons: <b>Show KaraFun</b> / <b>Back to the show</b> (swaps which app is in front on the big screen; opening voting swaps back by itself), <b>Play</b>, <b>Pause</b>, <b>Next song</b>, and <b>Queue</b> the singer's song with their name, key and tempo. It works KaraFun's menus and windows the way you would: queueing a song brings KaraFun to the front for about a second to click it, so don't touch that Mac's mouse or keyboard for about 5 seconds after pressing Queue. Once, switch on Terminal in System Settings → Privacy &amp; Security → Accessibility (and Screen &amp; System Audio Recording, so that when a song only has community versions it can pick the purple KaraFun Studio one), and keep KaraFun's Playback → Ask Options ticked. Put KaraFun (or its second-screen window) fullscreen on the big screen next to the browser. To try it from Terminal: <code>python3 ~/Downloads/now-playing.py --karafun queue "Bohemian Rhapsody" "Queen" "Your name"</code></p>
      <p class="music-status">${(() => { const m = musicStatus(); return !m ? 'Status: open the big screen on that Mac to check.' : m.helper ? `Status: ✓ connected${m.playing ? `, playing “${esc(m.title)}”` : ''}` : "Status: the big screen is open, but the helper isn't running."; })()}</p>
    </article>
    <article class="card">
      <h3>Backup</h3>
      <p class="hint"><b>Download backup</b> saves everything to one file: setup, singers, judges, sponsors, every photo, sign-up forms, check-ins, votes and judge scores. Keep it somewhere safe (it has students' details in it).
        <b>Restore from backup</b> puts back the setup, photos, singers' emails and sign-up forms from such a file. Check-ins, votes and scores stay in the file as a record but aren't put back. Backing tracks are kept as links, not the audio.</p>
      <div class="actions"><button class="btn" id="backupDl">Download backup</button><button class="btn ghost" id="backupUp">Restore from backup…</button>
        <input type="file" id="backupFile" accept="application/json,.json" hidden></div>
      ${backupStatus ? `<p class="hint" role="status">${esc(backupStatus)}</p>` : ''}
    </article>
    ${saveBar}
    <article class="card danger-zone">
      <h3>Reset</h3>
      ${config.testData ? '<p class="notice">Test data is loaded: test singers, judges, check-ins and scores.</p>' : ''}
      <p class="hint">Use this after a rehearsal. It deletes every audience vote and judge score, and clears the stage and the results finale. Performers and judges stay.</p>
      <label class="switch"><input type="checkbox" id="resetAudience"> Also remove everyone who checked in</label>
      <div class="actions"><button class="btn danger" id="resetAll">Reset votes and scores</button></div>
      <p class="hint">To practise the show: <b>Load test data</b> swaps in ${TEST_SINGERS.length + 1} test singers (each with a made-up email and a filled-in sign-up; Singer 15 is a duo's team captain with ${TEST_TEAM.name} as their teammate), 4 test judges, ${TEST_SPONSORS.length} sponsors and ${TEST_THANKS.length} special thanks for the pre-show slides, ${TEST_PRIZES.length} prizes (with pictures), ${TEST_BREAKS.length} intermissions in the show order and ${TEST_FIN_THANKS.length} special thanks for the finale. Pick where the show is:</p>
      <ul class="test-stages">${Object.entries(TEST_STAGES).map(([id, st]) => `<li><b>${esc(st.label)}</b><span class="muted small">${esc(st.hint)}</span></li>`).join('')}</ul>
      <p class="hint">Your own singers and judges are saved first, and <b>Put my setup back</b> restores them.${TEST_STAGES[config.testData] ? ` Loaded now: <b>${esc(TEST_STAGES[config.testData].label)}</b>.` : ''}</p>
      <div class="actions">${Object.entries(TEST_STAGES).map(([id, st]) => `<button class="btn${config.testData === id ? ' primary' : ''}" data-test-stage="${id}">🧪 ${esc(st.label)}</button>`).join('')}
        ${secret?.setupBackup ? '<button class="btn" id="restoreSetup">Put my setup back</button>' : ''}</div>
    </article>`);
}

function photoSlot(id, label) {
  const src = photo(id);
  return `<span class="photo-slot"><button class="photo-btn" data-photo="${id}" title="${src ? `Change ${label.toLowerCase()}` : `Add a ${label.toLowerCase()}`}">${src ? `<img src="${src}" alt="">` : `<span>+ ${label}</span>`}</button>${src ? `<button class="photo-del" data-photo-del="${id}" title="Remove" aria-label="Remove">✕</button>` : ''}</span>`;
}
// Singers, Judges and Setup all edit the same draft, saved together by any of their Save setup buttons
const SETUP_PANES = ['tab-singers', 'tab-judges', 'tab-setup'];
const inSetup = (el) => SETUP_PANES.some((id) => $(id).contains(el));
const redrawSetup = () => { for (const id of SETUP_PANES) $(id)._html = null; renderSetup(); };
const onSetup = (type, fn) => { for (const id of SETUP_PANES) $(id).addEventListener(type, fn); };
onSetup('change', (e) => {
  if (e.target.id !== 'showVersion') return;
  localStorage.setItem('voice-show-version', e.target.checked ? '1' : '0');
  showPageVersion();
});
onSetup('input', (e) => {
  const t = e.target;
  if (!t.dataset.k) return;
  if (t.dataset.k === 'audienceWeight') draft.audienceWeight = t.value;
  else if (t.dataset.k === 'instagram') draft.instagram = t.value;
  else if (t.dataset.k === 'prizeTitle') draft.prizeTitle = t.value;
  else if (t.dataset.k === 'showAt') draft.showAt = t.value;
  else if (t.dataset.k === 'doorsAt') draft.doorsAt = t.value;
  else if (t.dataset.k === 'singerInfo') draft.singerInfo = t.value;
  else if (t.dataset.k === 'slideAll') draft.slideSecs.all = t.value;
  else if (t.dataset.k === 'slideSecs') draft.slideSecs[t.dataset.f] = t.value;
  else if (t.dataset.k === 'slideOn') draft.slideOff = t.checked ? draft.slideOff.filter((x) => x !== t.dataset.f) : [...new Set([...draft.slideOff, t.dataset.f])];
  else draft[t.dataset.k][t.dataset.i][t.dataset.f] = t.value;
  draftDirty = true;
  setupStatus = '';
  if (t.dataset.f === 'weight' || t.dataset.k === 'audienceWeight') { // refresh the % column without losing focus
    const totalW = draft.judges.reduce((s, j) => s + (Number(j.weight) || 0), 0) + (Number(draft.audienceWeight) || 0);
    const pcts = $('tab-judges').querySelectorAll('.judges .pct');
    [...draft.judges.map((j) => j.weight), draft.audienceWeight].forEach((w, i) => {
      if (pcts[i]) pcts[i].textContent = totalW ? `${Math.round(((Number(w) || 0) / totalW) * 100)}%` : '–';
    });
  }
});
onSetup('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.flagPick) { openFlagPicker(t, Number(t.dataset.flagPick)); return; }
  if (t.dataset.perfOpen) { const id = t.dataset.perfOpen; perfOpen.has(id) ? perfOpen.delete(id) : perfOpen.add(id); redrawSetup(); return; }
  if (t.dataset.photo) { pickPhoto(t.dataset.photo); return; }
  if (t.dataset.walkon) { walkonFor = t.dataset.walkon; walkonInput.value = ''; walkonInput.click(); return; }
  if (t.dataset.walkonPlay) { playWalkon(t.dataset.walkonPlay); return; }
  if (t.dataset.walkonDel) {
    if (confirm('Remove this walk-on clip?')) fs.deleteDoc(fs.doc(db, 'voicePhotos', `${t.dataset.walkonDel}-walkon`)).catch(fail("Couldn't remove the clip"));
    return;
  }
  if (t.dataset.photoDel) {
    if (confirm('Remove this photo?')) fs.deleteDoc(fs.doc(db, 'voicePhotos', t.dataset.photoDel)).catch(fail("Couldn't remove the photo"));
    return;
  }
  if (t.dataset.add === 'performers') { draft.performers.push({ id: newId(), name: '', first: '', last: '', email: singerAccessLoaded ? '' : undefined, song: '', artist: '', hometown: '' }); draftDirty = true; renderSetup(); $('tab-singers').querySelector('.edit-list li:last-child input')?.focus(); }
  else if (t.dataset.add === 'sponsors' || t.dataset.add === 'thanks' || t.dataset.add === 'finThanks') { draft[t.dataset.add].push({ id: newId() }); draftDirty = true; renderSetup(); }
  else if (t.dataset.add === 'judges') { draft.judges.push({ id: newId(), name: '', email: '', weight: 1 }); draftDirty = true; renderSetup(); }
  else if (t.dataset.del) {
    const item = draft[t.dataset.del][t.dataset.i];
    if (t.dataset.del === 'performers' && (live.opened || []).includes(item.id) && !confirm(`${item.name} has already been on stage. Delete them and hide their scores?`)) return;
    draft[t.dataset.del].splice(Number(t.dataset.i), 1); draftDirty = true; renderSetup();
  } else if (t.dataset.setup === 'discard') { draftDirty = false; setupStatus = ''; renderSetup(); }
  else if (t.dataset.setup === 'save') saveSetup();
  else if (t.dataset.setup === 'shuffle') shuffleByPreference();
  else if (t.dataset.setup === 'info-reset') { if (confirm('Put back the original sign-up form text?')) { draft.singerInfo = DEFAULT_SINGER_INFO; draftDirty = true; renderSetup(); } }
  else if (t.dataset.details) openDetails(t.dataset.details, (t.dataset.hl || '').split(',').filter(Boolean));
  else if (t.dataset.noteDismiss) {
    const ids = t.dataset.noteDismiss === 'all' ? notes.filter((n) => n.from === 'singer' && !n.seen).map((n) => n.id) : [t.dataset.noteDismiss];
    for (const id of ids) { const n = notes.find((x) => x.id === id); if (n) n.seen = true; fs.updateDoc(fs.doc(db, 'voiceNotes', id), { seen: true }).catch(fail("Couldn't dismiss it")); }
    redrawSetup(); scheduleRender();
  } else if (t.dataset.lock) {
    const v = $('singerLock')?.value;
    if (t.dataset.lock === 'save' && !v) { notice('Pick a date and time first.', 'err'); return; }
    const at = t.dataset.lock === 'save' ? fs.Timestamp.fromDate(new Date(v)) : null;
    fs.setDoc(fs.doc(db, 'voice', 'config'), { singerLockAt: at }, { merge: true })
      .then(() => notice(at ? `Singers can change their details until ${esc(whenText(at.toMillis()))}.` : 'No deadline: singers can change their details any time.', '', 4000))
      .catch(fail("Couldn't save the date"));
  }
  else if (t.dataset.setup === 'import') openImport();
  else if (t.dataset.setup === 'winner-song') winnerInput.click();
  else if (t.dataset.setup === 'winner-song-del') {
    if (confirm("Go back to the built-in Celebration?")) fs.setDoc(fs.doc(db, 'voice', 'secret'), { winnerSong: fs.deleteField() }, { merge: true }).catch(fail("Couldn't remove it"));
  }
  else if (t.dataset.setup === 'form-preview') { formPreview = true; $('sform')._for = null; for (const k of Object.keys(myPhotos)) delete myPhotos[k]; render(); scrollTo(0, 0); }
  else if (t.id === 'resetAll') resetAll();
  else if (t.id === 'backupDl') downloadBackup();
  else if (t.id === 'backupUp') $('backupFile').click();
  else if (t.dataset.testStage) loadTestData(t.dataset.testStage);
  else if (t.id === 'restoreSetup') restoreSetup();
});

// Flag picker: click the flag next to a hometown, type a country, pick it
function openFlagPicker(btn, i, opts) {
  document.querySelector('.flag-pop')?.remove();
  const p = opts ? opts.target : draft.performers[i];
  const pop = document.createElement('div');
  pop.className = 'flag-pop';
  pop.innerHTML = `<input type="text" placeholder="Type a country…" aria-label="Country" autocomplete="off" spellcheck="false"><ul role="listbox"></ul>`;
  const input = pop.querySelector('input'), list = pop.querySelector('ul');
  let items = [], sel = 0;
  const pick = (flag) => {
    p.flag = flag;
    if (opts) { close(); opts.onPick(); return; }
    draftDirty = true; setupStatus = '';
    close();
    btn.outerHTML = flagButton(p, i);
    $('tab-singers').querySelector(`[data-flag-pick="${i}"]`)?.focus();
  };
  const draw = () => {
    const q = input.value;
    items = [...(q.trim() ? [] : [{ code: '', name: 'Auto (from the hometown)', flag: flagFor(p.hometown) || '✨' }, { code: 'none', name: 'No flag', flag: '🚫' }]), ...searchCountries(q)];
    sel = Math.min(sel, Math.max(0, items.length - 1));
    list.innerHTML = items.length ? items.map((c, k) => `<li role="option" data-k="${k}"${k === sel ? ' class="on" aria-selected="true"' : ''}${c.code === (p.flag || '') && !q ? ' data-cur' : ''}><span class="f">${c.flag}</span>${esc(c.name)}</li>`).join('')
      : '<li class="empty">No country found</li>';
    list.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  };
  const place = () => {
    const r = btn.getBoundingClientRect();
    pop.style.top = `${window.scrollY + r.bottom + 6}px`;
    pop.style.left = `${Math.max(8, Math.min(window.scrollX + r.right - 260, window.scrollX + document.documentElement.clientWidth - 268))}px`;
  };
  const outside = (e) => { if (!pop.contains(e.target) && e.target !== btn) close(); };
  const close = () => { pop.remove(); document.removeEventListener('mousedown', outside, true); window.removeEventListener('resize', place); };
  input.addEventListener('input', () => { sel = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % Math.max(1, items.length); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); if (items[sel]) pick(items[sel].code); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); btn.focus(); }
    else if (e.key === 'Tab') close();
  });
  list.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus in the box
  list.addEventListener('click', (e) => { const li = e.target.closest('li[data-k]'); if (li) pick(items[Number(li.dataset.k)].code); });
  document.body.append(pop);
  place(); draw(); input.focus();
  document.addEventListener('mousedown', outside, true);
  window.addEventListener('resize', place);
}

// Photo upload: one hidden file picker, reused for every row
let photoFor = null;
const photoInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', hidden: true });
document.body.append(photoInput);
// ---- judge walk-on clips: pick any song, choose where the clip starts and how long it runs, and it's trimmed
// here (faded out at the end) and saved in a document. It's stored as full-quality stereo Opus or AAC (about 200 KB
// for 10 seconds); a browser that can't record falls back to mono 22 kHz WAV, which fits but sounds muffled.
// The big screen plays it as the judge appears.
const WALKON_RATE = 22050, WALKON_MAX = 10, WALKON_HQ_RATE = 48000, WALKON_LIMIT = 950000;
let walkonFor = '';
const walkonInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac,.aif,.aiff', hidden: true });
document.body.append(walkonInput);
function walkonButtons(id) {
  const has = !!photo(`${id}-walkon`);
  return has
    ? `<button class="btn sm ghost" data-walkon-play="${id}" title="Play the walk-on clip" aria-label="Play the walk-on clip">▶</button><button class="btn sm" data-walkon="${id}" title="Change the clip played when they're revealed">♪ Walk-on</button><button class="photo-del walkon-del" data-walkon-del="${id}" title="Remove the walk-on clip" aria-label="Remove the walk-on clip">✕</button>`
    : `<button class="btn sm ghost" data-walkon="${id}" title="Pick a song: a few seconds of it play on the big screen when they're revealed (optional)">+ Walk-on</button>`;
}
// ---- Audio balance: every clip the big screen plays is measured and turned down to a common level,
// then each has its own volume slider (Audio balance tab, saved in voice/config audioVolumes).
const TARGET_DB = -20; // average loudness (dBFS, quiet parts ignored) that every clip is brought down to
const levels = new Map(); // clip address -> measured loudness in dB (null = can't be measured)
async function measureDb(buf) {
  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC();
  try {
    const a = await ctx.decodeAudioData(buf);
    const chans = Array.from({ length: a.numberOfChannels }, (_, i) => a.getChannelData(i));
    const block = Math.floor(a.sampleRate * 0.4), step = 4;
    let sum = 0, n = 0;
    for (let i = 0; i + block <= a.length; i += block) {
      let e = 0, k = 0;
      for (const c of chans) for (let j = i; j < i + block; j += step) { e += c[j] * c[j]; k++; }
      e /= k;
      if (e > 1e-5) { sum += e; n++; } // skip near-silence (below about −50 dB)
    }
    return n ? Math.round(100 * Math.log10(sum / n)) / 10 : null;
  } finally { ctx.close?.(); }
}
async function measureSrc(src) {
  if (!src || levels.has(src)) return levels.get(src);
  levels.set(src, undefined);
  try { levels.set(src, await measureDb(await (await fetch(src)).arrayBuffer())); } catch { levels.set(src, null); }
  return levels.get(src);
}
const levelGain = (db) => L.levelGain(db, TARGET_DB);
const manualVol = (key) => L.manualVol(config.audioVolumes, key);
function clipLevel(key, src) {
  if (key.startsWith('track:')) { const v = singerDetails[key.slice(6)]?.trackDb; if (v !== '' && v != null) return Number(v); }
  return levels.get(src) ?? null;
}
// Balanced level × the clip's slider × the master slider (each up to 200%)
const volumeFor = (key, src) => levelGain(clipLevel(key, src)) * manualVol(key) * manualVol('master');
// Above 100% needs the Web Audio API: once the page has had a click, each player is routed through its own gain.
// crossOrigin lets Web Audio hear files from Firebase Storage (it allows any site); without a click, it's capped at 100%.
let audioCtx = null;
const corsAudio = (el = new Audio()) => { el.crossOrigin = 'anonymous'; return el; };
function setVol(el, v) {
  v = Math.max(0, Number(v) || 0);
  if (!el._gain && navigator.userActivation?.hasBeenActive !== false) {
    try {
      audioCtx ||= new (window.AudioContext || window.webkitAudioContext)();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      el._gain = audioCtx.createGain();
      audioCtx.createMediaElementSource(el).connect(el._gain).connect(audioCtx.destination);
    } catch { el._gain = null; }
  }
  if (el._gain) { el.volume = 1; el._gain.gain.value = v; } else el.volume = Math.min(1, v);
}

const walkonPlayer = corsAudio();
function playWalkon(id) {
  const clip = photo(`${id}-walkon`);
  if (!clip) return;
  if (!walkonPlayer.paused && walkonPlayer.src === clip) { walkonPlayer.pause(); return; }
  walkonPlayer.src = clip; setVol(walkonPlayer, volumeFor(`walkon:${id}`, clip)); walkonPlayer.currentTime = 0; walkonPlayer.play().catch(() => {});
}
// Mono 16-bit WAV as a data URL
function wavDataUrl(samples, rate) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 0x7fff, true);
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return `data:audio/wav;base64,${btoa(bin)}`;
}
// The chosen part of the song, faded in and out, as an AudioBuffer
async function renderWalkon(buffer, start, len, channels, rate) {
  const off = new OfflineAudioContext(channels, Math.ceil(len * rate), rate);
  const src = off.createBufferSource(), g = off.createGain();
  src.buffer = buffer; src.connect(g); g.connect(off.destination);
  const fade = Math.min(0.6, len / 4);
  g.gain.setValueAtTime(0, 0); g.gain.linearRampToValueAtTime(1, 0.03);
  g.gain.setValueAtTime(1, len - fade); g.gain.linearRampToValueAtTime(0, len);
  src.start(0, start, len);
  return off.startRendering();
}
const WALKON_TYPES = ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm'];
// Records the clip into a compressed file (Opus in Chrome/Firefox, AAC in Safari). It plays silently into the
// recorder, so it takes as long as the clip. Resolves to a data URL, or null if this browser can't.
async function encodeWalkon(clip) {
  const type = window.MediaRecorder && WALKON_TYPES.find((t) => MediaRecorder.isTypeSupported(t));
  if (!type) return null;
  const AC = window.AudioContext || window.webkitAudioContext, ctx = new AC({ sampleRate: clip.sampleRate });
  try {
    if (ctx.state === 'suspended') await ctx.resume();
    const dest = ctx.createMediaStreamDestination(), src = ctx.createBufferSource();
    src.buffer = clip; src.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: type, audioBitsPerSecond: 160000 }), parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const done = new Promise((res, rej) => { rec.onstop = res; rec.onerror = (e) => rej(e.error || e); });
    rec.onstart = () => src.start();
    src.onended = () => setTimeout(() => rec.state !== 'inactive' && rec.stop(), 150);
    rec.start();
    await done;
    const blob = new Blob(parts, { type: type.split(';')[0] });
    if (!blob.size) return null;
    const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(blob); });
    return url.length < WALKON_LIMIT ? url : null;
  } catch { return null; } finally { ctx.close(); }
}
async function cutWalkon(buffer, start, len) {
  const hq = await encodeWalkon(await renderWalkon(buffer, start, len, Math.min(2, buffer.numberOfChannels), WALKON_HQ_RATE));
  return hq || wavDataUrl((await renderWalkon(buffer, start, len, 1, WALKON_RATE)).getChannelData(0), WALKON_RATE);
}
const mss = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
// Resolves to the clip's data URL, or null if cancelled
function walkonEditor(file, name) {
  return new Promise((resolve, reject) => {
    const ac = new (window.AudioContext || window.webkitAudioContext)();
    file.arrayBuffer().then((b) => ac.decodeAudioData(b)).then((buffer) => {
      const dur = buffer.duration;
      const wrap = document.createElement('div');
      wrap.className = 'crop-modal';
      wrap.innerHTML = `<div class="crop-box walkon-box" role="dialog" aria-modal="true" aria-label="Walk-on clip">
        <h3>Walk-on clip <span class="muted small">${esc(name)}</span></h3>
        <p class="muted small">${esc(file.name)} · ${mss(dur)}</p>
        <div class="field"><label class="start-at">Starts at <input type="text" data-w="startTxt" class="time-in" inputmode="decimal" value="0:00.0" title="Type a time (1:23.5 or 83.5) and press Enter" aria-label="Start time, minutes:seconds"></label><input type="range" data-w="start" min="0" step="0.1" value="0" aria-label="Start time"></div>
        <label class="field"><span>Length (seconds)</span><input type="number" data-w="len" min="1" max="${WALKON_MAX}" step="0.5" value="5"></label>
        <p class="hint">Plays on the big screen the moment they're revealed. It fades out at the end.</p>
        <div class="actions"><button class="btn sm ghost" data-w="play">▶ Preview</button><span class="spacer"></span><button class="btn ghost" data-w="cancel">Cancel</button><button class="btn primary" data-w="save">Save</button></div>
      </div>`;
      document.body.append(wrap);
      const q = (k) => wrap.querySelector(`[data-w="${k}"]`);
      const len = () => Math.max(1, Math.min(WALKON_MAX, Number(q('len').value) || 5, dur));
      const sync = () => { q('start').max = Math.max(0, dur - len()).toFixed(1); if (Number(q('start').value) > Number(q('start').max)) q('start').value = q('start').max; if (document.activeElement !== q('startTxt')) q('startTxt').value = mss(Number(q('start').value)); };
      sync();
      let playing = null;
      const stop = () => { try { playing?.stop(); } catch { /* already stopped */ } playing = null; q('play').textContent = '▶ Preview'; };
      const close = (v) => { stop(); wrap.remove(); ac.close(); resolve(v); };
      q('start').addEventListener('input', () => { q('startTxt').blur(); sync(); if (playing) { stop(); q('play').click(); } });
      q('len').addEventListener('input', sync);
      // Typing a start time: "1:23.5" or "83.5", applied on Enter or when the box loses focus
      const typed = () => {
        const t = L.parseClipTime(q('startTxt').value);
        if (t != null) { q('start').value = Math.min(t, Number(q('start').max)).toFixed(1); if (playing) { stop(); q('play').click(); } }
        q('startTxt').value = mss(Number(q('start').value));
      };
      q('startTxt').addEventListener('change', typed);
      q('startTxt').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); q('startTxt').blur(); } });
      q('startTxt').addEventListener('focus', () => q('startTxt').select());
      q('play').addEventListener('click', () => {
        if (playing) return stop();
        const src = ac.createBufferSource(), g = ac.createGain(), t = ac.currentTime, L = len(), fade = Math.min(0.6, L / 4);
        src.buffer = buffer; src.connect(g); g.connect(ac.destination);
        g.gain.setValueAtTime(1, t + L - fade); g.gain.linearRampToValueAtTime(0, t + L);
        src.start(0, Number(q('start').value), L);
        src.onended = () => { if (playing === src) stop(); };
        playing = src; q('play').textContent = '■ Stop';
      });
      q('cancel').addEventListener('click', () => close(null));
      wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
      q('save').addEventListener('click', async () => {
        q('save').disabled = true; q('save').textContent = 'Saving… (a few seconds)'; stop();
        try { const data = await cutWalkon(buffer, Number(q('start').value), len()); close(data); } catch (err) { stop(); wrap.remove(); ac.close(); reject(err); }
      });
      q('start').focus();
    }).catch((err) => { ac.close(); reject(err); });
  });
}
walkonInput.addEventListener('change', async () => {
  const file = walkonInput.files[0], id = walkonFor;
  if (!file || !id) return;
  const j = judgeList().find((x) => x.id === id) || draft?.judges?.find((x) => x.id === id);
  try {
    const data = await walkonEditor(file, j?.name || 'Judge');
    if (!data) return;
    setupStatus = 'Saving walk-on clip…'; redrawSetup();
    await fs.setDoc(fs.doc(db, 'voicePhotos', `${id}-walkon`), { data, updatedAt: fs.serverTimestamp() });
    setupStatus = '✓ Walk-on clip saved';
  } catch (err) {
    setupStatus = err?.code ? `Couldn't save the clip: ${err.code}` : "Couldn't read that file. Try an MP3, M4A or WAV.";
  }
  redrawSetup();
});

function pickPhoto(id) {
  photoFor = id;
  photoInput.value = '';
  photoInput.click();
}
photoInput.addEventListener('change', async () => {
  const file = photoInput.files[0];
  if (!file || !photoFor) return;
  setupStatus = 'Uploading photo…'; redrawSetup();
  try {
    const id = photoFor;
    // Profile photos crop to a circle; everything else (logos, trophies, prizes) is a freeform crop
    const kind = /^sp-/.test(id) ? { aspect: 1, round: true, title: 'Sponsor logo' }
      : /^th-.*-logo$/.test(id) ? { aspect: 1, round: true, title: 'Logo (who provided it)' }
      : /^th-/.test(id) ? { aspect: 1, round: true, title: 'Picture' }
      : /^ft-/.test(id) ? { aspect: 1, round: true, title: 'Special thanks picture' }
      : id === 'logo' ? { free: true, title: 'Club logo' }
      : /-logo$/.test(id) ? { free: true, title: 'Judge logo' }
      : /^(trophy|prize)/.test(id) ? { free: true, title: id.startsWith('trophy') ? 'Trophy picture' : 'Prize picture' }
      : { aspect: 1, round: true, title: 'Photo' };
    const data = kind.free ? await freeCrop(file, kind) : await cropImage(file, kind);
    if (!data) { setupStatus = ''; redrawSetup(); return; }
    await fs.setDoc(fs.doc(db, 'voicePhotos', id), { data, updatedAt: fs.serverTimestamp() });
    setupStatus = '✓ Photo saved';
  } catch (err) {
    setupStatus = err?.code ? `Couldn't save the photo: ${err.code}` : "Couldn't read that image. Try a JPG or PNG.";
  }
  redrawSetup();
});

// "Move and scale": drag to move, zoom with the slider, scroll wheel or a pinch, then save the framed part.
// Singer and judge photos get a circle guide (that's how they're shown). Logos, trophies and prizes may also be
// zoomed out to fit, keeping see-through edges. Resolves to a data URL, or null if cancelled.
// A canvas as a data URL small enough for Firestore: PNG (shrunk if needed) when it has see-through parts, else JPEG
function encodeCanvas(c, alpha) {
  let data;
  if (alpha) {
    data = c.toDataURL('image/png');
    while (data.length > 900000 && c.width > 200) {
      const t = document.createElement('canvas');
      t.width = Math.round(c.width * 0.8); t.height = Math.round(c.height * 0.8);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      c.width = t.width; c.height = t.height; c.getContext('2d').drawImage(t, 0, 0);
      data = c.toDataURL('image/png');
    }
  } else {
    let q = 0.85; data = c.toDataURL('image/jpeg', q);
    while (data.length > 700000 && q > 0.35) { q -= 0.1; data = c.toDataURL('image/jpeg', q); }
  }
  return data;
}

// Freeform crop for logos, trophies and prizes: the whole picture with a box you drag and resize to any shape.
// A picture with a see-through background starts with the box hugging what's visible, so empty space is already gone.
function freeCrop(file, { alpha = true, title = 'Picture' } = {}) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
    img.onload = () => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      // The visible part's bounds (pixels that aren't fully see-through), from a small copy
      const trimmed = () => {
        const k = Math.min(1, 600 / Math.max(iw, ih)), w = Math.max(1, Math.round(iw * k)), h = Math.max(1, Math.round(ih * k));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, w, h);
        const d = g.getImageData(0, 0, w, h).data;
        let x0 = w, y0 = h, x1 = -1, y1 = -1;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) return { x: 0, y: 0, w: iw, h: ih };
        const X0 = Math.max(0, Math.floor(x0 / k) - 2), Y0 = Math.max(0, Math.floor(y0 / k) - 2);
        return { x: X0, y: Y0, w: Math.min(iw, Math.ceil((x1 + 1) / k) + 2) - X0, h: Math.min(ih, Math.ceil((y1 + 1) / k) + 2) - Y0 };
      };
      const whole = { x: 0, y: 0, w: iw, h: ih };
      let rect = alpha ? trimmed() : { ...whole };
      const wrap = document.createElement('div');
      wrap.className = 'crop-modal';
      wrap.innerHTML = `<div class="crop-box" role="dialog" aria-modal="true" aria-label="Crop">
        <h3>Crop <span class="muted small"></span></h3>
        <div class="free-stage"><img alt="" draggable="false"><div class="free-clip"><div class="free-shade"></div></div><div class="free-rect">${['n', 'e', 's', 'w', 'ne', 'nw', 'se', 'sw'].map((h) => `<span class="free-h ${h}" data-h="${h}"></span>`).join('')}</div></div>
        <p class="hint">Drag the box to move it and its edges or corners to crop to any shape.</p>
        <div class="actions"><button class="btn sm ghost" data-crop="trim"${alpha ? '' : ' hidden'}>Trim empty space</button><button class="btn sm ghost" data-crop="all">Whole picture</button><span class="spacer"></span><button class="btn ghost" data-crop="cancel">Cancel</button><button class="btn primary" data-crop="save">Save</button></div>
      </div>`;
      wrap.querySelector('h3 .muted').textContent = title;
      document.body.append(wrap);
      const stage = wrap.querySelector('.free-stage'), pic = stage.querySelector('img'), box = stage.querySelector('.free-rect'), shade = stage.querySelector('.free-shade');
      pic.src = url;
      let d = 1; // screen pixels per picture pixel
      const draw = () => { box.style.cssText = shade.style.cssText = `left:${rect.x * d}px;top:${rect.y * d}px;width:${rect.w * d}px;height:${rect.h * d}px`; };
      const layout = () => {
        const maxW = wrap.querySelector('.crop-box').clientWidth - 36, maxH = innerHeight * 0.6;
        d = Math.min(maxW / iw, maxH / ih);
        stage.style.width = `${iw * d}px`; stage.style.height = `${ih * d}px`;
        draw();
      };
      layout();
      addEventListener('resize', layout);
      let drag = null;
      stage.addEventListener('pointerdown', (e) => {
        const h = e.target.dataset?.h || (e.target.closest('.free-rect') ? 'move' : null);
        if (!h) return;
        e.preventDefault(); stage.setPointerCapture(e.pointerId);
        drag = { h, sx: e.clientX, sy: e.clientY, r: { ...rect } };
      });
      stage.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dx = (e.clientX - drag.sx) / d, dy = (e.clientY - drag.sy) / d, o = drag.r, min = 12 / d;
        let { x, y, w, h } = o;
        if (drag.h === 'move') { x = Math.min(Math.max(0, o.x + dx), iw - o.w); y = Math.min(Math.max(0, o.y + dy), ih - o.h); } else {
          if (drag.h.includes('w')) { x = Math.min(Math.max(0, o.x + dx), o.x + o.w - min); w = o.x + o.w - x; }
          if (drag.h.includes('e')) w = Math.min(Math.max(min, o.w + dx), iw - o.x);
          if (drag.h.includes('n')) { y = Math.min(Math.max(0, o.y + dy), o.y + o.h - min); h = o.y + o.h - y; }
          if (drag.h.includes('s')) h = Math.min(Math.max(min, o.h + dy), ih - o.y);
        }
        rect = { x, y, w, h }; draw();
      });
      const up = () => { drag = null; };
      stage.addEventListener('pointerup', up);
      stage.addEventListener('pointercancel', up);
      const done = (result) => { removeEventListener('resize', layout); removeEventListener('keydown', keys); wrap.remove(); URL.revokeObjectURL(url); resolve(result); };
      const save = () => {
        // The boxed part at its own resolution, at most 900px on its long side
        const sw = Math.max(1, Math.round(rect.w)), sh = Math.max(1, Math.round(rect.h)), k = Math.min(1, 900 / Math.max(sw, sh));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(sw * k)); c.height = Math.max(1, Math.round(sh * k));
        const ctx = c.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        if (!alpha) { ctx.fillStyle = '#140b10'; ctx.fillRect(0, 0, c.width, c.height); }
        ctx.drawImage(img, Math.round(rect.x), Math.round(rect.y), sw, sh, 0, 0, c.width, c.height);
        done(encodeCanvas(c, alpha));
      };
      const keys = (e) => { if (e.key === 'Escape') done(null); else if (e.key === 'Enter') save(); };
      addEventListener('keydown', keys);
      // A drag that ends outside the box mustn't count as a click on the backdrop
      let downOnBackdrop = false;
      wrap.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === wrap; });
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('[data-crop]');
        if (!b) { if (e.target === wrap && downOnBackdrop) done(null); return; }
        const a = b.dataset.crop;
        if (a === 'save') save(); else if (a === 'cancel') done(null);
        else { rect = a === 'trim' ? trimmed() : { ...whole }; draw(); }
      });
      wrap.querySelector('[data-crop=save]').focus();
    };
    img.src = url;
  });
}

function cropImage(file, { aspect = 1, round = false, alpha = false, shrink = false, title = 'Photo' } = {}) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
    img.onload = () => {
      const iw = img.naturalWidth, ih = img.naturalHeight;
      const wrap = document.createElement('div');
      wrap.className = 'crop-modal';
      wrap.innerHTML = `<div class="crop-box" role="dialog" aria-modal="true" aria-label="Move and scale">
        <h3>Move and scale <span class="muted small"></span></h3>
        <div class="crop-frame${round ? ' round' : ''}"><img alt="" draggable="false"><span class="crop-guide"></span></div>
        <label class="crop-zoom"><span aria-hidden="true">−</span><input type="range" min="0" max="1000" value="0" aria-label="Zoom"><span aria-hidden="true">+</span></label>
        <p class="hint">Drag to move. Zoom with the slider, the scroll wheel or two fingers.</p>
        <div class="actions"><button class="btn ghost" data-crop="cancel">Cancel</button><button class="btn primary" data-crop="save">Save</button></div>
      </div>`;
      wrap.querySelector('h3 .muted').textContent = title;
      wrap.querySelector('.crop-frame').style.aspectRatio = String(aspect);
      document.body.append(wrap);
      const frame = wrap.querySelector('.crop-frame'), pic = frame.querySelector('img'), range = wrap.querySelector('input[type=range]');
      pic.src = url;
      pic.style.width = `${iw}px`; pic.style.height = `${ih}px`;
      let W = 0, H = 0, sMin = 1, sMax = 1, s = 1, x = 0, y = 0;
      const clamp = () => {
        const w = iw * s, h = ih * s;
        x = Math.min(Math.max(x, Math.min(0, W - w)), Math.max(0, W - w));
        y = Math.min(Math.max(y, Math.min(0, H - h)), Math.max(0, H - h));
      };
      const draw = () => { clamp(); pic.style.transform = `translate(${x}px, ${y}px) scale(${s})`; range.value = Math.round(Math.log(s / sMin) / Math.log(sMax / sMin) * 1000) || 0; };
      // zoom to a new scale, keeping the point (cx, cy) in the frame still
      const zoomTo = (ns, cx = W / 2, cy = H / 2) => { ns = Math.min(sMax, Math.max(sMin, ns)); x = cx - (cx - x) * (ns / s); y = cy - (cy - y) * (ns / s); s = ns; draw(); };
      const layout = () => {
        const old = W;
        W = frame.clientWidth; H = frame.clientHeight;
        const cover = Math.max(W / iw, H / ih), contain = Math.min(W / iw, H / ih);
        sMin = shrink ? contain : cover;
        sMax = Math.max(cover * 5, sMin * 1.01);
        if (!old) { s = cover; x = (W - iw * s) / 2; y = (H - ih * s) / 2; } else { const k = W / old; s *= k; x *= k; y *= k; }
        draw();
      };
      layout();
      addEventListener('resize', layout);
      range.addEventListener('input', () => zoomTo(sMin * (sMax / sMin) ** (range.value / 1000)));
      frame.addEventListener('wheel', (e) => { e.preventDefault(); const r = frame.getBoundingClientRect(); zoomTo(s * Math.exp(-e.deltaY / 400), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
      const pts = new Map();
      let last = null;
      frame.addEventListener('pointerdown', (e) => { frame.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); last = null; });
      frame.addEventListener('pointermove', (e) => {
        if (!pts.has(e.pointerId)) return;
        pts.set(e.pointerId, [e.clientX, e.clientY]);
        const r = frame.getBoundingClientRect(), p = [...pts.values()];
        const cx = p.reduce((a, q) => a + q[0], 0) / p.length - r.left, cy = p.reduce((a, q) => a + q[1], 0) / p.length - r.top;
        const dist = p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0;
        if (last && last.n === p.length) {
          x += cx - last.cx; y += cy - last.cy;
          if (dist && last.dist) zoomTo(s * dist / last.dist, cx, cy); else draw();
        }
        last = { cx, cy, dist, n: p.length };
      });
      const up = (e) => { pts.delete(e.pointerId); last = null; };
      frame.addEventListener('pointerup', up);
      frame.addEventListener('pointercancel', up);
      const done = (result) => { removeEventListener('resize', layout); removeEventListener('keydown', keys); wrap.remove(); URL.revokeObjectURL(url); resolve(result); };
      const save = () => {
        // The framed part, at up to 900px on its long side
        const outW = Math.round(aspect >= 1 ? 900 : 900 * aspect), outH = Math.round(outW / aspect);
        const c = document.createElement('canvas');
        c.width = outW; c.height = outH;
        const ctx = c.getContext('2d'), k = outW / W;
        ctx.imageSmoothingQuality = 'high';
        if (!alpha) { ctx.fillStyle = '#140b10'; ctx.fillRect(0, 0, outW, outH); }
        ctx.drawImage(img, x * k, y * k, iw * s * k, ih * s * k);
        const data = encodeCanvas(c, alpha);
        done(data);
      };
      const keys = (e) => { if (e.key === 'Escape') done(null); else if (e.key === 'Enter') save(); };
      addEventListener('keydown', keys);
      // A drag that ends outside the box mustn't count as a click on the backdrop
      let downOnBackdrop = false;
      wrap.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === wrap; });
      wrap.addEventListener('click', (e) => {
        const b = e.target.closest('[data-crop]');
        if (b) b.dataset.crop === 'save' ? save() : done(null);
        else if (e.target === wrap && downOnBackdrop) done(null);
      });
      wrap.querySelector('[data-crop=save]').focus();
    };
    img.src = url;
  });
}

async function saveSetup() {
  const ps = draft.performers.map((p) => {
    let first = String(p.first ?? '').trim(), last = String(p.last ?? '').trim();
    if (!first && !last && singerDetails[p.id]) { first = singerDetails[p.id].first || ''; last = singerDetails[p.id].last || ''; }
    return { id: p.id || newId(), name: `${first} ${last}`.trim(), first, last, song: (p.song || '').trim(), artist: (p.artist || '').trim(), hometown: (p.hometown || '').trim(), flag: p.flag || '',
      ...(p.captain ? { captain: p.captain } : {}), email: p.email === undefined ? undefined : String(p.email).trim().toLowerCase() };
  }).filter((p) => p.name || p.email);
  const badSinger = ps.find((p) => p.email && !/^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(p.email));
  if (badSinger) { setupStatus = `${badSinger.name || badSinger.email}: that email doesn't look right.`; return renderSetup(); }
  const sEmails = ps.map((p) => p.email).filter(Boolean);
  if (new Set(sEmails).size !== sEmails.length) { setupStatus = 'Two singers have the same email.'; return renderSetup(); }
  const js = draft.judges.map((j) => ({ id: judgeId(j), name: j.name.trim(), email: j.email.trim().toLowerCase(), weight: Math.max(0, Number(j.weight) || 0), title: (j.title || '').trim() }))
    .filter((j) => j.name || j.email);
  // A judge needs an email (it's how they sign in); the name is optional
  const bad = js.find((j) => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(j.email));
  if (bad) { setupStatus = !bad.email ? `Each judge needs an email${bad.name ? ` (add one for ${bad.name})` : ''}.` : `${bad.name || bad.email}: that email doesn't look right.`; return renderSetup(); }
  const emails = js.map((j) => j.email).filter(Boolean);
  if (new Set(emails).size !== emails.length) { setupStatus = 'Two judges have the same email.'; return renderSetup(); }
  const both = ps.find((p) => p.email && emails.includes(p.email));
  if (both) { setupStatus = `${both.email} is both a singer and a judge. Use a different email for one of them.`; return renderSetup(); }
  const clash = audience.find((a) => emails.includes(a.email));
  if (clash && !confirm(`${clash.name} (${clash.email}) is checked in as an audience member. Their audience votes stop counting once they're a judge. Continue?`)) return;
  setupStatus = 'Saving…'; renderSetup();
  try {
    for (const p of ps) {
      const d = singerDetails[p.id];
      if (!d?.submittedAt) continue;
      const ch = {};
      for (const k of SYNC_FIELDS) if (p[k] && p[k] !== String(d[k] ?? '').trim()) ch[k] = p[k];
      if (!Object.keys(ch).length) continue;
      await fs.setDoc(fs.doc(db, 'voiceSingers', p.id), { ...ch, updatedAt: fs.serverTimestamp() }, { merge: true });
      Object.assign(d, ch);
      addNote(p.id, 'host', Object.keys(ch)); emailSinger(p.id, Object.keys(ch));
    }
    await fs.setDoc(fs.doc(db, 'voice', 'config'), {
      performers: ps.map(({ email, ...p }) => p), ...(await saveJudges(js)), singerInfo: draft.singerInfo === DEFAULT_SINGER_INFO ? null : String(draft.singerInfo ?? ''), instagram: String(draft.instagram || '').trim().replace(/^@/, ''),
      ...slideSave(), prizeTitle: String(draft.prizeTitle || '').trim(), showAt: draft.showAt ? fs.Timestamp.fromDate(new Date(draft.showAt)) : null, doorsAt: draft.doorsAt ? fs.Timestamp.fromDate(new Date(draft.doorsAt)) : null, prizes: draft.prizes.map((p) => ({ name: String(p.name || '').trim() })), audienceWeight: Math.max(0, Number(draft.audienceWeight) || 0),
    }, { merge: true });
    if (clash) await fs.deleteDoc(fs.doc(db, 'voiceAudience', clash.id));
    draftDirty = false;
    const nameless = ps.filter((p) => !p.name).length;
    setupStatus = nameless ? `✓ Saved. ${nameless} singer${nameless === 1 ? ' has' : 's have'} no name yet: it fills in when they send the sign-up form (or type one).` : '✓ Saved';
    // Singer sign-in: one private doc per singer email (skipped if the emails never loaded, so nothing is lost)
    if (singerAccessLoaded) {
      // A teammate keeps the link to their captain
      const want = new Map(ps.filter((p) => p.email).map((p) => [p.email, { pid: p.id, first: p.first, last: p.last, ...(p.captain ? { captain: p.captain } : {}) }]));
      const same = (a, d) => a && a.pid === d.pid && a.first === d.first && a.last === d.last && (a.captain || '') === (d.captain || '');
      try {
        await Promise.all([
          ...[...want].filter(([em, d]) => !same(singerAccess.find((a) => a.email === em), d)).map(([em, d]) => fs.setDoc(fs.doc(db, 'voiceSingerAccess', em), d)),
          ...singerAccess.filter((a) => !want.has(a.email)).map((a) => fs.deleteDoc(fs.doc(db, 'voiceSingerAccess', a.email))),
        ]);
      } catch (err) { setupStatus = `Saved, but singer emails didn't save (${err.code || err.message}). Have the new Firestore rules been published?`; }
    }
  } catch (err) { setupStatus = `Couldn't save: ${err.code || err.message}`; }
  renderSetup();
}

// The pre-show slide settings, logos and thank-yous, as saved in voice/config
function slideSave() {
  const secs = (v) => (String(v ?? '').trim() === '' ? null : Math.max(3, Math.min(600, Math.round(Number(v)) || 10)));
  return {
    slideSecs: Object.fromEntries([['all', secs(draft.slideSecs.all) ?? 10], ...SLIDES.map(([id]) => [id, secs(draft.slideSecs[id])])]),
    slideOff: draft.slideOff.filter((id) => SLIDES.some(([x]) => x === id)),
    sponsors: draft.sponsors.map((x) => ({ id: x.id, name: String(x.name || '').trim() })).filter((x) => x.name || photo(`sp-${x.id}`)),
    thanks: draft.thanks.map((x) => ({ id: x.id, what: String(x.what || '').trim(), by: String(x.by || '').trim() }))
      .filter((x) => x.what || x.by || photo(`th-${x.id}`) || photo(`th-${x.id}-logo`)),
    finThanks: draft.finThanks.map((x) => ({ id: x.id, title: String(x.title || '').trim(), sub: String(x.sub || '').trim() })).filter((x) => x.title || photo(`ft-${x.id}`)),
  };
}

// Delete every document in these collections
// ---- Backup: one JSON file with every Voice document, and a restore for the setup and sign-ups
let backupStatus = '';
async function downloadBackup() {
  backupStatus = 'Saving…'; renderSetup();
  try {
    const out = { app: 'the-voice', version: 1, savedAt: new Date().toISOString(), project: firebaseConfig.projectId, docs: {} };
    for (const id of ['config', 'live', 'secret', 'results', ...(isMainHost() ? ['hosts'] : [])]) {
      const s = await fs.getDoc(fs.doc(db, 'voice', id));
      if (s.exists()) out.docs[`voice/${id}`] = L.toBackup(s.data());
    }
    for (const c of [...L.BACKUP_RESTORE, ...L.BACKUP_RECORD]) {
      const snap = await fs.getDocs(fs.collection(db, c));
      snap.forEach((d) => { out.docs[`${c}/${d.id}`] = L.toBackup(d.data()); });
    }
    const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `the-voice-backup-${new Date().toISOString().slice(0, 16).replace(':', '')}.json` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    backupStatus = `✓ Saved ${Object.keys(out.docs).length} records (${(blob.size / 1048576).toFixed(1)} MB).`;
  } catch (err) { backupStatus = `Couldn't save the backup: ${err.code || err.message}`; }
  renderSetup();
}
async function restoreBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { backupStatus = "That file isn't a backup (it isn't valid JSON)."; return renderSetup(); }
  if (data?.app !== 'the-voice' || !data.docs) { backupStatus = "That file isn't a Voice backup."; return renderSetup(); }
  const restorable = (path) => path === 'voice/config' || (path === 'voice/hosts' && isMainHost()) || L.BACKUP_RESTORE.includes(path.split('/')[0]);
  const paths = Object.keys(data.docs).filter(restorable);
  const count = (c) => paths.filter((p) => p.startsWith(`${c}/`)).length;
  const cfg = data.docs['voice/config'] || {};
  if (!confirm(`Restore the backup from ${new Date(data.savedAt).toLocaleString()}?\n\n`
    + `Puts back: the setup (${(cfg.performers || []).length} singers, ${(cfg.judges || []).length} judges), ${count('voicePhotos')} photos, ${count('voiceSingerAccess')} singer emails, ${count('voiceSingers')} sign-up forms and ${count('voiceSingerPhotos')} singer photos.\n\n`
    + 'Anything with the same name is replaced; nothing else is deleted. Check-ins, votes and scores are not changed.')) return;
  backupStatus = 'Restoring…'; renderSetup();
  const ts = (ms) => fs.Timestamp.fromMillis(ms);
  const failed = [];
  // Firestore takes at most ~10 MB per write, and each photo is up to 1 MB: group the records by size
  const groups = [[]];
  let size = 0;
  for (const p of paths) {
    const n = JSON.stringify(data.docs[p]).length;
    if (groups.at(-1).length && (size + n > 6e6 || groups.at(-1).length >= 400)) { groups.push([]); size = 0; }
    groups.at(-1).push(p); size += n;
  }
  for (const part of groups) {
    if (!part.length) continue;
    const b = fs.writeBatch(db);
    part.forEach((p) => {
      const [c, id] = p.split('/');
      // The host list: only its emails come back; the copy of the club's admins and owner stays as it is now
      if (p === 'voice/hosts') b.set(fs.doc(db, c, id), { emails: L.fromBackup(data.docs[p], ts).emails || [], ...(clubAdmins ? adminsWrite(clubAdmins).voice : {}) }, { merge: true });
      else b.set(fs.doc(db, c, id), L.fromBackup(data.docs[p], ts));
    });
    try { await b.commit(); } catch (err) { failed.push(`${part.length} records (${err.code || err.message})`); }
  }
  draftDirty = false;
  backupStatus = failed.length ? `Restored some of it. Couldn't write: ${failed.join(', ')}.` : `✓ Restored ${paths.length} records from the backup.`;
  renderSetup();
}
document.addEventListener('change', (e) => { if (e.target.id === 'backupFile' && e.target.files[0]) { const f = e.target.files[0]; e.target.value = ''; restoreBackup(f); } });

async function wipe(cols) {
  for (const c of cols) {
    const snap = await fs.getDocs(fs.collection(db, c));
    for (let i = 0; i < snap.docs.length; i += 400) {
      const b = fs.writeBatch(db);
      snap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
      await b.commit();
    }
  }
}
// Back to an empty stage: no singer up, nobody sung yet, no finale
async function clearStage(opened = []) {
  await fs.setDoc(fs.doc(db, 'voice', 'live'), { current: null, phase: 'preshow', opened, endsAt: null, tiebreak: null });
  await fs.setDoc(fs.doc(db, 'voice', 'results'), {}); // left over from when scores were revealed; keep it empty
  await fs.updateDoc(fs.doc(db, 'voice', 'secret'), { finale: fs.deleteField(), tiebreaks: fs.deleteField() }).catch(() => {});
}
async function resetAll() {
  const alsoAud = $('resetAudience').checked;
  if (!confirm(`Delete all ${votes.length} audience votes, ${jscores.length} judge scores and ${feedback.length} feedback answers${alsoAud ? `, and remove all ${audience.length} checked-in people` : ''}? This can't be undone.`)) return;
  // Asked three times on purpose: this wipes the show's results
  if (!confirm("Are you sure you want to delete all votes and scores? Again, this CAN'T be undone.")) return;
  if (!confirm('Final warning! ONCE YOU DELETE THE VOTES, THEY CANNOT BE RECOVERED. Continue?')) return;
  try {
    await wipe(['voiceVotes', 'voiceJudgeScores', 'voiceTiebreakVotes', 'voiceFeedback', 'voiceFeedbackDone', 'voiceSingerResults', ...(alsoAud ? ['voiceAudience'] : [])]);
    await clearStage();
    if (alsoAud) await fs.setDoc(fs.doc(db, 'voice', 'secret'), { banned: [], bannedInfo: {} }, { merge: true });
    setupStatus = '✓ Reset done';
  } catch (err) { setupStatus = `Reset failed partway: ${err.code || err.message}`; }
  renderSetup();
}

// ---- test data, for practising the show. Test check-ins, votes and judge scores have ids with "test-" in them:
// the rules let the host write those (and only those) without being a judge or audience member.
const TEST_SINGERS = [
  ['Singer 1', 'Rolling in the Deep', 'Adele', 'Kelowna, BC'], ['Singer 2', 'Uptown Funk', 'Bruno Mars', 'Vancouver, BC'],
  ['Singer 3', 'Valerie', 'Amy Winehouse', 'Punjab, India'], ['Singer 4', 'Mr. Brightside', 'The Killers', 'Calgary, AB'],
  ['Singer 5', 'Dreams', 'Fleetwood Mac', 'Mexico City, Mexico'], ['Singer 6', 'Valerie', 'Mark Ronson', 'Dublin, Ireland'],
  ['Singer 7', 'Someone Like You', 'Adele', 'Seoul, South Korea'], ['Singer 8', 'Shallow', 'Lady Gaga & Bradley Cooper', 'Montreal, QC'],
  ['Singer 9', 'Halo', 'Beyoncé', 'Toronto, ON'], ['Singer 10', 'Take On Me', 'a-ha', 'Penticton, BC'],
  ['Singer 11', 'Bohemian Rhapsody', 'Queen', 'Edmonton, AB'], ['Singer 12', 'Lucky', 'Jason Mraz & Colbie Caillat', 'Honolulu, USA'],
  ['Singer 13', 'Jolene', 'Dolly Parton', 'Nashville, USA'], ['Singer 14', 'Bad Guy', 'Billie Eilish', 'Surrey, BC'],
  ['Singer 15', 'Shake It Off', 'Taylor Swift', 'Victoria, BC'], ['Singer 16', 'Hallelujah', 'Leonard Cohen', 'Halifax, NS'],
  ['Singer 17', 'Respect', 'Aretha Franklin', 'Lagos, Nigeria'], ['Singer 18', 'Viva la Vida', 'Coldplay', 'London, UK'],
  ['Singer 19', 'Driver\'s License', 'Olivia Rodrigo', 'Kamloops, BC'], ['Singer 20', 'Love Story', 'Taylor Swift', 'Manila, Philippines'],
  ['Singer 21', 'Wonderwall', 'Oasis', 'Manchester, UK'], ['Singer 22', 'Stay With Me', 'Sam Smith', 'Saskatoon, SK'],
  ['Singer 23', 'Thinking Out Loud', 'Ed Sheeran', 'Winnipeg, MB'], ['Singer 24', 'Ironic', 'Alanis Morissette', 'Ottawa, ON'],
  ['Singer 25', 'Before He Cheats', 'Carrie Underwood', 'Vernon, BC'], ['Singer 26', 'Rolling in the Deep', 'Adele', 'Nairobi, Kenya'],
  ['Singer 27', 'Hotel California', 'Eagles', 'Los Angeles, USA'], ['Singer 28', 'Fix You', 'Coldplay', 'Regina, SK'],
  ['Singer 29', 'Bennie and the Jets', 'Elton John', 'Sydney, Australia'], ['Singer 30', 'Wrecking Ball', 'Miley Cyrus', 'Prince George, BC'],
  ['Singer 31', 'All of Me', 'John Legend', 'Kingston, Jamaica'], ['Singer 32', 'Total Eclipse of the Heart', 'Bonnie Tyler', 'Cardiff, Wales'],
];
// Each test singer signs in with a made-up email and has filled in the sign-up form, so their details can be opened and edited
const testSingerEmail = (i) => `singer${i + 1}.test@example.com`;
// A duo: Singer 15 (next up once the test data loads) is the team captain, and this teammate sings with them
const TEST_TEAM = { captain: 't15', id: 't15tm1', name: 'Teammate 15', email: 'teammate15.test@example.com' };
const TEST_JUDGES = [['Judge Maya', 'maya.test@example.com'], ['Judge Theo', 'theo.test@example.com'], ['Judge Sam', 'sam.test@example.com'], ['Judge Riley', 'riley.test@example.com']];
const TEST_OPENED = 14, TEST_FANS = 24; // mid-show: 14 sung (more than 10, so the finale has a top 10 slide)
// The stages test data can load the show at
const TEST_STAGES = {
  before: { label: 'Before the show', hint: 'Singers and judges ready, nobody checked in, check-in closed, show on April 2 at 7 pm' },
  preshow: { label: 'Pre-show', hint: `${TEST_FANS} fans checked in, nobody on stage yet, the show starts in 30 minutes` },
  during: { label: 'Mid-show', hint: `Started an hour ago: ${TEST_OPENED} acts sung and scored (two tied exactly near the top), the last one's voting closed` },
  after: { label: 'After the show', hint: 'Everyone has sung, scoring locked, the results finale finished, the feedback form open with answers in' },
};
// The next April 2 at 7 pm (the "before the show" start time)
function nextApril2() {
  const now = new Date();
  const d = new Date(now.getFullYear(), 3, 2, 19, 0);
  return d > now ? d : new Date(now.getFullYear() + 1, 3, 2, 19, 0);
}
// Pre-show slides: 4 "Brought to you by" logos and 3 "Special thanks" (made-up names; pictures drawn below)
const TEST_SPONSORS = [['ts1', 'Northside Pizza', '#e8513d'], ['ts2', 'Lakeview Coffee', '#7a4a2a'], ['ts3', 'Summit Sound Co.', '#2a6fdb'], ['ts4', 'Campus Print Shop', '#1f9d6b']];
// Finale: 3 prizes (names only, so your own prize and trophy pictures are never touched) and 5 special thanks
const TEST_PRIZES = ['Nintendo Switch 2', 'AirPods Pro', 'Soundcore speaker'];
const TEST_PRIZE_ICONS = ['🎮', '🎧', '🔊'];
const TEST_BREAKS = [[8, 10], [16, 15], [24, 10]]; // intermissions in the show order: after the 8th, 16th and 24th acts (minutes)
// A prize picture: the emoji and its name on a see-through PNG, like a product photo
function prizePicture(icon, name) {
  const c = document.createElement('canvas'); c.width = c.height = 400;
  const x = c.getContext('2d');
  x.textAlign = 'center'; x.textBaseline = 'middle';
  x.font = '200px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  x.fillText(icon, 200, 170);
  x.font = '900 34px Montserrat, Arial, sans-serif'; x.fillStyle = '#fff';
  x.fillText(name.toUpperCase(), 200, 345, 380);
  return c.toDataURL('image/png');
}
const TEST_FIN_THANKS = [['tf1', 'Mike Ouellet', 'for providing an amazing venue!', '#8e44ad'], ['tf2', 'UBCO Students\' Union', 'for funding the show', '#2a6fdb'],
  ['tf3', 'Summit Sound Co.', 'for the sound system', '#00a3c4'], ['tf4', 'Our volunteers', '', '#1f9d6b'], ['tf5', 'Jordan Lee', 'for the lighting', '#e8513d']];
const TEST_THANKS = [['tt1', 'Food', 'Northside Pizza', '#f5a623', '#e8513d'], ['tt2', 'Drinks', 'Lakeview Coffee', '#c2185b', '#7a4a2a'], ['tt3', 'Sound', 'Summit Sound Co.', '#00a3c4', null]];
// A square picture with words on a coloured background (shown cropped to a circle)
function testPicture(text, bg) {
  const c = document.createElement('canvas'); c.width = c.height = 240;
  const x = c.getContext('2d');
  x.fillStyle = bg; x.fillRect(0, 0, 240, 240);
  const words = text.toUpperCase().split(' ');
  x.font = '900 40px Montserrat, Arial, sans-serif';
  const size = Math.min(40, Math.floor(40 * 170 / Math.max(...words.map((w) => x.measureText(w).width))));
  x.font = `900 ${size}px Montserrat, Arial, sans-serif`;
  x.fillStyle = '#fff'; x.textAlign = 'center'; x.textBaseline = 'middle';
  words.forEach((w, i) => x.fillText(w, 120, 120 + (i - (words.length - 1) / 2) * size * 1.15));
  return c.toDataURL('image/jpeg', 0.85);
}
async function loadTestData(stage = 'during') {
  if (!TEST_STAGES[stage]) return;
  if (!confirm(`Load test data at "${TEST_STAGES[stage].label}" (${TEST_STAGES[stage].hint})?\n\nThis deletes every vote, judge score and check-in, and swaps in ${TEST_SINGERS.length + 1} test singers (one duo), 4 test judges, ${TEST_SPONSORS.length} sponsors, ${TEST_THANKS.length} special thanks, ${TEST_PRIZES.length} prizes (with pictures), ${TEST_BREAKS.length} intermissions in the show order and ${TEST_FIN_THANKS.length} finale special thanks.${config.testData ? '' : ' Your own singers, judges, sponsors, prizes and thanks are saved first; "Put my setup back" restores them.'}`)) return;
  setupStatus = `Loading test data (${TEST_STAGES[stage].label})…`; renderSetup();
  try {
    // Test data from before prizes and finale thanks were part of it: save your own of those into the backup first
    const bk = secret?.setupBackup;
    if (config.testData && bk && !('prizes' in bk)) {
      await fs.setDoc(fs.doc(db, 'voice', 'secret'), { setupBackup: { ...bk, prizes: config.prizes || [], finThanks: config.finThanks || [] } }, { merge: true });
    }
    await wipe(['voiceVotes', 'voiceJudgeScores', 'voiceTiebreakVotes', 'voiceFeedback', 'voiceFeedbackDone', 'voiceAudience', 'voiceSingerResults']);
    if (!config.testData) {
      // Your own prize pictures are copied aside (they're too big for the backup), and put back with your setup
      await Promise.all([1, 2, 3].map((n) => photo(`prize${n}`) && fs.setDoc(fs.doc(db, 'voicePhotos', `bk-prize${n}`), { data: photo(`prize${n}`), updatedAt: fs.serverTimestamp() })));
      await fs.setDoc(fs.doc(db, 'voice', 'secret'), { setupBackup: { showOrder: { gap: config.showOrder?.gap ?? null, gaps: config.showOrder?.gaps || {}, lens: config.showOrder?.lens || {}, breaks: config.showOrder?.breaks || {} } } }, { merge: true });
      await fs.setDoc(fs.doc(db, 'voice', 'secret'), { setupBackup: { performers: performers(), judges: judges(), audienceWeight: config.audienceWeight ?? 1, sponsors: config.sponsors || [], thanks: config.thanks || [], prizes: config.prizes || [], finThanks: config.finThanks || [], showAt: config.showAt ?? null, doorsAt: config.doorsAt ?? null, joinOpen: !!config.joinOpen } }, { merge: true });
    }
    const ps = TEST_SINGERS.map(([name, song, artist, hometown], i) => ({ id: `t${String(i + 1).padStart(2, '0')}`, name, song, artist, hometown }));
    const cap = ps.find((p) => p.id === TEST_TEAM.captain), mate = { id: TEST_TEAM.id, name: TEST_TEAM.name, song: cap.song, artist: cap.artist, hometown: 'Kelowna, BC', captain: cap.id };
    ps.splice(ps.indexOf(cap) + 1, 0, mate);
    const js = TEST_JUDGES.map(([name, email], i) => ({ id: `tj${i + 1}`, name, email, weight: 1 }));
    const sponsors = TEST_SPONSORS.map(([id, name]) => ({ id, name }));
    const thanks = TEST_THANKS.map(([id, what, by]) => ({ id, what, by }));
    const prizes = TEST_PRIZES.map((name) => ({ name }));
    const finThanks = TEST_FIN_THANKS.map(([id, title, sub]) => ({ id, title, sub }));
    const HOUR = 3600000, now = Date.now();
    const showAt = stage === 'before' ? nextApril2().getTime() : stage === 'preshow' ? now + HOUR / 2 : stage === 'during' ? now - HOUR : now - 3 * HOUR;
    await fs.setDoc(fs.doc(db, 'voice', 'config'), { performers: ps, ...(await saveJudges(js)), audienceWeight: 1, testData: stage, judgingLocked: stage === 'after', sponsors, thanks, prizes, finThanks,
      showAt: fs.Timestamp.fromMillis(showAt), doorsAt: fs.Timestamp.fromMillis(showAt - HOUR / 2), joinOpen: stage !== 'before', feedbackOpen: stage === 'after' }, { merge: true });
    const actIds = L.acts(ps).map((p) => p.id);
    await fs.updateDoc(fs.doc(db, 'voice', 'config'), { 'showOrder.breaks': Object.fromEntries(TEST_BREAKS.filter(([n]) => actIds[n - 1]).map(([n, mins]) => [actIds[n - 1], mins])) });
    await fs.setDoc(fs.doc(db, 'voice', 'secret'), { breakTaken: null, sched: null }, { merge: true });
    const pic = (id, data) => fs.setDoc(fs.doc(db, 'voicePhotos', id), { data, updatedAt: fs.serverTimestamp() });
    // Every test singer (the teammate too) gets the same profile picture
    const face = await fetch('img/test-singer.jpg').then((r) => r.blob()).then((b) => new Promise((ok) => { const fr = new FileReader(); fr.onload = () => ok(fr.result); fr.readAsDataURL(b); })).catch(() => '');
    await Promise.all([
      ...(face ? ps.map((p) => pic(p.id, face)) : []),
      ...TEST_SPONSORS.map(([id, name, bg]) => pic(`sp-${id}`, testPicture(name, bg))),
      ...TEST_THANKS.flatMap(([id, what, by, bg, logoBg]) => [pic(`th-${id}`, testPicture(what, bg)), ...(logoBg ? [pic(`th-${id}-logo`, testPicture(by, logoBg))] : [])]),
      ...TEST_FIN_THANKS.filter((_, i) => i !== 3).map(([id, title, , bg]) => pic(`ft-${id}`, testPicture(title, bg))), // one without a picture
      ...TEST_PRIZES.map((name, i) => pic(`prize${i + 1}`, prizePicture(TEST_PRIZE_ICONS[i], name))),
    ]);
    // Who has sung: nobody before the show, about half mid-show, everyone after (the teammate isn't scored: their captain's act is)
    const opened = L.acts(ps).slice(0, stage === 'during' ? TEST_OPENED : stage === 'after' ? actIds.length : 0).map((p) => p.id);
    await clearStage(opened);
    const signups = ps.flatMap((p) => {
      const i = Number(p.id.slice(1, 3)) - 1, isMate = p.id === TEST_TEAM.id, isCap = p.id === TEST_TEAM.captain;
      const email = isMate ? TEST_TEAM.email : testSingerEmail(i), [first, last] = splitName(p.name);
      const team = isCap ? { groupSize: GROUP_SIZES[1], captain: CAPTAIN_YES, captainName: '', teammateEmail: TEST_TEAM.email }
        : isMate ? { groupSize: GROUP_SIZES[1], captain: 'No', captainName: cap.name, prizeAgree: true } : { groupSize: GROUP_SIZES[0] };
      return [[fs.doc(db, 'voiceSingerAccess', email), { pid: p.id, first, last, ...(isMate ? { captain: cap.id } : {}) }],
        [fs.doc(db, 'voiceSingers', p.id), { pid: p.id, uid: isMate ? 'test-s15tm' : `test-s${String(i + 1).padStart(2, '0')}`, loginEmail: email, email, ...team,
          first, last, pronouns: ['She/Her', 'He/Him', 'They/Them'][i % 3], hometown: p.hometown, studentNumber: String(30000000 + i * 1379 + (isMate ? 7 : 0)),
          song: p.song, artist: p.artist, karafun: 'Yes, I would like to play the KaraFun version.', kfFound: 'yes', key: '0 (Original Key)',
          // When they want to perform: a mix of the four answers, and one "Other" (a teammate goes with their captain's)
          ...(isMate ? {} : { timing: i === 9 ? 'Before 8 PM if possible, I have an early class' : SQ.timing[[0, 1, 2, 3, 3, 0, 2, 1, 3][i % 9]] }),
          about: isMate ? `Test teammate: sings with ${cap.name}.` : `Test singer ${i + 1}. Loves ${p.artist}.`, instagram: isMate ? 'testteammate15' : `testsinger${i + 1}`, consentShare: true, consentRules: true,
          submittedAt: fs.serverTimestamp(), updatedAt: fs.serverTimestamp() }]];
    });
    // Each singer gets a "true" level; judges and fans score around it
    const docs = [...signups];
    const fans = stage === 'before' ? [] : Array.from({ length: TEST_FANS }, (_, i) => `test-f${String(i + 1).padStart(2, '0')}`);
    fans.forEach((uid, i) => docs.push([fs.doc(db, 'voiceAudience', uid), { name: `Test fan ${i + 1}`, email: `fan${i + 1}.test@example.com`, code: 'TEST', joinedAt: fs.serverTimestamp() }]));
    const jitter = (n) => (Math.random() + Math.random() + Math.random() - 1.5) * n;
    // Two singers tie exactly near the top (the same judge scores and the same audience votes), to practise the tiebreaker
    const tie = stage === 'during' ? [opened[1], opened[4]].filter(Boolean) : [], made = {};
    // The test singers vote on the others too (from their own sign-in, never on their own act); singers in the tie
    // skip both tied acts, so the tie stays exact. Nobody votes before the show.
    const singerVoters = stage === 'before' ? [] : ps.map((p) => ({ uid: p.id === TEST_TEAM.id ? 'test-s15tm' : `test-s${p.id.slice(1, 3)}`, own: p.id === TEST_TEAM.id ? TEST_TEAM.captain : p.id }));
    for (const pid of opened) {
      const twin = tie.length === 2 && pid === tie[1] ? made[tie[0]] : null;
      const level = tie.includes(pid) ? 9.3 : 5.5 + Math.random() * 3.5;
      const jsc = twin ? twin.jsc : js.map(() => Math.min(10, Math.max(0, Math.round((level + jitter(1.6)) * 2) / 2)));
      const fv = twin ? twin.fv : fans.map(() => (Math.random() < 0.85 ? Math.min(10, Math.max(1, Math.round(level + 0.4 + jitter(2.4)))) : null));
      const sv = twin ? twin.sv : singerVoters.map((v) => (v.own !== pid && !(tie.includes(pid) && tie.includes(v.own)) && Math.random() < 0.7
        ? Math.min(10, Math.max(1, Math.round(level + jitter(2.2)))) : null));
      made[pid] = { jsc, fv, sv };
      js.forEach((j, i) => docs.push([fs.doc(db, 'voiceJudgeScores', `${pid}_test-j${i + 1}`),
        { pid, uid: `test-j${i + 1}`, email: j.email, score: jsc[i], note: '', at: fs.serverTimestamp() }]));
      fans.forEach((uid, i) => { if (fv[i] != null) docs.push([fs.doc(db, 'voiceVotes', `${pid}_${uid}`), { pid, uid, score: fv[i], at: fs.serverTimestamp() }]); });
      singerVoters.forEach(({ uid }, i) => { if (sv[i] != null) docs.push([fs.doc(db, 'voiceVotes', `${pid}_${uid}`), { pid, uid, score: sv[i], at: fs.serverTimestamp() }]); });
    }
    // After the show: the finale's ranking locked in (as the host would have), and answers on the feedback form
    let finale = null, nSheets = 0, testResults = null;
    if (stage === 'after') {
      const tv = [], tj = [];
      for (const pid of opened) {
        made[pid].fv.forEach((score, i) => score != null && tv.push({ pid, uid: fans[i], score }));
        made[pid].sv.forEach((score, i) => score != null && tv.push({ pid, uid: singerVoters[i].uid, score }));
        made[pid].jsc.forEach((score, i) => tj.push({ pid, email: js[i].email, score }));
      }
      const voters = new Set([...fans, ...singerVoters.map((v) => v.uid)]);
      const ranked = L.ranking(L.acts(ps), opened, (pid) => L.scoreFor(pid, { votes: tv, jscores: tj, judges: js, audienceWeight: 1, voters }));
      testResults = ranked.map((r) => ({ pid: r.p.id, score: r.s.final }));
      finale = { ...L.buildFinale(actIds, ranked.map((r) => r.p.id)), thanks: finThanks.map((x) => ({ id: x.id, title: x.title, sub: x.sub || '' })) };
      const sheets = [...fans.filter(() => Math.random() < 0.75).map(() => 'audience'), ...actIds.filter(() => Math.random() < 0.5).map(() => 'singer'), ...js.map(() => 'judge')];
      nSheets = sheets.length;
      for (const role of sheets) docs.push([fs.doc(fs.collection(db, 'voiceFeedback')), { role, answers: FB.testAnswers(role, Math.random, fbSections()), at: fs.serverTimestamp() }]);
    }
    for (let i = 0; i < docs.length; i += 400) {
      const b = fs.writeBatch(db);
      docs.slice(i, i + 400).forEach(([ref, data]) => b.set(ref, data));
      await b.commit();
    }
    // Where the stage is: the pre-show slides from the start (before / pre-show), the last singer's voting just closed
    // (mid-show), or the finale's last slide (after)
    if (stage === 'during') await setLive({ current: opened.at(-1), phase: 'closed', endsAt: null });
    if (stage === 'after') {
      await fs.setDoc(fs.doc(db, 'voice', 'secret'), { finale }, { merge: true });
      await publishResults(testResults); // the feedback form is open, so the singers see their place
      await setLive({ current: null, phase: 'finale', step: L.finaleSteps(finale).length - 1, shown: 0, winnerMusic: 'off' });
    }
    if (stage === 'before' || stage === 'preshow') await setLive({ preshowAt: fs.Timestamp.now(), slidePaused: null });
    draftDirty = false;
    setupStatus = `✓ Test data loaded at "${TEST_STAGES[stage].label}": ${ps.length} singers (${opened.length} scored; Singer 15 and ${TEST_TEAM.name} are a duo), ${fans.length} fans, ${sponsors.length} sponsors, ${thanks.length} special thanks, ${prizes.length} prizes, ${TEST_BREAKS.length} intermissions, ${finThanks.length} finale special thanks${tie.length === 2 ? `. ${L.actName(ps, ps.find((p) => p.id === tie[0]))} and ${L.actName(ps, ps.find((p) => p.id === tie[1]))} are tied exactly, to practise the tiebreaker (Results tab)` : ''}${stage === 'after' ? `. ${nSheets} feedback answer sheets, and the results finale is on its last slide` : ''}`;
  } catch (err) {
    setupStatus = err.code === 'permission-denied'
      ? "Couldn't load test data: publish the latest misc/firestore.rules in the Firebase console first."
      : `Couldn't load test data: ${err.code || err.message}`;
  }
  renderSetup();
}
// Saves each judge's sign-in email as a private voiceJudgeAccess/{email} { id } (and removes judges who are gone), then
// returns what goes in voice/config: the judges without their emails. The access docs are written first, so a judge
// never loses access while the config changes.
async function saveJudges(js) {
  const list = js.map((j) => ({ ...j, id: judgeId(j), email: String(j.email || '').trim().toLowerCase() }));
  const want = new Map(list.filter((j) => j.email).map((j) => [j.email, { id: j.id }]));
  await Promise.all([
    ...[...want].filter(([em, d]) => judgeAccess.find((a) => a.email === em)?.id !== d.id).map(([em, d]) => fs.setDoc(fs.doc(db, 'voiceJudgeAccess', em), d)),
    // only once the list has loaded, so nothing is deleted by mistake
    ...(judgeAccessLoaded ? judgeAccess.filter((a) => !want.has(a.email)).map((a) => fs.deleteDoc(fs.doc(db, 'voiceJudgeAccess', a.email))) : []),
  ]);
  return { judges: list.map(({ email, ...j }) => j), judgeEmails: fs.deleteField() };
}
// A setup saved before the emails moved out of voice/config: move them now (once, from a host's page)
let judgesMoving = false;
async function maybeMoveJudgeEmails() {
  if (judgesMoving || SCREEN || role !== 'owner' || !judgeAccessLoaded) return;
  if (!('judgeEmails' in config) && !(config.judges || []).some((j) => j.email)) return;
  judgesMoving = true;
  try { await fs.setDoc(fs.doc(db, 'voice', 'config'), await saveJudges(judges()), { merge: true }); }
  catch (err) { fail("Couldn't move the judges' emails out of the public setup")(err); }
  judgesMoving = false;
}
async function restoreSetup() {
  const b = secret?.setupBackup;
  if (!b || !confirm(`Put your own setup back (${(b.performers || []).length} singers, ${(b.judges || []).length} judges, ${(b.sponsors || []).length} sponsors, ${(b.thanks || []).length} special thanks)? This deletes the test data: every vote, judge score and check-in.`)) return;
  setupStatus = 'Restoring…'; renderSetup();
  try {
    await wipe(['voiceVotes', 'voiceJudgeScores', 'voiceTiebreakVotes', 'voiceFeedback', 'voiceFeedbackDone', 'voiceAudience', 'voiceSingerResults']);
    await clearStage();
    const js = b.judges || [];
    await fs.setDoc(fs.doc(db, 'voice', 'config'), { performers: b.performers || [], ...(await saveJudges(js)), audienceWeight: b.audienceWeight ?? 1, testData: false,
      sponsors: b.sponsors || [], thanks: b.thanks || [], ...('showAt' in b ? { showAt: b.showAt, doorsAt: b.doorsAt ?? null } : {}), joinOpen: !!b.joinOpen, feedbackOpen: false, judgingLocked: false, ...('prizes' in b ? { prizes: b.prizes, finThanks: b.finThanks || [] } : {}) }, { merge: true });
    // The test singers' sign-ups and the test pictures go too
    await Promise.all([...TEST_SINGERS.flatMap((_, i) => [fs.doc(db, 'voiceSingerAccess', testSingerEmail(i)), fs.doc(db, 'voiceSingers', `t${String(i + 1).padStart(2, '0')}`)]),
      fs.doc(db, 'voiceSingerAccess', TEST_TEAM.email), fs.doc(db, 'voiceSingers', TEST_TEAM.id), fs.doc(db, 'voiceTeamSongs', TEST_TEAM.captain)]
      .map((ref) => fs.deleteDoc(ref).catch(() => {})));
    await Promise.all([...TEST_SPONSORS.map(([id]) => `sp-${id}`), ...TEST_THANKS.flatMap(([id]) => [`th-${id}`, `th-${id}-logo`]), ...TEST_FIN_THANKS.map(([id]) => `ft-${id}`)]
      .map((id) => fs.deleteDoc(fs.doc(db, 'voicePhotos', id)).catch(() => {})));
    // Your prize pictures and show order's intermissions, transitions and song lengths
    await Promise.all([1, 2, 3].map(async (n) => {
      const bk = await fs.getDoc(fs.doc(db, 'voicePhotos', `bk-prize${n}`)).catch(() => null);
      if (bk?.exists()) { await fs.setDoc(fs.doc(db, 'voicePhotos', `prize${n}`), { data: bk.data().data, updatedAt: fs.serverTimestamp() }); await fs.deleteDoc(bk.ref); }
      else await fs.deleteDoc(fs.doc(db, 'voicePhotos', `prize${n}`)).catch(() => {});
    }));
    const so = b.showOrder || {};
    await fs.updateDoc(fs.doc(db, 'voice', 'config'), { 'showOrder.gap': so.gap ?? L.DEFAULT_GAP, 'showOrder.gaps': so.gaps || {}, 'showOrder.lens': so.lens || {}, 'showOrder.breaks': so.breaks || {} });
    await fs.updateDoc(fs.doc(db, 'voice', 'secret'), { setupBackup: fs.deleteField(), breakTaken: null, sched: null });
    draftDirty = false;
    setupStatus = '✓ Your setup is back';
  } catch (err) { setupStatus = `Couldn't restore: ${err.code || err.message}`; }
  renderSetup();
}

// Host tabs: the open tab is remembered, so a reload comes back to it
const HOST_TABS = ['live', 'results', 'audience', 'singers', 'judges', 'audio', 'order', 'setup', 'feedback'];
function showTab(name) {
  tab = HOST_TABS.includes(name) ? name : 'live';
  localStorage.setItem('voice-host-tab', tab);
  for (const x of $('host').querySelectorAll('.tabs button[data-tab]')) {
    const on = x.dataset.tab === tab;
    x.classList.toggle('on', on);
    x.setAttribute('aria-selected', String(on));
  }
  for (const t of HOST_TABS) $(`tab-${t}`).hidden = t !== tab;
}
showTab(localStorage.getItem('voice-host-tab'));
$('host').querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tab]');
  if (!b) return;
  showTab(b.dataset.tab);
  render();
});

function renderHost() {
  $('singCount').textContent = performers().length || '';
  const unseen = notes.filter((n) => n.from === 'singer' && !n.seen).length;
  $('changeCount').textContent = unseen ? `🔔 ${unseen}` : ''; // saved singers and judges, like the audience count
  $('judgeCount').textContent = judges().length || '';
  $('fbCount').textContent = feedback.length || '';
  renderLive();
  renderResults();
  renderFeedbackTab();
  renderAudience();
  renderAudio();
  renderOrder();
  // Don't rebuild the setup form while someone is typing in it (a focused button, like a photo's ✕, doesn't count)
  const a = document.activeElement;
  if (!dragRow && !(inSetup(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) renderSetup();
}

// ---------------------------------------------------------------- show order (host)
// The running order (from Performers) with each song's length, the transitions between singers and any intermissions,
// timed from the show's start. Saved in config.showOrder (see show-logic.js). Song lengths are looked up here: KaraFun
// songs from MusicBrainz (at the singer's tempo), uploaded backing tracks from the file. A host can type their own.
const showOrder = () => config.showOrder || {};
const saveOrder = (data) => setConfig({ showOrder: data });
// The host's changes in the Show order tab, kept here until they press Save (null = nothing changed)
let orderDraft = null;
const editOrder = () => (orderDraft ||= JSON.parse(JSON.stringify({ gap: showOrder().gap, gaps: showOrder().gaps || {}, lens: showOrder().lens || {}, breaks: showOrder().breaks || {}, finaleMins: L.finaleMins(showOrder()) })));
const orderShown = () => (orderDraft ? { ...showOrder(), ...orderDraft } : showOrder());
const orderSchedule = () => L.buildSchedule(acts().map((p) => p.id), orderShown(), showMs() || 0);
// What an act's song length depends on, so it's looked up again when that changes
function lenSource(p) {
  const d = singerDetails[p.id] || {};
  if (d.karafun === SQ.karafun[1] && /^https?:\/\//i.test(d.trackLink || '')) return { k: `track|${d.trackName || d.trackLink}`, url: d.trackLink };
  const song = String(d.song || p.song || '').trim(), artist = String(d.artist || p.artist || '').trim();
  return song && artist ? { k: `kf|${song}|${artist}|${tempoNum(d.tempo)}`.toLowerCase(), song, artist, tempo: tempoNum(d.tempo) } : null;
}
const lenTried = new Set();
let lenBusy = false;
async function ensureLengths() {
  if (lenBusy || !isOwner()) return;
  const todo = acts().map((p) => ({ p, src: lenSource(p) })).filter(({ p, src }) => src && showOrder().auto?.[p.id]?.k !== src.k && !lenTried.has(`${p.id}|${src.k}`));
  if (!todo.length) return;
  lenBusy = true;
  try {
    for (const { p, src } of todo) {
      lenTried.add(`${p.id}|${src.k}`);
      let secs;
      if (src.url) {
        secs = await new Promise((res) => { const a = new Audio(); a.preload = 'metadata'; a.onloadedmetadata = () => res(Number.isFinite(a.duration) ? Math.round(a.duration) : undefined); a.onerror = () => res(undefined); a.src = src.url; setTimeout(() => res(undefined), 15000); });
      } else {
        const found = await musicBrainzLength(src.song, src.artist);
        secs = found == null ? found : L.tempoSecs(found, src.tempo);
      }
      if (secs !== undefined) await saveOrder({ auto: { [p.id]: { k: src.k, secs: secs || 0 } } }); // 0: not found, so it isn't asked again
    }
  } finally { lenBusy = false; }
}
// Host only: how far ahead or behind the show is, checked when each singer first goes on stage
function noteSchedule(pid) {
  const ms = showMs();
  if (!ms) return;
  const row = L.buildSchedule(acts().map((p) => p.id), showOrder(), ms).rows.find((r) => r.id === pid);
  if (row) fs.setDoc(fs.doc(db, 'voice', 'secret'), { sched: { pid, delta: Math.round((Date.now() - row.start) / 1000) } }, { merge: true }).catch(() => {});
}
function schedPill() {
  const s = secret?.sched;
  if (!s || !(live.opened || []).includes(s.pid) || !perfById(s.pid)) return '';
  const st = L.scheduleStatus(s.delta);
  return `<span class="sched-pill sched-${st.cls}" title="Checked when ${esc(actName(perfById(s.pid)))} went on stage (${Math.abs(s.delta)} seconds ${s.delta < 0 ? 'early' : 'late'})">${st.text}</span>`;
}
function renderOrder() {
  const el = $('tab-order');
  if (!el || el.hidden || el.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return; // not under someone typing
  ensureLengths();
  const so = orderShown(), ms = showMs(), { rows, finale, end } = orderSchedule(), list = acts();
  const at = (t) => (ms ? clockAt(t) : `+${L.clock(t / 1000)}`);
  const gapDefault = L.orderGap({ gap: so.gap }, '');
  const from = (r) => (r.from === 'host' ? 'yours' : r.from === 'found' ? (lenSource(perfById(r.id))?.url ? 'from the backing track' : 'from MusicBrainz') : so.auto?.[r.id] ? 'not found: a guess' : lenSource(perfById(r.id)) ? 'looking it up…' : 'no song yet: a guess');
  const body = rows.map((r, i) => {
    const p = perfById(r.id), own = so.lens?.[r.id] > 0, ownGap = so.gaps?.[r.id] != null;
    const brk = r.brk
      ? `<li class="order-break"><span class="o-time">${at(r.brk.start)}</span><b>☕ Intermission</b>
          <label class="o-in"><input type="number" min="1" max="180" step="1" data-so="brk" data-id="${esc(r.id)}" value="${r.brk.mins}" aria-label="Intermission length in minutes"> min</label>
          <span class="muted small">until ${at(r.brk.end)}</span><button class="btn sm ghost" data-so-del="${esc(r.id)}">Remove</button></li>`
      : '';
    // Between two acts: "+ Intermission" (after the one before) and this act's transition, on one line on a computer
    const prev = rows[i - 1], addBtn = prev && !prev.brk ? `<button class="btn sm ghost" data-so-add="${esc(prev.id)}">+ Intermission</button>` : '';
    return `<li class="order-gap">${addBtn}<label class="o-in">Transition <input type="text" inputmode="decimal" maxlength="5" data-so="gap" data-id="${esc(r.id)}" value="${ownGap ? L.clock(r.gap) : ''}" placeholder="${L.clock(gapDefault)}" aria-label="Transition before ${esc(p.name)}, m:ss"></label>${ownGap ? '<span class="muted small">changed</span>' : ''}</li>
      <li class="order-row"><span class="o-time">${at(r.start)}</span>${actAvatar(p, 'sm')}
        <span class="o-who"><b>${i + 1}. ${esc(actName(p))}</b>${p.song ? `<span class="muted small o-song">“${esc(p.song)}”${p.artist ? ` · ${esc(p.artist)}` : ''}</span>` : ''}</span>
        <label class="o-in o-len">Song <input type="text" inputmode="decimal" maxlength="5" data-so="len" data-id="${esc(r.id)}" value="${own ? L.clock(r.secs) : ''}" placeholder="${L.clock(r.secs)}" aria-label="Song length for ${esc(p.name)}, m:ss"></label>
        <span class="muted small o-from">${from(r)}</span></li>${brk}`;
  }).join('');
  const html = `<article class="card order-card">
      <div class="order-head"><h2>Show order</h2>${schedPill()}<span class="spacer"></span>
        <label class="o-pub" title="Singers, judges and the audience get a Show Order tab with the saved order"><input type="checkbox" data-so-pub${showOrder().published ? ' checked' : ''}> Published</label>
        ${orderDraft ? '<span class="muted small">Unsaved changes</span><button class="btn ghost" data-so-discard>Discard</button>' : '<span class="muted small">All changes saved</span>'}
        <button class="btn ${orderDraft ? 'primary' : ''}" data-so-save${orderDraft ? '' : ' disabled'}>Save show order</button></div>
      <p class="muted">${ms ? `Starts ${esc(showWhenText())} · ends about <b>${clockAt(end)}</b> · <b>${L.durText(end - ms)}</b> total` : `Set the show's start time (Live tab) to see clock times. Runs about <b>${L.durText(end)}</b>`} · ${list.length} act${list.length === 1 ? '' : 's'}</p>
      <label class="o-in o-default">Transition between singers <input type="text" inputmode="decimal" maxlength="5" data-so="gapAll" value="${L.clock(gapDefault)}" aria-label="Default transition between singers, m:ss"></label>
      <p class="hint">The order comes from <b>Performers</b>. Type times as <b>3:30</b> (or <b>3.5</b> minutes); clear a box to go back to the default or the looked-up length. The times update as you go; press <b>Save show order</b> to keep them. While the show runs, the status up top checks the schedule each time a singer goes on stage.</p>
      ${list.length ? `<ol class="order-list">${body}<li class="order-end"><span class="o-time">${at(finale.start)}</span><span class="muted">Last song ends</span></li>
        <li class="order-break order-fin"><span class="o-time">${at(finale.start)}</span><b>🏆 Results and Ending</b>
          <label class="o-in"><input type="number" min="0" max="180" step="1" data-so="fin" value="${finale.mins}" aria-label="Results and ending length in minutes"> min</label>
          <span class="muted small">until ${at(end)} · shows on the public show order</span></li></ol>` : '<p class="muted">Add your performers in <b>Performers</b> first.</p>'}
    </article>`;
  setHtml(el, html);
}
$('tab-order').addEventListener('change', (e) => {
  if (e.target.matches('[data-so-pub]')) { // straight away, not with Save
    const on = e.target.checked;
    setConfig({ showOrder: { published: on } }).then(() => notice(on ? '✓ Published: singers, judges and the audience can see the show order.' : 'Unpublished: the Show Order tab is hidden from everyone else.', 'ok', 3500));
    return;
  }
  const t = e.target.closest('input[data-so]');
  if (!t) return;
  const id = t.dataset.id, v = t.value.trim(), kind = t.dataset.so;
  if (kind === 'fin') {
    const n = Math.round(Number(v));
    if (v === '' || !(n >= 0 && n <= 180)) { notice('Results and Ending is 0 to 180 minutes.', 'err', 3000); t.blur(); $('tab-order')._html = null; return renderOrder(); }
    editOrder().finaleMins = n;
  } else if (kind === 'brk') {
    const n = Math.round(Number(v));
    if (!(n >= 1 && n <= 180)) { notice('An intermission is 1 to 180 minutes.', 'err', 3000); t.blur(); $('tab-order')._html = null; return renderOrder(); }
    editOrder().breaks[id] = n;
  } else {
    const secs = v === '' ? null : L.parseBreakLeft(v);
    if (v !== '' && secs == null) { notice('Type a time like 3:30 (or 3.5 minutes).', 'err', 3000); t.blur(); $('tab-order')._html = null; return renderOrder(); }
    const d = editOrder();
    if (kind === 'gapAll') d.gap = secs ?? L.DEFAULT_GAP;
    else if (kind === 'gap') { if (secs == null) delete d.gaps[id]; else d.gaps[id] = secs; }
    else if (kind === 'len') { if (secs) d.lens[id] = secs; else delete d.lens[id]; }
  }
  t.blur(); renderOrder();
});
addEventListener('beforeunload', (e) => { if (orderDraft) e.preventDefault(); }); // unsaved show order: the browser asks first
$('tab-order').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input[data-so]')) e.target.blur(); });
$('tab-order').addEventListener('focusout', () => setTimeout(() => { if (!$('tab-order').contains(document.activeElement)) renderOrder(); }, 0));
$('tab-order').addEventListener('click', (e) => {
  const add = e.target.closest('[data-so-add]'), del = e.target.closest('[data-so-del]');
  if (add) { editOrder().breaks[add.dataset.soAdd] = 15; renderOrder(); }
  if (del) { delete editOrder().breaks[del.dataset.soDel]; renderOrder(); }
  if (e.target.closest('[data-so-discard]')) { orderDraft = null; renderOrder(); }
  if (e.target.closest('[data-so-save]') && orderDraft) {
    const d = orderDraft; // whole maps, so removed transitions, lengths and intermissions go too
    fs.updateDoc(fs.doc(db, 'voice', 'config'), { 'showOrder.gap': d.gap ?? L.DEFAULT_GAP, 'showOrder.gaps': d.gaps, 'showOrder.lens': d.lens, 'showOrder.breaks': d.breaks, 'showOrder.finaleMins': L.finaleMins(d) })
      .then(() => { if (orderDraft === d) orderDraft = null; notice('✓ Show order saved.', 'ok', 2500); renderOrder(); })
      .catch(fail("Couldn't save the show order"));
  }
});

// ---------------------------------------------------------------- audio balance (host)
function audioClips() {
  const out = [{ key: 'intermission', src: INTERMISSION_SRC, name: 'Intermission sound', group: 'Sounds' }];
  out.push({ key: 'winner', src: winnerSrc(), name: "Winner's song", sub: secret?.winnerSong?.name || 'Celebration (built in)', group: 'Sounds' });
  for (const j of judgeList()) { const c = photo(`${j.id}-walkon`); if (c) out.push({ key: `walkon:${j.id}`, src: c, name: j.name, group: 'Judges\' walk-on clips' }); }
  for (const p of performers()) {
    const d = singerDetails[p.id];
    if (d && /^https?:\/\//i.test(d.trackLink || '')) out.push({ key: `track:${p.id}`, src: d.trackLink, name: p.name, sub: d.trackName || '', group: 'Singers\' backing tracks', track: true });
  }
  return out;
}
const previewPlayer = corsAudio();
let previewKey = '';
function renderAudio() {
  const el = $('tab-audio');
  if (!el || (el.contains(document.activeElement) && document.activeElement.type === 'range')) return; // don't redraw under a moving slider
  const clips = audioClips();
  for (const c of clips) if (!c.track) measureSrc(c.src).then((v) => { if (v !== undefined && el._lv?.[c.src] !== v) { (el._lv ||= {})[c.src] = v; scheduleRender(); } });
  const groups = [...new Set(clips.map((c) => c.group))];
  const lvText = (c) => {
    const db = clipLevel(c.key, c.src);
    if (db == null) return c.track ? '<span class="muted">Not measured</span> <button class="btn sm ghost" data-measure="' + esc(c.key) + '">Measure</button>' : `<span class="muted">${levels.has(c.src) && levels.get(c.src) === undefined ? 'Measuring…' : 'Not measured'}</span>`;
    const g = levelGain(db);
    return `<span class="muted">Level ${db.toFixed(1)} dB · ${g < 0.999 ? `turned down ${(-20 * Math.log10(g)).toFixed(1)} dB` : 'already at the common level'}</span>`;
  };
  setHtml(el, `<article class="card">
    <h3>Audio balance</h3>
    <p class="hint">Everything the big screen plays is measured and loud clips are turned down so they all sound about the same.
      Fine-tune any of them with its slider (100% = the balanced level, up to 200%). The master slider turns everything up or down together. Changes apply on the big screen straight away. ▶ plays it here so you can compare.</p>
    <ul class="aud-list aud-master"><li><div class="aud-name"><b>Master volume</b><div class="small muted">Everything the big screen plays</div></div><span></span>
      <input type="range" min="0" max="200" step="1" value="${Math.round(manualVol('master') * 100)}" data-vol="master" aria-label="Master volume">
      <output class="aud-pct">${Math.round(manualVol('master') * 100)}%</output></li></ul>
    ${groups.map((g) => `<h4 class="aud-group">${esc(g)}</h4><ul class="aud-list">${clips.filter((c) => c.group === g).map((c) => `<li>
      <div class="aud-name"><b>${esc(c.name)}</b>${c.sub ? ` <span class="muted small">${esc(c.sub)}</span>` : ''}<div class="small">${lvText(c)}</div></div>
      <button class="btn sm" data-preview="${esc(c.key)}" aria-label="Play ${esc(c.name)} here">${previewKey === c.key && !previewPlayer.paused ? '⏸' : '▶'}</button>
      <input type="range" min="0" max="200" step="1" value="${Math.round(manualVol(c.key) * 100)}" data-vol="${esc(c.key)}" aria-label="${esc(c.name)} volume">
      <output class="aud-pct">${Math.round(manualVol(c.key) * 100)}%</output>${previewKey === c.key ? apBar(c) : ''}</li>`).join('')}</ul>`).join('')}
    ${clips.some((c) => c.track) ? '' : '<p class="muted small">Singers\' backing tracks show up here once they upload one on their sign-up form.</p>'}
  </article>`);
}
$('tab-audio').addEventListener('input', (e) => {
  if (e.target.matches('[data-ap-seek]')) { // scrubbing
    const d = previewPlayer.duration;
    if (Number.isFinite(d)) { previewPlayer.currentTime = (e.target.value / 1000) * d; apUpdate(true); }
    return;
  }
  const r = e.target.closest('input[data-vol]');
  if (!r) return;
  r.nextElementSibling.textContent = `${r.value}%`;
  if (previewKey === r.dataset.vol) { const c = audioClips().find((x) => x.key === previewKey); if (c) setVol(previewPlayer, levelGain(clipLevel(c.key, c.src)) * (r.value / 100) * manualVol('master')); }
  else if (r.dataset.vol === 'master' && previewKey) { const c = audioClips().find((x) => x.key === previewKey); if (c) setVol(previewPlayer, levelGain(clipLevel(c.key, c.src)) * manualVol(c.key) * (r.value / 100)); }
});
$('tab-audio').addEventListener('change', (e) => {
  const r = e.target.closest('input[data-vol]');
  if (!r) return;
  fs.setDoc(fs.doc(db, 'voice', 'config'), { audioVolumes: { [r.dataset.vol]: Number(r.value) / 100 } }, { merge: true }).catch(fail("Couldn't save the volume"));
  r.blur();
});
$('tab-audio').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  const c = audioClips().find((x) => x.key === (b.dataset.preview || b.dataset.measure));
  if (!c) return;
  if (b.dataset.preview) {
    if (previewKey === c.key && !previewPlayer.paused) previewPlayer.pause();
    else if (previewKey === c.key && !previewPlayer.ended && previewPlayer.currentTime > 0) previewPlayer.play().catch(() => {}); // carry on from where it was
    else { previewKey = c.key; previewPlayer.src = c.src; setVol(previewPlayer, volumeFor(c.key, c.src)); previewPlayer.currentTime = 0; previewPlayer.play().catch(() => {}); }
    $('tab-audio')._html = null; renderAudio();
  } else if (b.dataset.measure) {
    b.disabled = true; b.textContent = 'Measuring…';
    levels.delete(c.src);
    const v = await measureSrc(c.src);
    if (v == null) { notice("Couldn't measure that track here (the file server doesn't allow it). Set its volume by ear with the slider.", 'err'); b.disabled = false; b.textContent = 'Measure'; return; }
    await fs.setDoc(fs.doc(db, 'voiceSingers', c.key.slice(6)), { trackDb: String(v) }, { merge: true }).catch(fail("Couldn't save the level"));
  }
});
previewPlayer.addEventListener('ended', () => { $('tab-audio')._html = null; renderAudio(); });
// The preview's play bar: what's playing, where it's up to, and a slider to scrub through it
const apTime = (t) => (Number.isFinite(t) ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '–:––');
function apBar(c) {
  return `<div class="ap-bar"><div class="ap-info"><b>${esc(c.name)}</b>${c.sub ? ` · <span>${esc(c.sub)}</span>` : ''} <span class="muted" data-ap-len>${apTime(previewPlayer.duration)}</span></div>
    <div class="ap-row"><span class="ap-t" data-ap-cur>${apTime(previewPlayer.currentTime)}</span>
    <input type="range" class="ap-seek" data-ap-seek min="0" max="1000" step="1" value="${previewPlayer.duration > 0 ? Math.round((previewPlayer.currentTime / previewPlayer.duration) * 1000) : 0}" aria-label="Scrub through ${esc(c.name)}">
    <span class="ap-t" data-ap-dur>${apTime(previewPlayer.duration)}</span></div></div>`;
}
function apUpdate(scrubbing = false) {
  const el = $('tab-audio');
  const seek = el?.querySelector('[data-ap-seek]');
  if (!seek) return;
  const d = previewPlayer.duration, t = previewPlayer.currentTime;
  if (!scrubbing && document.activeElement !== seek && Number.isFinite(d) && d > 0) seek.value = String(Math.round((t / d) * 1000));
  seek.style.setProperty('--p', `${Number.isFinite(d) && d > 0 ? (t / d) * 100 : 0}%`);
  el.querySelector('[data-ap-cur]').textContent = apTime(t);
  for (const x of el.querySelectorAll('[data-ap-dur], [data-ap-len]')) x.textContent = apTime(d);
}
for (const ev of ['timeupdate', 'loadedmetadata', 'durationchange', 'seeked']) previewPlayer.addEventListener(ev, () => apUpdate());
// After a scrub, the slider follows the song again
$('tab-audio').addEventListener('change', (e) => { if (e.target.matches('[data-ap-seek]')) e.target.blur(); });

// ---------------------------------------------------------------- judges
// Scores are picked on a sideways wheel (swipe or scroll it, like the iPhone time picker turned on its side),
// or typed into the box next to it.
const SCORES = Array.from({ length: 21 }, (_, i) => i / 2); // 0, 0.5, … 10
const PICKS = [null, ...SCORES]; // the wheel: "–" (not scored yet), then 0 to 10
const ITEM_W = 56; // px, keep in step with .pick in voice.css
const saveTimers = {};
const dirtyScores = new Set();
const judgeName = () => judges().find((j) => j.email === judgeEmail())?.name || user?.displayName || '';

function renderJudge() {
  const me = judges().find((j) => j.email === judgeEmail());
  setHtml($('judgeHello'), `${me ? avatar(judgeId(me), me.name, 'md') : ''}<span>${esc(`Hello ${judgeName()}`.trim())}</span>`);
  const opened = acts().filter((p) => (live.opened || []).includes(p.id));
  // Newest first, with whoever's on stage at the top
  const order = [...opened].reverse().sort((a, b) => (b.id === live.current) - (a.id === live.current));
  const upcoming = acts().length - opened.length;
  const locked = !!config.judgingLocked && !viewRole(); // the host can always change a judge's scores
  const sig = JSON.stringify([order.map((p) => [p.id, actName(p), p.song, photo(p.id).length, ...L.teammatesOf(performers(), p.id).map((t) => photo(t.id).length)]), live.current, locked]); // a teammate's picture too
  const list = $('judgeList');
  if (list._sig !== sig) {
    list._sig = sig;
    list.innerHTML = `${order.length ? '' : `<article class="card center"><h3>${showMs() && !showStarted() ? waitingHeadline(false) : 'Nobody has performed yet.'}</h3>${showMs() && !showStarted() ? `<p class="show-when">📅 ${esc(showWhenText())}</p>` : ''}<p class="muted">Each singer appears here as they take the stage.</p></article>`}
      ${order.map((p) => `<article class="card jcard${p.id === live.current ? ' live' : ''}${locked ? ' locked' : ''}" data-pid="${p.id}">${locked ? '<span class="padlock corner" aria-hidden="true">🔒</span>' : ''}
        <div class="jhead">${actAvatar(p, 'md')}<div class="jname"><h3>${esc(actName(p))}</h3>${songLine(p) ? `<p class="muted">${songLine(p)}</p>` : ''}</div>
          ${p.id === live.current ? '<span class="phase phase-performing">On stage</span>' : ''}</div>
        <div class="picker-row">
          <div class="picker-wrap">
            <div class="picker" tabindex="${locked ? -1 : 0}" role="slider" aria-valuemin="0" aria-valuemax="10" aria-label="Score for ${esc(actName(p))}">
              ${PICKS.map((v) => `<button type="button" class="pick" data-v="${v ?? ''}" tabindex="-1">${fmtScore(v)}</button>`).join('')}
            </div>
            ${locked ? '<div class="chains" aria-hidden="true"><span class="chain c1"></span><span class="chain c2"></span><span class="padlock">🔒</span></div>' : ''}
          </div>
          <input class="jscore-input" type="number" min="0" max="10" step="0.5" inputmode="decimal" placeholder="–"
            aria-label="Type a score for ${esc(actName(p))}"${locked ? ' disabled' : ''}>
        </div>
        <textarea maxlength="500" rows="2" placeholder="Private notes (optional)"></textarea>
        <span class="save-status" role="status"></span>
      </article>`).join('')}
      ${upcoming ? `<p class="hint center-text">${upcoming} more singer${upcoming === 1 ? '' : 's'} to come.</p>` : ''}`;
    for (const card of list.querySelectorAll('.jcard')) setupPicker(card);
  }
  lockBanner(locked);
  // Fill in saved values, except in cards with an unsaved edit
  for (const card of list.querySelectorAll('.jcard')) {
    const pid = card.dataset.pid;
    if (dirtyScores.has(pid)) continue;
    const s = judgeScores()[pid];
    showScore(card, s ? s.score : null, false);
    const ta = card.querySelector('textarea');
    if (document.activeElement !== ta) ta.value = s?.note || '';
  }
}

// Put the wheel and the box on a score (null = not scored yet: wheel rests on "–", just before 0).
function showScore(card, score, smooth) {
  card._score = score;
  card.classList.toggle('unscored', score == null);
  const input = card.querySelector('.jscore-input');
  if (document.activeElement !== input) input.value = score == null ? '' : String(score);
  const picker = card.querySelector('.picker');
  picker.setAttribute('aria-valuenow', score ?? '');
  picker.setAttribute('aria-valuetext', score == null ? 'Not scored' : `${fmtScore(score)} out of 10`);
  const left = PICKS.indexOf(score ?? null) * ITEM_W;
  if (Math.abs(picker.scrollLeft - left) > 1) {
    card._settingWheel = true; // scrolling we did ourselves, not the judge
    picker.scrollTo({ left, behavior: smooth ? 'smooth' : 'instant' });
  }
  paintWheel(picker);
}

// Numbers fade and shrink away from the middle, like a picker wheel.
function paintWheel(picker) {
  const mid = picker.scrollLeft / ITEM_W;
  picker.querySelectorAll('.pick').forEach((el, i) => {
    const d = Math.min(Math.abs(i - mid), 4);
    el.style.opacity = String(1 - d * 0.22);
    el.style.transform = `scale(${1.25 - d * 0.12})`;
    el.classList.toggle('mid', d < 0.5);
  });
}

function setupPicker(card) {
  const picker = card.querySelector('.picker');
  let settle = 0, frame = 0;
  const userMoving = () => { card._settingWheel = false; dirtyScores.add(card.dataset.pid); };
  for (const ev of ['pointerdown', 'touchstart', 'wheel']) picker.addEventListener(ev, userMoving, { passive: true });
  picker.addEventListener('scroll', () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => paintWheel(picker));
    clearTimeout(settle);
    // Once it stops moving (momentum included), the number in the middle is the score
    settle = setTimeout(() => {
      if (card._settingWheel) { card._settingWheel = false; return; }
      const v = PICKS[Math.max(0, Math.min(PICKS.length - 1, Math.round(picker.scrollLeft / ITEM_W)))];
      if (v == null) { dirtyScores.delete(card.dataset.pid); if (card._score != null) showScore(card, card._score, true); return; } // "–" can't take a score away
      if (v !== card._score || card.classList.contains('unscored')) queueScore(card, v);
      else dirtyScores.delete(card.dataset.pid);
    }, 140);
  }, { passive: true });
}

// Scoring locked: a banner drops in from the top (when it locks, and once when the page opens locked)
let lockShown = null;
function lockBanner(locked) {
  if (locked === lockShown) return;
  const first = lockShown === null;
  lockShown = locked;
  let el = $('lockBanner');
  if (!locked) { el?.classList.remove('in'); return; }
  if (!el) { el = Object.assign(document.createElement('div'), { id: 'lockBanner', className: 'lock-banner', role: 'status' }); document.body.append(el); }
  el.innerHTML = '<span aria-hidden="true">🔒</span> The host has locked scoring. Your scores are final. You can still edit your notes.';
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('in')));
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.remove('in'), first ? 5000 : 7000);
}

function queueScore(card, score) {
  const pid = card.dataset.pid;
  // Locked: the score stays as it is, but notes on a scored singer can still change
  if (card.classList.contains('locked')) { if (score === undefined) saveLockedNote(card); return; }
  dirtyScores.add(pid);
  if (score !== undefined) showScore(card, score, true);
  if (card._score == null) { // a note before any score: wait for the score
    card.querySelector('.save-status').textContent = 'Pick a score to save your note.';
    dirtyScores.delete(pid);
    return;
  }
  if (viewRole() === 'judge') return saveForJudge(card);
  card.querySelector('.save-status').textContent = 'Saving…';
  clearTimeout(saveTimers[pid]);
  saveTimers[pid] = setTimeout(async () => {
    const note = card.querySelector('textarea').value.slice(0, 500);
    const value = card._score;
    try {
      await fs.setDoc(fs.doc(db, 'voiceJudgeScores', `${pid}_${user.uid}`),
        { pid, uid: user.uid, email: myEmail(), score: value, note, at: fs.serverTimestamp() });
      card.querySelector('.save-status').textContent = '✓ Saved';
    } catch (err) {
      card.querySelector('.save-status').textContent = `Not saved: ${err.code === 'permission-denied' ? 'scoring is locked or you are not a judge' : err.code || err.message}`;
    }
    dirtyScores.delete(pid);
  }, 500);
}

// Host viewing as a judge: saves as that judge. It updates the judge's own score if they have one, else keeps one for them
function saveForJudge(card) {
  const pid = card.dataset.pid, status = card.querySelector('.save-status');
  const j = judges().find((x) => x.email === viewId());
  if (!j) return;
  status.textContent = 'Saving…';
  clearTimeout(saveTimers[pid]);
  saveTimers[pid] = setTimeout(async () => {
    const had = judgeScores()[pid];
    const uid = had?.uid || `host-${judgeId(j).replace(/[^A-Za-z0-9-]/g, '')}`;
    try {
      await fs.setDoc(fs.doc(db, 'voiceJudgeScores', `${pid}_${uid}`),
        { pid, uid, email: j.email.toLowerCase(), score: card._score, note: card.querySelector('textarea').value.slice(0, 500), at: fs.serverTimestamp() });
      status.textContent = `✓ Saved for ${j.name || j.email}`;
    } catch (err) { status.textContent = `Not saved: ${err.code || err.message}`; }
    dirtyScores.delete(pid);
  }, 500);
}

function saveLockedNote(card) {
  const pid = card.dataset.pid, status = card.querySelector('.save-status');
  const saved = judgeScores()[pid];
  if (viewRole() === 'judge') { if (card._score != null) saveForJudge(card); return; }
  if (saved && saved.uid !== user.uid) { status.textContent = 'The host entered this score, so only they can change its note now.'; return; }
  if (!saved) { status.textContent = "Scoring is locked: notes only save for singers you'd scored."; return; }
  status.textContent = 'Saving…';
  clearTimeout(saveTimers[pid]);
  saveTimers[pid] = setTimeout(async () => {
    try {
      await fs.updateDoc(fs.doc(db, 'voiceJudgeScores', `${pid}_${user.uid}`), { note: card.querySelector('textarea').value.slice(0, 500), at: fs.serverTimestamp() });
      status.textContent = '✓ Note saved';
    } catch (err) { status.textContent = `Not saved: ${err.code || err.message}`; }
  }, 500);
}

// Typed scores: 0 to 10, rounded to the nearest half
function typedScore(input) {
  const n = parseFloat(String(input.value).replace(',', '.'));
  return Number.isFinite(n) ? Math.min(10, Math.max(0, Math.round(n * 2) / 2)) : null;
}
$('judgeList').addEventListener('input', (e) => {
  const card = e.target.closest('.jcard');
  if (!card) return;
  if (e.target.tagName === 'TEXTAREA') queueScore(card);
  else if (e.target.matches('.jscore-input')) {
    const v = typedScore(e.target);
    if (v != null) queueScore(card, v);
  }
});
$('judgeList').addEventListener('change', (e) => {
  if (!e.target.matches('.jscore-input')) return;
  const card = e.target.closest('.jcard');
  const v = typedScore(e.target);
  e.target.value = v == null ? (card._score ?? '') : String(v); // tidy what's in the box
});
$('judgeList').addEventListener('keydown', (e) => {
  const card = e.target.closest('.jcard');
  if (!card) return;
  if (e.target.matches('.jscore-input') && e.key === 'Enter') e.target.blur();
  if (!e.target.matches('.picker')) return;
  const step = { ArrowRight: 0.5, ArrowUp: 0.5, ArrowLeft: -0.5, ArrowDown: -0.5 }[e.key];
  if (step == null && e.key !== 'Home' && e.key !== 'End') return;
  e.preventDefault();
  if (card._score == null && step != null && step < 0) return;
  const v = e.key === 'Home' ? 0 : e.key === 'End' ? 10 : card._score == null ? 0 : Math.min(10, Math.max(0, card._score + step));
  queueScore(card, v);
});
$('judgeList').addEventListener('click', (e) => {
  const b = e.target.closest('.pick');
  if (b && b.dataset.v !== '') queueScore(b.closest('.jcard'), Number(b.dataset.v));
});

// ---------------------------------------------------------------- feedback form (after the show)
// The hosts open it (Live tab at the end of the finale, or the Feedback tab). Checked-in audience, singers and judges see
// a card at the top of their page; it opens into the questions for their role. Anonymous: only the role is saved with
// the answers, and a separate voiceFeedbackDone/{uid} says they've answered (once each). Questions: feedback-logic.js.
const FB_SECTION_HEAD = { audience: 'For the audience', singer: 'For the singers', judge: 'For the judges', last: 'Last one' };
// The questions in use: the hosts' own (voice/config feedbackSections, edited on the Feedback tab) or the standard ones
const fbSections = () => FB.cleanSections(config.feedbackSections);
function fbQuestion(q, preview) {
  const req = q.required ? ' <span class="fb-req" aria-label="required">*</span>' : '';
  const head = `<span class="fb-label">${esc(q.label)}${req}</span>${q.hint ? `<span class="fb-hint">${esc(q.hint)}</span>` : ''}`;
  const cls = `fb-q${q.follow ? ' fb-follow' : ''}`;
  const opt = (type, o) => `<label class="fb-opt"><input type="${type}" name="${q.id}" value="${esc(o.value)}"><span>${esc(o.label)}</span></label>`;
  if (q.type === 'scale') {
    return `<fieldset class="${cls}"><legend>${head}</legend>
      <div class="fb-scale">${Array.from({ length: 11 }, (_, n) => `<label><input type="radio" name="${q.id}" value="${n}"${q.required && !preview ? ' required' : ''}><span>${n}</span></label>`).join('')}</div>
      <div class="fb-ends" aria-hidden="true"><span>${esc(q.lo)}</span><span>${esc(q.hi)}</span></div></fieldset>`;
  }
  if (q.type === 'choice' || q.type === 'multi') return `<fieldset class="${cls}"><legend>${head}</legend><div class="fb-opts">${q.options.map((o) => opt(q.type === 'choice' ? 'radio' : 'checkbox', o)).join('')}</div></fieldset>`;
  const max = FB.maxLen(q);
  return `<label class="${cls}">${head}${q.type === 'long' ? `<textarea name="${q.id}" rows="4" maxlength="${max}"></textarea>` : `<input type="text" name="${q.id}" maxlength="${max}" autocomplete="off">`}</label>`;
}
function fbFormHtml(role, preview) {
  const secs = fbSections().filter((sec) => (sec.role === 'all' || sec.role === role || sec.role === 'last') && sec.questions.length);
  const parts = secs.map((sec) => `${FB_SECTION_HEAD[sec.role] ? `<h3 class="fb-section">${FB_SECTION_HEAD[sec.role]}</h3>` : ''}${sec.questions.map((q) => fbQuestion(q, preview)).join('')}`);
  const needed = secs.flatMap((sec) => sec.questions).filter((q) => q.required).length;
  return `<form class="fb-form" data-role="${esc(role)}"${preview ? ' data-preview="1"' : ''} novalidate>
    <p class="eyebrow">Feedback 📝</p><h2>Thanks for coming to The Voice UBCO 2027! 🎤</h2>
    <p class="muted">This takes about 2 minutes and helps us make next year's show even better.</p>
    <p class="fb-anon"><b>It's anonymous.</b> We know whether you were in the audience, singing or judging, so we can ask the right questions, but <b>your name and email are not saved with your answers</b>. Skip any question you like${needed ? ` (only the one${needed === 1 ? '' : 's'} with * ${needed === 1 ? 'is' : 'are'} needed)` : ''}.</p>
    ${parts.join('')}
    <div class="actions"><button class="btn primary big-btn" type="submit">Send feedback</button><button class="btn ghost" type="button" data-fb="later">Later</button></div>
    ${preview ? '<p class="muted small">Preview: sending checks the answers but saves nothing.</p>' : ''}
  </form>`;
}
// role: 'audience', 'singer', 'judge' or '' (none). preview: the host's "View as", which never saves.
function drawFeedback(role, preview = false) {
  if (!FB.FB_ROLES.includes(role)) role = ''; // only a known role reaches the page (the host's View as picker is page text)
  const el = $('feedback');
  const done = !preview && fbDone === true;
  const show = !!role && !!config.feedbackOpen && (preview || fbDone !== undefined);
  el.hidden = !show;
  $('thanksCard').hidden = !(show && role === 'audience'); // the audience also gets the thank-you card under it
  if (!show) { el._key = ''; return; }
  const key = done ? 'done' : `${role}|${preview}|${fbExpanded}|${JSON.stringify(config.feedbackSections ?? null)}`; // new questions: drawn again
  if (el._key === key) return;
  el._key = key;
  el.classList.toggle('fb-open', !done && fbExpanded);
  el.innerHTML = done ? '<p class="fb-thanks">✓ Thanks for your feedback! 💛</p>'
    : fbExpanded ? fbFormHtml(role, preview)
    : `<div class="fb-invite"><div><b>How was the show?</b><span class="muted small">Tell us in about 2 minutes. It's anonymous.</span></div>
        <button class="btn primary" type="button" data-fb="open">Give feedback</button></div>`;
  fbRestoreDraft(el.querySelector('form.fb-form'));
}
// Unsent feedback answers stay on this device (per person and role) as they're filled in, so "Later", a reload or
// closing the tab doesn't lose them; they're cleared once sent
const fbDraftKey = (form) => `voice-fb-draft-${user?.uid || ''}-${form.dataset.role}`;
function fbSaveDraft(form) {
  if (!form || form.dataset.preview) return;
  const fd = new FormData(form), d = {};
  for (const [k, v] of fd) if (v !== '') (d[k] ||= []).push(v);
  try { if (Object.keys(d).length) localStorage.setItem(fbDraftKey(form), JSON.stringify(d)); else localStorage.removeItem(fbDraftKey(form)); } catch {}
}
function fbRestoreDraft(form) {
  if (!form || form.dataset.preview) return;
  let d;
  try { d = JSON.parse(localStorage.getItem(fbDraftKey(form)) || 'null'); } catch {}
  if (!d) return;
  for (const el of form.elements) {
    const vals = d[el.name];
    if (!vals) continue;
    if (el.type === 'radio' || el.type === 'checkbox') el.checked = vals.includes(el.value);
    else if ('value' in el) el.value = vals[0];
  }
}
$('feedback').addEventListener('input', (e) => fbSaveDraft(e.target.form));
$('feedback').addEventListener('change', (e) => fbSaveDraft(e.target.form));
$('feedback').addEventListener('click', (e) => {
  const b = e.target.closest('[data-fb]');
  if (!b) return;
  fbSaveDraft($('feedback').querySelector('form.fb-form'));
  fbExpanded = b.dataset.fb === 'open';
  $('feedback')._key = '';
  render();
  if (fbExpanded) $('feedback').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('feedback').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, role = form.dataset.role, fd = new FormData(form);
  const secs = fbSections(), qs = FB.questionsFor(role, secs);
  const raw = Object.fromEntries(qs.map((q) => [q.id, q.type === 'multi' ? fd.getAll(q.id) : fd.get(q.id) ?? '']));
  const { answers, missing } = FB.cleanAnswers(role, raw, secs);
  if (missing.length) {
    notice(`Please answer ${qs.filter((q) => missing.includes(q.id)).map((q) => `“${esc(q.label)}”`).join(', ')}.`, 'err');
    form.querySelector(`[name="${missing[0]}"]`)?.closest('.fb-q')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  if (form.dataset.preview) { notice(`Preview: that would send ${Object.keys(answers).length} answers. Nothing was saved.`); return; }
  const btn = form.querySelector('button[type="submit"]');
  btn.disabled = true; btn.textContent = 'Sending…';
  try {
    // The answers (no name, email or user id) and "this person has answered" go together, so each person answers once
    const b = fs.writeBatch(db);
    b.set(fs.doc(fs.collection(db, 'voiceFeedback')), { role, answers, at: fs.serverTimestamp() });
    b.set(fs.doc(db, 'voiceFeedbackDone', user.uid), { done: true });
    await b.commit();
    try { localStorage.removeItem(fbDraftKey(form)); } catch {}
    fbDone = true; fbExpanded = false; notice('');
    render();
    scrollTo({ top: 0, behavior: 'smooth' });
  } catch (err) {
    btn.disabled = false; btn.textContent = 'Send feedback';
    notice(err.code === 'permission-denied' ? (config.feedbackOpen ? "That didn't go through. You may have sent your feedback already." : 'The feedback form has closed.') : `Couldn't send: ${esc(err.code || err.message)}. Try again.`, 'err');
  }
});

// Host: the Feedback tab (open or close the form, what people said, CSV)
function fbBars(counts, labels, total) {
  const max = Math.max(1, ...Object.values(counts));
  return `<ul class="fb-bars">${Object.entries(counts).map(([k, n]) => `<li><span class="fb-bar-label">${esc(labels(k))}</span>
    <span class="fb-bar"><span style="width:${(n / max) * 100}%"></span></span><span class="fb-bar-n">${n}${total ? ` <span class="muted small">(${Math.round((n / total) * 100)}%)</span>` : ''}</span></li>`).join('')}</ul>`;
}
function renderFeedbackTab() {
  const tab = $('tab-feedback');
  if (tab.hidden) return;
  if (!$('fbTabMain')) { tab.innerHTML = '<div id="fbTabMain"></div><div id="fbQEdit"></div>'; drawFbEditor(); }
  else if (!fbQ) drawFbEditor(); // the questions' card says whether they're the show's own
  const el = $('fbTabMain');
  const count = (r) => feedback.filter((f) => !r || f.role === r).length;
  const sum = FB.summarize(feedback, fbRole, fbSections());
  const card = (x) => {
    const { q, n } = x, label = `${q.follow ? '↳ ' : ''}${esc(q.label)}`;
    if (!n) return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">No answers yet.</p></article>`;
    if (q.type === 'scale') {
      return `<article class="card fb-res"><h3>${label}</h3><p class="fb-avg"><b>${fmt(x.avg, 1)}</b><span class="muted"> / 10 average · ${n} answer${n === 1 ? '' : 's'}</span></p>
        <div class="fb-hist" aria-label="How many gave each score">${x.counts.map((c, i) => `<div><span style="height:${(c / Math.max(1, ...x.counts)) * 100}%"></span><b>${i}</b><em>${c || ''}</em></div>`).join('')}</div>
        <div class="fb-ends"><span>${esc(q.lo)}</span><span>${esc(q.hi)}</span></div></article>`;
    }
    if (q.options) return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">${n} answer${n === 1 ? '' : 's'}${q.type === 'multi' ? ' (they could pick more than one)' : ''}</p>
      ${fbBars(x.counts, (k) => q.options.find((o) => o.value === k)?.label || k, n)}</article>`;
    return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">${n} answer${n === 1 ? '' : 's'}</p><ul class="fb-texts">${x.texts.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></article>`;
  };
  const seg = (r, label) => `<button class="${fbRole === r ? 'on' : ''}" data-fb-role="${r}" aria-pressed="${fbRole === r}">${label} <span class="count">${count(r)}</span></button>`;
  setHtml(el, `<article class="card">
      <div class="toggles"><label class="switch"><input type="checkbox" id="fbToggle"${config.feedbackOpen ? ' checked' : ''}> Feedback form open</label></div>
      <p class="hint">Open it once the results finale is over (there's a button for it on the Live tab's last finale slide). Checked-in audience, singers and judges see it at the top of their page, with the questions for their role. It's anonymous: only whether they were audience, a singer or a judge is saved with the answers, and each person can send it once. Try it with <b>View as</b> (that never saves).</p>
      <div class="actions">${feedback.length ? '<button class="btn" id="fbCsv">Download CSV</button>' : ''}${config.testData ? '<button class="btn sm" id="fbTest" title="Test fans, singers and judges send pretend answers">🧪 Add test answers</button>' : ''}</div>
    </article>
    <div class="seg fb-seg" role="group" aria-label="Whose answers">${seg('', 'Everyone')}${FB.FB_ROLES.map((r) => seg(r, FB.ROLE_LABEL[r])).join('')}</div>
    ${feedback.length ? `<div class="fb-grid">${sum.map(card).join('')}</div>` : `<p class="hint">No feedback yet.${config.feedbackOpen ? '' : ' It shows up here once the form is open and people send it.'}</p>`}`);
}
$('tab-feedback').addEventListener('change', (e) => { if (e.target.id === 'fbToggle') openFeedback(e.target.checked); });
$('tab-feedback').addEventListener('click', async (e) => {
  const r = e.target.closest('[data-fb-role]');
  if (r) { fbRole = r.dataset.fbRole; return renderFeedbackTab(); }
  if (e.target.id === 'fbCsv') {
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const csv = FB.feedbackRows(feedback, fbSections()).map((row) => row.map(q).join(',')).join('\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'the-voice-ubco-feedback.csv' });
    a.click(); URL.revokeObjectURL(a.href);
  }
  if (e.target.id === 'fbTest') {
    // Test data: about 3 in 4 test fans answer, and a few test singers and judges
    const sheets = [
      ...audience.filter((a) => a.id.startsWith('test-') && Math.random() < 0.75).map(() => 'audience'),
      ...acts().filter(() => Math.random() < 0.5).map(() => 'singer'),
      ...judges().map(() => 'judge'),
    ];
    const b = fs.writeBatch(db);
    for (const role of sheets) b.set(fs.doc(fs.collection(db, 'voiceFeedback')), { role, answers: FB.testAnswers(role, Math.random, fbSections()), at: fs.serverTimestamp() });
    await b.commit().then(() => notice(`Added ${sheets.length} test answer sheets.`, '', 3000)).catch(fail("Couldn't add test answers"));
  }
});

// The questions, editable here (voice/config feedbackSections): everyone's first part, one part per role, and everyone's
// last part. fbQ: the sections being edited (null when not editing). The editor is drawn apart from the answers above it,
// so new answers coming in don't wipe what's being typed. Shared with the event player: feedback-ui.js.
let fbQ = null;
function drawFbEditor() {
  const el = $('fbQEdit');
  if (!el) return;
  const own = !!config.feedbackSections;
  if (!fbQ) {
    const html = `<article class="card fq-card"><h3>The questions</h3><p class="hint">${own ? 'This show uses its own questions.' : 'The standard questions.'} Everyone gets the first part, then the part for their role, then the last part.</p>
      <div class="actions"><button class="btn" type="button" id="fbQOpen">Edit the questions</button></div></article>`;
    if (el._html !== html) { el._html = html; el.innerHTML = html; }
    return;
  }
  el._html = '';
  el.innerHTML = `<article class="card fq-card"><h3>Edit the questions</h3>
    <p class="hint">Change the wording, the kind of answer, the order, or add and delete questions. Answers already sent stay with their question; an option whose words change counts as a new option. Try it with <b>View as</b> after saving.</p>
    ${fbQ.map((sec) => `<h4 class="fb-section">${esc(FB.SECTION_TITLE[sec.role])}</h4>${FU.editorHtml(sec.questions, esc, sec.role)}`).join('')}
    <div class="actions"><button class="btn primary" type="button" id="fbQSave">Save the questions</button><button class="btn ghost" type="button" id="fbQCancel">Cancel</button>
      <button class="btn sm" type="button" id="fbQStd">Back to the standard questions</button></div><p class="hint" id="fbQMsg" role="status"></p></article>`;
}
const fbQList = (t) => fbQ?.find((s) => s.role === (t.dataset.fqs ?? t.closest('[data-fqs]')?.dataset.fqs))?.questions;
$('tab-feedback').addEventListener('input', (e) => {
  const list = fbQList(e.target);
  if (!list || !e.target.dataset.fq) return;
  if (FU.editInput(list, e.target) === 'redraw') drawFbEditor();
});
$('tab-feedback').addEventListener('click', async (e) => {
  const t = e.target, msg = (x) => { const m = $('fbQMsg'); if (m) m.textContent = x; };
  if (t.id === 'fbQOpen') { fbQ = structuredClone(fbSections()); drawFbEditor(); return; }
  if (t.id === 'fbQCancel') { fbQ = null; drawFbEditor(); return; }
  if (t.id === 'fbQStd') {
    if (!confirm('Put back the standard questions for every part? Your changes to the questions are lost.')) return;
    fbQ = structuredClone(FB.SECTIONS); drawFbEditor(); return;
  }
  if (t.id === 'fbQSave') {
    const probs = fbQ.flatMap((sec) => FB.questionProblems(sec.questions).map((x) => `${FB.SECTION_TITLE[sec.role]}: ${x}`));
    if (probs.length) { msg(probs.join(' ')); return; }
    t.disabled = true; msg('Saving…');
    try {
      await fs.setDoc(fs.doc(db, 'voice', 'config'), { feedbackSections: FB.sectionsToSave(fbQ) }, { merge: true });
      fbQ = null; drawFbEditor(); notice('✓ Saved the feedback questions.', '', 3000);
    } catch (err) { t.disabled = false; msg(`Couldn't save: ${err.code || err.message}`); }
    return;
  }
  const b = t.closest('[data-fqa]'), list = b && fbQList(b);
  if (!list) return;
  if (b.dataset.fqa === 'reset') {
    const role = b.dataset.fqs;
    fbQ.find((s) => s.role === role).questions = FB.defaultSection(role);
  } else if (!FU.editClick(list, b)) return;
  drawFbEditor();
  if (b.dataset.fqa === 'add') $('fbQEdit').querySelector(`ol[data-fqs="${b.dataset.fqs}"] .fq:last-child [data-fq="label"]`)?.focus();
});

// ---------------------------------------------------------------- audience
let pendingVote = null; // optimistic score while saving
// The last vote tapped and where it stands: 'sending' until the server has it, then 'saved' or 'failed'. On patchy venue
// Wi-Fi a vote can sit unsent for a while, and if voting closes first the server refuses it, so the voter is told.
let voteState = null, voteSeq = 0; // { pid, score, status, at, seq, msg }
let tbState = null; // the same for a tiebreaker pick: { tb, pid, status, at, seq, msg }
const tbMine = () => (viewUid() ? Object.fromEntries(tvotes.filter((v) => v.uid === viewUid()).map((v) => [v.tb, v.pid])) : myTb);
function tiebreakCard() {
  const tb = live.tiebreak, st = tbState?.tb === tb.id ? tbState : null;
  const mine = st && st.status !== 'failed' ? st.pid : tbMine()[tb.id];
  const inIt = tb.pids.includes(myActId() || '');
  const others = tb.pids.filter((pid) => pid !== myActId()).map((pid) => esc(finaleName(pid))).join(' and ');
  if (inIt) return `<p class="eyebrow">Tiebreaker ⚖️</p><h2>You're in a tiebreaker!</h2>
    <p class="muted">You tied exactly with ${others}. The audience is choosing between you now. Good luck!</p>`;
  const msg = st?.status === 'sending' ? `<span class="vote-wait">${Date.now() - st.at > VOTE_SLOW_MS ? 'Still sending your pick… Check your Wi-Fi or data and keep this page open.' : 'Sending your pick…'}</span>`
    : st?.status === 'failed' ? `<span class="vote-err">✗ Your pick didn't count: ${esc(st.msg)}</span>`
    : mine ? `${st?.status === 'saved' ? '✓ Saved: you' : 'You'} picked <b>${esc(finaleName(mine))}</b>.${tb.open ? ' Tap another to change it until voting closes.' : ' Thanks!'}`
    : tb.open ? 'Tap the singer you think was better.' : "You didn't vote in the tiebreaker.";
  return `<p class="eyebrow">Tiebreaker ⚖️${tb.open ? (live.endsAt ? ' · <span data-countdown></span>' : '') : ' · voting closed'}</p><h2>Who was better?</h2>
    <p class="muted">${tb.pids.length === 2 ? 'These two singers' : `These ${tb.pids.length} singers`} tied exactly. Your pick decides who goes ahead.</p>
    <div class="tb-grid">${tb.pids.map((pid) => { const p = perfById(pid); return `<button class="tb-pick${mine === pid ? ' on' : ''}" data-tb-pick="${esc(pid)}"${tb.open ? '' : ' disabled'}>
      ${p ? actAvatar(p, 'lg') : ''}<b>${esc(finaleName(pid))}</b>${p?.song ? `<span class="muted small">“${esc(p.song)}”</span>` : ''}</button>`; }).join('')}</div>
    <p class="muted vote-msg" role="status">${msg}</p>`;
}
async function pickTiebreak(pid) {
  const tb = live.tiebreak;
  if (!onTiebreak() || !tb.open || !tb.pids.includes(pid) || tb.pids.includes(myActId() || '')) return;
  if (viewRole() && !viewUid()) return; // just looking: nothing saved
  const uid = viewUid() || user.uid, seq = ++voteSeq;
  tbState = { tb: tb.id, pid, status: 'sending', at: Date.now(), seq };
  setTimeout(() => { if (tbState?.seq === seq && tbState.status === 'sending') renderAudienceStage(); }, VOTE_SLOW_MS + 50);
  renderAudienceStage();
  try {
    if (viewUid() && !audience.some((a) => a.id === uid)) { // the host's first vote: check them in, so it counts
      await fs.setDoc(fs.doc(db, 'voiceAudience', uid), { name: user.displayName || 'Host', email: myEmail(), code: 'HOST', joinedAt: fs.serverTimestamp() });
    }
    await fs.setDoc(fs.doc(db, 'voiceTiebreakVotes', `${tb.id}_${uid}`), { tb: tb.id, uid, pid, at: fs.serverTimestamp() });
    if (!viewUid()) myTb[tb.id] = pid;
    if (tbState?.seq === seq) tbState.status = 'saved';
  } catch (err) {
    if (tbState?.seq === seq) Object.assign(tbState, { status: 'failed', msg: err.code === 'permission-denied' ? 'tiebreaker voting had closed before it arrived.' : `${err.code || err.message}. Try again.` });
  }
  renderAudienceStage();
}
const VOTE_SLOW_MS = 4000;
function voteMsg(cur, mine, open) {
  const v = voteState?.pid === cur.id ? voteState : null;
  if (v?.status === 'sending') {
    return Date.now() - v.at > VOTE_SLOW_MS
      ? `<span class="vote-wait">Still sending your <b>${v.score}/10</b>… Check your Wi-Fi or data and keep this page open.</span>`
      : `<span class="vote-wait">Sending your <b>${v.score}/10</b>…</span>`;
  }
  if (v?.status === 'failed') return `<span class="vote-err">✗ Your ${v.score}/10 didn't count: ${esc(v.msg)}</span>`;
  if (!mine) return open ? 'Tap a number. 10 is amazing.' : "You didn't vote for this one.";
  if (!open) return `You gave <b>${mine}/10</b>. Thanks for voting!`;
  return `${v?.status === 'saved' ? '✓ Saved: you' : 'You'} gave <b>${mine}/10</b>. Tap another number to change it until voting closes.`;
}
addEventListener('online', () => scheduleRender());
addEventListener('offline', () => scheduleRender());
// First name for "You're checked in, Name!": the check-in name, else their singer details or Google name
function checkedInFirst() {
  const n = myJoin?.name || myDetails?.first || singerDoc?.first || user?.displayName || localStorage.getItem('voice-name') || '';
  return String(n).trim().split(/\s+/)[0] || '';
}
function renderAudienceStage() {
  const cur = perfById(live.current);
  const phase = cur ? live.phase : 'preshow';
  const mine = cur ? (pendingVote?.pid === cur.id ? pendingVote.score : votesMine()[cur.id]) : null;
  let html;
  const upNext = nextPerformer();
  // The checked-in card (logo, "You're checked in, Name!") with one line about where the show is
  const checkedCard = (line, note = 'Keep this page open. When each song ends, voting shows up right here.') => { const first = checkedInFirst();
    return `<div class="checked-card"><img class="cc-logo" src="img/voice-ubco-2027-logo-480.webp" alt="The Voice UBCO 2027">
      <h2 class="cc-title"><span class="cc-tick" aria-hidden="true">✓</span> You're checked in${first ? `, ${esc(first)}` : ''}!</h2>
      <div class="welcome-cd"><p class="wcd-head">${line}</p></div>
      <p class="muted">${note}</p></div>`; };
  if (inFinale() && !myPid()) {
    html = checkedCard('Results coming shortly!', 'Eyes on the big screen: the results are revealed up front. Thanks for voting!');
  } else if (inFinale()) {
    html = `<p class="eyebrow">Results 🏆</p>
      <h2>Eyes on the big screen!</h2>
      <p class="muted">The results are being revealed up front. Thanks for voting!</p>`;
  } else if (onBreak()) {
    html = `<h2 class="break-img"><img src="img/intermission-time.png?v=2" alt="Intermission time"></h2>
      <p class="muted">We'll resume the show <b data-resume>${resumeText()}</b>. Keep this page open.</p>
      ${upNext ? `<p class="up-next">Up next: ${actAvatar(upNext, 'sm')} <b>${esc(actName(upNext))}</b></p>` : ''}`;
  } else if (onTiebreak()) {
    html = tiebreakCard();
  } else if (!cur && myPid() && perfById(myActId())) {
    const me = perfById(myActId()), first = perfById(myPid())?.first || singerDoc?.first || (myCaptain() ? '' : me.first);
    // Once they've sung: just "Hello, Full Name"
    const sung = (live.opened || []).includes(me.id), mine = perfById(myPid());
    const full = `${myDetails?.first || ''} ${myDetails?.last || ''}`.trim() || mine?.name || '';
    const pre = !showStarted(); // before the show: the poster (with its countdown) on top
    // Their place in the running order only once the host has published the show order
    const numLine = `${orderPublished() ? `You're number <b>${perfNumber(me.id)}</b> of ${acts().length} in the running order${myCaptain() ? ` (with ${esc(me.name)}, your team captain)` : ''}. ` : myCaptain() ? `You're singing with ${esc(me.name)}, your team captain. ` : ''}Keep this page open: you can vote on every other singer as soon as their song ends.`;
    html = pre // before the show: just "Hello, Name!" beside their photo (no poster)
      ? `${posterCountdown(true)}<div class="singer-hi">${actAvatar(me, 'lg')}<div class="singer-hi-text"><h2>Hello${full ? `, ${esc(full)}` : ''}!</h2>
          <p class="eyebrow">You're singing ${esc(showDayWord())} 🎤</p></div></div><p class="muted">${numLine}</p>`
      : `${avatar(me.id, me.name, 'lg')}<p class="eyebrow">${sung ? `Hello${full ? `, ${esc(full)}` : ''}` : `You're singing ${esc(showDayWord())}${first ? `, ${esc(first)}` : ''}`} 🎤</p>
      <h2>${waitingHeadline(Object.keys(votesMine()).length)}</h2>
      <p class="muted">${sung ? 'Nice job! Your scores are revealed at the end of the show. Keep this page open: you can vote on every other singer as soon as their song ends.' : numLine}</p>`;
  } else if (cur && cur.id === myActId()) {
    html = `${actAvatar(cur, 'xl')}<p class="eyebrow">${phase === 'performing' ? "You're on!" : phase === 'voting' ? 'Voting is open for you' : 'Voting closed'}</p>
      <h2 class="stage-name">${esc(actName(cur))}</h2>
      ${songLine(cur) ? `<p class="now-song">${songLine(cur)}</p>` : ''}
      <p class="muted">${phase === 'performing' ? 'Break a leg! 🎤' : phase === 'voting' ? "You can't vote on your own song. The audience and judges are scoring you now." : 'Nice job! Your scores are revealed at the end of the show.'}</p>`;
  } else if (!cur && !showStarted()) { // checked in before the show: the poster and its countdown
    const first = checkedInFirst();
    // Check-in open: one card with the logo, a welcome and the countdown ("Show has started!" once the show intro is on)
    html = config.joinOpen
      ? (liveSection() === 'intro' ? checkedCard('Show has started!') : `<div class="checked-card"><img class="cc-logo" src="img/voice-ubco-2027-logo-480.webp" alt="The Voice UBCO 2027">
          <h2 class="cc-title"><span class="cc-tick" aria-hidden="true">✓</span> You're checked in${first ? `, ${esc(first)}` : ''}!</h2>
          ${posterCountdown(true)}
          <p class="muted">Keep this page open. When each song ends, voting shows up right here.</p></div>`)
      : posterHtml(true, `<p class="eyebrow checked-in-line">You're checked in${first ? `, ${esc(first)}` : ''} 🎤</p>
      <p class="muted">Keep this page open. Voting shows up here as soon as each song ends.</p>`);
  } else if (!cur) { // between singers (or the stage cleared): who's next
    html = liveSection() === 'intro' ? checkedCard('Show has started!')
      : checkedCard(upNext ? `Next up: <b>${esc(actName(upNext))}</b>` : 'Next singer coming up');
  } else if (phase === 'performing') {
    html = `${actAvatar(cur, 'xl')}<p class="eyebrow">Now performing</p><h2 class="stage-name">${esc(actName(cur))}</h2>
      ${songLine(cur) ? `<p class="now-song">${songLine(cur)}</p>` : ''}
      ${cur.hometown ? `<p class="hometown">📍 ${esc(placeWithFlag(cur))}</p>` : ''}
      <p class="muted">Enjoy the song! Voting opens when it ends.</p>`;
  } else if (phase === 'voting') {
    const timeUp = secondsLeft() === 0;
    html = `${actAvatar(cur, 'lg')}<p class="eyebrow">Vote now${live.endsAt ? ` · <span data-countdown></span>` : ''}</p>
      <h2 class="stage-name">${esc(actName(cur))}</h2>
      ${songLine(cur) ? `<p class="now-song">${songLine(cur)}</p>` : ''}
      ${cur.hometown ? `<p class="hometown">📍 ${esc(placeWithFlag(cur))}</p>` : ''}
      <div class="vote-grid" role="group" aria-label="Your score from 1 to 10">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((n) => `<button class="vote${mine === n ? ' on' : ''}" data-vote="${n}"${timeUp ? ' disabled' : ''}>${n}</button>`).join('')}
      </div>
      <p class="muted vote-msg" role="status">${voteMsg(cur, mine, true)}</p>
      ${navigator.onLine === false ? '<p class="vote-err small">You seem to be offline. Your vote sends when you reconnect, if voting is still open.</p>' : ''}`;
  } else {
    html = `${actAvatar(cur, 'lg')}<p class="eyebrow">Voting closed</p><h2 class="stage-name">${esc(actName(cur))}</h2>
      <p class="muted vote-msg" role="status">${voteMsg(cur, mine, false)}</p>`;
  }
  setScene($('stage'), html, `${inFinale() ? 'finale' : onBreak() ? 'break' : onTiebreak() ? `tb-${live.tiebreak.id}` : cur?.id || 'pre'}|${phase}`, tick);
  renderVoteComment(cur, phase, mine);

}

// A comment on the singer they just voted for, editable until voting closes. Kept outside the voting card so a
// redraw of the card never wipes what they're typing.
function renderVoteComment(cur, phase, mine) {
  let box = $('voteComment');
  const show = !!cur && phase === 'voting' && cur.id !== myActId() && !!mine && secondsLeft() !== 0 && !inFinale() && !onBreak();
  if (!show) { if (box) box.hidden = true; return; }
  if (!box) {
    box = Object.assign(document.createElement('div'), { id: 'voteComment', className: 'card vote-comment' });
    box.innerHTML = `<label for="voteCommentText">Leave a comment for <b class="vc-name"></b> <span class="muted small">(optional)</span></label>
      <textarea id="voteCommentText" maxlength="300" rows="2" placeholder="What did you love about it?"></textarea>
      <span class="muted small vc-status" role="status">Only the hosts see comments. You can change it until voting closes.</span>`;
    $('stage').after(box);
  }
  box.hidden = false;
  box.querySelector('.vc-name').textContent = actName(cur);
  const ta = box.querySelector('textarea');
  if (ta.dataset.pid !== cur.id) { ta.dataset.pid = cur.id; ta.value = commentsMine()[cur.id] || ''; }
  else if (document.activeElement !== ta && !box._dirty) ta.value = commentsMine()[cur.id] || ta.value;
}
let commentTimer = 0;
document.addEventListener('input', (e) => {
  if (e.target.id !== 'voteCommentText') return;
  const box = $('voteComment'), ta = e.target, pid = ta.dataset.pid, status = box.querySelector('.vc-status');
  if (viewRole() && !viewUid()) { status.textContent = 'Preview: not saved'; return; }
  const uid = viewUid() || user.uid;
  box._dirty = true; status.textContent = 'Saving…';
  clearTimeout(commentTimer);
  commentTimer = setTimeout(async () => {
    const comment = ta.value.trim().slice(0, 300);
    try {
      await fs.updateDoc(fs.doc(db, 'voiceVotes', `${pid}_${uid}`), { comment, at: fs.serverTimestamp() });
      if (!viewUid()) myComments[pid] = comment;
      status.textContent = '✓ Saved';
    } catch (err) {
      status.textContent = err.code === 'permission-denied' ? "Voting has closed, so the comment couldn't be changed." : `Not saved: ${err.code || err.message}`;
    }
    box._dirty = false;
  }, 700);
});

$('stage').addEventListener('click', async (e) => {
  const tbb = e.target.closest('button[data-tb-pick]');
  if (tbb) return pickTiebreak(tbb.dataset.tbPick);
  const b = e.target.closest('button[data-vote]');
  if (!b || !live.current || live.current === myActId()) return;
  const score = Number(b.dataset.vote);
  const pid = live.current;
  // Down to "Leave a comment" (it shows once they've voted), unless it's already all on screen
  setTimeout(() => {
    const box = $('voteComment');
    if (!box || box.hidden) return;
    const r = box.getBoundingClientRect();
    if (r.top < 0 || r.bottom > innerHeight) box.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, 120);
  if (viewRole() && !viewUid()) { previewVotes[pid] = score; return renderAudienceStage(); } // just looking: nothing saved
  const uid = viewUid() || user.uid;
  pendingVote = { pid, score };
  const seq = ++voteSeq;
  voteState = { pid, score, status: 'sending', at: Date.now(), seq };
  setTimeout(() => { if (voteState?.seq === seq && voteState.status === 'sending') renderAudienceStage(); }, VOTE_SLOW_MS + 50);
  renderAudienceStage();
  try {
    if (viewUid() && !audience.some((a) => a.id === uid)) { // the host's first vote: check them in, so it counts
      await fs.setDoc(fs.doc(db, 'voiceAudience', uid), { name: user.displayName || 'Host', email: myEmail(), code: 'HOST', joinedAt: fs.serverTimestamp() });
    }
    await fs.setDoc(fs.doc(db, 'voiceVotes', `${pid}_${uid}`), { pid, uid, score, at: fs.serverTimestamp() }, { merge: true }); // keeps their comment
    if (!viewUid()) myVotes[pid] = score;
    if (voteState?.seq === seq) voteState.status = 'saved';
    notice('');
  } catch (err) {
    const closed = err.code === 'permission-denied';
    if (voteState?.seq === seq) Object.assign(voteState, { status: 'failed', msg: closed ? 'voting for this singer had closed before it arrived.' : `${err.code || err.message}. Try again.` });
    notice(closed ? "That vote didn't count: voting for this singer had closed before it arrived." : `Your vote didn't go through: ${esc(err.code || err.message)}. Try again.`, 'err');
  }
  if (pendingVote?.pid === pid && pendingVote.score === score) pendingVote = null;
  renderAudienceStage();
});

// One check-in per phone: the first account to check in on this browser is remembered, and another account is turned
// away. (Private browsing or a second browser gets round it, but it stops switching accounts to vote again.)
const PHONE_KEY = 'voice-phone-checkin';
const phoneCheckin = () => { try { return JSON.parse(localStorage.getItem(PHONE_KEY) || 'null'); } catch { return null; } };
const phoneTaken = () => { const pc = phoneCheckin(); return !viewRole() && !!user && !!pc?.uid && pc.uid !== user.uid ? pc : null; };
function drawPhoneNote() {
  const pc = phoneTaken(), el = $('phoneNote');
  el.hidden = !pc;
  if (pc) el.innerHTML = `This phone has already checked in${pc.name ? ` as <b>${esc(pc.name)}</b>` : ''}. It's one check-in per phone: sign out and sign in with that Google account to vote.`;
  $('joinBtn').disabled = !!pc;
}
$('joinForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (phoneTaken()) return drawPhoneNote();
  const name = $('joinName').value.trim().replace(/\s+/g, ' ').slice(0, 40);
  const code = $('joinCode').value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!name || !code) return;
  $('joinBtn').disabled = true;
  try {
    await fs.setDoc(fs.doc(db, 'voiceAudience', user.uid), { name, email: myEmail(), code, joinedAt: fs.serverTimestamp() });
    localStorage.setItem('voice-name', name);
    if (!viewRole()) localStorage.setItem(PHONE_KEY, JSON.stringify({ uid: user.uid, name }));
    notice('');
    history.replaceState(null, '', location.pathname);
  } catch (err) {
    notice(err.code === 'permission-denied'
      ? (config.joinOpen ? `That code didn't work. The code changes ${everyText()}, so enter the one on the big screen right now. If it keeps happening, find the host.` : 'Check-in is closed right now.')
      : `Couldn't check in: ${esc(err.code || err.message)}`, 'err');
  }
  $('joinBtn').disabled = false;
});


// ---------------------------------------------------------------- singers: sign-up form (first sign-in) + host's view
const DEFAULT_SINGER_INFO = `Fill out this form if you are competing in **THE VOICE UBCO**!
Note that this survey is **not anonymous** (obviously) and if this survey is **not filled out before March 27th, 2027 at 11:59PM PDT, you will be disqualified** from the competition!

This survey will take approximately **5-10 minutes** to fill out (or quicker, if you read fast!)

## ‼️‼️ Competition Information (Please read!)

Here's all the info you will need as a competitor for THE VOICE UBCO: 🎤

**Event Timing:** ⏱️
- **Thursday, April 1st, 2027**
- **6:30PM** doors open, **7:00PM** showtime
- Singing will run until **10:45**, we reveal winners and wrap up by **11:00**

**Disclaimers:** 🚨
- You **must be a current UBCO student**, registered in UBC's **2026/27 Winter Session** (September 2026 to April 2027). You cannot enter this competition otherwise.
- You can enter as a **duo**, however, you must decide on **one person, and one person only** to be your "**team captain**". Only one person on the team needs to pay for entry (which, if you're seeing this, you've already done), and **only the team captain will be eligible to win the prize**. Your partner will have to **fill this out individually**, and they will have to register for the **free audience ticket on Rubric**. Please share this survey with them if they don't have it already.
- In the event where we decide we are missing important information from you, we will email you and request this info. If we do **not receive a response within 24 hours** of sending our message, or before the event starts (whichever comes first), **you will be disqualified** from the competition.

**How the competition works:** ❓
- This is a good-old-fashioned singing competition! We will introduce you, you'll sing your song, and our judges will give your performance a score (which **won't be revealed until the end**), and the **top 3 singers** with the highest total will win one of our prizes!
- **The audience votes too.** After each song, everyone checked in at the show rates it from **1 to 10** on their phone. The audience's **average score counts toward your total**, alongside the judges'.
- **You can vote too!** Sign in on this page at the show and you can vote on **every other singer**, just **not on your own song**.
- Before the event starts, we will be providing you an **event order**, letting you know approximately when you perform.
- We can play any song, and we will also have a monitor that can show the **lyrics** of your song!

**Our judges:** ⭐️
- **TBA**

**Competition rules:** 📖
- You **cannot choose a song that is hateful or controversial** in any way. Swears are fine. If your song chosen will not work for the event, we will let you know beforehand.
- Your song can be played using **KaraFun**, and we can show the lyrics for your song on our on-stage monitor, or you can provide us with an **audio file** if you would like to use that instead.
- Your song **can not be more than 4 minutes long**. We are doing this for time's sake! If you want to sing a song that is over this limit, you can try and find or make a shortened version for it!
- If you are **not present for the end of our event**, you will be **ineligible to receive a prize**.
- **Any form of misconduct will immediately disqualify you** from the competition. Examples include: hateful speech, not following instructions of event coordinators, etc.
- If this survey is **not filled out by March 27th, 2027 at 11:59PM PDT**, you will be **disqualified** from the competition and refunded. Please try and complete this survey **ASAP**, so that we can send out our event order as soon as possible.`;
// The text saved before 10 Dec counts as "not changed" (it was the old default), so it picks up this new one
const singerInfoText = () => (config.singerInfo == null || isOldDefault(config.singerInfo) ? DEFAULT_SINGER_INFO : config.singerInfo);

// On My details (form already sent): drop the "fill this out" intro and the first heading, keep the info and rules
function rulesOnly(text) {
  const m = String(text || '').match(/^##\s.*$/m);
  return m ? text.slice(m.index + m[0].length) : text;
}

// The info text: blank lines split paragraphs, "## " headings, "- " bullets, **bold**, and [judges]
function infoHtml(text) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/__(.+?)__/g, '<u>$1</u>');
  const judgeLines = judgeList().map((j) => `- **${j.name}**${j.title ? `: ${j.title}` : ''}`);
  const lines = String(text || '').split('\n').flatMap((l) => (l.trim() === '[judges]' ? (judgeLines.length ? judgeLines : ['- To be announced']) : [l]));
  let out = '', list = false, para = [];
  const flush = () => { if (para.length) out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; if (list) { out += '</ul>'; list = false; } };
  for (const l of lines) {
    if (!l.trim()) { flush(); continue; }
    if (/^##\s/.test(l)) { flush(); out += `<h3>${inline(l.replace(/^##\s+/, ''))}</h3>`; continue; }
    if (/^-\s/.test(l)) { if (para.length) { out += `<p>${para.map(inline).join('<br>')}</p>`; para = []; } if (!list) { out += '<ul>'; list = true; } out += `<li>${inline(l.replace(/^-\s+/, ''))}</li>`; continue; }
    if (list) { out += '</ul>'; list = false; }
    para.push(l);
  }
  flush();
  return out;
}

const SQ = {
  groupSize: GROUP_SIZES,
  pronouns: ['He/Him', 'She/Her', 'They/Them'],
  captain: CAPTAIN_ANSWERS,
  karafun: ['Yes, I would like to play the KaraFun version.', 'No, I will provide an audio file for my backing track below.'],
  key: ['0 (Original Key)', '+1', '+2', '+3', '+4', '+5', '+6', '-1', '-2', '-3', '-4', '-5', '-6'],
  timing: ['Near the beginning of the event', 'In the middle of the event', 'Near the end of the event', "I don't care"],
};
const SFIELDS = ['email', 'groupSize', 'first', 'last', 'pronouns', 'hometown', 'flag', 'studentNumber', 'captain', 'captainName', 'teammateEmail', 'prizeAgree', 'karafun', 'song', 'artist',
  'kfFound', 'key', 'tempo', 'trackLink', 'trackName', 'about', 'timing', 'instagram', 'consentShare', 'consentRules'];
// Duos: the song questions are the captain's to answer. Their answers are copied to voiceTeamSongs/{captain's pid},
// which their teammate can read (the captain's own sign-up, with their student number and email, stays private),
// and the teammate's form shows them locked.
const TEAM_SONG = ['karafun', 'song', 'artist', 'key', 'tempo', 'trackName', 'timing'];
const teamSongOf = (d = {}) => Object.fromEntries(TEAM_SONG.map((k) => [k, String(d[k] ?? '')]));
const saveTeamSong = (cap, d) => fs.setDoc(fs.doc(db, 'voiceTeamSongs', cap), { ...teamSongOf(d), updatedAt: fs.serverTimestamp() });
// Hosts: keep each captain's copy up to date (it also fills in captains who signed up before this existed)
const teamSongSent = new Map();
function syncTeamSongs() {
  if (!isOwner()) return;
  for (const cap of new Set(performers().map((p) => p.captain).filter(Boolean))) {
    const d = singerDetails[cap];
    if (!d) continue;
    const json = JSON.stringify(teamSongOf(d));
    if (teamSongSent.get(cap) === json) continue;
    teamSongSent.set(cap, json);
    saveTeamSong(cap, d).catch(() => teamSongSent.delete(cap));
  }
}
// The teammate's form: their captain's answers in locked boxes (a host's "View as" reads the captain's sign-up directly)
function teamSongHtml(capName) {
  const box = (label, id) => `<label class="mate-field"><span>${label}</span><input data-team="${id}" disabled value="…"></label>`;
  return `<div class="q mate-locked" data-q="teamSong"><p class="q-label">Your song <span class="mate-lock" aria-hidden="true">🔒</span></p>
    <p class="hint">Your team captain, <b>${esc(capName)}</b>, answers the song questions for your duo. Here's what they picked. If something needs changing, ask them.</p>
    <div class="mate-grid">${box('Song', 'song')}${box('Original artist', 'artist')}${box('Through KaraFun?', 'karafun')}${box('Key', 'key')}${box('Tempo', 'tempo')}${box('Backing track', 'trackName')}${box('When you perform', 'timing')}</div></div>`;
}
async function fillTeamSong(cap) {
  const f = $('sform');
  let d = viewRole() === 'singer' ? singerDetails[cap] : null;
  if (!d) try { const snap = await fs.getDoc(fs.doc(db, 'voiceTeamSongs', cap)); d = snap.exists() ? snap.data() : {}; } catch { d = {}; }
  if (f._cap !== cap) return; // the form moved on
  const kf = d.karafun === SQ.karafun[0], own = d.karafun === SQ.karafun[1];
  const shown = { song: d.song, artist: d.artist, karafun: kf ? 'Yes' : own ? 'No, their own backing track' : '', key: kf ? d.key : '', tempo: kf ? d.tempo : '', trackName: own ? d.trackName : '', timing: d.timing };
  for (const el of f.querySelectorAll('[data-team]')) {
    const v = String(shown[el.dataset.team] || '');
    el.value = v || 'Not answered yet';
    el.closest('.mate-field').hidden = !v && ['key', 'tempo', 'trackName'].includes(el.dataset.team);
  }
}
// Labels for the host's view, in form order
const SLABELS = { email: 'Email', groupSize: 'How many people are singing?', first: 'First name', last: 'Last name', pronouns: 'Pronouns', hometown: 'Where are you from?',
  flag: 'Flag', studentNumber: 'UBC student number', captain: 'Team captain?', captainName: 'Their team captain', teammateEmail: "Their teammate's email", prizeAgree: 'Agreed their captain gets any prize', song: 'Song', artist: 'Original artist',
  karafun: 'KaraFun?', kfFound: 'Song found on KaraFun', key: 'Key', tempo: 'Tempo change', trackLink: 'Backing track', trackName: 'Backing track file', about: 'About them', timing: 'When they want to perform', instagram: 'Instagram',
  consentShare: 'OK to share their info', consentRules: 'Read and agreed to the rules' };

const formKey = () => `voice-signup-${myPid()}`;
function radios(name, opts, val, other) {
  const isOther = other && val && !opts.includes(val);
  return `<div class="opts">${opts.map((o) => `<label class="opt"><input type="radio" name="${name}" value="${esc(o)}"${val === o ? ' checked' : ''}> <span>${esc(o)}</span></label>`).join('')}
    ${other ? `<label class="opt opt-other"><input type="radio" name="${name}" value="__other"${isOther ? ' checked' : ''}> <span>Other:</span> <input name="${name}Other" value="${isOther ? esc(val) : ''}" maxlength="60" aria-label="Other"></label>` : ''}</div>`;
}
const sq = (id, label, inner, { req = false, hint = '' } = {}) => `<div class="q" data-q="${id}"><p class="q-label">${label}${req ? ' <span class="req" aria-label="required">*</span>' : ''}</p>${hint ? `<p class="hint">${hint}</p>` : ''}${inner}</div>`;

// The two agreements: once a singer has agreed and saved, it's locked (withdrawing means they can't compete)
const AGREED_NOTE = "You've agreed, so this can't be undone here. If you no longer agree, contact the hosts: you won't be able to compete.";
const agreeBox = (name, label, on, locked) => locked
  ? `<label class="opt agreed-lock"><input type="checkbox" name="${name}" checked disabled> <span>${label}</span></label><p class="hint locked-note">🔒 ${AGREED_NOTE}</p>`
  : `<label class="opt"><input type="checkbox" name="${name}"${on ? ' checked' : ''}> <span>${label}</span></label>`;
const previewing = () => isOwner() && formPreview;

// ---- Changes to a singer's details: notices, emails, syncing with the lineup, and the hosts' lock date
const SYNC_FIELDS = ['first', 'last', 'song', 'artist', 'hometown']; // the singer's answers that also show in the Performers list
const fieldLabel = (k) => ({ first: 'First name', last: 'Last name', photos: 'Photos', trackLink: 'Backing track' })[k] || SLABELS[k] || k;
const listLabels = (fields) => [...new Set(fields.map(fieldLabel))].join(', ');
const whenText = (ms) => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const noteMs = (n) => n.at?.toMillis?.() ?? Date.now();
// The date after which singers can't change their details (set by a host on the Performers tab)
const lockAt = () => config.singerLockAt?.toMillis?.() ?? null;
// After the lock date singers can't change their details (View as a singer too: it shows what they see; hosts change
// details from the Performers tab)
const singerLocked = () => lockAt() != null && Date.now() >= lockAt();
function addNote(pid, from, fields) {
  if (!fields.length) return Promise.resolve();
  return fs.addDoc(fs.collection(db, 'voiceNotes'), { pid, from, fields: [...new Set(fields)].slice(0, 40), at: fs.serverTimestamp(), seen: false }).catch(() => {});
}
// A singer changed their own details after signing up: tell the hosts (on the page) and Brady (by email)
function singerChanged(fields) {
  if (!myDetails || !fields.length || previewing()) return;
  addNote(myPid(), 'singer', fields);
  if (!viewRole()) emailOwner(`${myDetails.first || ''} ${myDetails.last || ''}`.trim() || 'A singer', fields);
}
// Email the singer that a host changed their details. Off until the mail worker is deployed (misc/voice-mailer): then put its address here.
const MAILER_URL = 'https://voice-mailer.study-plan-notifier.workers.dev';
async function emailSinger(pid, fields) {
  if (!MAILER_URL || params.has('emulator') || !user) return;
  try {
    await fetch(MAILER_URL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify({ pid, fields }) });
  } catch { /* the notice on the page still tells them */ }
}
// Email Brady when a singer changes their details. Web3Forms only sends to him (same key as the Family Feud survey).
const NOTIFY_KEY = 'ea8cdc97-08e4-4901-82ea-15febb297aac';
function emailOwner(name, fields) {
  if (params.has('emulator')) return;
  fetch('https://api.web3forms.com/submit', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ access_key: NOTIFY_KEY, subject: `The Voice: ${name} changed their details`, from_name: 'The Voice UBCO',
      message: `${name} changed: ${listLabels(fields)}.\n\nSee the Performers tab: ${location.origin}${location.pathname}` }),
  }).catch(() => {});
}
// Host: whenever a singer's name, song, artist or hometown differs from the lineup, the lineup follows their answers
let syncBusy = false;
async function syncLineup() {
  if (!isOwner() || syncBusy || !config.performers) return;
  let changed = false;
  // Duos: teammates captains entered join the lineup right after their captain (from the singers' sign-in docs)
  const teamed = singerAccessLoaded ? L.syncTeams(performers(), singerAccess) : null;
  if (teamed) changed = true;
  const next = (teamed || performers()).map((p) => {
    const d = singerDetails[p.id];
    if (!d?.submittedAt) return p;
    const [f0, l0] = splitName(p.name);
    const cur = { first: p.first ?? f0, last: p.last ?? l0, song: p.song || '', artist: p.artist || '', hometown: p.hometown || '' };
    const want = {};
    for (const k of SYNC_FIELDS) { const v = String(d[k] ?? '').trim(); if (v && v !== cur[k]) want[k] = v; }
    if (!Object.keys(want).length) return p;
    changed = true;
    const q = { ...p, ...cur, ...want };
    q.name = `${q.first} ${q.last}`.trim();
    return q;
  });
  if (!changed) return;
  syncBusy = true;
  try { await fs.updateDoc(fs.doc(db, 'voice', 'config'), { performers: next }); } catch { /* another host may have done it */ }
  syncBusy = false;
}
// When a singer's answers change, the unsaved Performers list (if any) follows too
function syncDraft(before) {
  let touched = false;
  for (const row of draft?.performers || []) {
    const d = singerDetails[row.id], old = before[row.id];
    if (!d?.submittedAt) continue;
    for (const k of SYNC_FIELDS) {
      const v = String(d[k] ?? '').trim();
      if (v && v !== String(old?.[k] ?? '').trim() && row[k] !== v) { row[k] = v; touched = true; }
    }
  }
  return touched;
}
function renderSingerForm() {
  const pv = previewing();
  const pid = pv ? performers()[0]?.id : myPid(), me = perfById(pid), f = $('sform');
  const acc = pv ? { first: me?.first, last: me?.last } : viewRole() === 'singer' ? singerAccess.find((x) => x.pid === pid) : singerDoc;
  const details = pv ? null : myDetails;
  const locked = !!details && !pv && singerLocked();
  const key = `${pv ? 'preview' : pid}|${myCaptain()}|${perfById(myCaptain())?.name || ''}|${editingDetails}|${!!details}|${locked}|${lockAt()}|${[...formHighlight]}`;
  if (f._for === key) return drawMyPhotos(); // keep what they're typing
  f._for = key;
  f._cap = pv ? '' : myCaptain();
  let saved = {};
  if (!pv) try { saved = JSON.parse(localStorage.getItem(formKey()) || '{}'); } catch { saved = {}; }
  // Pre-filled from what the host entered (they can change it)
  const v = { first: acc?.first || me?.first || splitName(me?.name)[0], last: acc?.last || me?.last || splitName(me?.name)[1], email: pv ? (singerEmailFor(pid) || 'singer@example.com') : formEmail(), ...(details || {}), ...(details ? {} : saved) };
  // A teammate: their captain entered them, so it's a duo and they're not the captain (they can't change that)
  const cap = pv ? '' : myCaptain(), capName = cap ? perfById(cap)?.name || 'your team captain' : '';
  if (cap) { v.groupSize = SQ.groupSize[1]; v.captain = 'No'; }
  const text = (name, { max = 80, type = 'text', ph = '' } = {}) => `<input name="${name}" type="${type}" value="${esc(v[name] || '')}" maxlength="${max}" placeholder="${esc(ph)}">`;
  f.innerHTML = `
    ${pv ? `<p class="notice">Preview: this is what a singer sees the first time they sign in, filled in for ${esc(me?.name || 'your first singer')}. Nothing you do here is saved. <button class="btn sm" type="button" id="sCancel">Close preview</button></p>` : ''}
    <header class="sform-head">
      <p class="eyebrow">${details ? 'Your details' : `Welcome${v.first ? `, ${esc(v.first)}` : ''}! 🎤`}</p>
      <h2>THE VOICE UBCO: Competitor Survey</h2>
    </header>
    ${details && !pv ? (locked
      ? `<div class="change-warn locked" role="note">🔒 <b>Changes are closed</b> (since ${esc(whenText(lockAt()))}). If something needs fixing, contact the SUO Karaoke Club.</div>`
      : `<div class="change-warn" role="note">⚠️ <b>WARNING:</b> Any changes to your information must be approved by the SUO Karaoke Club beforehand.${lockAt() ? `<br><span class="small">You can change your details until ${esc(whenText(lockAt()))}.</span>` : ''}</div>`) : ''}
    ${details ? `<details class="sform-info sform-fold"><summary>Information and rules</summary>${infoHtml(rulesOnly(singerInfoText()))}</details>` : `<div class="sform-info">${infoHtml(singerInfoText())}</div>`}
    ${sq('email', 'Email', text('email', { max: 120, type: 'email' }), { req: true, hint: 'Please provide the same email you used to buy your ticket!' })}
    ${sq('groupSize', 'How many people are singing?', radios('groupSize', SQ.groupSize, v.groupSize), { req: true, hint: capName ? `Your team captain, ${esc(capName)}, entered you as their teammate.` : '' })}
    ${sq('name', 'Your full name', `<div class="two">${text('first', { max: 30, ph: 'First name' })}${text('last', { max: 30, ph: 'Last name' })}</div>`, { req: true })}
    ${sq('pronouns', 'What are your pronouns?', radios('pronouns', SQ.pronouns, v.pronouns, true), { req: true })}
    ${sq('hometown', 'Where are you from?', `<div class="with-flag">${text('hometown', { max: 60, ph: 'e.g. Penticton, BC' })}<input type="hidden" name="flag" value="${esc(v.flag || '')}"><button type="button" class="flag-btn" id="sFlag"></button></div><p class="hint flag-note" id="sFlagNote"></p>`,
      { req: true, hint: 'We will use this when we introduce you to the audience!' })}
    ${sq('studentNumber', 'What is your UBC Student Number?', text('studentNumber', { max: 12 }), { req: true })}
    <div class="group-only">
      ${sq('captain', 'Are you the team captain?', `${radios('captain', SQ.captain, v.captain)}<p class="q-err" id="sCaptainErr" role="alert" hidden></p>`, { req: true })}
      <div class="captain-yes">${sq('teammateEmail', 'Please enter the email of your teammate.', text('teammateEmail', { max: 120, type: 'email', ph: 'teammate@gmail.com' }),
        { req: true, hint: 'The Google email they\'ll sign in with. That adds them as a singer on your team: they fill in this form too. Only your act is voted on and scored.' })}</div>
      ${capName ? sq('prizeAgree', 'Prize Agreement', agreeBox('prizeAgree', 'I agree', v.prizeAgree, details?.prizeAgree),
        { req: true, hint: `By checking this box, you acknowledge that you have read the competition info and rules (see above) and agree to your team captain: <b>${esc(capName)}</b>, receiving any prize your team may win in THE VOICE UBCO 2027.` }) : ''}
    </div>
    ${cap ? teamSongHtml(capName) : `${sq('karafun', 'Would you like to play your song through our service, KaraFun?', radios('karafun', SQ.karafun, v.karafun), { req: true })}
    ${sq('song', 'What song will you be singing?', `<div class="two song-pair"><div class="song-box">${text('song', { max: 80, ph: 'Song' })}<ul class="kf-suggest" id="kfSuggest" role="listbox" hidden></ul></div>${text('artist', { max: 60, ph: 'Original artist' })}</div>
      <input type="hidden" name="kfFound" value="${esc(v.kfFound ?? '')}"><div class="kf-status" id="kfStatus" role="status"></div><div class="kf-length" id="kfLength" role="status"></div>`,
      { req: true, hint: 'Reminder: It must not contain hateful language and be <b>less than 4 minutes</b>.' })}
    <div class="kf-yes">
      ${sq('key', 'What would you like the key of your song to be?', slider('key', -6, 6, 1, keyNum(v.key), ['−6', 'Original', '+6']),
        { hint: 'In semitones, or half steps: +1 is 1 semitone higher than the original key. When you shift a song\'s key a lot, it ends up sounding either really high or really low, so keep this in mind.' })}
      ${sq('tempo', 'Would you like to increase or decrease the tempo of the song?', slider('tempo', -50, 50, 5, tempoNum(v.tempo), ['−50%', 'Original', '+50%']),
        { hint: 'Leave it in the middle if you don\'t want to change the tempo.' })}
    </div>
    <div class="kf-no">
      ${sq('trackLink', 'Your backing track', `<div class="track-box"><input type="hidden" name="trackLink" value="${esc(v.trackLink || '')}"><input type="hidden" name="trackDb" value="${esc(v.trackDb ?? '')}"><input type="hidden" name="trackName" value="${esc(v.trackName || '')}">
        <button type="button" class="btn" id="sTrackPick"></button><div id="sTrackStatus" class="track-status" role="status"></div></div>`,
        { req: true, hint: `Upload the audio file of your song, without vocals: an MP3, M4A or WAV, up to ${TRACK_MAX_MB} MB.` })}
    </div>`}
    ${sq('about', 'Please tell us something (or things) about yourself that we can use to introduce you.', `<textarea name="about" rows="5" maxlength="2000">${esc(v.about || '')}</textarea>`,
      { req: true, hint: 'We may pick only some of your response to use for your introduction. Some ideas: your singing experience, what you\'re studying, a random fun fact, why you want to win. Please also include why you chose your song!' })}
    ${sq('photos', 'Please upload a photo of yourself that we can use for your introduction.', '<div id="sPhotos" class="s-photos"></div>',
      { req: true, hint: 'Your face should be in frame, have your body from your head to your chest in frame, and have decent lighting. Please do not crop the image you submit. Also, the higher resolution the image is, the better. If we deem the photo not appropriate, we will email and ask for a different one. One photo: after you pick it, move and scale it so your face fills the circle. That’s your profile picture, and we keep the whole photo too. It saves as soon as you press Save. To change it, remove it and add a new one.' })}
    ${cap ? '' : sq('timing', "What's your preference on when you perform?", radios('timing', SQ.timing, v.timing, true), { req: true })}
    ${sq('instagram', "What's your Instagram?", `<div class="ig-box"><span class="ig-at">@</span>${text('instagram', { max: 31, ph: 'yourname' })}</div><p class="ig-status" id="igStatus" role="status"></p>`,
      { hint: 'We will use this to <b>tag you in a post with our event order</b> before the event starts. This is not required if you don\'t want to share.' })}
    ${sq('consentShare', 'Sharing your info', agreeBox('consentShare', 'I agree', v.consentShare, details?.consentShare),
      { req: true, hint: 'Your response information will be shared with others through our Social Media and the event itself. By checking this box and submitting this survey, you allow the Karaoke Club to share this information.' })}
    ${sq('consentRules', 'The rules', agreeBox('consentRules', 'I acknowledge and agree', v.consentRules, details?.consentRules),
      { req: true, hint: 'By submitting this form, you acknowledge that you have read the Competitor Information and Rules and agree to follow them. You also acknowledge that if we have further questions for you, you will respond promptly via email.' })}
    <div class="actions">
      <button class="btn primary big-btn" type="submit" id="sSubmit">${details ? 'Save changes' : 'Submit'}</button>
      ${details || pv ? `<button class="btn ghost" type="button" id="sCancel">${pv ? 'Close preview' : 'Discard changes'}</button>` : ''}
    </div>`;
  // A teammate can't change how many are singing or say they're the captain
  if (cap) for (const el of f.querySelectorAll('input[name="groupSize"], input[name="captain"]')) el.disabled = true;
  if (cap) fillTeamSong(cap);
  syncSingerForm();
  drawMyPhotos();
  drawFormFlag();
  drawTrack();
  checkSong();
  checkInstagram();
  for (const sl of f.querySelectorAll('input[type=range]')) paintSlider(sl);
  // What the form showed when it opened, so only what they actually change counts as a change
  f._initial = details && !pv ? readSingerForm() : null;
  // After the lock date their answers are view-only
  if (locked) {
    for (const el of f.querySelectorAll('input, textarea, select, button')) if (el.id !== 'sCancel') el.disabled = true;
    $('sSubmit').hidden = true;
    if ($('sCancel')) $('sCancel').textContent = 'Back';
  }
  // "View details" on a change notice: mark what the hosts changed
  const marked = [...formHighlight].map((k) => f.querySelector(`[data-q="${k === 'first' || k === 'last' ? 'name' : k}"]`)).filter(Boolean);
  for (const q of marked) q.classList.add('changed');
  if (marked.length) setTimeout(() => marked[0].scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
}

// ---- key and tempo sliders: 0 in the middle, slide left or right
const slider = (name, min, max, step, val, [lo, mid, hi]) => `<div class="slider-row"><output class="slider-val" data-for="${name}"></output>
  <input type="range" name="${name}" min="${min}" max="${max}" step="${step}" value="${val}" aria-label="${name === 'key' ? 'Key change in semitones' : 'Tempo change'}">
  <div class="slider-ticks"><span>${lo}</span><span>${mid}</span><span>${hi}</span></div></div>`;
function paintSlider(sl) {
  const n = Number(sl.value), min = Number(sl.min), max = Number(sl.max);
  const pos = ((n - min) / (max - min)) * 100, zero = ((0 - min) / (max - min)) * 100;
  // Fill from the middle (0) to the thumb
  sl.style.setProperty('--from', `${Math.min(pos, zero)}%`); sl.style.setProperty('--to', `${Math.max(pos, zero)}%`);
  const out = sl.closest('.slider-row').querySelector('.slider-val');
  out.textContent = sl.name === 'key' ? (n === 0 ? 'Original key' : `${n > 0 ? '+' : ''}${n} semitone${Math.abs(n) === 1 ? '' : 's'} ${n > 0 ? 'higher' : 'lower'}`)
    : n === 0 ? 'Original tempo' : `${n > 0 ? '+' : ''}${n}% ${n > 0 ? 'faster' : 'slower'}`;
  out.classList.toggle('changed', n !== 0);
}

// ---- flag next to "Where are you from?": guessed from the hometown, and they can pick another
function drawFormFlag() {
  const f = $('sform'), btn = $('sFlag');
  if (!btn) return;
  const code = f.elements.flag.value, home = f.elements.hometown.value;
  const shown = code === 'none' ? '' : code ? codeToFlag(code) : flagFor(home);
  btn.innerHTML = shown || '<span>Flag</span>';
  btn.classList.toggle('auto', !code);
  btn.title = code === 'none' ? 'No flag' : code ? 'Your pick. Tap to change' : shown ? 'Guessed from where you\'re from. Tap to change' : 'Pick a flag';
  $('sFlagNote').textContent = code === 'none' ? 'No flag will be shown with your name.' : code ? 'This flag shows next to your hometown when you\'re introduced. Tap it to change.'
    : shown ? 'We guessed this flag from your hometown. If it\'s wrong, tap it to pick the right one.' : home.trim() ? "We couldn't guess a flag from that. Tap Flag to pick one." : '';
}

// ---- KaraFun: the song list (karafun-songs.txt, "Title<TAB>Artist" per line) loads the first time it's needed
let kfList = null, kfLoading = null;
function loadKaraFun() {
  kfLoading ||= fetch('karafun-songs.txt').then((res) => (res.ok ? res.text() : Promise.reject(new Error(res.status)))).then((t) => {
    kfList = parseSongList(t);
    checkSong();
  }).catch(() => { kfList = []; checkSong(); });
  return kfLoading;
}
const CUSTOM_KARAOKE_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfNx6Iey9J3-B__FzZ6ZHE-TPu_eW8oH0pbSeYwyVjs4jBxHw/viewform';
// ---- song length: the original recording's length from MusicBrainz, a warning when it's over 4 minutes (KaraFun only)
const lengthCache = new Map(); // "song|artist" -> seconds or null
let lengthTimer = 0, lengthLastAt = 0;
function scheduleLength() {
  clearTimeout(lengthTimer);
  const f = $('sform'), out = $('kfLength');
  if (!out || !f.elements.song) return;
  const yes = f.querySelector('input[name="karafun"]:checked')?.value === SQ.karafun[0];
  const song = f.elements.song.value.trim(), artist = f.elements.artist.value.trim(), key = `${song}|${artist}`.toLowerCase();
  if (!yes || !song || !artist) { out.textContent = ''; return; }
  if (lengthCache.has(key)) { out.textContent = lengthWarning(lengthCache.get(key)); return; }
  out.textContent = '';
  lengthTimer = setTimeout(() => lookUpLength(song, artist, key), 900); // wait until they stop typing
}
// The original recording's length in seconds, null if MusicBrainz doesn't know it, undefined if it couldn't be asked
async function musicBrainzLength(song, artist) {
  for (let tries = 0; tries < 3; tries++) {
    const wait = lengthLastAt + 1100 - Date.now(); // MusicBrainz allows about one lookup a second
    if (wait > 0) await new Promise((res) => setTimeout(res, wait));
    lengthLastAt = Date.now();
    try {
      const res = await fetch(musicBrainzUrl(song, artist), { headers: { Accept: 'application/json' } });
      if (res.status === 503) { await new Promise((r2) => setTimeout(r2, 1500)); continue; }
      if (!res.ok) return undefined;
      return pickLength((await res.json()).recordings, song, artist);
    } catch { return undefined; } // offline or blocked
  }
  return undefined;
}
async function lookUpLength(song, artist, key) {
  const found = await musicBrainzLength(song, artist), sec = found ?? null;
  if (found !== undefined) lengthCache.set(key, sec);
  const f = $('sform');
  if (f.elements.song && `${f.elements.song.value.trim()}|${f.elements.artist.value.trim()}`.toLowerCase() === key) $('kfLength').textContent = lengthWarning(sec);
}

function checkSong() {
  scheduleLength();
  const f = $('sform'), box = $('kfStatus');
  if (!box || !f.elements.song) return;
  const yes = f.querySelector('input[name="karafun"]:checked')?.value === SQ.karafun[0];
  const song = f.elements.song.value.trim(), artist = f.elements.artist.value.trim();
  if (!yes || !song) { box.innerHTML = ''; box.className = 'kf-status'; f.elements.kfFound.value = ''; return; }
  if (!kfList) { box.textContent = 'Checking KaraFun…'; box.className = 'kf-status'; loadKaraFun(); return; }
  if (!kfList.length) { // the song list isn't there: let them check by hand
    box.innerHTML = `<a href="https://www.karafun.com/search/?query=${encodeURIComponent(`${song} ${artist}`.trim())}" target="_blank" rel="noopener noreferrer">Check that it's on KaraFun ↗</a>`;
    box.className = 'kf-status'; f.elements.kfFound.value = ''; return;
  }
  const hit = findSong(kfList, song, artist);
  f.elements.kfFound.value = hit && artist ? 'yes' : artist ? 'no' : '';
  if (hit && artist) { box.innerHTML = `✓ <b>${esc(hit.title)}</b> by ${esc(hit.artist)} is on KaraFun.`; box.className = 'kf-status ok'; }
  else if (!artist) { box.textContent = hit ? `KaraFun has “${hit.title}” by ${hit.artist}. Add the artist to check it's the right one.` : 'Add the original artist to check it’s on KaraFun.'; box.className = 'kf-status'; }
  else {
    box.innerHTML = `Your selected song "${esc(song)} - ${esc(artist)}" is not available on KaraFun. Please fill out our <a href="${CUSTOM_KARAOKE_FORM}" target="_blank" rel="noopener noreferrer"><i>custom karaoke request form</i></a> or select "No, I will provide an audio file for my backing track below."`;
    box.className = 'kf-status bad';
  }
}
// Suggestions under the song box while they type (KaraFun only)
function suggestSongs() {
  const f = $('sform'), ul = $('kfSuggest');
  const yes = f.querySelector('input[name="karafun"]:checked')?.value === SQ.karafun[0];
  const list = yes && kfList?.length && document.activeElement === f.elements.song ? suggestFor(kfList, f.elements.song.value) : [];
  if (!list.length) { ul.hidden = true; return; }
  ul.innerHTML = list.map((x, k) => `<li role="option" data-k="${k}"><b>${esc(x.title)}</b> <span>${esc(x.artist)}</span></li>`).join('');
  ul._items = list;
  ul.hidden = !list.length;
}

// ---- Instagram: check the username's shape as they type (Instagram itself can't be asked from here)
function checkInstagram() {
  const f = $('sform'), out = $('igStatus');
  if (!out || !f.elements.instagram) return true;
  const c = igCheck(f.elements.instagram.value);
  out.textContent = c.msg;
  out.className = `ig-status${c.empty ? '' : c.ok ? ' ok' : ' bad'}`;
  return c.ok;
}

// Show the follow-up questions that apply
function syncSingerForm() {
  const f = $('sform');
  if (!f.elements.groupSize) return;
  const val = (n) => f.querySelector(`input[name="${n}"]:checked`)?.value || '';
  f.querySelector('.group-only').hidden = !val('groupSize') || val('groupSize') === SQ.groupSize[0];
  f.querySelector('.captain-yes').hidden = val('captain') !== CAPTAIN_YES;
  // "No" without a captain who entered them: say so straight away
  const err = $('sCaptainErr');
  if (err) { err.textContent = NO_CAPTAIN_MSG; err.hidden = !(val('captain') === 'No' && !f._cap && !previewing()); }
  if (f.querySelector('.kf-yes')) f.querySelector('.kf-yes').hidden = val('karafun') !== SQ.karafun[0];
  if (f.querySelector('.kf-no')) f.querySelector('.kf-no').hidden = val('karafun') !== SQ.karafun[1];
}

function readSingerForm() {
  const f = $('sform'), out = {};
  for (const n of SFIELDS) {
    const el = f.elements[n];
    if (!el) continue;
    if (el instanceof RadioNodeList || el.type === 'radio') {
      const picked = f.querySelector(`input[name="${n}"]:checked`)?.value || '';
      out[n] = picked === '__other' ? (f.elements[`${n}Other`]?.value || '').trim() : picked;
    } else if (el.type === 'checkbox') out[n] = el.checked;
    else if (el.type === 'range') out[n] = n === 'key' ? keyText(Number(el.value)) : tempoText(Number(el.value));
    else out[n] = String(el.value || '').trim();
  }
  out.email = out.email.toLowerCase();
  out.instagram = igClean(out.instagram);
  // Only sent when there's a measured track (older database rules refuse fields they don't know)
  const tdb = out.trackLink ? String(f.elements.trackDb?.value || '') : '';
  if (tdb) out.trackDb = tdb;
  // Answers to questions that don't apply are dropped
  if (!out.groupSize || out.groupSize === SQ.groupSize[0]) out.captain = '';
  if (out.captain !== CAPTAIN_YES) out.teammateEmail = '';
  out.teammateEmail = String(out.teammateEmail || '').toLowerCase();
  // A teammate: their captain's name, for the hosts; the prize agreement is only theirs
  out.captainName = f._cap ? perfById(f._cap)?.name || '' : '';
  out.prizeAgree = !!f._cap && out.prizeAgree === true;
  // Only sent when they apply, so solo singers' forms still save under older database rules
  if (!out.teammateEmail) delete out.teammateEmail;
  if (!f._cap) delete out.prizeAgree;
  if (out.karafun !== SQ.karafun[0]) { out.key = ''; out.tempo = ''; out.kfFound = ''; }
  if (out.karafun !== SQ.karafun[1]) { out.trackLink = ''; out.trackName = ''; }
  if (f._cap) for (const k of [...TEAM_SONG, 'kfFound', 'trackLink', 'trackDb']) delete out[k]; // a teammate: the captain answers these
  return out;
}

const SINGER_PHOTOS = [1]; // each singer uploads one photo (the rules allow only {pid}-1)
function drawMyPhotos() {
  const box = $('sPhotos');
  if (!box) return;
  const have = SINGER_PHOTOS.filter((n) => /^data:image\/(jpeg|png|webp);base64,/i.test(myPhotos[n] || ''));
  const ro = !!myDetails && !previewing() && singerLocked();
  const free = ro ? 0 : SINGER_PHOTOS.find((n) => !myPhotos[n]);
  const html = ro ? have.map((n) => `<span class="s-photo"><img src="${esc(myPhotos[n])}" alt="Photo ${n}"></span>`).join('') : `${have.map((n) => `<span class="s-photo"><img src="${esc(myPhotos[n])}" alt="Photo ${n}"><button type="button" class="photo-del" data-sphoto-del="${n}" title="Remove photo" aria-label="Remove photo ${n}">✕</button></span>`).join('')}
    ${free ? `<button type="button" class="s-photo-add" data-sphoto-add="${free}">${sPhotoBusy ? 'Uploading…' : '+ Add photo'}</button>` : ''}`;
  if (box._html !== html) { box._html = html; box.innerHTML = html; }
}

// Shrink a picked photo (not cropped, as the form asks) to a JPEG small enough for Firestore
async function shrinkPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    for (const [side, q] of [[1600, 0.86], [1400, 0.8], [1200, 0.75], [1000, 0.7], [800, 0.65]]) {
      const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      const data = c.toDataURL('image/jpeg', q);
      if (data.length < 950000) return data;
    }
    throw new Error('too big');
  } finally { URL.revokeObjectURL(url); }
}
let sPhotoBusy = false, sPhotoFor = 0;
// ---- backing track: uploaded to Firebase Storage at voiceTracks/{pid}/track as soon as it's picked
let trackBusy = false, trackPct = 0, trackErr = '', trackLocal = null, storageMod = null;
async function storageApi() {
  storageMod ||= await import(`${SDK}/firebase-storage.js`);
  return { st: storageMod, bucket: storageMod.getStorage(fbApp) };
}
function drawTrack() {
  const f = $('sform'), btn = $('sTrackPick'), out = $('sTrackStatus');
  if (!btn) return;
  const link = f.elements.trackLink.value, name = f.elements.trackName.value;
  btn.textContent = trackBusy ? 'Uploading…' : link ? 'Replace the file' : 'Choose an audio file';
  btn.disabled = trackBusy;
  const src = trackLocal || (link && link !== 'preview' ? link : '');
  out.innerHTML = trackBusy ? `<div class="track-bar"><span style="width:${trackPct}%"></span></div><span class="muted small">${esc(name)} · ${trackPct}%</span>`
    : trackErr ? `<span class="bad">${esc(trackErr)}</span>`
    : link ? `<span class="ok">✓ ${esc(name || 'Uploaded')}</span>${src ? `<audio controls preload="none" src="${esc(src)}"></audio>` : ''}` : '';
}
const sTrackInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*,.mp3,.m4a,.wav,.aac,.ogg,.flac,.aif,.aiff', hidden: true });
document.body.append(sTrackInput);
sTrackInput.addEventListener('change', async () => {
  const file = sTrackInput.files[0], f = $('sform');
  if (!file || !f.elements.trackLink) return;
  const c = checkTrackFile(file);
  trackErr = c.ok ? '' : c.msg;
  if (!c.ok) return drawTrack();
  const label = `${file.name} (${fileSize(file.size)})`;
  if (trackLocal) URL.revokeObjectURL(trackLocal);
  trackLocal = URL.createObjectURL(file);
  if (previewing()) { // the preview never uploads
    f.elements.trackLink.value = 'preview'; f.elements.trackName.value = label; drawTrack(); return;
  }
  trackBusy = true; trackPct = 0; f.elements.trackName.value = label; drawTrack();
  try {
    const { st, bucket } = await storageApi();
    const ref = st.ref(bucket, `voiceTracks/${myPid()}/track`);
    const task = st.uploadBytesResumable(ref, file, { contentType: c.contentType, customMetadata: { name: file.name } });
    task.on('state_changed', (snap) => { trackPct = Math.floor((snap.bytesTransferred / snap.totalBytes) * 100); drawTrack(); });
    await task;
    f.elements.trackLink.value = await st.getDownloadURL(ref);
    // How loud it is, so the big screen can play every singer's track at about the same volume
    try { f.elements.trackDb.value = String(await measureDb(await file.arrayBuffer()) ?? ''); } catch { f.elements.trackDb.value = ''; }
    f.dispatchEvent(new Event('input')); // remembered with the rest of their answers
  } catch (err) {
    f.elements.trackLink.value = ''; f.elements.trackName.value = '';
    trackErr = err.code === 'storage/unauthorized' ? "Couldn't upload: you don't have permission yet. Tell the host (the upload rules may not be published)." : `Couldn't upload: ${err.code || err.message}`;
  }
  trackBusy = false; drawTrack();
});

// Host: the winner's song (Setup → Results finale), in Storage; its link is kept in voice/secret, which only hosts can read
const winnerInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'audio/*,.mp3,.m4a,.wav,.aac', hidden: true });
document.body.append(winnerInput);
winnerInput.addEventListener('change', async () => {
  const file = winnerInput.files[0];
  winnerInput.value = '';
  if (!file) return;
  if (!/^audio\//.test(file.type) || file.size > 30 * 1024 * 1024) { notice('Pick an audio file (MP3 or M4A) under 30 MB.', 'err'); return; }
  winnerUp = '0%'; redrawSetup();
  try {
    const { st, bucket } = await storageApi();
    const ref = st.ref(bucket, 'voiceShow/winner-song');
    const task = st.uploadBytesResumable(ref, file, { contentType: file.type, customMetadata: { name: file.name } });
    task.on('state_changed', (snap) => { winnerUp = `${Math.floor((snap.bytesTransferred / snap.totalBytes) * 100)}%`; redrawSetup(); });
    await task;
    await fs.setDoc(fs.doc(db, 'voice', 'secret'), { winnerSong: { url: await st.getDownloadURL(ref), name: file.name } }, { merge: true });
    notice("✓ Winner's song uploaded.", '', 3000);
  } catch (err) {
    notice(err.code === 'storage/unauthorized' ? "Couldn't upload: the Storage rules for the winner's song may not be published yet." : `Couldn't upload: ${esc(err.code || err.message)}`, 'err');
  }
  winnerUp = ''; redrawSetup();
});

const sPhotoInput = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/*', hidden: true });
document.body.append(sPhotoInput);
sPhotoInput.addEventListener('change', async () => {
  const file = sPhotoInput.files[0];
  if (!file || !sPhotoFor || !(myPid() || previewing())) return;
  try {
    // They frame their profile picture (the circle on the big screen and the voting page); the whole photo is kept too
    const crop = await cropImage(file, { aspect: 1, round: true, title: 'Your profile picture' });
    if (!crop) return;
    sPhotoBusy = true; drawMyPhotos();
    const data = await shrinkPhoto(file);
    if (previewing()) { myPhotos[sPhotoFor] = data; sPhotoBusy = false; return drawMyPhotos(); }
    await fs.setDoc(fs.doc(db, 'voiceSingerPhotos', `${myPid()}-${sPhotoFor}`), { data, updatedAt: fs.serverTimestamp() });
    // If this can't save (say, the rules that allow it aren't published yet), the host can still set it from the whole photo
    await fs.setDoc(fs.doc(db, 'voicePhotos', myPid()), { data: crop, updatedAt: fs.serverTimestamp() }).catch((e) => console.warn("Couldn't set the profile picture", e));
    singerChanged(['photos']);
    $('sform').querySelector('[data-q="photos"]')?.classList.remove('bad');
  } catch (err) {
    notice(err?.code ? `Couldn't save the photo: ${esc(err.code)}` : "Couldn't read that image. Try a JPG or PNG.", 'err');
  }
  sPhotoBusy = false; drawMyPhotos();
});

$('sform').addEventListener('change', (e) => {
  syncSingerForm();
  if (e.target.name === 'karafun') { if (e.target.value === SQ.karafun[0]) loadKaraFun(); checkSong(); }
});
$('sform').addEventListener('input', (e) => {
  const t = e.target;
  if (t.type === 'range') paintSlider(t);
  if (t.name === 'hometown') drawFormFlag();
  if (t.name === 'song' || t.name === 'artist') { checkSong(); if (t.name === 'song') suggestSongs(); }
  if (t.name === 'instagram') checkInstagram();
});
$('sform').addEventListener('focusout', (e) => { if (e.target.name === 'song') setTimeout(() => { if ($('kfSuggest')) $('kfSuggest').hidden = true; }, 150); });
$('sform').addEventListener('mousedown', (e) => { if (e.target.closest('#kfSuggest')) e.preventDefault(); }); // keep focus in the box
$('sform').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.name === 'song') $('kfSuggest').hidden = true;
});
$('sform').addEventListener('input', () => {
  if (myDetails || !myPid() || previewing()) return; // the first time through, keep their progress if they leave and come back
  try { localStorage.setItem(formKey(), JSON.stringify(readSingerForm())); } catch { /* full or blocked */ }
});
$('sform').addEventListener('click', (e) => {
  const li = e.target.closest('#kfSuggest li[data-k]');
  if (li) {
    const x = $('kfSuggest')._items[Number(li.dataset.k)], f = $('sform');
    f.elements.song.value = x.title; f.elements.artist.value = x.artist;
    $('kfSuggest').hidden = true; checkSong(); f.dispatchEvent(new Event('input'));
    return;
  }
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'sFlag') {
    const f = $('sform'), target = { get hometown() { return f.elements.hometown.value; }, flag: f.elements.flag.value };
    openFlagPicker(b, -1, { target, onPick: () => { f.elements.flag.value = target.flag; drawFormFlag(); b.focus(); f.dispatchEvent(new Event('input')); } });
    return;
  }
  if (b.id === 'sTrackPick') { if (!trackBusy) { sTrackInput.value = ''; sTrackInput.click(); } return; }
  if ((b.dataset.sphotoAdd || b.dataset.sphotoDel || b.id === 'sTrackPick') && myDetails && !previewing() && singerLocked()) { notice('Changes are closed. Contact the SUO Karaoke Club if something needs fixing.', 'err'); return; }
  if (b.dataset.sphotoAdd) { if (sPhotoBusy) return; sPhotoFor = Number(b.dataset.sphotoAdd); sPhotoInput.value = ''; sPhotoInput.click(); }
  else if (b.dataset.sphotoDel && previewing()) { delete myPhotos[b.dataset.sphotoDel]; drawMyPhotos(); }
  else if (b.dataset.sphotoDel) {
    if (confirm('Remove this photo?')) fs.deleteDoc(fs.doc(db, 'voiceSingerPhotos', `${myPid()}-${b.dataset.sphotoDel}`)).then(() => singerChanged(['photos'])).catch(fail("Couldn't remove the photo"));
  }
  else if (b.id === 'sCancel') { formHighlight = new Set(); editingDetails = false; formPreview = false; $('sform')._for = null; for (const id of SETUP_PANES) $(id)._html = null; render(); scrollTo(0, 0); }
});
$('sform').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = $('sform'), a = readSingerForm();
  f.querySelectorAll('.q.bad').forEach((q) => q.classList.remove('bad'));
  const missing = [];
  const need = (q, ok) => { if (!ok) missing.push(q); };
  need('email', /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(a.email));
  need('groupSize', a.groupSize); need('name', a.first && a.last); need('pronouns', a.pronouns); need('hometown', a.hometown);
  const team = previewing() ? {} : teamProblems(a, { me: formEmail(), captain: f._cap });
  for (const q of Object.keys(team)) need(q, false);
  need('studentNumber', a.studentNumber);
  if (!f._cap) { need('song', a.song); need('karafun', a.karafun); need('timing', a.timing); }
  if (!f._cap && a.karafun === SQ.karafun[1]) need('trackLink', !trackBusy && (/^https?:\/\/\S+$/.test(a.trackLink) || (previewing() && a.trackLink === 'preview')));
  need('about', a.about); need('photos', SINGER_PHOTOS.some((n) => myPhotos[n]));
  need('consentShare', a.consentShare); need('consentRules', a.consentRules);
  need('instagram', checkInstagram());
  if (missing.length) {
    for (const q of missing) f.querySelector(`[data-q="${q}"]`)?.classList.add('bad');
    notice(team.captain === NO_CAPTAIN_MSG ? NO_CAPTAIN_MSG : team.teammateEmail && missing.length === 1 ? team.teammateEmail
      : `Please answer ${missing.length === 1 ? 'the question' : `the ${missing.length} questions`} marked in red.`, 'err');
    // After the notice's own scroll, go to the first question that needs an answer
    setTimeout(() => f.querySelector('.q.bad')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
    return;
  }
  if (previewing()) { notice('Preview: every answer checks out, so a singer could submit this. Nothing was saved.'); return; }
  if (myDetails && singerLocked()) { notice('Changes are closed. Contact the SUO Karaoke Club if something needs fixing.', 'err'); return; }
  const was = f._initial || myDetails || {};
  const changedKeys = myDetails ? SFIELDS.filter((k) => String(a[k] ?? '') !== String(was[k] ?? '') && k !== 'trackName' && !(f._cap && (TEAM_SONG.includes(k) || ['kfFound', 'trackLink'].includes(k)))) : [];
  $('sSubmit').disabled = true;
  try {
    // A captain's teammate gets their sign-in (and a spot on the team) before the answers are saved
    await linkTeammate(String(was.teammateEmail || ''), a.teammateEmail);
    await fs.setDoc(fs.doc(db, 'voiceSingers', myPid()), {
      // Saved from the host's "View as" singer: it keeps the singer's own sign-in
      ...a, pid: myPid(), uid: viewRole() === 'singer' ? myDetails?.uid || user.uid : user.uid, loginEmail: viewRole() === 'singer' ? myDetails?.loginEmail || formEmail() : myEmail(), photos: SINGER_PHOTOS.filter((n) => myPhotos[n]).length,
      submittedAt: myDetails?.submittedAt || fs.serverTimestamp(), updatedAt: fs.serverTimestamp(),
    });
    // A captain: the copy of their song answers their teammate sees (a host's open page also keeps it up to date)
    if (a.captain === CAPTAIN_YES) await saveTeamSong(myPid(), a).catch(() => {});
    localStorage.removeItem(formKey());
    singerChanged(changedKeys);
    formHighlight = new Set(); editingDetails = false; f._for = null;
    notice(myDetails ? '✓ Your details are saved.' : "✓ Thanks! You're all signed up. Keep this page for the show: you'll vote on the other singers here.", '', myDetails ? 4000 : 10000);
    scrollTo(0, 0);
  } catch (err) {
    if (err.team) f.querySelector('[data-q="teammateEmail"]')?.classList.add('bad');
    notice(err.team ? esc(err.message) : `Couldn't save your details: ${esc(err.code || err.message)}. Try again.`, 'err');
  }
  if ($('sSubmit')) $('sSubmit').disabled = false;
});
// Captain: their teammate's sign-in doc. A new email gets a new one (or joins a singer the hosts had added);
// one they took out is released. Throws with a message for the singer if the email is someone else's teammate.
async function linkTeammate(old, next) {
  if (old === next && !next) return;
  const me = myPid(), ref = (em) => fs.doc(db, 'voiceSingerAccess', em);
  if (old && old !== next) {
    try {
      const s = await fs.getDoc(ref(old));
      if (s.exists() && s.data().captain === me) {
        if (String(s.data().pid).startsWith(`${me}tm`)) await fs.deleteDoc(ref(old));
        else await fs.updateDoc(ref(old), { captain: fs.deleteField() });
      }
    } catch { /* not ours any more */ }
  }
  if (!next) return;
  let snap = null;
  try { snap = await fs.getDoc(ref(next)); } catch { snap = null; } // can't see it: a singer the hosts added
  if (snap && !snap.exists()) return fs.setDoc(ref(next), { pid: `${me}tm${newId().slice(0, 6)}`, first: '', last: '', captain: me });
  if (snap) return; // already our teammate
  try { await fs.updateDoc(ref(next), { captain: me }); } catch {
    throw Object.assign(new Error(`${next} can't be added as your teammate: they're already on another team (or can't be a singer). Check the email, or contact the SUO Karaoke Club.`), { team: true });
  }
}
// The hosts' changes this singer hasn't seen (the host's "View as" singer: that singer's)
const hostNotes = () => notes.filter((n) => n.from === 'host' && !n.seen && (viewRole() !== 'singer' || n.pid === viewId()));
// Singer: a banner when a host changed their details, with "View details" (highlights what changed) and "Got it"
function drawSingerNotes(show) {
  const box = $('singerNotes'), mine = show ? hostNotes() : [];
  box.hidden = !mine.length;
  if (!mine.length) { box.innerHTML = ''; box._html = ''; return; }
  const fields = mine.flatMap((n) => n.fields || []), last = Math.max(...mine.map(noteMs));
  const html = `<p>📝 <b>The hosts updated your details:</b> ${esc(listLabels(fields))} <span class="muted small">(${esc(whenText(last))})</span></p>
    <div class="note-actions"><button class="btn sm" type="button" data-note="view">View details</button><button class="btn sm primary" type="button" data-note="ok">Got it</button></div>`;
  if (box._html !== html) { box._html = html; box.innerHTML = html; }
}
$('singerNotes').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-note]');
  if (!b) return;
  const mine = hostNotes();
  if (b.dataset.note === 'view') {
    formHighlight = new Set(mine.flatMap((n) => n.fields || []));
    editingDetails = true; $('sform')._for = null;
  }
  for (const n of mine) { n.seen = true; fs.updateDoc(fs.doc(db, 'voiceNotes', n.id), { seen: true }).catch((err) => { n.seen = false; render(); notice(`Couldn't mark that as seen: ${esc(err.code || err.message)}`, 'err'); }); }
  render();
  if (b.dataset.note === 'ok') notice('Thanks!', '', 2000);
});
// Singers' tabs: Home (Live once the show starts: the stage, like the audience), Show Order (before the show) and
// Details & Rules (their sign-up form)
$('singerTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-stab]');
  if (!b) return;
  const details = b.dataset.stab === 'details', order = b.dataset.stab === 'order';
  if (details === editingDetails && order === orderTab) return;
  editingDetails = details; orderTab = order; formHighlight = new Set(); $('sform')._for = null; render(); scrollTo(0, 0);
});
// The tabs and the Show Order tab. Returns the open tab: 'vote', 'order' or 'details'.
// Before the show, for singers: the start time hasn't come and nobody's on stage (test data's "already sung" singers
// don't count); with no start time set, until someone has sung
const singerPreShow = () => { const ms = showMs(); return !live.current && (ms ? Date.now() < ms : !showStarted()); };
function drawSingerChrome(show) {
  const pre = singerPreShow();
  if (orderTab && !orderPublished()) orderTab = false;
  const tab = editingDetails ? 'details' : orderTab ? 'order' : 'vote';
  $('singerTabs').hidden = !show;
  $('singerHello').hidden = true; // the Home tab's poster has the countdown now
  for (const b of $('singerTabs').querySelectorAll('button[data-stab]')) {
    if (b.dataset.stab === 'vote') b.textContent = pre ? 'Home' : 'Live';
    if (b.dataset.stab === 'order') b.hidden = !orderPublished();
    const on = b.dataset.stab === tab;
    b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
  }
  return tab;
}
// ---- after the show (feedback form open): the singer's photo, "Congrats, Name!", their place and total score
let myResult; // voiceSingerResults/{their act}: { place, of, score }; undefined = loading
function drawSingerResult(pid, res) {
  const el = $('singerResult');
  if (!pid || !res) { el.hidden = true; return; }
  const me = perfById(pid), act = perfById(myCaptainOf(pid) || pid) || me, first = me?.first || (me?.name || '').split(' ')[0];
  const n = res.place, top = n >= 1 && n <= 3;
  const trophy = top ? (photo(`trophy${n}`) ? `<img class="sr-trophy" src="${photo(`trophy${n}`)}" alt="">` : trophySvg(n)) : '';
  setHtml(el, `${actAvatar(act, 'xl')}
    <h2 class="sr-hi">Congrats${first ? `, ${esc(first)}` : ''}!</h2>
    ${top ? `<div class="sr-top place-${n}"><div class="sr-cup">${trophy}</div><p class="sr-label">You placed</p><p class="sr-rank">${L.PLACE[n].toUpperCase()} PLACE</p></div>`
      : `<p class="sr-label">You placed</p><p class="sr-place">${ordinal(n)}<span> of ${res.of}</span></p>`}
    ${res.score != null ? `<p class="sr-score">With a total score of <b>${esc(fmtScore(res.score))}</b></p>` : ''}`);
  el.hidden = false;
}
const myCaptainOf = (pid) => performers().find((p) => p.id === pid)?.captain || '';
// Scroll a list so `at` sits at its top. Near the end of the list there isn't enough below it for that, so the box
// gets shorter (ending at the last item, never showing empty space); scrolling back up grows it to its full height.
function scrollListTo(box, at, gap = 0) {
  box.style.maxHeight = '';
  box._full = box.clientHeight; // its full height
  if (!at) { box.scrollTop = 0; return; }
  const left = box.scrollHeight - at.offsetTop + gap; // the list from `at` to its end
  if (left < box.clientHeight) box.style.maxHeight = `${left}px`;
  box.scrollTop = at.offsetTop - gap;
  fitListOnScroll(box);
}
function fitListOnScroll(box) {
  if (box._fit) return;
  box._fit = true;
  box.addEventListener('scroll', () => {
    // Never let it go back to full height in one go (the browser would pull the scroll up to fit): it grows by as
    // much as you scroll up, until it's full height again
    if (!box.style.maxHeight || !box._full) return;
    const need = box.scrollHeight - box.scrollTop; // what's left below where you are
    box.style.maxHeight = need < box._full ? `${need}px` : '';
    keepListFit(box);
  }, { passive: true });
}
const keepListFit = (box) => { const host = box.closest('#liveOrder, #showOrder'); if (host) host._pad = box.style.maxHeight; };
// ---- the published show order (Show order tab → Published): singers, the audience and judges see it any time
const orderPublished = () => !!config.showOrder?.published;
// Audience and judges: Live (Scoring for judges) / Show Order tabs, while it's published. True when Show Order is open.
function drawRoleTabs(kind) {
  if (orderTab && !orderPublished()) orderTab = false;
  const show = !!kind && orderPublished();
  $('roleTabs').hidden = !show;
  if (!show) return false;
  for (const b of $('roleTabs').querySelectorAll('button[data-rtab]')) {
    if (b.dataset.rtab === 'main') b.textContent = kind === 'judge' ? 'Scoring' : 'Live';
    const on = (b.dataset.rtab === 'order') === orderTab;
    b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on));
  }
  return orderTab;
}
$('roleTabs').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-rtab]');
  if (!b || (b.dataset.rtab === 'order') === orderTab) return;
  orderTab = b.dataset.rtab === 'order'; render(); scrollTo(0, 0);
});
// Each act with their picture, song, artist and hometown (a duo: both names and hometowns, like the big screen),
// the estimated start time, and the intermissions
setInterval(() => { if ($('showOrder') && !$('showOrder').hidden && !document.hidden) drawShowOrder(true); }, 30000); // the estimates move with the clock
function drawShowOrder(open) {
  const el = $('showOrder'), opening = open && el.hidden;
  el.hidden = !open;
  if (!open) return;
  const so = config.showOrder || {}, ms = showMs(), list = acts();
  const tsMs = (t) => t?.toMillis?.() ?? null;
  // During the show the times re-estimate from what's happening now (and redraw every 30 seconds: drawShowOrderTick)
  const { rows, finale, end, next } = L.liveSchedule(list.map((p) => p.id), so, ms || 0, { opened: live.opened || [], current: live.current,
    phase: live.phase, performAt: tsMs(live.performAt), votingAt: tsMs(live.votingAt), resumeAt: tsMs(live.resumeAt), breakAfter: live.breakAfter }, Date.now());
  const opened = live.opened || [];
  // Once the show is under way, whatever's next (a singer or the intermission) says "Next up" instead of a time
  const started = !!live.current || opened.length > 0;
  const upNext = started && next?.act ? next.act : null, brkNext = started ? next?.brk : null;
  const items = rows.map((r, i) => {
    const p = perfById(r.id), mate = L.teammatesOf(performers(), p.id)[0];
    const homes = [p, mate].filter((x) => x?.hometown).filter((x, k, all) => all.findIndex((y) => y.hometown.trim().toLowerCase() === x.hometown.trim().toLowerCase()) === k);
    const lines = [p.song && ['note', esc(p.song)], p.artist && ['person', esc(p.artist)], homes.length && ['pin', homes.map((x) => keepFlag(placeWithFlag(x))).join('<span class="po-sep"> · </span><br class="po-br">')]].filter(Boolean);
    const now = live.current === p.id, done = !now && opened.includes(p.id);
    // The act up now: "On stage" while singing, "Voting" once their song's over (voting open or just closed)
    const tag = now ? `<span class="po-tag now">${live.phase === 'performing' ? 'On stage' : 'Voting'}</span>` : done ? '<span class="po-tag">Sung</span>'
      : upNext === p.id ? '<span class="po-tag next">Next up</span>' : ms ? `<span class="po-time" title="Estimated start">~${clockAt(r.start)}</span>` : '';
    const brkOn = r.brk && onBreak() && live.breakAfter === r.id, brkDone = r.brk && !brkOn && (r.brk.done || !!rows[i + 1] && (opened.includes(rows[i + 1].id) || live.current === rows[i + 1].id));
    const brkTag = !r.brk ? '' : brkOn ? '<span class="po-tag now">On now</span>' : brkNext === r.id ? '<span class="po-tag next">Next up</span>'
      : brkDone ? '<span class="po-tag">Done</span>' : ms ? `<span class="po-time">~${clockAt(r.brk.start)}</span>` : '';
    const brk = r.brk ? `<li class="po-break${brkDone ? ' done' : ''}"><span>☕ <b>Intermission</b> · ${r.brk.mins} min</span>${brkTag}</li>` : '';
    return `<li class="po-act${now ? ' now' : ''}${done ? ' done' : ''}">${actAvatar(p, 'po')}
      <div class="po-text"><div class="po-top"><span class="po-name"><span class="po-num">${i + 1}.</span> ${mate ? `${esc(p.name)} &amp; <br class="po-br">${esc(mate.name)}` : esc(p.name)}</span>${tag}</div>
        <ul class="po-lines">${lines.map(([icon, text]) => `<li>${ICON[icon]}<span>${text}</span></li>`).join('')}</ul></div></li>${brk}`;
  }).join('');
  // After the last singer: the results and the ending (its length is set on the host's Show order tab)
  const finNow = inFinale();
  const fin = finale.mins > 0 ? `<li class="po-act po-fin${finNow ? ' now' : ''}"><span class="po-fin-ic" aria-hidden="true">🏆</span>
      <div class="po-text"><div class="po-top"><span class="po-name">Results and Ending</span>${finNow ? '<span class="po-tag now">On now</span>' : ms ? `<span class="po-time" title="Estimated start">~${clockAt(finale.start)}</span>` : ''}</div>
        <ul class="po-lines"><li><span>About ${finale.mins} minute${finale.mins === 1 ? '' : 's'}</span></li></ul></div></li>` : '';
  // The heading stays put and the list scrolls under it; a redraw keeps where you'd scrolled to
  const keep = el.querySelector('.po-list')?.scrollTop || 0;
  setHtml(el, `<div class="po-head"><h2>Show order</h2>
    ${ms ? `<p class="show-when">${esc(L.timeRange(ms, end))} · times are estimates</p>` : ''}</div>
    ${list.length ? `<ol class="po-list">${items}${fin}</ol>` : '<p class="muted">The singers will show up here soon.</p>'}`);
  const box = el.querySelector('.po-list');
  if (!box) return;
  box._full = box.clientHeight; box.style.maxHeight = el._pad || ''; if (el._pad) fitListOnScroll(box); // a box shortened by scrollListTo stays so across a redraw
  box.scrollTop = keep;
  // Opening it during the show: straight to whoever's on stage (else the next one up)
  if (opening) {
    const at = box.querySelector('.po-act.now') || box.querySelector('.po-act:not(.done)');
    scrollListTo(box, at && box.querySelector('.po-act.done') ? at : null, 8);
    el._pad = box.style.maxHeight;
  }
}
// The host's "View as" singer: that singer's photo, so their Details & Rules tab shows it
let viewPhotosFor = '', viewPhotosStop = null;
function watchViewPhotos(pid) {
  if (viewPhotosFor === pid) return;
  viewPhotosStop?.(); viewPhotosStop = null; viewPhotosFor = pid;
  for (const k of Object.keys(myPhotos)) delete myPhotos[k];
  if (!pid) return;
  const offs = SINGER_PHOTOS.map((n) => fs.onSnapshot(fs.doc(db, 'voiceSingerPhotos', `${pid}-${n}`), (s) => { myPhotos[n] = s.data()?.data || ''; drawMyPhotos(); }, () => {}));
  viewPhotosStop = () => offs.forEach((off) => off());
}


// Host: paste a list of emails (with or without names, e.g. copied from a spreadsheet) to add singers in one go
function parseImport(text) {
  return parseImportText(text, new Set((draft?.performers || []).map((p) => String(p.email || '').toLowerCase()).filter(Boolean)));
}
function openImport() {
  if (!draft || !draftDirty) draft = draftFromConfig();
  const wrap = document.createElement('div');
  wrap.className = 'crop-modal';
  wrap.innerHTML = `<div class="crop-box details-box" role="dialog" aria-modal="true" aria-label="Import emails">
    <h3>Import emails</h3>
    <p class="hint">Paste singers' Google emails, one per line. Names are optional: <code>jane@gmail.com</code>, <code>Jane Doe, jane@gmail.com</code> or rows copied from a spreadsheet all work. Each one becomes a performer at the end of the list, and anyone without a name gets theirs from the sign-up form.</p>
    <textarea id="impText" rows="9" placeholder="Jane Doe, jane@gmail.com&#10;sam.lee@gmail.com" aria-label="Paste singer names and emails"></textarea>
    <p class="small muted" id="impSum" role="status">Nothing pasted yet.</p>
    <div class="actions"><span class="spacer"></span><button class="btn ghost" data-imp="cancel">Cancel</button><button class="btn primary" data-imp="add" disabled>Add singers</button></div>
  </div>`;
  document.body.append(wrap);
  const ta = wrap.querySelector('#impText'), sum = wrap.querySelector('#impSum'), add = wrap.querySelector('[data-imp="add"]');
  ta.focus();
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  ta.addEventListener('input', () => {
    const rows = parseImport(ta.value), fresh = rows.filter((x) => !x.dup), dups = rows.length - fresh.length;
    sum.innerHTML = !rows.length ? (ta.value.trim() ? 'No emails found.' : 'Nothing pasted yet.')
      : `${fresh.length} new singer${fresh.length === 1 ? '' : 's'}${fresh.filter((x) => x.first).length ? `, ${fresh.filter((x) => x.first).length} with names` : ''}${dups ? ` · ${dups} already in the list (skipped)` : ''}`
        + (fresh.length ? `<br>${fresh.slice(0, 6).map((x) => esc(`${x.first} ${x.last}`.trim() ? `${`${x.first} ${x.last}`.trim()} · ${x.email}` : x.email)).join('<br>')}${fresh.length > 6 ? `<br>…and ${fresh.length - 6} more` : ''}` : '');
    add.disabled = !fresh.length;
    add.textContent = fresh.length ? `Add ${fresh.length} singer${fresh.length === 1 ? '' : 's'}` : 'Add singers';
  });
  let downOnBackdrop = false;
  wrap.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === wrap; });
  wrap.addEventListener('click', (e) => {
    if (e.target === wrap && downOnBackdrop) return close();
    const b = e.target.closest('button');
    if (b?.dataset.imp === 'cancel') close();
    else if (b?.dataset.imp === 'add') {
      const fresh = parseImport(ta.value).filter((x) => !x.dup);
      // Replace a single empty row (a brand-new list) instead of leaving it above the imports
      draft.performers = draft.performers.filter((p) => p.first || p.last || p.email || p.song || p.name);
      for (const x of fresh) draft.performers.push({ id: newId(), name: `${x.first} ${x.last}`.trim(), first: x.first, last: x.last, email: x.email, song: '', artist: '', hometown: '' });
      draftDirty = true; setupStatus = `Added ${fresh.length} singer${fresh.length === 1 ? '' : 's'}. Save setup to let them sign in.`;
      close(); redrawSetup();
    }
  });
}

// Host: a singer's row in Performers says whether they've filled in the form
function detailsChip(p) {
  if (singerDetails[p.id]?.submittedAt) return `<button class="btn sm details-btn" data-details="${esc(p.id)}" title="See what they filled in">✓ Details</button>`;
  if (p.email) return '<span class="details-chip" title="They haven\'t signed in and filled in the sign-up form yet">No details yet</span>';
  return '';
}
const showAnswer = (k, v) => (k === 'flag' ? (v === 'none' ? 'No flag' : `${codeToFlag(v)} ${countries().find((c) => c.code === v)?.name || v}`)
  : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : k === 'kfFound' ? ({ yes: 'Yes', no: 'No' }[v] || v) : k === 'instagram' && v ? `@${v}` : v);
// Host: every answer can be changed in the Details window. Flag and backing track are changed elsewhere (row / upload).
const DETAIL_READONLY = new Set(['flag', 'trackLink', 'trackName']);
const DETAIL_BOOL = new Set(['consentShare', 'consentRules']);
// What the singer agreed to in order to compete: shown, but only the singer can change it
const DETAIL_CONSENT = new Set(['consentShare', 'consentRules']);
const DETAIL_MAX = { about: 2000, email: 120, studentNumber: 20, instagram: 40, song: 80, artist: 60, hometown: 60, first: 30, last: 30 };
const DETAIL_OTHER = new Set(['pronouns', 'timing']); // like the sign-up form, these take an "Other" answer
function detailField(k, v) {
  // Choices are radio buttons, as on the sign-up form
  const radioSet = (opts, cur, other) => {
    const known = opts.some(([val]) => val === cur);
    const isOther = other && cur && !known;
    if (cur && !known && !other) opts = [...opts, [cur, cur]]; // keep an answer that isn't one of today's choices
    return `<div class="opts d-opts${k === 'key' || k === 'tempo' ? ' inline' : ''}" data-dk="${k}" data-kind="radio" role="radiogroup" aria-label="${esc(SLABELS[k])}">
      ${opts.map(([val, label]) => `<label class="opt"><input type="radio" name="d-${k}" value="${esc(val)}"${cur === val ? ' checked' : ''}> <span>${esc(label)}</span></label>`).join('')}
      ${other ? `<label class="opt opt-other"><input type="radio" name="d-${k}" value="__other"${isOther ? ' checked' : ''}> <span>Other:</span> <input class="other-text" value="${isOther ? esc(cur) : ''}" maxlength="60" aria-label="Other"></label>` : ''}
    </div>`;
  };
  if (DETAIL_BOOL.has(k)) return radioSet([['true', 'Yes'], ['false', 'No']], String(!!v), false);
  if (k === 'kfFound') return radioSet([['yes', 'Yes'], ['no', 'No']], v || '', false);
  // Tempo: the same steps as the sign-up form's slider (original first, then faster, then slower)
  if (k === 'tempo') {
    const steps = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, -5, -10, -15, -20, -25, -30, -35, -40, -45, -50].map(tempoText);
    return radioSet(steps.map((t) => [t, t]), v || '', false);
  }
  if (SQ[k]) return radioSet(SQ[k].map((o) => [o, o]), v || '', DETAIL_OTHER.has(k));
  if (k === 'about') return `<textarea data-dk="about" rows="4" maxlength="2000">${esc(v ?? '')}</textarea>`;
  return `<input data-dk="${k}" value="${esc(v ?? '')}" maxlength="${DETAIL_MAX[k] || 120}">`;
}
async function openDetails(pid, highlight = []) {
  const hl = new Set(highlight);
  const d = singerDetails[pid], p = draft?.performers.find((x) => x.id === pid) || perfById(pid);
  if (!d) return;
  const wrap = document.createElement('div');
  wrap.className = 'crop-modal';
  const answer = (k) => (k === 'trackLink' && /^https?:\/\//i.test(d[k])
    ? `<audio controls preload="none" src="${esc(d[k])}"></audio><br><a href="${esc(d[k])}" target="_blank" rel="noopener noreferrer">${esc(d.trackName || 'Open the backing track')} ↗</a>`
    : esc(showAnswer(k, d[k])));
  const viewRows = () => Object.keys(SLABELS).filter((k) => d[k] !== '' && d[k] != null && k !== 'trackName')
    .map((k) => `<div class="d-row${hl.has(k) ? ' changed' : ''}"><dt>${esc(SLABELS[k])}</dt><dd>${answer(k)}</dd></div>`).join('');
  const editRows = () => Object.keys(SLABELS).filter((k) => k !== 'trackName' && !(DETAIL_READONLY.has(k) && (d[k] === '' || d[k] == null)))
    .map((k) => `<div class="d-row" data-row="${k}"><dt>${esc(SLABELS[k])}</dt><dd>${DETAIL_CONSENT.has(k)
      ? `<label class="d-locked" title="Locked: only the singer can agree, on their form"><input type="checkbox" disabled${d[k] ? ' checked' : ''}> <span>${d[k] ? 'Agreed' : 'Not agreed'}</span></label><span class="muted small d-locked-note">${d[k] ? 'Locked once agreed. Withdrawing means they can\'t compete.' : 'They must agree on their form to compete.'}</span>`
      : DETAIL_READONLY.has(k) ? `${answer(k)} <span class="muted small">${k === 'flag' ? '(change it with the flag button in their row)' : '(only they can upload a new one)'}</span>` : detailField(k, d[k])}</dd></div>`).join('');
  const viewActions = '<button class="btn" data-d="edit">Edit details</button><span class="spacer"></span><button class="btn primary" data-d="close">Close</button>';
  const editActions = '<span class="d-status muted small" role="status"></span><span class="spacer"></span><button class="btn ghost" data-d="cancel">Cancel</button><button class="btn primary" data-d="save">Save changes</button>';
  wrap.innerHTML = `<div class="crop-box details-box" role="dialog" aria-modal="true" aria-label="Singer details">
    <h3>${esc(`${d.first || ''} ${d.last || ''}`.trim() || p?.name || 'Singer')} <span class="muted small">signed in as ${esc(d.loginEmail || '')}</span></h3>
    <div class="d-body"><div class="d-photos" id="dPhotos"><p class="muted small">Loading photos…</p></div>
    <dl class="d-list">${viewRows()}</dl></div>
    <div class="actions d-actions">${viewActions}</div>
  </div>`;
  document.body.append(wrap);
  const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  let downOnBackdrop = false;
  wrap.addEventListener('pointerdown', (e) => { downOnBackdrop = e.target === wrap; });
  wrap.addEventListener('input', (e) => { if (e.target.matches('.other-text')) e.target.closest('.opt-other').querySelector('input[type=radio]').checked = true; });
  // The captain questions only show for a duo (and "their captain" only when they said they aren't it), as on the form
  const picked = (k) => wrap.querySelector(`[data-dk="${k}"] input[type=radio]:checked`)?.value || '';
  function syncCaptain() {
    const duo = picked('groupSize') === SQ.groupSize[1];
    const cap = wrap.querySelector('[data-row="captain"]'), name = wrap.querySelector('[data-row="captainName"]');
    if (cap) cap.hidden = !duo;
    if (name) name.hidden = !duo || picked('captain') !== 'No';
  }
  wrap.addEventListener('change', (e) => { if (e.target.matches('[data-dk="groupSize"] input, [data-dk="captain"] input')) syncCaptain(); });
  wrap.addEventListener('click', async (e) => {
    if (e.target === wrap && downOnBackdrop) return close();
    const b = e.target.closest('button');
    if (!b) return;
    const list = wrap.querySelector('.d-list'), acts = wrap.querySelector('.d-actions');
    if (b.dataset.d === 'close') close();
    else if (b.dataset.d === 'edit') { list.classList.add('editing'); list.innerHTML = editRows(); acts.innerHTML = editActions; syncCaptain(); list.querySelector('[data-dk]')?.focus(); }
    else if (b.dataset.d === 'cancel') { list.classList.remove('editing'); list.innerHTML = viewRows(); acts.innerHTML = viewActions; }
    else if (b.dataset.d === 'save') {
      const changes = {};
      const vals = {};
      for (const el of list.querySelectorAll('[data-dk]')) {
        const k = el.dataset.dk;
        let raw = el.value;
        if (el.dataset.kind === 'radio') {
          const on = el.querySelector('input[type=radio]:checked');
          raw = !on ? '' : on.value === '__other' ? el.querySelector('.other-text').value : on.value;
        }
        vals[k] = DETAIL_BOOL.has(k) ? raw === 'true' : k === 'instagram' ? raw.trim().replace(/^@/, '') : raw.trim();
      }
      // Same as the sign-up form: captain questions only count for a duo, and "their captain" only if they aren't it
      if (vals.groupSize !== SQ.groupSize[1]) { vals.captain = ''; vals.captainName = ''; }
      if (vals.captain !== 'No') vals.captainName = '';
      for (const [k, val] of Object.entries(vals)) if (val !== (DETAIL_BOOL.has(k) ? !!d[k] : (d[k] ?? ''))) changes[k] = val;
      const status = acts.querySelector('.d-status');
      if (!Object.keys(changes).length) { b.closest('.actions').querySelector('[data-d=cancel]').click(); return; }
      b.disabled = true; status.textContent = 'Saving…';
      try {
        await fs.setDoc(fs.doc(db, 'voiceSingers', pid), { ...changes, updatedAt: fs.serverTimestamp() }, { merge: true });
        Object.assign(d, changes);
        // Tell the singer (on their page, and by email once the mailer is on); the lineup follows by itself
        addNote(pid, 'host', Object.keys(changes)); emailSinger(pid, Object.keys(changes));
        list.classList.remove('editing'); list.innerHTML = viewRows(); acts.innerHTML = viewActions;
        notice(`Saved ${Object.keys(changes).length} change${Object.keys(changes).length === 1 ? '' : 's'} to ${esc(d.first || 'their')} details.`, '', 4000);
      } catch (err) { b.disabled = false; status.textContent = `Couldn't save: ${err.code || err.message}`; }
    }
    else if (b.dataset.usePhoto) {
      const src = b.closest('.d-photo').querySelector('img').src;
      const blob = await (await fetch(src)).blob();
      const data = await cropImage(blob, { aspect: 1, round: true, title: 'Profile photo' });
      if (!data) return;
      try { await fs.setDoc(fs.doc(db, 'voicePhotos', pid), { data, updatedAt: fs.serverTimestamp() }); b.textContent = '✓ Profile photo set'; }
      catch (err) { notice(`Couldn't save the photo: ${esc(err.code || err.message)}`, 'err'); }
    }
  });
  const pics = (await Promise.all([1, 2, 3].map((n) => fs.getDoc(fs.doc(db, 'voiceSingerPhotos', `${pid}-${n}`)).then((s) => s.data()?.data || '').catch(() => ''))))
    .map((src, k) => [src, k + 1]).filter(([src]) => /^data:image\/(jpeg|png|webp);base64,/i.test(src));
  const box = wrap.querySelector('#dPhotos');
  if (box) box.innerHTML = pics.length ? pics.map(([src, n]) => `<figure class="d-photo"><a href="${esc(src)}" download="${esc(`${d.first || 'singer'}-${d.last || ''}-${n}`.replace(/\s+/g, '-'))}.jpg" title="Download"><img src="${esc(src)}" alt="Photo ${n}"></a>
      <button class="btn sm" data-use-photo="${n}">Use as profile photo</button></figure>`).join('') : '<p class="muted small">No photos.</p>';
}

// ---------------------------------------------------------------- big screen (?screen)
let qrReady = null;
function loadQr() {
  qrReady ||= new Promise((res) => {
    const s = Object.assign(document.createElement('script'), { src: QR_LIB, onload: () => res(true), onerror: () => res(false) });
    document.head.append(s);
  });
  return qrReady;
}
function qrSvg(text) {
  if (!window.qrcode) return '';
  const q = window.qrcode(0, 'M');
  q.addData(text);
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}
const ICON = {
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v11.6A3.5 3.5 0 1 0 11 18V8h8V3z"/></svg>',
  person: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="7" r="4.5"/><path d="M3 22c0-5 4-8 9-8s9 3 9 8z"/></svg>',
  pin: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 1.5a7.5 7.5 0 0 0-7.5 7.5c0 5.6 7.5 13.5 7.5 13.5S19.5 14.6 19.5 9A7.5 7.5 0 0 0 12 1.5zm0 10.3a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z"/></svg>',
  camera: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2.5" y="2.5" width="19" height="19" rx="5.5" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="12" cy="12" r="4.3" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="17.6" cy="6.4" r="1.4"/></svg>',
};
// Last year's singer slide: "PERFORMANCE #8:", a big round photo, the name, then song / original artist / hometown.
// If the singer's details don't fit beside the photo, shrink the name and details together until they do
function fitSlide() {
  const info = document.querySelector('#screen .slide-info');
  if (!info) return;
  const body = info.closest('.slide-body');
  let fit = 1;
  info.style.setProperty('--fit', fit);
  // The name stays on one line if it can at 60% of its size or more; only longer names wrap
  const name = info.querySelector('.slide-name');
  if (name) {
    const room = parseFloat(getComputedStyle(info).maxWidth) || info.clientWidth;
    let nf = 1;
    name.classList.add('one-line');
    name.style.setProperty('--name-fit', nf);
    while (name.scrollWidth > room + 1 && nf > 0.6) { nf -= 0.04; name.style.setProperty('--name-fit', nf.toFixed(2)); }
    if (name.scrollWidth > room + 1) { name.classList.remove('one-line'); name.style.setProperty('--name-fit', 1); }
  }
  const tooBig = () => info.scrollHeight > body.clientHeight || info.scrollWidth > info.clientWidth + 1;
  while (tooBig() && fit > 0.35) { fit -= 0.05; info.style.setProperty('--fit', fit.toFixed(2)); }
}
if (SCREEN) {
  addEventListener('resize', fitSlide);
  document.fonts?.ready.then(fitSlide);
}
// The tiebreaker slide, kept clear of the corner logo and the check-in code: if the "Who was better?" line (it runs the
// width of the screen) would sit under them, the photos get smaller so everything moves down; then "We have a tie!"
// shrinks until it fits between them
function fitTiebreak() {
  const box = document.querySelector('#screen .screen-center.tiebreak'), t = box?.querySelector('.tb-title');
  if (!t) return;
  const blockers = [...document.querySelectorAll('#screen .screen-top, #screen .join-box.corner')].filter((b) => b.offsetWidth).map((b) => b.getBoundingClientRect());
  const pad = innerWidth * 0.015;
  const rectOf = (node) => { const r = document.createRange(); r.selectNodeContents(node); return r.getBoundingClientRect(); };
  const hits = (node) => { const r = rectOf(node);
    return blockers.some((q) => r.left < q.right + pad && r.right > q.left - pad && r.top < q.bottom && r.bottom > q.top); };
  const call = box.querySelector('.slide-call');
  let ph = 1, fit = 1;
  box.style.setProperty('--tb-ph', ph);
  t.style.setProperty('--tb-fit', fit);
  while (call && hits(call) && ph > 0.6) { ph -= 0.04; box.style.setProperty('--tb-ph', ph.toFixed(2)); }
  while (hits(t) && fit > 0.45) { fit -= 0.03; t.style.setProperty('--tb-fit', fit.toFixed(2)); }
}
if (SCREEN) {
  addEventListener('resize', fitTiebreak);
  document.fonts?.ready.then(fitTiebreak);
}

// "31 AMAZING SINGERS" with every singer's photo around it. layoutSingers() places the photos once it can measure the screen.
function singersSlide(foot) {
  const ps = performers();
  return `<div class="slide sing" style="--n:${ps.length}">
    <div class="sing-ring">${ps.map((p, i) => `<span class="sing-pic" style="--i:${i}">${avatar(p.id, p.name, 'sing-av')}</span>`).join('')}
      <h1 class="sing-title"><span class="sing-num">${ps.length} amazing</span><span>singer${ps.length === 1 ? '' : 's'}</span></h1></div>
    ${foot || `<div class="slide-foot">${followFoot()}</div>`}
  </div>`;
}
// Photos go in tightly packed rows along the top and bottom (one, two or three deep; two rows nest like a honeycomb), with a column down each side only
// when there are lots of singers, in running order clockwise from the top left. The title fills the middle and always
// keeps a good share of the screen. The biggest photo size that still fits everyone wins.
function layoutSingers() {
  const ring = document.querySelector('#screen .sing-ring');
  if (!ring) return;
  const pics = [...ring.querySelectorAll('.sing-pic')], n = pics.length;
  const W = ring.clientWidth, H = ring.clientHeight;
  if (!n || !W || !H) return;
  const GAP = 0.06; // space between photos, as a share of a photo
  // The title's room in the middle: on one line when there are no side columns, else on two
  const MIN_H1 = H * 0.14, MIN_H = H * 0.26, MIN_W = W * 0.55;
  // On the pre-show slides the QR corner sits over the top-right: top rows that reach it stop short of it
  const box = document.querySelector('#screen .cyc-join'), rr = ring.getBoundingClientRect(), br = box?.getBoundingClientRect();
  const cutX = br ? Math.max(0, rr.right - br.left) : 0, cutY = br ? Math.max(0, br.bottom - rr.top) : 0;
  let best = null;
  for (let d = Math.min(H * 0.3, W * 0.2); d > 8 && !best; d *= 0.98) {
    const step = d * (1 + GAP), fits = (w) => Math.max(0, Math.floor((w + d * GAP) / step));
    for (let k = 1; k <= 3 && !best; k++) {
      // Two rows sit staggered by half a photo, so they nest closer together (a honeycomb); three are stacked straight
      const vs = k === 2 ? step * 0.866 : step, band = d + (k - 1) * vs, ih = H - 2 * band;
      if (ih < MIN_H1) break;
      // Each row: its y, how wide it can be, how many fit (a honeycomb row is half a photo shorter, for the stagger)
      const hex = k === 2 ? step / 2 : 0, rows = [];
      for (let j = 0; j < k; j++) { const y = d / 2 + j * vs, w = (cutX && y - d / 2 < cutY ? W - cutX - d * GAP : W) - hex; rows.push({ y, w, cap: fits(w) }); }
      for (let j = k - 1; j >= 0; j--) rows.push({ y: H - d / 2 - j * vs, w: W - hex, cap: fits(W - hex), bottom: true });
      for (const sides of [false, true]) {
        if (sides && (W - 2 * step < MIN_W || ih < MIN_H)) continue;
        const down = sides ? fits(ih) : 0, cap = rows.reduce((t, r) => t + r.cap, 0) + 2 * down;
        if (cap >= n && rows.every((r) => r.cap >= 1)) { best = { d, step, k, band, hex, rows, down, sides }; break; }
      }
    }
  }
  if (!best) return;
  const { d, step, band, hex, rows, down } = best, r = d / 2;
  // Side columns take a share in proportion to their room; the rest are shared evenly between the rows
  const rowCap = rows.reduce((t, x) => t + x.cap, 0);
  let perSide = down ? Math.min(down, Math.max(1, Math.round((n * down) / (rowCap + 2 * down)))) : 0;
  while (n - 2 * perSide > rowCap && perSide < down) perSide++;
  let left = n - 2 * perSide;
  rows.forEach((x, i) => { const m = Math.min(x.cap, Math.ceil(left / (rows.length - i))); x.m = m; left -= m; });
  // Honeycomb: two rows with the same count shift a quarter photo each way, so each photo sits between two in the other row
  if (hex) for (const pair of [rows.slice(0, 2), rows.slice(2, 4)]) if (pair[0].m === pair[1].m) { pair[0].dx = -hex / 2; pair[1].dx = hex / 2; }
  // Packed side by side and centred in the room each row has
  const packed = (m, from, to, dx = 0) => { const mid = (from + to + hex) / 2 + dx; return Array.from({ length: m }, (_, i) => mid + (i - (m - 1) / 2) * step); };
  const top = rows.filter((x) => !x.bottom), bottom = rows.filter((x) => x.bottom);
  const spots = [];
  for (const x of top) for (const cx of packed(x.m, 0, x.w, x.dx)) spots.push([cx, x.y]);
  const colY = Array.from({ length: perSide }, (_, i) => H / 2 + (i - (perSide - 1) / 2) * step);
  for (const y of colY) spots.push([W - r, y]);
  for (const x of [...bottom].reverse()) for (const cx of packed(x.m, 0, x.w, x.dx).reverse()) spots.push([cx, x.y]);
  for (const y of [...colY].reverse()) spots.push([r, y]);
  pics.forEach((p, i) => {
    const [x, y] = spots[i] || [-d, -d];
    Object.assign(p.style, { width: `${d}px`, height: `${d}px`, left: `${x - r}px`, top: `${y - r}px`, fontSize: `${d * 0.32}px` });
  });
  // The title fills the space in the middle
  const title = ring.querySelector('.sing-title');
  const padY = band + d * 0.04, padX = perSide ? step + d * 0.12 : d * 0.12;
  const innerW = W - 2 * padX, innerH = H - 2 * padY;
  title.style.inset = `${padY}px ${padX}px`;
  const oneLine = !perSide;
  title.classList.toggle('one-line', oneLine);
  let fs = oneLine ? Math.min(innerH / 1.2, innerW / 10, H * 0.2) : Math.min(innerH / 2.4, innerW / 6, H * 0.2);
  title.style.fontSize = `${fs}px`;
  for (let t = 0; t < 40 && (title.scrollWidth > innerW + 1 || title.scrollHeight > innerH + 1); t++) { fs *= 0.95; title.style.fontSize = `${fs}px`; }
  ring.classList.add('ready');
}
if (SCREEN) addEventListener('resize', layoutSingers);

// "INTRODUCING YOUR JUDGES:" on its own, then one judge per slide: photo, name (with their logo) and title
function judgesSlide() {
  const js = judgeList(), i = Math.min(live.step || 0, js.length), j = i ? js[i - 1] : null;
  if (!j) return `<div class="slide jin jin-intro"><h1 class="jin-head">Introducing your judges:</h1><div class="slide-foot">${followFoot()}</div></div>`;
  const logo = photo(`${j.id}-logo`);
  return `<div class="slide jin">
    <h2 class="jin-head">Introducing your judges:</h2>
    <div class="jin-card">
      <span class="jin-pic-wrap">${avatar(j.id, j.name, 'jin-pic')}${logo ? `<img class="jin-logo" src="${logo}" alt="">` : ''}</span>
      <div class="jin-text">
        <div class="jin-name-row"><span class="jin-name">${esc(j.name)}</span></div>
        ${j.title ? `<div class="jin-title">${esc(j.title)}</div>` : ''}
      </div>
    </div>
    <div class="slide-foot">${followFoot()}</div>
  </div>`;
}
// A long name (with its logo) or a long title shrinks, each on its own, until it fits beside the photo
function fitJudge() {
  const t = document.querySelector('#screen .jin-text');
  if (!t) return;
  for (const [v, el] of [['--jf', t.querySelector('.jin-name-row')], ['--tf', t.querySelector('.jin-title')]]) {
    let f = 1;
    t.style.setProperty(v, f);
    while (el && el.scrollWidth > t.clientWidth + 1 && f > 0.35) { f -= 0.04; t.style.setProperty(v, f.toFixed(2)); }
  }
}
if (SCREEN) addEventListener('resize', fitJudge);

// "PRIZE POOL:" then a line per place, "1ST: NINTENDO SWITCH 2" with its picture beside it
function prizesSlide(foot) {
  const list = prizeList();
  return `<div class="slide prz" style="--n:${list.length}">
    <h1 class="prz-title">${esc(prizeTitle())}</h1>
    <ul class="prz-list">${list.map((p, i) => `<li class="prz-row place-${p.n}" style="--i:${i}">
      <span class="prz-place">${PLACE[p.n]}:</span>${p.name ? `<span class="prz-name">${esc(p.name)}</span>` : ''}
      ${p.pic ? `<img class="prz-pic" src="${p.pic}" alt="">` : ''}</li>`).join('')}</ul>
    ${foot || `<div class="slide-foot">${followFoot()}</div>`}
  </div>`;
}
// Long prize names wrap onto more lines. Only if the prizes then don't fit the screen does the longest name get smaller,
// a step at a time; the others, and the "1ST:" labels, keep their size.
function fitPrizes() {
  const list = document.querySelector('#screen .prz-list');
  if (!list) return;
  const rows = [...list.children];
  rows.forEach((r) => r.style.setProperty('--pf', 1));
  const pf = (r) => Number(r.style.getPropertyValue('--pf'));
  const over = () => list.scrollHeight > list.clientHeight + 1 || rows.some((r) => r.scrollWidth > r.clientWidth + 1);
  for (let n = 0; n < 60 && over(); n++) {
    const tallest = rows.filter((r) => pf(r) > 0.35).sort((a, b) => b.getBoundingClientRect().height - a.getBoundingClientRect().height)[0];
    if (!tallest) break;
    tallest.style.setProperty('--pf', (pf(tallest) - 0.05).toFixed(2));
  }
}
if (SCREEN) addEventListener('resize', fitPrizes);

// "FOLLOW [club logo] : @handle" along the bottom of slides
function followFoot() {
  const handle = config.instagram ?? 'karaokeclub_suo';
  return `<div class="slide-follow">Follow ${photo('logo') ? `<img class="logo" src="${photo('logo')}" alt="SUO Karaoke Club">` : '<img class="logo glow" src="img/kc-logo-wide-red.png" alt="SUO Karaoke Club">'}
      ${handle ? `: <span class="ig">${ICON.camera}${esc(handle)}</span>` : ''}</div>`;
}

// "Vote now on your phone" as a wave of hopping letters; the phase is set from the clock so a re-render doesn't restart it
const WAVE_MS = 2200;
function voteWave(text) {
  const t = (Date.now() % WAVE_MS) / 1000;
  return [...text].map((ch, i) => ch === ' ' ? '<span class="sp"> </span>'
    : `<span aria-hidden="true" style="animation-delay:${(i * 0.045 - t).toFixed(3)}s">${esc(ch)}</span>`).join('');
}

// A tiebreaker: the tied singers side by side and "Who was better?" (no counts: the room never sees a score)
function tiebreakSlide() {
  const tb = live.tiebreak;
  const act = (pid) => { const p = perfById(pid), pic = photo(pid);
    return `<div class="tb-act"><div class="slide-photo">${pic ? `<img src="${pic}" alt="">` : `<span>${esc(String(p?.name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase())}</span>`}</div>
      <b>${esc(finaleName(pid))}</b></div>`; };
  return `<div class="screen-center tiebreak"><h1 class="tb-title">We have a tie!</h1>
    <div class="slide-call">${tb.open ? `<div class="slide-vote"><span class="pulse vote-wave" aria-label="Who was better? Vote on your phone">${voteWave('Who was better? Vote on your phone')}</span>
      ${live.endsAt ? '<div class="vote-sub"><span class="countdown" data-countdown></span></div>' : ''}</div>`
      : '<div class="slide-vote quiet"><span>Tiebreaker voting closed · thanks for voting!</span></div>'}</div>
    <div class="tb-acts">${tb.pids.map(act).join('<span class="tb-vs">vs</span>')}</div></div>`;
}
function singerSlide(cur, phase) {
  const s = scoreFor(cur.id);
  // A duo: "Captain &" over "Teammate", and both photos (the captain's on top, the teammate's smaller, down and to the right)
  const mate = L.teammatesOf(performers(), cur.id)[0];
  // Two different hometowns: both, one under the other
  const homes = [cur, mate].filter((p) => p?.hometown).filter((p, i, all) => all.findIndex((q) => q.hometown.trim().toLowerCase() === p.hometown.trim().toLowerCase()) === i);
  const lines = [
    cur.song && ['note', cur.song],
    cur.artist && ['person', cur.artist],
    homes.length && ['pin', homes.map((p) => placeWithFlag(p))], // a second hometown goes on the next line, under the same pin
  ].filter(Boolean);
  const voteLayout = phase === 'voting' || phase === 'closed';
  const names = mate ? [`${cur.name} &`, mate.name] : [cur.name];
  const nameHtml = names.map(esc).join('<br>');
  const nameLen = Math.max(...names.map((n) => n.length));
  const nameSize = (voteLayout ? 0.7 : 1) * Math.min(9.5, Math.max(7, 145 / Math.max(8, nameLen))); // long names start smaller; fitSlide() does the rest
  const circle = (p, cls = '') => { const pic = photo(p.id); return `<div class="slide-photo${cls}">${pic ? `<img src="${pic}" alt="">` : `<span>${esc(String(p.name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase())}</span>`}</div>`; };
  // Straight under the heading: "Vote now on your phone" with the timer and votes under it, or "Voting closed"
  const votes = `${s.audienceVotes} vote${s.audienceVotes === 1 ? '' : 's'}`;
  let call;
  if (phase === 'voting') {
    call = `<div class="slide-vote"><span class="pulse vote-wave" aria-label="Vote now on your phone">${voteWave('Vote now on your phone')}</span>
      <div class="vote-sub">${live.endsAt ? '<span class="countdown" data-countdown></span>' : ''}<span class="votes-in">${votes} in</span></div></div>`;
  } else if (phase === 'closed') {
    call = `<div class="slide-vote quiet"><span>Voting closed · thanks for voting!</span><span class="vote-total">${votes} total</span></div>`;
  } else call = followFoot();
  // While they sing: the big layout with the follow line along the bottom. Once voting opens: the vote call-out under the
  // heading, the singer 30% smaller, and the bottom strip kept free for the "Now playing" bar.
  return `<div class="slide${voteLayout ? ' singer' : ''}">
    <h2 class="slide-num">Performance #${perfNumber(cur.id)}:</h2>
    ${voteLayout ? `<div class="slide-call">${call}</div>` : ''}
    <div class="slide-body">
      ${mate ? `<div class="slide-duo">${circle(cur, ' duo-cap')}${circle(mate, ' duo-mate')}</div>` : circle(cur)}
      <div class="slide-info${mate ? ' duo-info' : ''}">
        <div class="slide-name" style="font-size:calc(${nameSize.toFixed(2)}vh * var(--name-fit, 1) * var(--fit))">${nameHtml}</div>
        <ul>${lines.map(([icon, text]) => `<li>${ICON[icon]}<span class="dash">-</span><span>${[text].flat().map(keepFlag).join('<br>')}</span></li>`).join('')}</ul>
      </div>
    </div>
    ${voteLayout ? '<div class="np-room"></div>' : `<div class="slide-foot">${call}</div>`}
  </div>`;
}

// ---------------------------------------------------------------- pre-show slides
// Before the show the big screen cycles through these, each for its own number of seconds (Setup → Pre-show slides).
// The cycle runs off the clock (from when the host last went back to the welcome screen), so every screen shows the same slide.
const SLIDES = [['welcome', 'Welcome'], ['sponsors', 'Brought to you by'], ['singers', 'The singers'], ['prizes', 'Prize pool'],
  ['judges', 'Featuring judges'], ['thanks', 'Special thanks'], ['scan', 'Voting instructions']];
const slideAll = () => L.slideAll(config.slideSecs);
const slideSecs = (id) => L.slideSecs(config.slideSecs, id);
const sponsorList = () => (config.sponsors || []).filter((x) => photo(`sp-${x.id}`));
const thanksList = () => (config.thanks || []).filter((x) => x.what || photo(`th-${x.id}`) || photo(`th-${x.id}-logo`));
function slideHas(id) {
  if (id === 'sponsors') return sponsorList().length > 0;
  if (id === 'singers') return performers().length > 0;
  if (id === 'prizes') return prizeList().length > 0;
  if (id === 'judges') return judgeList().length > 0;
  if (id === 'thanks') return thanksList().length > 0;
  return true;
}
function slideNote(id) {
  const n = { sponsors: (config.sponsors || []).length, singers: performers().length, prizes: prizeList().length, judges: judgeList().length, thanks: (config.thanks || []).length }[id];
  if (id === 'welcome') return 'Logo and countdown to the show';
  if (id === 'scan') return 'Big QR code and how to join';
  if (id === 'sponsors' || id === 'thanks') return n ? `${n} saved` : 'Add some below (skipped until then)';
  return n ? '' : 'Nothing to show yet (skipped)';
}
const cycleList = () => L.cycleList(SLIDES.map(([id]) => id), config.slideOff || [], slideHas, slideSecs);
// fast tests: a slide "second" is half a second
const SLIDE_UNIT = FAST ? 500 : 1000; // ms in a slide "second"
const cycleNow = () => L.cycleState(cycleList(), (Date.now() - (live.preshowAt?.toMillis?.() ?? 0)) / SLIDE_UNIT, live.slidePaused);
const onCycle = () => SCREEN && !live.current && !onBreak() && !inFinale() && !onTiebreak() && !onSingers() && !onPrizes() && !onJudges() && !onBetween() && !onScan() && !onIntroWelcome();
// "Show starts in: 1h 02m 33s" along the bottom of slides 2 to 7 (the time is filled in by tick())
function cycleFoot() {
  const sm = showMs();
  if (!sm) return `<div class="slide-foot">${followFoot()}</div>`;
  return `<div class="slide-foot cd-foot"><span class="cd-text">${sm > Date.now() ? `${beforeDoors() ? 'Doors open in' : 'Show starts in'}: <b class="cd-time" data-show-cd data-to="${cdTo()}"></b>` : 'Show is starting shortly!'}</span></div>`;
}
const circleGrid = L.circleGrid;
function cycleSlide(id, footer) {
  const foot = footer ?? cycleFoot();
  if (id === 'welcome') {
    const sm = showMs();
    // The countdown looks just like the one along the bottom of the other slides, and like it turns into "Starting shortly!"
    const cd = !!sm;
    const line = cd ? `<span class="cd-text">${sm > Date.now() ? `${beforeDoors() ? 'Doors open in' : 'Starts in'}: <b class="cd-time" data-show-cd data-to="${cdTo()}"></b>` : 'Starting shortly!'}</span>`
      : config.joinOpen ? 'Scan to check in and vote for your favourite singers.' : upNextText();
    return `<div class="screen-center"><p class="presents presents-logo"><img src="img/kc-logo-wide-red.png" alt="SUO Karaoke Club"><span>presents…</span></p><h1 class="screen-logo"><img src="img/voice-ubco-2027-logo.png" alt="The Voice UBCO 2027"></h1>
      ${line ? `<p class="lede${cd ? ' cd-line' : ''}">${line}</p>` : ''}</div>`;
  }
  if (id === 'singers') {
    // "14 AMAZING SINGERS" across the top, every singer's photo in rows below (sized by fitCycle)
    const ps = performers();
    return `<div class="slide cyc-slide"><h1 class="cyc-head sing-head"><span><span class="sing-num">${ps.length} amazing</span> singer${ps.length === 1 ? '' : 's'}</span></h1>
      <ul class="circles sing-grid">${ps.map((p, i) => `<li style="--i:${i}">${avatar(p.id, p.name, 'circle')}</li>`).join('')}</ul>${foot}</div>`;
  }
  if (id === 'prizes') return prizesSlide(foot);
  if (id === 'sponsors') {
    const list = sponsorList();
    return `<div class="slide cyc-slide"><h1 class="jin-head cyc-head"><span>Brought to you by:</span></h1>
      <ul class="circles" style="${circleGrid(list.length, 46)}">${list.map((x, i) => `<li style="--i:${i}"><img class="circle" src="${photo(`sp-${x.id}`)}" alt="${esc(x.name || 'Sponsor')}"></li>`).join('')}</ul>${foot}</div>`;
  }
  if (id === 'judges') {
    const js = judgeList();
    return `<div class="slide cyc-slide"><h1 class="jin-head cyc-head"><span>Featuring judges:</span></h1>
      <ul class="circles feat" style="${circleGrid(js.length, 44, 6)}">${js.map((j, i) => { const logo = photo(`${j.id}-logo`); return `<li style="--i:${i}"><span class="feat-pic">${avatar(j.id, j.name, 'circle')}${logo ? `<img class="feat-logo" src="${logo}" alt="">` : ''}</span></li>`; }).join('')}</ul>${foot}</div>`;
  }
  if (id === 'thanks') {
    const list = thanksList();
    return `<div class="slide cyc-slide"><h1 class="jin-head cyc-head"><span>Special thanks:</span></h1>
      <ul class="circles thx" style="${circleGrid(list.length, 30, 5, 7)}">${list.map((x, i) => { const pic = photo(`th-${x.id}`), logo = photo(`th-${x.id}-logo`); return `<li style="--i:${i}">
        ${pic ? `<img class="circle" src="${pic}" alt="">` : `<span class="circle" aria-hidden="true">${esc((x.what || x.by || '').trim().charAt(0).toUpperCase())}</span>`}
        ${x.what ? `<b class="thx-what">${esc(x.what)}</b>` : ''}
        ${logo ? `<span class="thx-prov has-logo"><span class="thx-by">Provided<br>by:</span><img class="circle thx-logo" src="${logo}" alt="${esc(x.by || '')}"></span>`
          : x.by ? `<span class="thx-prov"><span class="thx-by">Provided by:<br>${esc(x.by)}</span></span>` : ''}</li>`; }).join('')}</ul>${foot}</div>`;
  }
  // scan: the QR code moves to the middle and grows, with how to join beside it
  const code = secret?.code || '', open = config.joinOpen && code;
  return `<div class="slide cyc-slide scan"><h1 class="jin-head cyc-head"><span>Scan to vote <span class="amp">&amp;</span></span><span>view show order</span></h1>
    <div class="scan-body"><div class="qr join-qr scan-qr">${qrSvg(open ? joinUrl(code) : siteUrl())}</div>
      <ol class="scan-steps">
        <li><b>1</b><span>Point your phone's camera at the code</span></li>
        <li><b>2</b><span>Sign in with Google</span></li>
        <li><b>3</b><span>${open ? `Check in with the code <span class="code">${esc(code)}</span>${rotating() ? `<small class="code-every">(code changes ${everyText().replace(/^every minute$/, 'every 60 seconds')})</small>` : ''}` : 'Check in when the show starts: the code goes up on this screen'}</span></li>
        <li><b>4</b><span>See who's up next, and vote after every singer</span></li>
      </ol></div>${foot}</div>`;
}
const siteUrl = () => `${location.origin}${location.pathname}`;
// The check-in corner on the pre-show slides: the QR code always (before check-in opens it just opens the page),
// the code and its timer bar once check-in is open, and how many people have checked in
function cycleJoin() {
  const code = secret?.code || '', open = config.joinOpen && code;
  return `<aside class="join-box corner cyc-join"><div class="qr join-qr">${qrSvg(open ? joinUrl(code) : siteUrl())}</div>
    <div>${open ? `<span class="k">Code</span><div class="code">${esc(code)}</div>${rotating() ? '<div class="rotate-bar"><span data-rotate-bar></span></div>' : ''}` : '<span class="k">Scan to join</span>'}
    <div class="jb-count">${audience.length} checked in</div></div></aside>`;
}
// Keep the slides clear of the corner box
function fitCycle() {
  const el = $('screen'), box = el.querySelector('.cyc-join');
  el.style.setProperty('--jb-w', box ? `${box.offsetWidth}px` : '0px');
  el.style.setProperty('--jb-h', box ? `${box.offsetHeight}px` : '0px');
  const logo = el.querySelector('.cycle-mode .brandmark-logo');
  // Its layout edge (not mid-animation), and once more when the picture has loaded
  el.style.setProperty('--logo-w', logo ? `${logo.offsetLeft + logo.offsetWidth}px` : '0px');
  if (logo && !logo.complete && !logo._refit) { logo._refit = true; logo.addEventListener('load', () => { fitCycle(); layoutSingers(); }, { once: true }); }
  // A long heading shrinks to fit beside the corner
  const h = el.querySelector('.cyc-head');
  if (h) {
    h.style.fontSize = '';
    let f = parseFloat(getComputedStyle(h).fontSize);
    // A little spare room: italic letters lean past the edge of their box
    // (The heading's own scrollWidth is never less than its width, so it only counts when it really overflows)
    const tooWide = () => [...h.children].some((c) => c.scrollWidth > h.clientWidth * 0.97) || h.scrollWidth > h.clientWidth + 1;
    for (let k = 0; k < 30 && h.clientWidth > innerWidth * 0.2 && tooWide(); k++) { f *= 0.95; h.style.fontSize = `${f}px`; }
  }
  // The prize pool's title too
  const pt = el.querySelector('.cycle-mode .prz-title');
  if (pt) {
    pt.style.fontSize = '';
    let f = parseFloat(getComputedStyle(pt).fontSize);
    for (let k = 0; k < 30 && pt.scrollWidth > pt.clientWidth + 1; k++) { f *= 0.95; pt.style.fontSize = `${f}px`; }
  }
  // Singer photos: a symmetrical shape, as big as fits. From 10 singers, nested rings that overlap a little (L.singerRings);
  // fewer than that, centred rows (L.singerShape). Photos nearer the middle sit on top.
  const g = el.querySelector('.sing-grid');
  if (g) {
    const slide = g.parentElement, cs = getComputedStyle(slide);
    const H = slide.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom) - (slide.querySelector('.cyc-head')?.offsetHeight || 0)
      - (slide.querySelector('.slide-foot')?.offsetHeight || 0) - parseFloat(getComputedStyle(g).marginTop) - 8
      - innerHeight * 0.035; // clear space above the footer, so the photos sit higher on the screen
    const items = [...g.children], W = g.clientWidth;
    const shape = (items.length >= 10 && L.singerRings(items.length, W, H)) || L.singerShape(items.length, W, H);
    if (shape) {
      g.style.height = `${H}px`;
      g.style.setProperty('--d', `${Math.floor(shape.d)}px`);
      shape.spots.forEach(([x, y, layer], i) => Object.assign(items[i].style, { left: `${x - shape.d / 2}px`, top: `${y - shape.d / 2}px`, zIndex: layer || '' }));
    }
  }
}
if (SCREEN) addEventListener('resize', () => { if ($('screen').querySelector('.cycle-mode')) { fitCycle(); layoutSingers(); } });
// The headings' font arrives after the first draw (font-display: swap) and is wider: measure again once it's in
if (SCREEN) document.fonts.addEventListener('loadingdone', () => { if ($('screen').querySelector('.cycle-mode')) { fitCycle(); layoutSingers(); } });

function renderScreen() {
  const el = $('screen');
  if (!isOwner()) {
    setScene(el, `<div class="screen-inner preshow-mode"><main><div class="screen-center signin">
      <h1 class="screen-logo"><img src="img/voice-ubco-2027-logo.png" alt="The Voice UBCO 2027"></h1>
      <p class="lede">The big screen needs the host account.</p>
      ${user ? `<p class="muted">Signed in as ${esc(user.email)}.</p>` : '<button class="btn primary big-btn" id="screenSignIn">Host sign in</button>'}</div></main></div>`, 'signin|');
    return;
  }
  const cur = perfById(live.current);
  const phase = cur ? live.phase : 'preshow';
  const code = secret?.code || '';
  const finale = inFinale();
  // The voting instructions in the show intro: the pre-show slide, with the Follow us footer
  const cyc = onCycle() ? cycleNow() : onScan() ? { id: 'scan', intro: true } : onIntroWelcome() ? { id: 'welcome', intro: true } : null;
  el._cycle = cyc?.id || '';
  // The check-in box tucks into the top corner (and steps aside for the results finale)
  const join = cyc ? (cyc.id === 'scan' ? '' : cycleJoin()) : onBetween() || finaleSoon() ? cycleJoin() : config.joinOpen && code && !finale && !onSingers() && !onPrizes() && !onJudges() ? `<aside class="join-box corner">
      <div class="qr">${qrSvg(joinUrl(code))}</div>
      <div><span class="k">Code</span><div class="code">${esc(code)}</div>
      ${rotating() ? '<div class="rotate-bar"><span data-rotate-bar></span></div>' : ''}</div>
    </aside>` : '';
  let main;
  if (finale) {
    main = finaleSlide();
  } else if (onBreak()) {
    const upNext = nextPerformer();
    main = `<div class="screen-center intermission">
      <h1 class="break-title"><img src="img/intermission-time.png?v=2" alt="Intermission time"></h1>
      <p class="break-sub">We'll resume the show <span data-resume>${resumeText()}</span>!</p>
      ${upNext ? `<div class="break-next"><span class="k">Up next</span>${actAvatar(upNext, 'next-pic')}<b>${esc(actName(upNext))}</b></div>` : ''}
    </div>`;
  } else if (onTiebreak()) {
    main = tiebreakSlide();
  } else if (onSingers()) {
    main = singersSlide();
  } else if (onPrizes()) {
    main = prizesSlide();
  } else if (onJudges()) {
    main = judgesSlide();
  } else if (onBetween()) {
    // Same as the welcome slide, with who's next underneath (not in the show intro)
    const upNext = nextPerformer();
    main = `<div class="screen-center between"><p class="presents presents-logo"><img src="img/kc-logo-wide-red.png" alt="SUO Karaoke Club"><span>presents…</span></p><h1 class="screen-logo"><img src="img/voice-ubco-2027-logo.png" alt="The Voice UBCO 2027"></h1>
      ${upNext ? `<p class="lede next-up">Next up: <b>${esc(actName(upNext))}</b></p>` : ''}</div>`;
  } else if (!cur) {
    main = cycleSlide(cyc.id, cyc.intro && cyc.id === 'scan' ? `<div class="slide-foot">${followFoot()}</div>` : undefined);
  } else {
    main = singerSlide(cur, phase);
  }
  const slide = !!cur;
  const soundNote = soundReady ? '' : '<button class="sound-note" id="soundNote">🔇 Click to turn on sound</button>';
  const preshow = (!!cyc && cyc.id === 'welcome') || onBetween();
  const cycCls = cyc ? ` cycle-mode cyc-${cyc.id}${cyc.id === 'prizes' ? ' prizes-mode' : ''}` : '';
  const sceneKey = finale ? `finale-${live.step || 0}|` : cyc ? `pre-${cyc.id}|preshow` : `${onTiebreak() ? `tiebreak-${live.tiebreak.id}` : onBreak() ? 'break' : onSingers() ? 'singers' : onPrizes() ? 'prizes' : onJudges() ? `judges-${live.step || 0}` : onBetween() ? `between-${nextPerformer()?.id || ''}` : cur?.id || 'pre'}|${phase}`;
  const after = () => { fitCycle(); fitSlide(); fitTiebreak(); layoutSingers(); fitPrizes(); fitJudge(); tick(); startConfetti(); };
  const fstep = finale ? finaleSteps()[Math.min(live.step || 0, finaleSteps().length - 1)] : '';
  const cornerLogo = cur || onBreak() || onTiebreak() || (!!cyc && cyc.id !== 'welcome') || (finale && fstep !== 'soon' && fstep !== 'thanks');
  const full = `${soundNote}<div class="screen-inner${cycCls}${slide ? ' slide-mode' : ''}${onBreak() ? ' break-mode' : ''}${preshow ? ' preshow-mode' : ''}${finale ? ' finale-mode' : ''}${onSingers() ? ' singers-mode' : ''}${onPrizes() ? ' prizes-mode' : ''}${onJudges() ? ' judges-mode' : ''}">${cornerLogo ? '<header class="screen-top"><img class="brandmark-logo" src="img/voice-ubco-2027-logo-text-no-slant.png" alt="The Voice UBCO 2027"></header>' : ''}
    <main>${main}</main>${join}</div>`;
  // Only the check-in corner or the vote count changed (a new code, someone checked in or voted): update just that,
  // so the slide's own animations ("Vote now on your phone") don't replay. The wave's timing is left out of the comparison.
  const rest = `${soundNote}|${cycCls}|${cornerLogo}|${main.replace(/ style="animation-delay:[^"]*"/g, '').replace(/<span class="votes-in">[^<]*<\/span>/g, '')}`;
  const same = el._scene === sceneKey && el._rest === rest && !el._exitTimer;
  const box = same && el.querySelector('.screen-inner > .join-box');
  if (same && (el._join === join || (join && box))) {
    if (el._join !== join) { box.outerHTML = join; el._join = join; }
    const vi = main.match(/<span class="votes-in">([^<]*)<\/span>/)?.[1];
    if (vi != null) for (const x of el.querySelectorAll('.votes-in')) if (x.textContent !== vi) x.textContent = vi;
    el._html = full; fitCycle(); fitTiebreak(); tick(); if (np || inFinale()) showNowPlaying(); return;
  }
  el._rest = rest; el._join = join;
  setScene(el, full, sceneKey, after);
  if (np || inFinale()) showNowPlaying();
}
$('screen').addEventListener('click', (e) => { if (e.target.id === 'screenSignIn') signIn(); });

// ---------------------------------------------------------------- intermission sound (big screen only)
// Browsers only allow sound after someone clicks the page, so the screen asks for one click until it has had it.
const INTERMISSION_SRC = 'sounds/intermission-time.mp3?v=3';
const sound = corsAudio();
sound.src = INTERMISSION_SRC;
sound.preload = 'auto';
let soundReady = false, lastSoundAt = undefined;
function unlockSound() {
  if (soundReady) return;
  sound.muted = true;
  sound.play().then(() => { sound.pause(); sound.currentTime = 0; sound.muted = false; soundReady = true; $('screen')._html = null; render(); })
    .catch(() => { sound.muted = false; });
}
if (SCREEN) for (const ev of ['pointerdown', 'keydown']) document.addEventListener(ev, unlockSound);
// A judge's walk-on clip plays the moment they appear on the "Introducing your judges" slides
let lastWalkon;
function maybeWalkon() {
  if (!SCREEN || !isOwner()) return;
  const js = judgeList();
  for (const j of js) measureSrc(photo(`${j.id}-walkon`)); // load (and measure) them all well ahead of their reveal
  const i = onJudges() ? Math.min(live.step || 0, js.length) : 0, key = i ? js[i - 1].id : '';
  const first = lastWalkon === undefined;
  if (key === lastWalkon) return;
  lastWalkon = key;
  if (!key) { walkonPlayer.pause(); return; }
  if (first) return; // don't play when the screen opens partway through
  const clip = photo(`${key}-walkon`);
  if (!clip) { walkonPlayer.pause(); return; }
  walkonPlayer.src = clip; setVol(walkonPlayer, volumeFor(`walkon:${key}`, clip)); walkonPlayer.currentTime = 0; walkonPlayer.play().catch(() => {});
}
// The winner's song starts the moment 1st place is revealed, and stops if the host steps back before it
// The built-in song (sounds/Celebration.mp3) unless a different one is uploaded in Setup
const WINNER_SRC = 'sounds/Celebration.mp3';
const winnerSrc = () => secret?.winnerSong?.url || WINNER_SRC;
const winnerPlayer = corsAudio();
winnerPlayer.preload = 'auto';
let lastWinner, winnerFade = 0;
// 1st place is on screen (or the finale has moved past it)
function winnerRevealed() {
  const steps = inFinale() ? finaleSteps() : [], i = steps.indexOf('p1');
  return i >= 0 && ((live.step || 0) > i || ((live.step || 0) === i && (live.shown || 0) > 0));
}
// Fades the celebration music out over 3 seconds, then pauses it where it is
function fadeWinner() {
  if (winnerFade || winnerPlayer.paused) return;
  const from = volumeFor('winner', winnerSrc()), t0 = performance.now();
  winnerFade = setInterval(() => {
    const f = Math.min(1, (performance.now() - t0) / 3000);
    setVol(winnerPlayer, from * (1 - f));
    if (f >= 1) { clearInterval(winnerFade); winnerFade = 0; winnerPlayer.pause(); }
  }, 50);
}
// What the Now playing card says for the celebration music: the built-in song, or the uploaded file's name
function celebrationNp() {
  const up = secret?.winnerSong?.url;
  const title = up ? String(secret.winnerSong.name || 'Celebration').replace(/\.[a-z0-9]{2,4}$/i, '').replace(/[_]+/g, ' ') : 'Celebration';
  return { id: `celebration:${up || 'built-in'}`, title, artist: up ? '' : 'Kool & The Gang', art: '', artSrc: up ? 'img/voice-ubco-2027-logo-480.webp' : 'img/celebration-cover.webp' };
}
// The card on the thank-you slide follows the celebration music starting, fading and stopping
for (const ev of ['play', 'pause', 'ended']) winnerPlayer.addEventListener(ev, () => { if (SCREEN) showNowPlaying(); });
function maybeWinnerSong() {
  if (!SCREEN || !isOwner()) return;
  const url = winnerSrc();
  if (url && winnerPlayer.dataset.src !== url) { winnerPlayer.dataset.src = url; winnerPlayer.src = url; measureSrc(url); }
  const revealed = winnerRevealed();
  const first = lastWinner === undefined;
  // The host's "Fade out / Play celebration music" button
  if (revealed && revealed === lastWinner) {
    if (live.winnerMusic === 'off') fadeWinner();
    else if (winnerPlayer.paused && !winnerPlayer.ended && winnerPlayer.currentTime > 0) {
      clearInterval(winnerFade); winnerFade = 0; setVol(winnerPlayer, volumeFor('winner', url)); winnerPlayer.play().catch(() => {});
    }
    return;
  }
  if (revealed === lastWinner) return;
  lastWinner = revealed;
  clearInterval(winnerFade); winnerFade = 0;
  if (!revealed) { winnerPlayer.pause(); winnerPlayer.currentTime = 0; return; }
  if (first || !url) return; // don't start it when the screen opens partway through
  setVol(winnerPlayer, volumeFor('winner', url)); winnerPlayer.currentTime = 0; winnerPlayer.play().catch(() => {});
}
function maybePlaySound() {
  if (!SCREEN || !isOwner()) return;
  const at = live.soundAt?.toMillis?.() ?? null;
  const first = lastSoundAt === undefined;
  if (at === lastSoundAt) return;
  lastSoundAt = at;
  if (first || at == null || Date.now() - at > 15000) return; // don't replay an old one when the screen opens
  setVol(sound, volumeFor('intermission', INTERMISSION_SRC));
  sound.currentTime = 0;
  sound.play().catch(() => {});
}

// ---------------------------------------------------------------- singers' backing tracks (big screen only)
// The host's Play / Pause / Restart / Stop go through voice/live.track; the screen plays the track of whoever is on stage,
// and stops it as soon as someone else is (or nobody is).
const trackPlayer = corsAudio();
trackPlayer.preload = 'auto';
let lastTrackN;
function stageTrack() {
  const pid = live.current, d = pid && singerDetails[pid];
  return d && /^https?:\/\//i.test(d.trackLink || '') ? { pid, src: d.trackLink, name: d.trackName || '' } : null;
}
function maybeTrackCmd() {
  if (!SCREEN || !isOwner()) return;
  const t = live.track, tr = stageTrack();
  if (!tr || !t || t.pid !== tr.pid) {
    trackPlayer.pause();
    if (!tr && trackPlayer.getAttribute('src')) trackPlayer.removeAttribute('src');
    if (tr && trackPlayer.src !== tr.src) trackPlayer.src = tr.src; // load it ahead of Play
    lastTrackN = t?.n ?? null;
    return;
  }
  if (trackPlayer.src !== tr.src) trackPlayer.src = tr.src;
  setVol(trackPlayer, volumeFor(`track:${tr.pid}`, tr.src));
  const first = lastTrackN === undefined;
  if (t.n === lastTrackN) return;
  lastTrackN = t.n;
  if (first && Date.now() - (t.at?.toMillis?.() ?? 0) > 15000) return; // don't replay an old command when the screen opens
  if (t.cmd === 'play') trackPlayer.play().catch(() => {});
  else if (t.cmd === 'pause') trackPlayer.pause();
  else if (t.cmd === 'restart') { trackPlayer.currentTime = 0; trackPlayer.play().catch(() => {}); }
  else if (t.cmd === 'stop') { trackPlayer.pause(); trackPlayer.currentTime = 0; }
}
// A slider moved in Audio balance: what's playing on the screen follows straight away
function applyVolumes() {
  if (!SCREEN) return;
  const tr = stageTrack();
  if (tr) setVol(trackPlayer, volumeFor(`track:${tr.pid}`, tr.src));
  setVol(sound, volumeFor('intermission', INTERMISSION_SRC));
  if (!winnerPlayer.paused) setVol(winnerPlayer, volumeFor('winner', winnerSrc()));
  if (!walkonPlayer.paused && lastWalkon) setVol(walkonPlayer, volumeFor(`walkon:${lastWalkon}`, walkonPlayer.src));
}
// Host: the backing-track controls on the Live tab (only while a singer with an uploaded track is on stage)
function trackRow() {
  const tr = stageTrack();
  if (!tr) return '';
  const t = live.track?.pid === tr.pid ? live.track : null;
  const playing = t && (t.cmd === 'play' || t.cmd === 'restart');
  const state = !t || t.cmd === 'stop' ? 'Ready' : playing ? 'Playing on the big screen' : 'Paused';
  return `<div class="track-row"><span class="np-mini">🎵 Backing track${tr.name ? ` <span class="muted">${esc(tr.name)}</span>` : ''} · <b data-track-state>${state}</b></span>
    <span class="track-btns"><button class="btn sm${playing ? '' : ' primary'}" data-act="track" data-cmd="${playing ? 'pause' : 'play'}">${playing ? '⏸ Pause' : '▶ Play'}</button>
    <button class="btn sm" data-act="track" data-cmd="restart">⏮ Restart</button>
    <button class="btn sm ghost" data-act="track" data-cmd="stop">■ Stop</button></span></div>`;
}

// ---------------------------------------------------------------- now playing (big screen + tools/now-playing.py)
// The helper runs on the Mac that shows the big screen and plays the music. The screen asks it what the Music app is
// playing every second or so, shows a "Now playing" card only while a song is actually playing, and tells the host
// panel (which may be on a phone) through voice/live.music. The host's fade buttons go the other way through
// voice/live.musicCmd: the screen passes them on to the helper, which fades the Music app's volume.
const HELPER = params.get('helper') || 'http://127.0.0.1:47613';
const FADE_SECONDS = 3;
let np = null, npSent = '', npSentAt = 0, lastMusicAt, npBusy = false;
let npFadeInUntil = 0; // while a fade-in runs, the helper still reports the song as paused: show the card anyway
let npSkipUntil = 0; // a skip's quick fade isn't a fade out: the card stays up and just changes song (older helpers don't say it's a skip)
function showNowPlaying() {
  let el = $('nowPlaying');
  if (!el) {
    el = Object.assign(document.createElement('aside'), { id: 'nowPlaying', className: 'np' });
    document.body.append(el);
  }
  // Only on the title page, the intermission and the finale's thank-you slide: never over a singer, the singers slide or the results
  const steps = inFinale() ? finaleSteps() : null;
  const onThanks = !!steps && steps[Math.min(live.step || 0, steps.length - 1)] === 'thanks';
  const soon = finaleSoon(); // "Results coming shortly": the small strip, top left
  const singer = (!!live.current && !inFinale() && (live.phase === 'voting' || live.phase === 'closed')) || onTiebreak(); // the wide bar, also for a tiebreaker
  // The finale's thank-you slide: the celebration music while it's still playing (it plays here, not in the Music app)
  const cel = onThanks && isOwner() && !winnerPlayer.paused ? celebrationNp() : null;
  const cur = cel || np;
  const on = !!cel || (!!np?.playing && isOwner() && (singer || (!live.current && !onSingers() && !onPrizes() && !onJudges() && (!inFinale() || onThanks || soon))));
  el.classList.toggle('on', on);
  // The big card on the welcome slide and between singers; a small strip on the other pre-show slides;
  // a wide bar centred at the bottom of a singer's slide
  const cid = on && onCycle() ? cycleNow().id : '';
  el._compact = singer ? 'wide' : soon || (!!cid && cid !== 'welcome') ? 'compact' : '';
  el.classList.toggle('top', soon || onThanks); // on the thank-you slide (celebration music or the Music app) it sits in the top left, clear of the thank-you
  npSize();
  const fadingIn = Date.now() < npFadeInUntil;
  const skipping = !!np?.skipping || Date.now() < npSkipUntil;
  el.classList.toggle('fading', on && (cel ? !!winnerFade : !!np?.fading && !fadingIn && !skipping));
  el.classList.toggle('fading-in', on && fadingIn);
  if (document.body.classList.contains('np-on') !== on) { document.body.classList.toggle('np-on', on); fitTiebreak(); }
  const id = cur?.id ? `${cur.id}|${cur.title}|${cur.art}` : '';
  if (id && el.dataset.id !== id) {
    el.dataset.id = id;
    if (!el.querySelector('.np-art-box')) el.innerHTML = '<div class="np-art-box"></div><div class="np-text"></div>';
    el.querySelector('.np-text').innerHTML = `<span class="np-k"><span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span>Now playing</span>
      <b class="np-line"><span class="np-scroll">${esc(cur.title)}</span></b>${cur.artist ? `<span class="np-line np-artist"><span class="np-scroll">${esc(cur.artist)}</span></span>` : ''}`;
    npArt(el.querySelector('.np-art-box'), cur.artSrc || (cur.art ? `${HELPER}/art?id=${encodeURIComponent(cur.id)}` : ''));
  }
  npFit(el);
  npMarquee(el);
}
// Big card or small strip. During a slide change it switches with the new slide, so it glides from one to the other.
// Changing between them: the words and cover fade out, the card resizes from its bottom-left corner, then the new layout fades in.
function npSize() {
  const el = $('nowPlaying');
  // It reshapes together with the slide change (the card has its own live layer then); in the finale, strip → big waits for the new slide
  const mode = () => (el.classList.contains('wide') ? 'wide' : el.classList.contains('compact') ? 'compact' : '');
  if (!el || (npHold && !el._compact) || mode() === el._compact) return;
  // Already on its way there (the slide's redraw asks again). Only while that change is really still running: one that was
  // cut short (say, the tab was hidden) mustn't leave the card stuck at its old size.
  if (el._morphTo === el._compact && el._morph?.some((a) => a.playState === 'running' || a.playState === 'pending')) return;
  el._morphTo = el._compact;
  const swap = () => { el.classList.toggle('compact', el._compact === 'compact'); el.classList.toggle('wide', el._compact === 'wide'); npMarquee(el); npFit(el); };
  el._morph?.forEach((a) => a.cancel());
  const parts = [...el.children];
  if (!canAnimate || !el.classList.contains('on') || document.hidden) { el._morph = null; parts.forEach((p) => { p.style.opacity = ''; }); return swap(); }
  const box = (cs = getComputedStyle(el)) => ({ width: cs.width, height: cs.height, padding: cs.padding, borderRadius: cs.borderRadius });
  const ease = 'cubic-bezier(.45, 0, .2, 1)';
  const out = parts.map((p) => p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' }));
  el._morph = out;
  out[0]?.finished.then(() => {
    const from = box(); swap(); const to = box();
    parts.forEach((p) => { p.style.opacity = '0'; });
    out.forEach((a) => a.cancel());
    const grow = el.animate([from, to], { duration: 520, easing: ease });
    const fadeIn = [...el.children].map((p) => p.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 380, easing: 'ease-out', fill: 'backwards' }));
    el._morph = [grow, ...fadeIn];
    fadeIn[0]?.finished.then(() => { [...el.children].forEach((p) => { p.style.opacity = ''; }); }).catch(() => {});
    [...el.children].forEach((p) => { p.style.opacity = ''; });
  }).catch(() => {});
}
// A new album cover fades in over the old one, which is removed once it's covered
function npArt(box, src) {
  const key = src || 'none';
  const top = box.lastElementChild;
  if (top?.dataset.key === key) return;
  const art = src ? Object.assign(new Image(), { src, alt: '' }) : Object.assign(document.createElement('span'), { textContent: '♪' });
  art.className = 'np-art';
  art.dataset.key = key;
  box.append(art);
  const show = () => {
    if (!art.isConnected) return;
    if (!top) { art.classList.add('in', 'now'); return; } // first cover: no fade
    requestAnimationFrame(() => art.classList.add('in'));
    setTimeout(() => { while (art.isConnected && art.previousElementSibling) art.previousElementSibling.remove(); }, 1300);
  };
  if (src) art.decode().then(show, show); else show();
}
// The card is 1.3x its old size, shrunk step by step (down to 1x) while it would cover a logo, text or the QR code
const NP_BLOCKERS = '#screen img, #screen h1, #screen h2, #screen p, #screen .slide-follow, #screen .cd-foot, #screen .scan-steps, #screen .join-box, #screen .break-next, #screen .sound-note';
function npFit(el = $('nowPlaying')) {
  if (!el?.classList.contains('on')) return;
  // About to reshape (big card → strip after a slide change): don't shrink the old size first; npSize fits it once it's changed
  if ((el.classList.contains('wide') ? 'wide' : el.classList.contains('compact') ? 'compact' : '') !== el._compact) return;
  el.classList.remove('blocked');
  if (el.classList.contains('wide')) return; // the singer's slide keeps its bottom strip free for it
  const range = document.createRange();
  const rects = [];
  for (const b of document.querySelectorAll(NP_BLOCKERS)) {
    if (b.tagName === 'IMG' || b.classList.contains('join-box')) rects.push(b.getBoundingClientRect());
    else { range.selectNodeContents(b); rects.push(...range.getClientRects()); } // tight box around the words, not the full-width block
  }
  // Where the card sits by layout (offset*), so its fade-in slide doesn't throw the measurement off. It's pinned to its
  // bottom-left corner and every part of it scales with --s, so its box at any size follows from its box now.
  const cur = parseFloat(getComputedStyle(el).getPropertyValue('--s')) || 1.3;
  const left = el.offsetLeft, bottom = el.offsetTop + el.offsetHeight, w0 = el.offsetWidth / cur, h0 = el.offsetHeight / cur;
  const hitsAt = (sz) => {
    const r = { left, right: left + w0 * sz, top: bottom - h0 * sz, bottom };
    return rects.some((o) => o.width && o.height && o.left < r.right && o.right > r.left && o.top < r.bottom && o.bottom > r.top);
  };
  // The small strip doesn't shrink: it stays off a slide it would cover
  if (el.classList.contains('compact')) { el.classList.toggle('blocked', hitsAt(cur)); return; }
  let sz = 1.3;
  while (sz > 1 && hitsAt(sz)) sz = Math.max(1, +(sz - 0.05).toFixed(2));
  el.style.setProperty('--s', sz); // --s is animated in voice.css, so a change glides instead of snapping
}
if (SCREEN) document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') npFit(); }, true); // logos change the layout as they load
// Text too long for the card slides left and back, like Apple Music
function npMarquee(el) {
  for (const line of el.querySelectorAll('.np-line')) {
    const inner = line.firstElementChild;
    const dist = Math.max(0, Math.ceil(inner.scrollWidth - line.clientWidth));
    if (String(dist) === line.dataset.dist) continue;
    line.dataset.dist = dist;
    line.classList.toggle('marq', dist > 2);
    line.style.setProperty('--dist', `${-dist}px`);
    line.style.setProperty('--dur', `${(6 + dist / 25).toFixed(1)}s`);
  }
}
addEventListener('resize', () => { const el = $('nowPlaying'); if (el) { npFit(el); npMarquee(el); } });
async function pollNowPlaying() {
  if (npBusy) return;
  npBusy = true;
  let next = null;
  try {
    const r = await fetch(`${HELPER}/now`, { cache: 'no-store' });
    if (r.ok) next = await r.json();
  } catch { /* helper not running */ }
  npBusy = false;
  if (Date.now() < npFadeInUntil) {
    if (next?.title && (next.fading || !next.playing)) next = { ...next, playing: true };
    else if (next?.playing) npFadeInUntil = 0; // the fade is done
  }
  np = next;
  showNowPlaying();
  // Let the host panel know, on changes plus a heartbeat (so it can tell when the screen is closed)
  const kf = next?.karafun;
  const m = { helper: !!next, playing: !!next?.playing, fading: !!next?.fading, title: next?.title || '', artist: next?.artist || '', error: next?.error || '',
    kf: kf ? { running: !!kf.running, front: !!kf.front, playing: !!kf.playing, busy: kf.busy || '', error: kf.error || '', last: kf.last || null } : null };
  const key = JSON.stringify(m);
  if (key !== npSent || Date.now() - npSentAt > 30000) {
    npSent = key; npSentAt = Date.now();
    setLive({ music: { ...m, seen: fs.Timestamp.now() } });
  }
}
if (SCREEN) setInterval(() => { if (fs && isOwner()) pollNowPlaying(); }, 1200);
function maybeMusicCmd() {
  if (!SCREEN || !isOwner()) return;
  const c = live.musicCmd, at = c?.at?.toMillis?.() ?? null;
  const first = lastMusicAt === undefined;
  if (at === lastMusicAt) return;
  lastMusicAt = at;
  if (first || !c || Date.now() - at > 15000) return; // an old button press doesn't fire when the screen opens
  if (c.cmd === 'fade-in') { // the card fades in with the music, from the moment the button is pressed
    npFadeInUntil = Date.now() + (c.seconds || FADE_SECONDS) * 1000 + 4000;
    if (np?.title) { np = { ...np, playing: true }; showNowPlaying(); }
  }
  if (c.cmd === 'next') npSkipUntil = Date.now() + 3000;
  fetch(`${HELPER}/${['fade-in', 'next'].includes(c.cmd) ? c.cmd : 'fade-out'}`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ seconds: c.seconds || FADE_SECONDS }) })
    .then(() => setTimeout(pollNowPlaying, 250)).catch(() => {});
}
// The host's KaraFun buttons: the big screen passes each one on to the helper once
let lastKfAt;
function maybeKarafunCmd() {
  if (!SCREEN || !isOwner()) return;
  const c = live.karafunCmd, at = c?.at?.toMillis?.() ?? null;
  const first = lastKfAt === undefined;
  if (at === lastKfAt) return;
  lastKfAt = at;
  if (first || !c || Date.now() - at > 15000) return; // an old button press doesn't fire when the screen opens
  const { at: _, ...body } = c;
  fetch(`${HELPER}/karafun`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(body) })
    .then(() => setTimeout(pollNowPlaying, 300)).catch(() => {});
}
// What the host panel knows about the music (null when the big screen isn't open or hasn't checked in lately)
function musicStatus() {
  const m = live.music, seen = m?.seen?.toMillis?.() ?? 0;
  return m && Date.now() - seen < 75000 ? m : null;
}

// ---------------------------------------------------------------- render + timer
// ---- When the show starts (Setup → The show). Before then, waiting screens and the big screen count down to it.
const showMs = () => config.showAt?.toMillis?.() ?? null;
const showStarted = () => !!live.current || (live.opened || []).length > 0;
const localInputValue = (ms) => (ms ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
const untilText = (ms) => L.untilText(ms, Date.now());
// Doors open half an hour before the show. Before then the countdowns count to the doors ("Doors open in"),
// then to the show. cdTo: the time a countdown counts to (data-to on its [data-show-cd])
// When the doors open (Setup → The show, or the Live tab in pre-show), its own date and time; only counts when it's
// before the show. Without one, the poster has no doors time and the countdowns go straight to the show.
const doorsMs = () => { const d = config.doorsAt?.toMillis?.() ?? null; return d && (!showMs() || d < showMs()) ? d : 0; };
const doorsOn = () => !!doorsMs();
const beforeDoors = () => !!doorsMs() && Date.now() < doorsMs();
const cdTo = () => (beforeDoors() ? doorsMs() : showMs());
const cdSpan = (cls) => `<span class="${cls}" data-show-cd data-to="${cdTo()}">${untilText(cdTo())}</span>`;
// "tonight", "tomorrow night", or "on Fri, Dec 18"
function showDayWord() {
  const ms = showMs();
  if (!ms) return 'tonight';
  const day = (t) => new Date(t).toDateString(), at = new Date(ms);
  if (day(ms) === day(Date.now())) return at.getHours() >= 17 ? 'tonight' : 'today';
  if (day(ms) === day(Date.now() + 86400000)) return at.getHours() >= 17 ? 'tomorrow night' : 'tomorrow';
  return `on ${at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
}
const showWhenText = () => { const ms = showMs(); return ms ? new Date(ms).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
// The big line on a waiting screen before anyone has sung
function waitingHeadline(voted) {
  if (voted || showStarted()) return 'Next singer coming up';
  const ms = showMs();
  if (ms && ms > Date.now()) return `${beforeDoors() ? 'Doors open in' : 'The show starts in'} ${cdSpan('show-cd')}`;
  if (ms) return 'The show will be starting shortly!';
  return "The show hasn't started yet";
}

// Score tiles: a label that doesn't fit on one line goes onto two smaller lines (same height)
function fitStatLabels() {
  for (const k of document.querySelectorAll('.stat .k')) {
    k.classList.remove('two');
    if (k.scrollWidth > k.clientWidth + 1) k.classList.add('two');
  }
}
addEventListener('resize', () => requestAnimationFrame(fitStatLabels));
// The show's poster (like the Instagram one): presents…, the partners' logos either side of the big logo, when, what,
// and a countdown. Signed out it sits above the sign-in button; signed in, the audience sees it until the show starts.
const POSTER_FACTS = ['Free entry for the audience', 'Live audience voting', 'Free food and drinks', 'Singer tickets $10'];
// Small copies of the poster's logo (the full PNG is 3.5 MB); index.html preloads the same set
const LOGO_SRCSET = 'img/voice-ubco-2027-logo-480.webp 480w, img/voice-ubco-2027-logo-960.webp 960w';
const POSTER_PRIZE = '$1,000+ prize pool';
const POSTER_NOTE = 'Tickets go live on March 1st, 2027';
const POSTER_WHERE = ['The Well Student Pub', 'https://maps.app.goo.gl/eBt1bWvgqRsk7mFg6'];
// Each partner circle opens their Instagram in a new tab
const PARTNER = (src, alt, ig, cls = '') => `<a class="partner${cls}" href="https://www.instagram.com/${ig}/" target="_blank" rel="noopener" aria-label="${alt} on Instagram"><img src="img/partners/${src}" alt="${alt}"></a>`;
const ordinal = (n) => n + ((n % 100 >= 11 && n % 100 <= 13) ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th');
// The show's times in Kelowna's time zone, whatever time zone the phone or computer is set to
const SHOW_TZ = 'America/Vancouver';
const clock = (d) => d.toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: SHOW_TZ }).replace(/\s?[ap]\.?m\.?/i, '');
function posterWhen() {
  const ms = showMs();
  const where = `<p class="pw-where"><a href="${POSTER_WHERE[1]}" target="_blank" rel="noopener">📍 @ ${esc(POSTER_WHERE[0])}</a></p>`;
  if (!ms) return `<p class="pw-date">April 2027</p>${where}`;
  const d = new Date(ms), doors = new Date(doorsMs());
  const day = Number(d.toLocaleDateString('en-CA', { day: 'numeric', timeZone: SHOW_TZ }));
  return `<p class="pw-date">${d.toLocaleDateString('en-CA', { weekday: 'short', timeZone: SHOW_TZ })} ${d.toLocaleDateString('en-CA', { month: 'long', timeZone: SHOW_TZ })} ${ordinal(day)}</p>
    <p class="pw-time">${doorsOn() ? `${clock(doors)} doors <span aria-hidden="true">·</span> ` : ''}${clock(d)} show</p>${where}`;
}
// Counts down until the start time, then "starting shortly", then "on now"; with no start time set, only where asked
function posterCountdown(always) {
  const ms = showMs();
  if (liveSection() === 'intro') return '<div class="welcome-cd"><p class="wcd-head">Show has started! 🎤</p></div>'; // the host's on the show intro
  if (showStarted()) return '<div class="welcome-cd"><p class="wcd-head">The show is on now! 🎤</p></div>';
  if (ms && ms > Date.now()) return `<div class="welcome-cd"><p class="wcd-head">${beforeDoors() ? 'Doors open in' : 'The show starts in'} ${cdSpan('show-cd')}</p></div>`;
  if (ms) return '<div class="welcome-cd"><p class="wcd-head">The show will be starting shortly!</p></div>';
  return always ? `<div class="welcome-cd"><p class="wcd-head">${waitingHeadline(false)}</p></div>` : '';
}
// Wide spaces (computers): the logos on the left, the details beside them, so it all fits without scrolling.
// extra: what goes at the end of the details (the sign-in button's slot, or the check-in note).
// artOnly: just "presents…", the logo and the partner circles (after the show, once the feedback form is open)
const posterHtml = (always = false, extra = '', artOnly = false) => `<div class="poster-c${artOnly ? ' art-only' : ''}"><div class="poster">
    <div class="poster-main">
      <p class="presents presents-logo"><img src="img/kc-logo-wide-red-720.webp" alt="SUO Karaoke Club"><span>presents…</span></p>
      <div class="poster-art">
        <div class="partners pl">${PARTNER('suo-events.png', 'SUO Events', 'suoevents', ' dark')}${PARTNER('beats.png', 'Beats', 'beats.okanagan')}</div>
        <h1 class="hero-logo"><img src="img/voice-ubco-2027-logo-960.webp" srcset="${LOGO_SRCSET}" sizes="(max-width: 640px) 62vw, 460px" alt="The Voice UBCO 2027" fetchpriority="high"></h1>
        <div class="partners pr">${PARTNER('the-well.png', 'The Well student pub', 'wellstudentpub')}</div>
      </div>
    </div>
    ${artOnly ? '' : `<div class="poster-side">
      <div class="poster-when">${posterWhen()}</div>
      <p class="poster-prize"><span aria-hidden="true">🏆</span> ${esc(POSTER_PRIZE)}</p>
      <ul class="poster-facts">${POSTER_FACTS.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>
      <p class="poster-note">${esc(POSTER_NOTE)}</p>
      ${posterCountdown(always)}
    </div>`}
    ${extra ? `<div class="poster-extra">${extra}</div>` : ''}
  </div></div>`;
// setHtml-style, but the countdown's numbers are left to the ticker so the poster isn't redrawn every second
function drawPoster(el, html) {
  const key = html.replace(/(data-show-cd[^>]*>)[^<]*/g, '$1');
  if (el._poster !== key) { el._poster = key; el.innerHTML = html; }
}
// The sign-in button (wired up once, at load) moves into the poster's details; it steps out while the poster redraws
function drawWelcomeCountdown() {
  const el = $('welcomePoster'), btn = $('signIn'), html = posterHtml(false, '<div class="poster-slot"></div>', !!config.feedbackOpen); // after the show: the logos and Sign in
  if (el._poster === html.replace(/(data-show-cd[^>]*>)[^<]*/g, '$1')) return;
  el.after(btn);
  drawPoster(el, html);
  el.querySelector('.poster-slot').append(btn);
}
// The audience's countdown to the show: shown until the show starts, above check-in once it's open
const waitRoomOn = (joined) => !joined && (!config.joinOpen || !showStarted());
// Once check-in opens it's just the countdown above the check-in box (the poster is for before the night)
const cdOnly = (extra = '') => `<div class="poster-c cd-only">${posterCountdown(true)}${extra}</div>`;
const drawWaitRoom = () => drawPoster($('waitRoom'), config.feedbackOpen ? posterHtml(false, '', true) : config.joinOpen ? cdOnly() : posterHtml(true,
  `<p class="muted wait-note">Check-in opens at the show. Keep this page open: you'll check in here with the code on the big screen, then vote on every singer.</p>`));
function render() {
  document.body.classList.toggle('screen-mode', SCREEN);
  // The host's control page is the Live Dashboard; voters keep "Live Voting"
  const title = `The Voice UBCO 2027 | ${!SCREEN && isOwner() ? 'Live Dashboard' : 'Live Voting'}`;
  if (document.title !== title) document.title = title;
  if (SCREEN) {
    $('screen').hidden = false;
    document.querySelector('.wrap').hidden = true;
    return renderScreen();
  }
  const signedIn = !!user;
  const preview = isOwner() && formPreview;
  $('who').hidden = !signedIn;
  $('who').textContent = signedIn ? (isOwner() ? 'Host' : isJudge() ? 'Judge' : isSinger() ? 'Singer' : 'Audience') : '';
  renderViewAs();
  const vr = viewRole();
  if (vr) return renderPreview(vr);
  $('viewBanner').hidden = true;
  // Who's signed in: Google photo, name and email (same as the Family Feud page)
  $('me').hidden = !signedIn;
  const meKey = signedIn ? `${user.uid}|${user.photoURL}|${user.displayName}|${user.email}` : '';
  if ($('me')._key !== meKey) {
    $('me')._key = meKey;
    $('me').title = signedIn ? `Signed in as ${user.email || user.displayName || ''}` : '';
    $('me').innerHTML = signedIn ? `${user.photoURL ? `<img src="${esc(user.photoURL)}" alt="" referrerpolicy="no-referrer">` : ''}<span class="me-text"><b>${esc(user.displayName || user.email || 'Signed in')}</b>${user.displayName && user.email ? `<span>${esc(user.email)}</span>` : ''}</span>` : '';
  }
  showPageVersion();
  $('signOut').hidden = !signedIn;
  $('welcome').hidden = signedIn;
  if (!signedIn) drawWelcomeCountdown();
  $('host').hidden = !isOwner() || preview;
  $('judge').hidden = !isJudge();
  const singerRole = signedIn && isSinger();
  const audienceRole = signedIn && !isOwner() && !isJudge() && !singerRole && singerDoc !== undefined;
  const formOpen = singerRole && myDetails !== undefined && (!myDetails || editingDetails);
  // After the show (feedback form open): someone who checked in sees only the feedback card; anyone else, just the logos
  const fbAfter = audienceRole && !!config.feedbackOpen;
  // Before the host opens check-in, the audience just sees a countdown to the show
  const waiting = audienceRole && myJoin === null && (fbAfter || waitRoomOn(false));
  $('join').hidden = !(audienceRole && myJoin === null) || !config.joinOpen || fbAfter;
  if (!$('join').hidden) drawPhoneNote();
  $('waitRoom').hidden = !waiting;
  if (waiting) drawWaitRoom();
  drawFeedback(isOwner() ? '' : isJudge() ? 'judge' : singerRole ? 'singer' : audienceRole && myJoin ? 'audience' : '');
  // After the show (feedback form open), a singer gets just the feedback card and their result: no tabs
  const singerAfter = singerRole && !!myDetails && !preview && !editingDetails && !!config.feedbackOpen;
  const tab = drawSingerChrome(singerRole && !!myDetails && !preview && !singerAfter);
  drawSingerResult(singerAfter ? myPid() : '', myResult);
  const roleOrder = drawRoleTabs(!preview && isJudge() ? 'judge' : audienceRole && !fbAfter ? 'audience' : '');
  if (roleOrder) { $('join').hidden = true; $('waitRoom').hidden = true; $('judge').hidden = true; }
  drawShowOrder(roleOrder || (singerRole && !!myDetails && !preview && !singerAfter && tab === 'order'));
  $('audience').hidden = roleOrder || singerAfter || !((audienceRole && myJoin && !fbAfter) || (singerRole && myDetails && tab === 'vote'));
  $('singerForm').hidden = !(formOpen || preview);
  drawSingerNotes(singerRole && !!myDetails && !preview && !singerAfter);
  if (preview) renderSingerForm();
  else if (isOwner()) renderHost();
  else if (roleOrder) { /* the show order is drawn above */ }
  else if (isJudge()) renderJudge();
  else if (formOpen) renderSingerForm();
  else if (singerAfter) { /* the result card is drawn above */ }
  else if ((audienceRole && myJoin && !fbAfter) || (singerRole && myDetails && tab === 'vote')) renderAudienceStage();
  fitStatLabels();
}

// ---- host: "View as" picker and the preview it draws
function renderViewAs() {
  const sel = $('viewAs');
  sel.hidden = !isOwner();
  $('who').hidden = !user || isOwner();
  if (!isOwner()) return;
  // Drop a judge or singer who's been removed since
  if ((viewRole() === 'judge' && !judges().some((j) => j.email === viewId())) || (viewRole() === 'singer' && !perfById(viewId()))) viewAs = '';
  const opt = (v, label) => `<option value="${esc(v)}"${v === viewAs ? ' selected' : ''}>${esc(label)}</option>`;
  const html = `${opt('', 'Host')}${opt('audience', 'Audience')}
    ${judges().length ? `<optgroup label="Judge">${judges().map((j) => opt(`judge:${j.email}`, `Judge: ${j.name || j.email}`)).join('')}</optgroup>` : ''}
    ${performers().length ? `<optgroup label="Singer">${performers().map((p) => opt(`singer:${p.id}`, `Singer: ${p.name}`)).join('')}</optgroup>` : ''}`;
  if (sel._html !== html) { sel._html = html; sel.innerHTML = html; }
  sel.value = viewAs;
  fitViewAs();
}
// A <select> is as wide as its longest option; make it fit the one showing instead
function fitViewAs() {
  const sel = $('viewAs');
  const label = sel.selectedOptions[0]?.text || '';
  if (sel.hidden || sel._fit === label) return;
  const cs = getComputedStyle(sel);
  const ctx = (fitViewAs.c ||= document.createElement('canvas').getContext('2d'));
  ctx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
  sel.style.width = `${Math.ceil(ctx.measureText(label).width + pad + 2)}px`;
  sel._fit = label;
}
document.fonts?.ready.then(() => { $('viewAs')._fit = null; fitViewAs(); }); // measure again with the real font
$('viewAs').addEventListener('change', (e) => {
  viewAs = e.target.value;
  previewVotes = {}; pendingVote = null; dirtyScores.clear();
  myDetails = undefined; editingDetails = false; orderTab = false; formHighlight = new Set(); $('sform')._for = null; watchViewPhotos('');
  $('judgeList')._sig = null;
  notice('');
  render();
  scrollTo(0, 0);
});
function renderPreview(vr) {
  const name = vr === 'judge' ? judgeName() : vr === 'singer' ? perfById(viewId())?.name : '';
  $('viewBanner').hidden = false;
  $('viewBanner').innerHTML = `<span>Viewing as <b>${esc(vr === 'audience' ? 'an audience member' : `${vr} ${name}`)}</b>. It follows the live show; ${vr === 'judge' ? `scores and notes you change here save for real, as ${esc(name || 'this judge')}` : vr === 'audience' ? 'your votes and comments here save for real and count like anyone else’s' : `votes and comments save for real as your own (the same ones as View as: Audience), and details you change save to ${esc(name || 'this singer')}’s sign-up`}.</span> <button class="btn sm" type="button" id="viewBack">Back to host</button>`;
  $('welcome').hidden = true;
  $('host').hidden = true;
  $('join').hidden = true;
  $('waitRoom').hidden = true;
  $('singerResult').hidden = true;
  drawFeedback(vr, true);
  if (vr === 'audience') { // like a real audience member: check in with the code first (Check out in the banner to try it again)
    const joined = audience.some((a) => a.id === user.uid), waiting = waitRoomOn(joined);
    if (joined) $('viewBanner').querySelector('span').insertAdjacentHTML('afterend', ' <button class="btn sm" type="button" id="viewCheckOut">Check out</button>');
    drawSingerChrome(false); drawSingerNotes(false);
    $('singerForm').hidden = true; $('judge').hidden = true;
    if (config.feedbackOpen) { drawRoleTabs(''); drawShowOrder(false); $('audience').hidden = true; return; } // after the show: just the feedback card
    const order = drawRoleTabs('audience');
    drawShowOrder(order);
    if (order) { $('audience').hidden = true; return; }
    $('join').hidden = joined || !config.joinOpen;
    if (!$('join').hidden) drawPhoneNote();
    if (!joined && !$('joinName').value) $('joinName').value = localStorage.getItem('voice-name') || user.displayName || '';
    $('waitRoom').hidden = !waiting;
    if (waiting) drawWaitRoom();
    $('audience').hidden = !joined;
    if (joined) renderAudienceStage();
    return;
  }
  if (vr === 'singer') { // the singer's own page, and what's changed here saves for real
    const pid = viewId();
    myDetails = singerDetails[pid] ?? null;
    watchViewPhotos(pid);
    const formOpen = !myDetails || editingDetails, after = !formOpen && !!config.feedbackOpen;
    const tab = drawSingerChrome(!!myDetails && !after);
    drawRoleTabs('');
    drawShowOrder(!!myDetails && !after && tab === 'order');
    drawSingerNotes(!!myDetails && !after);
    $('judge').hidden = true;
    $('singerForm').hidden = !formOpen;
    $('audience').hidden = formOpen || after || tab !== 'vote';
    // The host sees what this singer will: their place from the ranking now
    const actId = perfById(pid)?.captain || pid, ranked = ranking(), i = ranked.findIndex((r) => r.p.id === actId);
    drawSingerResult(after ? pid : '', i < 0 ? null : { place: i + 1, of: ranked.length, score: ranked[i].s.final });
    if (after) return;
    if (formOpen) renderSingerForm();
    else if (tab === 'vote') renderAudienceStage();
    return;
  }
  $('singerForm').hidden = true;
  drawSingerChrome(false); drawSingerNotes(false);
  const order = drawRoleTabs(vr === 'judge' ? 'judge' : '');
  drawShowOrder(order);
  $('judge').hidden = vr !== 'judge' || order;
  $('audience').hidden = vr === 'judge';
  if (order) return;
  if (vr === 'judge') renderJudge();
  else renderAudienceStage();
}
$('viewBanner').addEventListener('click', async (e) => {
  if (e.target.id === 'viewCheckOut') { // View as Audience: undo the host's check-in, to try checking in with the code again
    e.target.disabled = true;
    try { await fs.deleteDoc(fs.doc(db, 'voiceAudience', user.uid)); notice('Checked out. Check in again with the code on the big screen (your votes are kept).', '', 5000); } catch (err) { notice(`Couldn't check out: ${esc(err.code || err.message)}`, 'err'); }
    return;
  }
  if (e.target.id !== 'viewBack') return;
  $('viewAs').value = '';
  $('viewAs').dispatchEvent(new Event('change'));
});

// Render at most a few times a second while votes pour in
let renderQueued = false;
function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; render(); clampScroll(); }, 150);
}
// When the page gets shorter while you're scrolled down (voting closes, a tab switch), iPhones keep the old scroll
// position and show empty space under the footer: bring it back to the real bottom
function clampScroll() {
  requestAnimationFrame(() => {
    const max = Math.max(0, document.documentElement.scrollHeight - innerHeight);
    if (scrollY > max + 1) scrollTo(0, max);
  });
}

// ---------------------------------------------------------------- rotating venue code (host)
const rotating = () => isOwner() && !!config.joinOpen && secret?.rotate !== false && !!secret?.code;
const rotateLeftMs = () => Math.max(0, (secret?.codeSetAt?.toMillis?.() ?? 0) + ROTATE_MS_FN() - Date.now());
let rotatingNow = false, rotateRetryAt = 0;
// Both the host page and the big screen may be open; a transaction makes sure only one of them changes the code.
async function rotateCode(force = false) {
  if (rotatingNow || (!force && Date.now() < rotateRetryAt)) return;
  rotatingNow = true;
  try {
    await fs.runTransaction(db, async (tx) => {
      const ref = fs.doc(db, 'voice', 'secret');
      const cur = (await tx.get(ref)).data() || {};
      const age = Date.now() - (cur.codeSetAt?.toMillis?.() ?? 0);
      if (!force && cur.code && age < ROTATE_MS_FN() - 500) return; // someone else just changed it
      const now = Date.now();
      tx.set(ref, {
        code: newCode(), codeSetAt: fs.Timestamp.fromMillis(now),
        prevCode: cur.code || '', prevUntil: fs.Timestamp.fromMillis(now + GRACE_MS_FN()),
      }, { merge: true });
    });
  } catch (err) { rotateRetryAt = Date.now() + 30000; fail("Couldn't change the code")(err); } // wait before trying again
  rotatingNow = false;
}

let closing = false;
function tick() {
  for (const el of document.querySelectorAll('[data-break-ends]')) { const t = breakEndsText(); if (el.textContent !== t) el.textContent = t; }
  if (live.phase === 'intermission') {
    const t = resumeText(), c = resumeClock();
    for (const el of document.querySelectorAll('[data-resume]')) if (el.textContent !== t) el.textContent = t;
    for (const el of document.querySelectorAll('[data-resume-clock]')) el.textContent = c;
  }
  if (rotating()) {
    const left = rotateLeftMs();
    for (const el of document.querySelectorAll('[data-rotate]')) el.textContent = `${Math.ceil(left / 1000)}s`;
    for (const el of document.querySelectorAll('[data-rotate-bar]')) el.style.width = `${(left / ROTATE_MS_FN()) * 100}%`;
    if (left === 0) rotateCode();
  }
  const t = countdownText();
  for (const el of document.querySelectorAll('[data-countdown]')) el.textContent = t;
  if (onCycle() && isOwner() && $('screen')._cycle !== cycleNow().id) scheduleRender();
  if (!SCREEN) syncSlideSeg();
  const sm = showMs(), cds = document.querySelectorAll('[data-show-cd]');
  if (sm) for (const el of document.querySelectorAll('[data-show-words]')) { if (sm <= Date.now()) scheduleRender(); else el.textContent = L.untilWords(sm, Date.now()); }
  if (sm && cds.length) {
    // Each counts to its own time (the doors, then the show); once it's reached, a redraw moves it on
    for (const el of cds) {
      const to = Number(el.dataset.to) || sm;
      if (to <= Date.now()) { scheduleRender(); break; }
      el.textContent = untilText(to);
    }
  }
  if (live.phase === 'voting' && live.endsAt && secondsLeft() === 0) {
    // The host's control page closes voting when the timer runs out
    if (isOwner() && !SCREEN && !closing) { closing = true; closeVoting().finally(() => { closing = false; }); }
    for (const b of document.querySelectorAll('button[data-vote]')) b.disabled = true;
  }
  if (onTiebreak() && live.tiebreak.open && live.endsAt && secondsLeft() === 0) { // the tiebreaker's timer ran out
    if (isOwner() && !SCREEN && !closing) { closing = true; setLive({ tiebreak: { ...live.tiebreak, open: false, closedAt: fs.Timestamp.now() }, endsAt: null }).finally(() => { closing = false; }); }
    for (const b of document.querySelectorAll('button[data-tb-pick]')) b.disabled = true;
  }
}
setInterval(tick, 250);

// "Back to top" in the bottom right corner once you've scrolled down (not on the big screen)
const toTop = Object.assign(document.createElement('button'), { type: 'button', className: 'to-top', hidden: true, title: 'Back to top', innerHTML: '↑<span class="sr-only">Back to top</span>' });
document.body.append(toTop);
toTop.addEventListener('click', () => scrollTo({ top: 0, behavior: 'smooth' }));
addEventListener('scroll', () => { const on = !SCREEN && scrollY > 500; if (toTop.hidden === on) toTop.hidden = !on; }, { passive: true });

// ---------------------------------------------------------------- sign-in + listeners
function signIn() {
  authApi.signInWithPopup(authObj, new authApi.GoogleAuthProvider()).catch((e) => {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) {
      sessionStorage.setItem('voice-redirect', '1');
      return authApi.signInWithRedirect(authObj, new authApi.GoogleAuthProvider());
    }
    if (e.code !== 'auth/popup-closed-by-user') notice(esc(e.message), 'err');
  });
}

let usingCopy = false; // this device keeps a copy of the show data (see keepCopy)
let role = null;
function listenForRole() {
  const next = !user ? null : isOwner() ? 'owner' : isJudge() ? 'judge' : singerDoc === undefined || judgeDoc === undefined ? 'pending' : isSinger() ? `singer:${singerDoc.pid}` : 'audience';
  if (next === role) return;
  role = next;
  // A host's device never uses the saved copy (see keepCopy): remember it, and start again without the copy
  if (role === 'owner' && !SCREEN && !localStorage.getItem('voice-host')) { localStorage.setItem('voice-host', '1'); if (usingCopy) { location.reload(); return; } }
  stops.forEach((s) => s());
  stops = [];
  audience = []; votes = []; jscores = []; tvotes = []; feedback = []; fbDone = undefined; fbExpanded = false; myTb = {}; tbState = null; secret = null; myJoin = undefined; myVotes = {}; myScores = {};
  singerAccess = []; singerAccessLoaded = false; singerAccessErr = ''; judgeAccess = []; judgeAccessLoaded = false; singerDetails = {}; myDetails = undefined; editingDetails = false; notes = []; formHighlight = new Set();
  for (const k of Object.keys(myPhotos)) delete myPhotos[k];
  $('sform')._for = null;
  const on = (ref, fn, what) => stops.push(fs.onSnapshot(ref, fn, fail(`Couldn't load ${what}`)));
  // Has this person already sent the feedback form? (Not the host: their "View as" is a preview that saves nothing.)
  if (role && role !== 'owner' && role !== 'pending') stops.push(fs.onSnapshot(fs.doc(db, 'voiceFeedbackDone', user.uid),
    (s) => { fbDone = s.exists() ? true : null; scheduleRender(); }, () => { fbDone = null; scheduleRender(); }));
  if (role === 'owner') {
    on(fs.doc(db, 'voice', 'secret'), (s) => {
      const song = secret?.winnerSong?.url;
      secret = s.data() || null;
      if (song !== secret?.winnerSong?.url) { if (!SCREEN) redrawSetup(); maybeWinnerSong(); }
      // First time: make a venue code
      if (!secret?.code && !SCREEN) rotateCode(true);
      scheduleRender();
    }, 'the venue code');
    on(fs.collection(db, 'voiceAudience'), (s) => { audience = s.docs.map((d) => ({ id: d.id, ...d.data() })); scheduleRender(); }, 'the audience');
    on(fs.collection(db, 'voiceVotes'), (s) => { votes = s.docs.map((d) => d.data()); scheduleRender(); }, 'votes');
    on(fs.collection(db, 'voiceJudgeScores'), (s) => { jscores = s.docs.map((d) => d.data()); scheduleRender(); }, 'judge scores');
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceTiebreakVotes'), (s) => { tvotes = s.docs.map((d) => d.data()); scheduleRender(); }, () => {}));
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceFeedback'), (s) => { feedback = s.docs.map((d) => d.data()); scheduleRender(); }, () => {}));
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceSingerAccess'), (s) => {
      singerAccess = s.docs.map((d) => ({ email: d.id, ...d.data() }));
      singerAccessLoaded = true; singerAccessErr = '';
      // A draft started before the emails arrived: fill them in now, so saving doesn't drop them
      for (const p of draft?.performers || []) if (p.email === undefined) p.email = singerEmailFor(p.id);
      syncLineup(); redrawSetup(); scheduleRender();
    }, (err) => { singerAccessErr = err.code || err.message; redrawSetup(); }));
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceJudgeAccess'), (s) => {
      judgeAccess = s.docs.map((d) => ({ email: d.id, ...d.data() }));
      judgeAccessLoaded = true;
      // A draft started before the emails arrived: fill them in now, so saving doesn't drop them
      for (const j of draft?.judges || []) if (!j.email) j.email = judgeAccess.find((a) => a.id === j.id)?.email || '';
      maybeMoveJudgeEmails(); redrawSetup(); scheduleRender();
    }, () => {}));
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceSingers'), (s) => {
      const before = singerDetails;
      singerDetails = Object.fromEntries(s.docs.map((d) => [d.id, d.data()]));
      if (syncDraft(before)) draftDirty = true;
      syncLineup(); maybeTrackCmd(); syncTeamSongs(); redrawSetup(); scheduleRender();
    }, () => {}));
    stops.push(fs.onSnapshot(fs.collection(db, 'voiceNotes'), (s) => {
      notes = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      redrawSetup(); scheduleRender();
    }, () => {}));
    if (SCREEN) loadQr().then(() => { $('screen')._html = null; render(); });
  } else if (role === 'judge') {
    // By email, so scores the host entered for this judge show up too (the newest one counts)
    on(fs.query(fs.collection(db, 'voiceJudgeScores'), fs.where('email', '==', myEmail())), (s) => {
      myScores = newestByPid(s.docs.map((d) => d.data()));
      scheduleRender();
    }, 'your scores');
  } else if (role?.startsWith('singer:')) {
    const pid = singerDoc.pid;
    on(fs.doc(db, 'voiceSingers', pid), (s) => { myDetails = s.exists() ? s.data() : null; scheduleRender(); }, 'your details');
    stops.push(fs.onSnapshot(fs.query(fs.collection(db, 'voiceNotes'), fs.where('pid', '==', pid)), (s) => {
      notes = s.docs.map((d) => ({ id: d.id, ...d.data() }));
      scheduleRender();
    }, () => {}));
    for (const n of SINGER_PHOTOS) on(fs.doc(db, 'voiceSingerPhotos', `${pid}-${n}`), (s) => { myPhotos[n] = s.data()?.data || ''; drawMyPhotos(); }, 'your photos');
    // After the show: their place and score (a teammate reads their captain's)
    const actId = singerDoc?.captain || pid;
    stops.push(fs.onSnapshot(fs.doc(db, 'voiceSingerResults', actId), (s) => { myResult = s.exists() ? s.data() : null; scheduleRender(); }, () => {}));
    on(fs.query(fs.collection(db, 'voiceVotes'), fs.where('uid', '==', user.uid)), (s) => {
      myVotes = Object.fromEntries(s.docs.map((d) => [d.data().pid, d.data().score]));
      myComments = Object.fromEntries(s.docs.map((d) => [d.data().pid, d.data().comment || '']));
      scheduleRender();
    }, 'your votes');
    stops.push(fs.onSnapshot(fs.query(fs.collection(db, 'voiceTiebreakVotes'), fs.where('uid', '==', user.uid)), (s) => {
      myTb = Object.fromEntries(s.docs.map((d) => [d.data().tb, d.data().pid])); scheduleRender();
    }, () => {}));
  } else if (role === 'audience') {
    on(fs.doc(db, 'voiceAudience', user.uid), (s) => {
      myJoin = s.exists() ? s.data() : null;
      if (myJoin === null) {
        $('joinName').value ||= localStorage.getItem('voice-name') || user.displayName || '';
        $('joinCode').value ||= (params.get('code') || '').toUpperCase();
      }
      scheduleRender();
    }, 'your check-in');
    on(fs.query(fs.collection(db, 'voiceVotes'), fs.where('uid', '==', user.uid)), (s) => {
      myVotes = Object.fromEntries(s.docs.map((d) => [d.data().pid, d.data().score]));
      myComments = Object.fromEntries(s.docs.map((d) => [d.data().pid, d.data().comment || '']));
      scheduleRender();
    }, 'your votes');
    stops.push(fs.onSnapshot(fs.query(fs.collection(db, 'voiceTiebreakVotes'), fs.where('uid', '==', user.uid)), (s) => {
      myTb = Object.fromEntries(s.docs.map((d) => [d.data().tb, d.data().pid])); scheduleRender();
    }, () => {}));
  }
}

(async () => {
  const [{ initializeApp }, firestore, auth] = await Promise.all([
    import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-firestore.js`), import(`${SDK}/firebase-auth.js`)]);
  fs = firestore;
  authApi = auth;
  const app = initializeApp(firebaseConfig);
  fbApp = app;
  // Phones keep a copy of the show data, so a reload draws straight away from it and updates a moment later. Not the
  // big screen or a host's device (they act on what they see, e.g. closing voting when time's up, so never on an old
  // copy), and not in local tests.
  const keepCopy = usingCopy = !SCREEN && !params.has('emulator') && !localStorage.getItem('voice-host');
  try {
    db = keepCopy ? fs.initializeFirestore(app, { localCache: fs.persistentLocalCache({ tabManager: fs.persistentMultipleTabManager() }) }) : fs.getFirestore(app);
  } catch { db = fs.getFirestore(app); usingCopy = false; }
  authObj = auth.getAuth(app);
  // Local testing against the Firebase emulators: add ?emulator to the URL
  if (params.has('emulator')) {
    // Tests running side by side each have their own emulators: &fsPort= and &authPort= say which
    fs.connectFirestoreEmulator(db, '127.0.0.1', Number(params.get('fsPort')) || 8080);
    auth.connectAuthEmulator(authObj, `http://127.0.0.1:${Number(params.get('authPort')) || 9099}`, { disableWarnings: true });
    window.voiceTestSignIn = (email, password) => auth.signInWithEmailAndPassword(authObj, email, password);
    window.voiceTestAudio = () => ({ track: { src: trackPlayer.getAttribute('src') || '', paused: trackPlayer.paused, time: trackPlayer.currentTime, volume: trackPlayer._gain ? trackPlayer._gain.gain.value : trackPlayer.volume /* the gain node when there is one */ }, levels: Object.fromEntries([...levels].filter(([k]) => !k.startsWith('data:'))) });
  }

  fs.onSnapshot(fs.doc(db, 'voice', 'config'), (s) => { config = s.data() || {}; listenForRole(); maybeMoveJudgeEmails(); maybeWalkon(); syncLineup(); applyVolumes(); scheduleRender(); }, fail("Couldn't load the show"));
  fs.onSnapshot(fs.doc(db, 'voice', 'live'), (s) => { live = s.data() || {}; pendingVote = null; maybePlaySound(); maybeWalkon(); maybeWinnerSong(); maybeMusicCmd(); maybeKarafunCmd(); maybeTrackCmd(); scheduleRender(); }, fail("Couldn't load the stage"));

  // Only after a sign-in that went by redirect: asking otherwise loads Google's sign-in frame on every visit, which is
  // slow on phones
  if (sessionStorage.getItem('voice-redirect')) { sessionStorage.removeItem('voice-redirect'); auth.getRedirectResult(authObj).catch((e) => notice(esc(e.message), 'err')); }
  $('signIn').onclick = signIn;
  $('signOut').onclick = () => { if (confirm('Sign out?')) auth.signOut(authObj); };
  let warmStops = [];
  auth.onAuthStateChanged(authObj, (u) => {
    user = u;
    notice('');
    // Ask for this person's check-in and feedback straight away, alongside the singer/judge checks below, instead of
    // only once those answer: when the audience view then asks, they're already here (saves a round trip on load)
    warmStops.forEach((s) => s()); warmStops = [];
    if (u) for (const c of ['voiceAudience', 'voiceFeedbackDone']) warmStops.push(fs.onSnapshot(fs.doc(db, c, u.uid), () => {}, () => {}));
    hostStop?.(); hostStop = null; hostEmails = null; hostOk = false;
    clubStop?.(); clubStop = null; clubAdmins = null; clubRole = { owner: false, admin: false };
    // Is this person a singer the host added? (Anyone else is refused or finds nothing, which means "no".)
    singerStop?.(); singerStop = null; singerDoc = u && u.email ? undefined : null;
    if (u && u.email) singerStop = fs.onSnapshot(fs.doc(db, 'voiceSingerAccess', (u.email || '').toLowerCase()), (s) => {
      singerDoc = s.exists() ? s.data() : null; listenForRole(); render();
    }, () => { singerDoc = null; listenForRole(); render(); });
    // Is this person a judge? (Their own voiceJudgeAccess doc; anyone else is refused or finds nothing, which means "no".)
    judgeStop?.(); judgeStop = null; judgeDoc = u && u.email ? undefined : null;
    if (u && u.email) judgeStop = fs.onSnapshot(fs.doc(db, 'voiceJudgeAccess', (u.email || '').toLowerCase()), (s) => {
      judgeDoc = s.exists() ? s.data() : null; listenForRole(); render();
    }, () => { judgeDoc = null; listenForRole(); render(); });
    // Is this person the club site's owner or an admin? Anyone else is refused site/admins, which simply means "no".
    if (u) clubStop = fs.onSnapshot(fs.doc(db, 'site', 'admins'), (s) => {
      clubAdmins = s.exists() ? s.data() : {};
      clubRole = rolesOf(clubAdmins, u);
      hostOk = !isMainHost() && (hostEmails || []).includes(myEmail());
      listenForRole(); if (isOwner()) redrawSetup(); render();
    }, () => { clubAdmins = null; clubRole = { owner: false, admin: false }; listenForRole(); render(); });
    // Is this person one of the extra hosts? Anyone else is refused the list, which simply means "no".
    if (u) hostStop = fs.onSnapshot(fs.doc(db, 'voice', 'hosts'), (s) => {
      hostEmails = s.data()?.emails || [];
      hostOk = !isMainHost() && hostEmails.includes(myEmail());
      listenForRole(); if (isOwner()) redrawSetup(); render();
    }, () => { hostEmails = null; hostOk = false; listenForRole(); render(); });
    listenForRole();
    render();
  });
})().catch((e) => notice(`Couldn't load: ${esc(e.message)}`, 'err'));
