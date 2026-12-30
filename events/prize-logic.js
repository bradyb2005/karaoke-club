// The prizes at an event, set in the event form and shown on the big screen's Prize pool slide. Nothing here reads the
// page or the database. Tests: tests/prizes.test.js
// clubEvents/{eid}.prizes { performance: bool, bestDressed: bool, performanceList: [{ name, pic }], bestDressedList: [...] }:
// each list is in order (1st place first). pic: a small picture's data URL, or ''.
export const GROUPS = [
  { key: 'performance', list: 'performanceList', title: 'Best performance', rows: 3 },
  { key: 'bestDressed', list: 'bestDressedList', title: 'Best dressed', rows: 1 },
];
export const MAX_PRIZES = 10, NAME_MAX = 60;
export const PIC_MAX = 45000, PICS_MAX = 400000; // characters: one picture, and all of an event's (its document holds 1 MB, logo included)
export const blankRows = (n) => Array.from({ length: n }, () => ({ name: '', pic: '' }));

const okPic = (p) => (typeof p === 'string' && /^data:image\/(png|jpeg|webp);base64,/.test(p) && p.length <= PIC_MAX ? p : '');
const cleanList = (list) => (Array.isArray(list) ? list : []).map((x) => ({ name: String(x?.name ?? '').trim().slice(0, NAME_MAX), pic: okPic(x?.pic) }))
  .filter((x) => x.name || x.pic).slice(0, MAX_PRIZES);
// What's saved: rows left empty are dropped
export const cleanPrizes = (p = {}) => ({ performance: !!p?.performance, bestDressed: !!p?.bestDressed,
  performanceList: cleanList(p?.performanceList), bestDressedList: cleanList(p?.bestDressedList) });
export function prizeProblems(p) {
  const c = cleanPrizes(p), size = GROUPS.reduce((s, g) => s + c[g.list].reduce((n, x) => n + x.pic.length, 0), 0);
  return size > PICS_MAX ? ['The prize pictures are too big together. Remove one or two.'] : [];
}
export const ordinal = (n) => `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
// A slide's lines, laid out like The Voice's: "1st: JBL Speaker", … key: 'performance' or 'bestDressed' (a slide each).
// label: '' for the only best dressed prize (the slide's heading says it). tone colours the line (1, 2, 3: gold, silver, bronze).
export function prizeLines(ev, key) {
  const c = cleanPrizes(ev?.prizes), g = GROUPS.find((x) => x.key === key), list = c[g.list];
  if (!c[key]) return [];
  if (!list.length) return key === 'performance' ? [{ label: g.title, name: '', pic: '', tone: '' }] : [];
  return list.map((x, i) => ({ ...x, tone: i < 3 && (list.length > 1 || key === 'performance') ? i + 1 : '',
    label: list.length > 1 ? ordinal(i + 1) : key === 'performance' ? g.title : '' }));
}
