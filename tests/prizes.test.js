// The prizes set in the event form and shown on the Prize pool slide (events/prize-logic.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../events/prize-logic.js';

const pic = 'data:image/webp;base64,AAAA';

test('best performance: a line per place; best dressed isn\'t on that slide', () => {
  const ev = { prizes: { performance: true, bestDressed: true, performanceList: [{ name: ' Speaker ' }, { name: 'Gift card', pic }, { name: 'Mug' }], bestDressedList: [{ name: 'Hoodie' }] } };
  assert.deepEqual(P.prizeLines(ev, 'performance').map((x) => [x.label, x.name, x.tone]), [['1st', 'Speaker', 1], ['2nd', 'Gift card', 2], ['3rd', 'Mug', 3]]);
  assert.deepEqual(P.prizeLines(ev, 'bestDressed'), [{ name: 'Hoodie', pic: '', tone: '', label: '' }]);
});
test('more than one best dressed prize says which is which', () => {
  assert.deepEqual(P.prizeLines({ prizes: { bestDressed: true, bestDressedList: [{ name: 'A' }, { name: 'B' }] } }, 'bestDressed').map((x) => x.label), ['1st', '2nd']);
});
test('events with no prizes typed in', () => {
  assert.deepEqual(P.prizeLines({ prizes: { performance: true } }, 'performance'), [{ label: 'Best performance', name: '', pic: '', tone: '' }]);
  assert.deepEqual(P.prizeLines({ prizes: { bestDressed: true } }, 'bestDressed'), []); // the heading and "Voted by you" still show
  assert.deepEqual(P.prizeLines({}, 'performance'), []);
});
test('empty rows, bad pictures and too many are left out when saving', () => {
  const c = P.cleanPrizes({ performance: true, performanceList: [{ name: '' }, { name: 'A', pic: 'javascript:x' }, { pic }, null] });
  assert.deepEqual(c, { performance: true, bestDressed: false, performanceList: [{ name: 'A', pic: '' }, { name: '', pic }], bestDressedList: [] });
  assert.equal(P.cleanPrizes({ performanceList: Array(30).fill({ name: 'x' }) }).performanceList.length, P.MAX_PRIZES);
});
test('pictures that would not fit in the event are caught before saving', () => {
  const big = { name: 'x', pic: `data:image/png;base64,${'A'.repeat(P.PIC_MAX - 30)}` };
  assert.deepEqual(P.prizeProblems({ performanceList: Array(3).fill(big), bestDressedList: [big] }), []);
  assert.equal(P.prizeProblems({ performanceList: Array(10).fill(big) }).length, 1);
});
