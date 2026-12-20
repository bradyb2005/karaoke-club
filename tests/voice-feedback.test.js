// The Voice: the feedback form after the show (questions, cleaning answers, the host's summary, and the rules)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as F from '../the-voice/feedback-logic.js';

const RULES = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');

test('everyone gets the shared questions, then their role, then "Anything else?" last', () => {
  const ids = (role) => F.questionsFor(role).map((q) => q.id);
  assert.deepEqual(ids('audience').slice(0, 8), ['overall', 'best', 'change', 'length', 'lengthWhy', 'comfort', 'comfortNote', 'heard']);
  assert.deepEqual(ids('audience').slice(8), ['weight', 'voting', 'voteTime', 'breaks', 'other']);
  assert.ok(ids('singer').includes('prizes') && !ids('singer').includes('voting'));
  assert.ok(ids('judge').includes('weight') && ids('audience').includes('weight') && ids('singer').includes('weight') && !ids('judge').includes('prizes'));
  for (const r of F.FB_ROLES) assert.equal(ids(r).at(-1), 'other');
  assert.equal(new Set(F.FB_KEYS).size, F.FB_KEYS.length, 'question ids are unique');
  for (const q of F.ALL_QUESTIONS.filter((x) => x.type === 'scale')) assert.ok(q.lo && q.hi, `${q.id} has words at both ends`);
});

test('answers are cleaned: whole numbers 0-10, real options only, trimmed text, empty ones left out', () => {
  const { answers, missing } = F.cleanAnswers('audience', {
    overall: '8', best: '  The duo!  ', change: '', length: 'right', lengthWhy: '   ', comfort: '11', heard: ['instagram', 'hacker', 'instagram'],
    voting: '0', voteTime: 'forever', breaks: 'more', prizes: 'not an audience question', other: 'x'.repeat(5000),
  });
  assert.deepEqual(missing, []);
  assert.deepEqual(Object.keys(answers).sort(), ['best', 'breaks', 'heard', 'length', 'other', 'overall', 'voting']);
  assert.equal(answers.overall, 8);
  assert.equal(answers.voting, 0, '0 is an answer');
  assert.equal(answers.best, 'The duo!');
  assert.deepEqual(answers.heard, ['instagram']);
  assert.equal(answers.other.length, 2000);
  assert.deepEqual(F.cleanAnswers('judge', { overall: '' }).missing, ['overall'], 'the overall rating is required');
  assert.deepEqual(F.cleanAnswers('judge', { overall: '7.5' }).missing, ['overall'], 'no halves');
});

test("the host's summary: averages and counts per question, text answers listed, by role", () => {
  const list = [
    { role: 'audience', answers: { overall: 10, length: 'right', heard: ['instagram', 'friend'], best: 'Everything' } },
    { role: 'audience', answers: { overall: 6, length: 'long', heard: ['instagram'] } },
    { role: 'judge', answers: { overall: 9, weight: 'right' } },
  ];
  const all = F.summarize(list), get = (s, id) => s.find((x) => x.q.id === id);
  assert.equal(get(all, 'overall').n, 3);
  assert.equal(get(all, 'overall').avg, 25 / 3);
  assert.equal(get(all, 'overall').counts[10], 1);
  assert.deepEqual(get(all, 'heard').counts, { instagram: 2, friend: 1, posters: 0, member: 0, events: 0, other: 0 });
  assert.deepEqual(get(all, 'best').texts, ['Everything']);
  const aud = F.summarize(list, 'audience');
  assert.equal(get(aud, 'overall').avg, 8);
  assert.equal(get(aud, 'scoring'), undefined, 'judges-only questions are not in the audience summary');
  assert.equal(get(aud, 'weight').n, 0, 'everyone gets the audience-as-one-judge question');
  assert.equal(get(all, 'comfort').avg, null);
  assert.equal(get(all, 'weight').n, 1, 'the audience-as-one-judge question is for everyone');
  assert.equal(get(all, 'voting'), undefined, 'Everyone shows only the questions everyone was asked');
  assert.equal(get(all, 'scoring'), undefined);
  const rows = F.feedbackRows(list);
  assert.equal(rows[0][0], 'Role');
  assert.equal(rows.length, 4);
  assert.equal(rows[1][rows[0].indexOf('How did you hear about the show?')], 'Instagram; A friend');
});

