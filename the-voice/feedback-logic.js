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
export const allQuestions = (sections = SECTIONS) => sections.flatMap((s) => s.questions);
export const ALL_QUESTIONS = allQuestions();
export const FB_KEYS = ALL_QUESTIONS.map((q) => q.id);
export const maxLen = (q) => (q.type === 'long' ? LONG : SHORT);

// Everyone's questions, then their role's, then the last one. sections: the questions in use (SECTIONS unless they
// were edited on the site; the event player passes one section, { role: 'all' }, of an event's questions).
export const questionsFor = (role, sections = SECTIONS) => sections.filter((s) => s.role === 'all' || s.role === role || s.role === 'last').flatMap((s) => s.questions);

// The form's raw values (strings; a list for "pick any") -> { answers, missing }. Empty answers are left out,
// numbers become whole numbers 0-10, choices must be one of the options, text is trimmed and cut to its limit.
export function cleanAnswers(role, raw = {}, sections = SECTIONS) {
  const answers = {}, missing = [];
  for (const q of questionsFor(role, sections)) {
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
export function summarize(list, role = '', sections = SECTIONS) {
  const rows = role ? list.filter((f) => f.role === role) : list;
  // Everyone ('') shows only the questions everyone was asked
  const qs = role ? questionsFor(role, sections) : sections.filter((s) => s.role === 'all' || s.role === 'last').flatMap((s) => s.questions);
  return qs.map((q) => {
    const got = rows.map((f) => f.answers?.[q.id]).filter((v) => v != null && v !== '');
    const out = { q, n: got.length };
    if (q.type === 'scale') {
      out.counts = Array(11).fill(0);
      for (const v of got) if (Number.isInteger(v) && v >= 0 && v <= 10) out.counts[v]++;
      const nums = got.filter((v) => typeof v === 'number');
      out.avg = nums.length ? nums.reduce((a, v) => a + v, 0) / nums.length : null;
    } else if (q.type === 'choice' || q.type === 'multi') {
      out.counts = Object.fromEntries(q.options.map((o) => [o.value, 0]));
      for (const v of got) for (const x of [v].flat()) if (x in out.counts) out.counts[x]++;
    } else out.texts = got.map(String);
    return out;
  });
}

// One row per answer sheet: role, then every question (choices as their words). For the host's CSV download.
// role: false leaves the Role column out (the event player's forms have no roles).
export function feedbackRows(list, sections = SECTIONS, { role = true } = {}) {
  const all = allQuestions(sections);
  const label = (q, v) => (q.options ? [v].flat().map((x) => q.options.find((o) => o.value === x)?.label ?? x).join('; ') : v);
  const head = all.map((q, i) => (q.follow && i ? `${q.label} (${all[i - 1].id})` : q.label));
  return [[...(role ? ['Role'] : []), ...head],
    ...list.map((f) => [...(role ? [ROLE_LABEL[f.role] || f.role] : []), ...all.map((q) => (f.answers?.[q.id] == null ? '' : label(q, f.answers[q.id])))])];
}
// A table of rows as CSV text (every cell quoted)
export const toCsv = (rows) => rows.map((row) => row.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');

// Test data: a pretend answer sheet for a role (rand: () => 0..1, so tests can pass their own)
export function testAnswers(role, rand = Math.random, sections = SECTIONS) {
  const raw = {};
  const lean = 6 + Math.floor(rand() * 5); // mostly happy
  for (const q of questionsFor(role, sections)) {
    if (!q.required && rand() < 0.25) continue; // some questions skipped
    if (q.type === 'scale') raw[q.id] = String(Math.max(0, Math.min(10, lean + Math.round((rand() - 0.5) * 4))));
    else if (q.type === 'choice') raw[q.id] = q.options[Math.min(q.options.length - 1, Math.floor(rand() * q.options.length))].value;
    else if (q.type === 'multi') raw[q.id] = q.options.filter(() => rand() < 0.35).map((o) => o.value);
    else if (rand() < 0.5) raw[q.id] = TEST_TEXT[Math.floor(rand() * TEST_TEXT.length)];
  }
  return cleanAnswers(role, raw, sections).answers;
}

// ---- Questions edited on the site (the event form; The Voice's Feedback tab) ----
// A question: { id, type, label, hint?, lo?, hi? (scale), options? [{ value, label }] (choice, multi), required?, follow? }
export const TYPES = [['scale', '0 to 10'], ['choice', 'Pick one'], ['multi', 'Pick any'], ['text', 'Short answer'], ['long', 'Long answer']];
export const Q_LIMITS = { questions: 40, label: 200, hint: 200, end: 40, options: 12, option: 80 };
const ID = /^[a-z][a-zA-Z0-9]{0,23}$/;
const VALUE = /^[a-z0-9][a-z0-9-]{0,29}$/;
const trimTo = (v, n) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const slug = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'option';
const unique = (base, taken) => { let v = base, n = 2; while (taken.has(v)) v = `${base}-${n++}`; taken.add(v); return v; };
// A new question's id: q1, q2… (the first not already used)
export function newQuestionId(list = []) {
  const ids = new Set(list.map((q) => q?.id));
  let n = 1;
  while (ids.has(`q${n}`)) n++;
  return `q${n}`;
}
// The options box (one per line) -> [{ value, label }]. An option that keeps its words keeps its value, so answers
// already in still count for it.
export function optionsFromText(text, prev = []) {
  const labels = [...new Set(String(text ?? '').split('\n').map((l) => trimTo(l, Q_LIMITS.option)).filter(Boolean))].slice(0, Q_LIMITS.options);
  const taken = new Set();
  return labels.map((label) => {
    const old = prev.find((o) => o.label === label && VALUE.test(o.value) && !taken.has(o.value));
    return { value: old ? unique(old.value, taken) : unique(slug(label), taken), label };
  });
}
// What's wrong with the questions as edited (shown before saving); cleanQuestions drops these
export function questionProblems(list = []) {
  const out = [];
  list.forEach((q, i) => {
    const name = `Question ${i + 1}${q?.label?.trim() ? ` (“${trimTo(q.label, 40)}”)` : ''}`;
    if (!String(q?.label ?? '').trim()) out.push(`${name} has no question written.`);
    else if ((q.type === 'choice' || q.type === 'multi') && (q.options || []).filter((o) => String(o?.label ?? '').trim()).length < 2) out.push(`${name} needs at least 2 options.`);
  });
  if (list.length > Q_LIMITS.questions) out.push(`That's more than ${Q_LIMITS.questions} questions.`);
  return out;
}
// Questions as saved: known types, words trimmed to their limits, unique ids and option values, at least 2 options for
// a pick, no "tucked under" on the first one. Blank questions are dropped.
export function cleanQuestions(list = []) {
  const out = [], ids = new Set();
  for (const q of Array.isArray(list) ? list : []) {
    if (out.length >= Q_LIMITS.questions) break;
    const type = TYPES.some(([t]) => t === q?.type) ? q.type : 'text', label = trimTo(q?.label, Q_LIMITS.label);
    if (!label) continue;
    const c = { id: ID.test(q.id) && !ids.has(q.id) ? q.id : newQuestionId([...ids].map((id) => ({ id }))), type, label };
    const hint = trimTo(q.hint, Q_LIMITS.hint);
    if (hint) c.hint = hint;
    if (type === 'scale') { c.lo = trimTo(q.lo, Q_LIMITS.end) || 'Not at all'; c.hi = trimTo(q.hi, Q_LIMITS.end) || 'Very'; }
    if (type === 'choice' || type === 'multi') {
      const taken = new Set(), seen = new Set();
      c.options = (Array.isArray(q.options) ? q.options : []).map((o) => ({ value: String(o?.value ?? ''), label: trimTo(o?.label, Q_LIMITS.option) }))
        .filter((o) => o.label && !seen.has(o.label) && seen.add(o.label)).slice(0, Q_LIMITS.options)
        .map((o) => ({ value: unique(VALUE.test(o.value) ? o.value : slug(o.label), taken), label: o.label }));
      if (c.options.length < 2) continue;
    }
    if (q.required) c.required = true;
    if (q.follow && out.length) c.follow = true;
    ids.add(c.id);
    out.push(c);
  }
  return out;
}
const TEST_TEXT = ['Loved it, great night!', 'The sound was a bit loud at the back.', 'More snacks please.', 'The big screen looked amazing.',
  'Started a little late.', 'Gift cards for the winners?', 'The duo was my favourite.', 'Bring it back next year!'];

// ---- The Voice's questions edited on the site (the host's Feedback tab): voice/config feedbackSections ----
export const SECTION_ROLES = ['all', ...FB_ROLES, 'last'];
export const SECTION_TITLE = { all: 'Everyone (first)', audience: 'The audience', singer: 'The singers', judge: 'The judges', last: 'Everyone (last)' };
export const TOTAL_MAX = 60; // questions in all, so one answer sheet stays small (the rules allow up to this many answers)
// Saved sections -> the sections in use: the five parts in order, each one's questions cleaned, ids unique across them
// all, at most TOTAL_MAX questions. Nothing saved (or nothing left) -> the standard questions (SECTIONS).
export function cleanSections(list) {
  if (!Array.isArray(list) || !list.length) return SECTIONS;
  const taken = new Set();
  let total = 0;
  const out = SECTION_ROLES.map((role) => {
    const qs = cleanQuestions(list.find((s) => s?.role === role)?.questions).slice(0, Math.max(0, TOTAL_MAX - total));
    total += qs.length;
    return { role, questions: qs.map((q) => { const id = taken.has(q.id) ? newQuestionId([...taken].map((x) => ({ id: x }))) : q.id; taken.add(id); return { ...q, id }; }) };
  });
  return total ? out : SECTIONS;
}
// What the Feedback tab saves: null when the questions are the standard ones
export function sectionsToSave(list) {
  const s = cleanSections(list);
  return s === SECTIONS || JSON.stringify(s) === JSON.stringify(cleanSections(SECTIONS)) ? null : s;
}
// The standard questions for one part (the editor's "Back to the default questions")
export const defaultSection = (role) => structuredClone(SECTIONS.find((s) => s.role === role)?.questions || []);
