// The prizes set in the event form and shown on the Prize pool slide (events/prize-logic.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../events/prize-logic.js';

const pic = 'data:image/webp;base64,AAAA';

test('three best performance prizes, then best dressed, a line each', () => {
  const lines = P.prizeLines({ prizes: { performance: true, bestDressed: true, performanceList: [{ name: ' Speaker ' }, { name: 'Gift card', pic }, { name: 'Mug' }], bestDressedList: [{ name: 'Hoodie' }] } });
  assert.deepEqual(lines.map((x) => [x.label, x.name, x.tone]), [['1st', 'Speaker', 1], ['2nd', 'Gift card', 2], ['3rd', 'Mug', 3], ['Best dressed', 'Hoodie', '']]);
  assert.equal(lines[1].pic, pic);
});
test('more than one best dressed prize says which is which', () => {
  const two = { bestDressed: true, bestDressedList: [{ name: 'A' }, { name: 'B' }] };
  assert.deepEqual(P.prizeLines({ prizes: { ...two, performance: true, performanceList: [{ name: 'C' }] } }).map((x) => x.label), ['Best performance', 'Best dressed 1st', 'Best dressed 2nd']);
  assert.deepEqual(P.prizeLines({ prizes: two }).map((x) => x.label), ['1st', '2nd']);
});
test('events with no prizes typed in still show what there is to win', () => {
  assert.deepEqual(P.prizeLines({ prizes: { performance: true, bestDressed: false } }), [{ label: 'Best performance', name: '', pic: '', tone: '' }]);
  assert.deepEqual(P.prizeLines({}), []);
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
