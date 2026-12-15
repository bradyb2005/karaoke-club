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

test('Firestore rules accept every question and keep answers anonymous', () => {
  const block = RULES.slice(RULES.indexOf('// Feedback form after the show'), RULES.indexOf('match /voiceFeedbackDone/'));
  const allowed = [...block.match(/a\.keys\(\)\.hasOnly\(\[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(F.FB_KEYS.filter((k) => !allowed.includes(k)), [], 'add these to voiceFeedback in misc/firestore.rules (then republish)');
  assert.deepEqual(allowed.filter((k) => !F.FB_KEYS.includes(k)), [], 'questions in the rules that the form no longer has');
  assert.match(block, /request\.resource\.data\.keys\(\)\.hasOnly\(\['role', 'answers', 'at'\]\)/, 'no uid or email saved with the answers');
  for (const q of F.ALL_QUESTIONS) {
    const want = q.type === 'scale' ? `fbScale(a, '${q.id}')` : q.type === 'choice' ? `fbPick(a, '${q.id}', [` : q.type === 'multi' ? `fbMulti(a, '${q.id}', [` : `fbText(a, '${q.id}', ${F.maxLen(q)})`;
    assert.ok(block.includes(want), `rules check ${q.id}: ${want}`);
    if (q.options) {
      const opts = [...block.slice(block.indexOf(want)).match(/\[([^\]]*)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
      assert.deepEqual(opts, q.options.map((o) => o.value), `${q.id} options match`);
    }
  }
});