test('test answers are valid answer sheets for each role', () => {
  let s = 1;
  const rand = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  for (const role of F.FB_ROLES) for (let i = 0; i < 20; i++) {
    const a = F.testAnswers(role, rand);
    assert.ok(Number.isInteger(a.overall));
    const keys = new Set(F.questionsFor(role).map((q) => q.id));
    for (const k of Object.keys(a)) assert.ok(keys.has(k), `${role}: ${k}`);
  }
});

test('Firestore rules: any questions (they\'re editable), a capped number of answers, and nothing that says who sent them', () => {
  const block = RULES.slice(RULES.indexOf('// Feedback form after the show'), RULES.indexOf('match /voiceFeedbackDone/'));
  assert.match(block, /function fbAnswersOk\(a\) \{ return a\.size\(\) <= 60; \}/);
  assert.ok(F.TOTAL_MAX <= 60, 'every question can be answered');
  assert.ok(F.ALL_QUESTIONS.length <= F.TOTAL_MAX);
  assert.match(block, /request\.resource\.data\.keys\(\)\.hasOnly\(\['role', 'answers', 'at'\]\)/, 'no uid or email saved with the answers');
  assert.match(block, /!exists\(fbDonePath\(\)\) && existsAfter\(fbDonePath\(\)\)/, 'once each');
});

test('questions edited on the Feedback tab: five parts in order, ids unique across them, the standard ones when nothing is saved', () => {
  assert.equal(F.cleanSections(null), F.SECTIONS);
  assert.equal(F.cleanSections([{ role: 'all', questions: [{ label: '' }] }]), F.SECTIONS, 'nothing left: the standard questions');
  assert.equal(F.sectionsToSave(structuredClone(F.SECTIONS)), null, 'unchanged: nothing saved');
  const s = F.cleanSections([
    { role: 'judge', questions: [{ id: 'fun', type: 'scale', label: 'Fun to judge?', lo: 'No', hi: 'Yes' }] },
    { role: 'all', questions: [{ id: 'fun', type: 'text', label: 'Fun?', required: true }, { id: 'x', type: 'choice', label: 'Bad pick', options: [{ label: 'Only one' }] }] },
    { role: 'hacker', questions: [{ label: 'Nope' }] },
  ]);
  assert.deepEqual(s.map((x) => x.role), F.SECTION_ROLES);
  assert.deepEqual(s.find((x) => x.role === 'all').questions.map((q) => q.id), ['fun']);
  assert.notEqual(s.find((x) => x.role === 'judge').questions[0].id, 'fun', 'a repeated id gets a new one');
  assert.deepEqual(F.questionsFor('judge', s).map((q) => q.label), ['Fun?', 'Fun to judge?']);
  assert.deepEqual(F.questionsFor('audience', s).map((q) => q.label), ['Fun?']);
  assert.deepEqual(F.cleanAnswers('audience', { fun: ' yes ' }, s).answers, { fun: 'yes' });
  assert.deepEqual(F.cleanAnswers('audience', {}, s).missing, ['fun']);
  assert.equal(F.sectionsToSave(s).length, 5);
  const many = F.cleanSections(F.SECTION_ROLES.map((role) => ({ role, questions: Array.from({ length: 40 }, (_, i) => ({ id: `${role}${i}`, label: `Q${i}` })) })));
  assert.equal(many.flatMap((x) => x.questions).length, F.TOTAL_MAX);
  assert.deepEqual(F.defaultSection('last').map((q) => q.id), ['other']);
});
