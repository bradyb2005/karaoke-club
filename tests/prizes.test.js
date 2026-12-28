// The prizes set in the event form and shown on the Prize pool slide (events/prize-logic.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../events/prize-logic.js';

const pic = 'data:image/webp;base64,AAAA';

test('three best performance prizes and one best dressed', () => {
  const g = P.prizeGroups({ prizes: { performance: true, bestDressed: true, performanceList: [{ name: ' Speaker ' }, { name: 'Gift card', pic }, { name: 'Mug' }], bestDressedList: [{ name: 'Hoodie' }] } });
  assert.deepEqual(g.map((x) => x.title), ['Best performance', 'Best dressed']);
  assert.deepEqual(g[0].prizes.map((x) => [x.place, x.name]), [['1st', 'Speaker'], ['2nd', 'Gift card'], ['3rd', 'Mug']]);
  assert.deepEqual(g[1].prizes, [{ name: 'Hoodie', pic: '', n: 1, place: '' }]); // only one: nothing to rank
});
test('events saved before prizes had names still show what there is to win', () => {
  assert.deepEqual(P.prizeGroups({ prizes: { performance: true, bestDressed: false } }), [{ key: 'performance', title: 'Best performance', prizes: [] }]);
  assert.deepEqual(P.prizeGroups({}), []);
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
