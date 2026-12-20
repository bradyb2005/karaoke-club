// The feedback form after a karaoke night (phase 4 piece 3).
//   Guests: on the event's page, once a host opens it, everyone who checked in (and the judges) gets a "How was the
//   night?" card that opens into the event's questions. Anonymous: clubEvents/{eid}/feedback/{auto} { answers, at } has
//   nothing that says who sent it; clubEvents/{eid}/feedbackDone/{uid} only says that person has answered (once each).
//   Organizers who aren't checked in see it as a preview that saves nothing.
//   Hosts: #host/ID's Feedback tab opens and closes it (the event's feedbackOpen) and sums up the answers.
// The questions: the event form's Feedback form panel (events.js), or the defaults (feedback-logic.js).
import * as FE from './feedback-logic.js?v=2';
import { toCsv } from '../the-voice/feedback-logic.js?v=4';
import { questionHtml, readAnswers, saveDraft, restoreDraft, dropDraft, summaryCard, downloadCsv } from '../the-voice/feedback-ui.js?v=2';

// ---- guests, on the event's page. c: { fs, db, esc, user, organizer, eid, ev, box, toast }
export async function feedbackCard({ fs, db, esc, user, organizer, eid, ev, box, toast }) {
  if (!box) return;
  box.innerHTML = '';
  if (!ev.feedbackOpen || ev.format === 'voice') return;
  if (!user) {
    box.innerHTML = `<div class="night-card fb-card"><div class="fb-invite"><div><b>How was the night?</b><span class="muted">Sign in with the account you checked in with to tell us. It's anonymous.</span></div>
      <button class="cta" data-a="signin">Sign in with Google</button></div></div>`;
    return;
  }
  const [here, judge, done] = await Promise.all([
    fs.getDoc(fs.doc(db, 'clubEvents', eid, 'checkins', user.uid)).then((d) => d.exists()).catch(() => false),
    user.email ? fs.getDoc(fs.doc(db, 'clubEvents', eid, 'judges', user.email.toLowerCase())).then((d) => d.exists()).catch(() => false) : false,
    fs.getDoc(fs.doc(db, 'clubEvents', eid, 'feedbackDone', user.uid)).then((d) => d.exists()).catch(() => false),
  ]);
  const preview = !here && !judge;
  if (preview && !organizer) return; // only people who were there
  const qs = FE.questionsOf(ev), key = `ev-fb-${eid}-${user.uid}`;
  let open = false, sent = done && !preview, msg = '';
  const form = () => box.querySelector('form.fb-form');
  function draw() {
    box.innerHTML = `<div class="night-card fb-card${open && !sent ? ' fb-open' : ''}">${sent ? '<p class="fb-thanks">✓ Thanks for your feedback! 💛</p>'
      : open ? `<form class="fb-form" novalidate><h2>How was ${esc(ev.name || 'the night')}? 🎤</h2>
          <p class="muted">It takes about 2 minutes and helps us make the next one even better.</p>
          <p class="fb-anon"><b>It's anonymous.</b> Your name and email are not saved with your answers. Skip any question you like${qs.some((q) => q.required) ? ' (the ones with * are needed)' : ''}.</p>
          ${qs.map((q) => questionHtml(q, esc, { preview })).join('')}
          <p class="night-msg" role="status">${esc(msg)}</p>
          <div class="row"><button class="cta" type="submit">Send feedback</button><button class="linkish" type="button" data-fb="later">Later</button></div>
          ${preview ? '<p class="muted small">Preview: you didn\'t check in to this event, so sending checks the answers but saves nothing.</p>' : ''}</form>`
      : `<div class="fb-invite"><div><b>How was the night?</b><span class="muted">Tell us in about 2 minutes. It's anonymous.</span></div>
          <button class="cta" type="button" data-fb="open">Give feedback</button></div>`}</div>`;
    if (open && !preview) restoreDraft(key, form());
  }
  box.oninput = box.onchange = () => { if (!preview) saveDraft(key, form()); };
  box.onclick = (e) => {
    const b = e.target.closest('[data-fb]');
    if (!b) return;
    if (!preview) saveDraft(key, form());
    open = b.dataset.fb === 'open'; msg = '';
    draw();
    if (open) box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  box.onsubmit = async (e) => {
    e.preventDefault();
    const fm = form(), { answers, missing } = FE.cleanAnswers(ev, readAnswers(fm, qs)), say = (t) => { fm.querySelector('.night-msg').textContent = t; };
    if (missing.length) {
      say(FE.missingText(ev, missing));
      fm.querySelector(`[name="${missing[0]}"]`)?.closest('.fb-q')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (preview) { toast(`Preview: that would send ${Object.keys(answers).length} answer${Object.keys(answers).length === 1 ? '' : 's'}. Nothing was saved.`); return; }
    const btn = fm.querySelector('button[type="submit"]');
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      // The answers (no name, email or user id) and "this person has answered" go together, so each person answers once
      const b = fs.writeBatch(db);
      b.set(fs.doc(fs.collection(db, 'clubEvents', eid, 'feedback')), { answers, at: fs.serverTimestamp() });
      b.set(fs.doc(db, 'clubEvents', eid, 'feedbackDone', user.uid), { done: true });
      await b.commit();
      dropDraft(key);
      sent = true; open = false;
      draw();
    } catch (err) {
      btn.disabled = false; btn.textContent = 'Send feedback';
      say(/permission/.test(err.code || '') ? "That didn't go through: the form may have closed, or you've sent it already." : `Couldn't send: ${err.code || err.message}. Try again.`);
    }
  };
  draw();
}

// ---- hosts: #host/ID's Feedback tab. list: the answer sheets [{ answers, at }]
export function hostTabHtml({ ev, list, esc, eid }) {
  const sum = FE.summarize(ev, list), own = Array.isArray(ev.feedback) && ev.feedback.length;
  return `<section class="panel"><h2>Feedback form</h2>
    <p class="hint">${ev.feedbackOpen ? 'Open: checked-in guests (and judges) see a “How was the night?” card on the event page, even after tonight. Anyone who had the page open reloads to see it.' : 'Open it at the end of the night: checked-in guests (and judges) then see it on the event page. It stays there until you close it.'}
      It's anonymous, and each person can send it once. ${own ? 'This event has its own questions' : 'It uses the default questions'}: <a href="#edit/${encodeURIComponent(eid)}">change them in the event form</a>.</p>
    <div class="row"><button class="btn ${ev.feedbackOpen ? '' : 'primary'}" data-h="fbopen">${ev.feedbackOpen ? 'Close the feedback form' : '📝 Open the feedback form'}</button>
      ${list.length ? '<button class="btn sm" data-h="fbcsv">Download CSV</button>' : ''}
      ${ev.testing ? '<button class="btn sm launch" data-h="fbtest" title="Pretend guests send answers">Add test answers</button>' : ''}</div></section>
    ${list.length ? `<p class="muted">${list.length} answer sheet${list.length === 1 ? '' : 's'}</p><div class="fb-grid">${sum.map((x) => summaryCard(x, esc)).join('')}</div>`
      : `<p class="muted">No feedback yet.${ev.feedbackOpen ? '' : ' Answers show up here once the form is open and people send it.'}</p>`}`;
}
export const csvFor = (ev, list) => downloadCsv(toCsv(FE.csvRows(ev, list)), `${String(ev.name || 'event').replace(/[^\w-]+/g, '-').toLowerCase()}-feedback.csv`);
export const testSheets = (ev, n) => Array.from({ length: n }, () => FE.testAnswers(ev));
