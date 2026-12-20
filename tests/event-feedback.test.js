// Feedback after a karaoke night (events/feedback-logic.js), the editable questions (the-voice/feedback-logic.js) and
// the Firestore rules that guard the answers
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from '../the-voice/feedback-logic.js';
import * as E from '../events/feedback-logic.js';

const RULES = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
const block = (from) => RULES.slice(RULES.indexOf(from), RULES.indexOf('\n    }', RULES.indexOf(from)));

test('an event without its own questions uses the defaults; the overall rating is required', () => {
  const qs = E.questionsOf({});
  assert.equal(qs[0].id, 'overall');
  assert.ok(qs[0].required);
  assert.equal(qs.at(-1).id, 'other');
  assert.deepEqual(E.questionsOf({ feedback: [] }), qs, 'an empty list means the defaults');
  assert.equal(new Set(qs.map((q) => q.id)).size, qs.length);
  assert.deepEqual(E.cleanAnswers({}, {}).missing, ['overall']);
  assert.match(E.missingText({}, ['overall']), /Overall, how was the night/);
  const { answers } = E.cleanAnswers({}, { overall: '9', wait: 'none', heard: ['friend', 'nope'], best: '  The duets ', requests: '11' });
  assert.deepEqual(answers, { overall: 9, wait: 'none', heard: ['friend'], best: 'The duets' });
});

test('an event with its own questions: answers are cleaned against them', () => {
  const ev = { feedback: [
    { id: 'fun', type: 'scale', label: 'Fun?', lo: 'Meh', hi: 'Wow', required: true },
    { id: 'snack', type: 'choice', label: 'Best snack', options: [{ value: 'chips', label: 'Chips' }, { value: 'pop', label: 'Popcorn' }] },
  ] };
  assert.deepEqual(E.questionsOf(ev).map((q) => q.id), ['fun', 'snack']);
  assert.deepEqual(E.cleanAnswers(ev, { fun: '4', snack: 'pop', overall: '9' }).answers, { fun: 4, snack: 'pop' }, 'questions not on the form are dropped');
  const sum = E.summarize(ev, [{ answers: { fun: 4, snack: 'pop' } }, { answers: { fun: 8 } }]);
  assert.equal(sum[0].avg, 6);
  assert.deepEqual(sum[1].counts, { chips: 0, pop: 1 });
  const rows = E.csvRows(ev, [{ answers: { fun: 4, snack: 'pop' } }]);
  assert.deepEqual(rows, [['Fun?', 'Best snack'], [4, 'Popcorn']], 'no Role column for events');
  assert.equal(F.toCsv(rows), '"Fun?","Best snack"\n"4","Popcorn"');
  const t = E.testAnswers(ev, () => 0.1);
  assert.ok(Number.isInteger(t.fun));
});

test('the event form saves nothing when the questions are the defaults', () => {
  assert.equal(E.feedbackToSave(structuredClone(E.DEFAULT_QUESTIONS)), null);
  assert.equal(E.feedbackToSave([]), null);
  const mine = structuredClone(E.questionsOf({}));
  mine[1].label = 'Best moment?';
  assert.equal(E.feedbackToSave(mine)[1].label, 'Best moment?');
});

test('questions edited on the site are cleaned: blank ones dropped, ids and option values unique, limits kept', () => {
  const qs = F.cleanQuestions([
    { id: 'a', type: 'text', label: '  First   one ', follow: true },
    { id: 'a', type: 'scale', label: 'Dup id', lo: '', hi: 'x'.repeat(99) },
    { type: 'nope', label: 'Unknown type' },
    { id: 'p', type: 'choice', label: 'Pick', options: [{ value: 'yes', label: 'Yes' }, { value: 'yes', label: 'Yes!' }, { label: 'Yes' }, { label: 'Ça va' }] },
    { id: 'q', type: 'multi', label: 'One option only', options: [{ label: 'Only' }] },
    { id: 'r', type: 'long', label: '' },
  ]);
  assert.deepEqual(qs.map((q) => q.label), ['First one', 'Dup id', 'Unknown type', 'Pick']);
  assert.equal(qs[0].follow, undefined, 'the first question can\'t be a follow-up');
  assert.equal(new Set(qs.map((q) => q.id)).size, 4);
  assert.equal(qs[1].lo, 'Not at all');
  assert.equal(qs[1].hi.length, F.Q_LIMITS.end);
  assert.equal(qs[2].type, 'text');
  assert.deepEqual(qs[3].options, [{ value: 'yes', label: 'Yes' }, { value: 'yes-2', label: 'Yes!' }, { value: 'ca-va', label: 'Ça va' }]);
  assert.equal(F.cleanQuestions(Array.from({ length: 60 }, (_, i) => ({ label: `Q${i}` }))).length, F.Q_LIMITS.questions);
  assert.deepEqual(F.cleanQuestions('nope'), []);
});

test('the editor: options from text keep their values, new ids, and what\'s wrong before saving', () => {
  const prev = [{ value: 'instagram', label: 'Instagram' }, { value: 'friend', label: 'A friend' }];
  assert.deepEqual(F.optionsFromText('A friend\n\n Instagram \nTikTok\nTikTok', prev),
    [{ value: 'friend', label: 'A friend' }, { value: 'instagram', label: 'Instagram' }, { value: 'tiktok', label: 'TikTok' }]);
  assert.equal(F.newQuestionId([{ id: 'q1' }, { id: 'q3' }]), 'q2');
  const probs = F.questionProblems([{ label: '' }, { type: 'choice', label: 'Pick', options: [{ label: 'One' }] }, { type: 'text', label: 'Fine' }]);
  assert.equal(probs.length, 2);
  assert.match(probs[0], /Question 1 has no question/);
  assert.match(probs[1], /Question 2 \(“Pick”\) needs at least 2 options/);
});

test('The Voice\'s functions still work without sections (its own questions)', () => {
  assert.deepEqual(F.questionsFor('judge'), F.questionsFor('judge', F.SECTIONS));
  assert.deepEqual(F.cleanQuestions(F.ALL_QUESTIONS), F.ALL_QUESTIONS, 'The Voice\'s questions are already clean');
});

test('Firestore rules: event feedback is anonymous, once each, only while open, and only from people who were there', () => {
  assert.match(RULES, /'song', 'feedback', 'feedbackOpen',/);
  assert.match(RULES, /d\.get\('feedback', \[\]\) is list && d\.get\('feedback', \[\]\)\.size\(\) <= 40 && d\.get\('feedbackOpen', false\) is bool/);
  const fb = block('match /clubEvents/{eid}/feedback/{id}');
  assert.match(fb, /allow read, write: if isClubOrganizer\(\);/);
  assert.match(fb, /\(checkedIn\(eid\) \|\| eventJudge\(eid\)\) && eventFeedbackOpen\(eid\)/);
  assert.match(fb, /keys\(\)\.hasOnly\(\['answers', 'at'\]\)/, 'nothing that says who sent it');
  assert.match(fb, /!exists\(eventFbDonePath\(eid\)\) && existsAfter\(eventFbDonePath\(eid\)\)/);
  const done = block('match /clubEvents/{eid}/feedbackDone/{uid}');
  assert.match(done, /allow get: if isSelf\(uid\);/);
  assert.match(done, /allow create: if isSelf\(uid\) && \(checkedIn\(eid\) \|\| eventJudge\(eid\)\) && eventFeedbackOpen\(eid\)/);
  assert.match(done, /hasOnly\(\['done'\]\) && request\.resource\.data\.done == true/);
});
