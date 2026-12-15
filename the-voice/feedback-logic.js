// The Voice UBCO: the feedback form the hosts open after the results finale. Anonymous: answers are saved with the
// person's role (audience, singer or judge) and nothing that says who they are. Questions are in misc/voice-feedback-draft.md.
// Pure functions, tested in tests/voice-feedback.test.js.

export const FB_ROLES = ['audience', 'singer', 'judge'];
export const ROLE_LABEL = { audience: 'Audience', singer: 'Singers', judge: 'Judges' };
const SHORT = 500, LONG = 2000;
const pickOf = (...pairs) => pairs.map(([value, label]) => ({ value, label }));
const ENOUGH = pickOf(['less', 'Not enough'], ['right', 'Just right'], ['more', 'Too much']);

// type: scale (0-10 with words at each end), choice (one), multi (any), text (one line), long (a box)
// follow: shown tucked under the question before it. Every answer is optional except "required".
export const SECTIONS = [
  { role: 'all', questions: [
    { id: 'overall', type: 'scale', label: 'Overall, how was the show?', lo: 'Terrible', hi: 'Amazing', required: true },
    { id: 'best', type: 'text', label: 'What was the best part of the night?' },
    { id: 'change', type: 'text', label: "What's one thing we should change or improve?" },
    { id: 'length', type: 'choice', label: 'The length of the show felt…', options: pickOf(['short', 'Too short'], ['right', 'Just right'], ['long', 'Too long']) },
    { id: 'lengthWhy', type: 'text', label: 'Why?', follow: true },
    { id: 'comfort', type: 'scale', label: 'How were the food, drinks, and other accommodations?', lo: 'Poor', hi: 'Excellent' },
    { id: 'comfortNote', type: 'text', label: 'Anything we should add or change?', follow: true },
    { id: 'heard', type: 'multi', label: 'How did you hear about the show?', hint: 'Pick any',
      options: pickOf(['instagram', 'Instagram'], ['friend', 'A friend'], ['posters', 'Posters'], ['member', 'Karaoke Club member'], ['events', 'UBCO / SUO events'], ['other', 'Other']) },
    { id: 'weight', type: 'choice', label: 'The audience counted as one judge. That felt…',
      options: pickOf(['less', 'Audience should count less'], ['right', 'Just right'], ['more', 'Audience should count more']) },
  ] },
  { role: 'audience', questions: [
    { id: 'voting', type: 'scale', label: 'The live voting experience was…', lo: 'Frustrating', hi: 'Easy' },
    { id: 'voteTime', type: 'choice', label: 'The voting time we gave the audience was…', options: ENOUGH },
    { id: 'breaks', type: 'choice', label: 'The intermissions were…', options: pickOf(['less', 'Not enough'], ['right', 'Just right'], ['more', 'Too many']) },
  ] },
  { role: 'singer', questions: [
    { id: 'info', type: 'scale', label: 'How clear was the info before the show?', hint: 'Rules, schedule, etc.', lo: 'Very unclear', hi: 'Very clear' },
    { id: 'signup', type: 'scale', label: 'The sign-up form and backing track upload were…', lo: 'Frustrating', hi: 'Easy' },
    { id: 'signupNote', type: 'text', label: 'Anything that went wrong?', follow: true },
    { id: 'stage', type: 'scale', label: 'On stage, could you hear yourself and your track well?', lo: 'Not at all', hi: 'Perfectly' },
    { id: 'fair', type: 'choice', label: 'Did the judging feel fair?', options: pickOf(['yes', 'Yes'], ['mostly', 'Mostly'], ['no', 'Not really']) },
    { id: 'fairWhy', type: 'text', label: 'Why?', follow: true },
    { id: 'prizes', type: 'text', label: 'What prize(s) would you suggest the Karaoke Club gives away in the future?' },
  ] },
  { role: 'judge', questions: [
    { id: 'scoring', type: 'scale', label: 'Scoring online was…', lo: 'Frustrating', hi: 'Easy' },
    { id: 'scoringNote', type: 'text', label: 'Anything awkward?', follow: true },
    { id: 'judgeTime', type: 'choice', label: 'Did you have enough time to score each singer?', options: ENOUGH },
    { id: 'briefed', type: 'scale', label: 'How well briefed did you feel before the show?', hint: 'Criteria, schedule, how scoring works', lo: 'Not at all', hi: 'Fully' },
    { id: 'format', type: 'text', label: 'What should we change about the judging criteria or format?' },
    { id: 'again', type: 'choice', label: 'Would you judge again?', options: pickOf(['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']) },
  ] },
  { role: 'last', questions: [
    { id: 'other', type: 'long', label: "Anything else you'd like to tell us?" },
  ] },
];
export const ALL_QUESTIONS = SECTIONS.flatMap((s) => s.questions);
export const FB_KEYS = ALL_QUESTIONS.map((q) => q.id);
export const maxLen = (q) => (q.type === 'long' ? LONG : SHORT);

// Everyone's questions, then their role's, then the last one
export const questionsFor = (role) => SECTIONS.filter((s) => s.role === 'all' || s.role === role || s.role === 'last').flatMap((s) => s.questions);

// The form's raw values (strings; a list for "pick any") -> { answers, missing }. Empty answers are left out,
// numbers become whole numbers 0-10, choices must be one of the options, text is trimmed and cut to its limit.
export function cleanAnswers(role, raw = {}) {
  const answers = {}, missing = [];
  for (const q of questionsFor(role)) {
    const v = raw[q.id];
    if (q.type === 'scale') {
      const n = Number(v);
      if (v !== '' && v != null && Number.isInteger(n) && n >= 0 && n <= 10) answers[q.id] = n;
    } else if (q.type === 'choice') {
      if (q.options.some((o) => o.value === v)) answers[q.id] = v;
    } else if (q.type === 'multi') {
      const list = [...new Set([v ?? []].flat())].filter((x) => q.options.some((o) => o.value === x));
      if (list.length) answers[q.id] = list;
    } else {
      const t = String(v ?? '').trim().slice(0, maxLen(q));
      if (t) answers[q.id] = t;
    }
    if (q.required && !(q.id in answers)) missing.push(q.id);
  }
  return { answers, missing };
}

// The host's summary. list: [{ role, answers }]. For each question asked of that role: how many answered, and
// scale: average and how many gave each 0-10; choice / multi: a count per option; text: every answer.
export function summarize(list, role = '') {
  const rows = role ? list.filter((f) => f.role === role) : list;
  // Everyone ('') shows only the questions everyone was asked
  const qs = role ? questionsFor(role) : SECTIONS.filter((s) => s.role === 'all' || s.role === 'last').flatMap((s) => s.questions);
  return qs.map((q) => {
    const got = rows.map((f) => f.answers?.[q.id]).filter((v) => v != null && v !== '');
    const out = { q, n: got.length };
    if (q.type === 'scale') {
      out.counts = Array(11).fill(0);
      for (const v of got) if (Number.isInteger(v) && v >= 0 && v <= 10) out.counts[v]++;
      out.avg = got.length ? got.reduce((a, v) => a + v, 0) / got.length : null;
    } else if (q.type === 'choice' || q.type === 'multi') {
      out.counts = Object.fromEntries(q.options.map((o) => [o.value, 0]));
      for (const v of got) for (const x of [v].flat()) if (x in out.counts) out.counts[x]++;
    } else out.texts = got.map(String);
    return out;
  });
}

// One row per answer sheet: role, then every question (choices as their words). For the host's CSV download.
export function feedbackRows(list) {
  const label = (q, v) => (q.options ? [v].flat().map((x) => q.options.find((o) => o.value === x)?.label ?? x).join('; ') : v);
  return [['Role', ...ALL_QUESTIONS.map((q) => (q.follow ? `${q.label} (${ALL_QUESTIONS[ALL_QUESTIONS.indexOf(q) - 1].id})` : q.label))],
    ...list.map((f) => [ROLE_LABEL[f.role] || f.role, ...ALL_QUESTIONS.map((q) => (f.answers?.[q.id] == null ? '' : label(q, f.answers[q.id])))])];
}

// Test data: a pretend answer sheet for a role (rand: () => 0..1, so tests can pass their own)
export function testAnswers(role, rand = Math.random) {
  const raw = {};
  const lean = 6 + Math.floor(rand() * 5); // mostly happy
  for (const q of questionsFor(role)) {
    if (!q.required && rand() < 0.25) continue; // some questions skipped
    if (q.type === 'scale') raw[q.id] = String(Math.max(0, Math.min(10, lean + Math.round((rand() - 0.5) * 4))));
    else if (q.type === 'choice') raw[q.id] = q.options[Math.min(q.options.length - 1, Math.floor(rand() * q.options.length))].value;
    else if (q.type === 'multi') raw[q.id] = q.options.filter(() => rand() < 0.35).map((o) => o.value);
    else if (rand() < 0.5) raw[q.id] = TEST_TEXT[Math.floor(rand() * TEST_TEXT.length)];
  }
  return cleanAnswers(role, raw).answers;
}
const TEST_TEXT = ['Loved it, great night!', 'The sound was a bit loud at the back.', 'More snacks please.', 'The big screen looked amazing.',
  'Started a little late.', 'Gift cards for the winners?', 'The duo was my favourite.', 'Bring it back next year!'];
