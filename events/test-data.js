// Test data for any event, like The Voice's Setup → Reset → Load test data: pretend guests, songs, votes, judges'
// scores and feedback for one of four points in the night. Host page → Setup → Test data (night.js loadTest).
// Everything made here is marked: check-ins and votes use test-… ids, songs and feedback have test: true, so
// "Put my setup back" removes exactly this and nothing real. Pure: tested in tests/test-data.test.js.
import * as Q from './queue-logic.js?v=7';
import * as V from './vote-logic.js?v=5';

export const TEST_STATES = [
  ['before', 'Before the show', 'No test guests yet, requests closed, the big screen on the pre-show slides'],
  ['preshow', 'Pre-show', '24 test guests checked in, requests open with 10 songs waiting, nobody on stage yet'],
  ['mid', 'Mid-show', 'Started an hour ago: 14 songs sung and voted on (two tied exactly near the top), the one on stage has its voting closed, 8 more waiting'],
  ['after', 'After the show', 'Everyone has sung, the results finale finished, the feedback form open with answers in'],
];
const FIRST = ['Alex', 'Sam', 'Jordan', 'Taylor', 'Riley', 'Casey', 'Morgan', 'Jamie', 'Avery', 'Quinn', 'Charlie', 'Drew', 'Skyler', 'Rowan', 'Emerson',
  'Harper', 'Kai', 'Reese', 'Sage', 'Parker', 'Blake', 'Cameron', 'Dakota', 'Ellis', 'Finley', 'Hayden', 'Jesse', 'Logan', 'Marley', 'Remy'];
const LAST = ['Test', 'Testerson', 'Sample', 'Demo', 'Mockingbird', 'Pretend', 'Example', 'Trial'];
export const TEST_SONGS = [
  ['Mr. Brightside', 'The Killers'], ['Bohemian Rhapsody', 'Queen'], ['Dancing Queen', 'ABBA'], ['Wannabe', 'Spice Girls'],
  ["Don't Stop Believin'", 'Journey'], ['Toxic', 'Britney Spears'], ['Shallow', 'Lady Gaga & Bradley Cooper'], ['Africa', 'Toto'],
  ['Valerie', 'Amy Winehouse'], ['Rolling in the Deep', 'Adele'], ['Livin\' on a Prayer', 'Bon Jovi'], ['I Want It That Way', 'Backstreet Boys'],
  ['Teenage Dream', 'Katy Perry'], ['Uptown Funk', 'Bruno Mars'], ['Sweet Caroline', 'Neil Diamond'], ['Hey Ya!', 'OutKast'],
  ['Since U Been Gone', 'Kelly Clarkson'], ['Total Eclipse of the Heart', 'Bonnie Tyler'], ['Take On Me', 'a-ha'], ['Bad Romance', 'Lady Gaga'],
  ['Mamma Mia', 'ABBA'], ['Somebody to Love', 'Queen'], ['Wonderwall', 'Oasis'], ['Girls Just Want to Have Fun', 'Cyndi Lauper'],
];
export const isTestId = (uid) => typeof uid === 'string' && uid.startsWith('test-');

// state: one of TEST_STATES' ids. now: ms. ev: the event. judges: V.cleanJudges(ev.judges). rand: () => [0, 1).
// taken: request ids already in the queue (real songs keep their place: a test song with the same id is skipped).
// Returns { checkins, requests, votes, scores, feedback, live, reveal, feedbackOpen }: times are ms.
export function buildTestData({ state, now, ev = {}, judges = [], rand = Math.random, taken = new Set(), testAnswers = () => ({}) }) {
  const voting = !!ev.prizes?.performance, min = 60000;
  const n = { before: 0, preshow: 24, mid: 30, after: 30 }[state] ?? 0;
  const startAt = state === 'mid' ? now - 60 * min : state === 'after' ? now - 150 * min : now + 30 * min;
  const checkins = Array.from({ length: n }, (_, i) => ({
    uid: `test-${String(i + 1).padStart(2, '0')}${Math.floor(rand() * 1e6).toString(36)}`,
    first: FIRST[i % FIRST.length], last: LAST[Math.floor(rand() * LAST.length)],
    at: (state === 'preshow' ? now - 40 * min : startAt - 30 * min) + Math.floor((i / Math.max(1, n)) * 35 * min),
  }));
  const songs = TEST_SONGS.map(([song, artist]) => ({ id: Q.songKey(song, artist), song, artist })).filter((s) => !taken.has(s.id));
  const sungN = { mid: 14, after: Math.min(18, songs.length) }[state] || 0, nowN = state === 'mid' ? 1 : 0;
  const waitN = { preshow: 10, mid: 8 }[state] || 0;
  const requests = songs.slice(0, Math.min(songs.length, sungN + nowN + waitN)).map((s, i) => {
    const h = checkins[i % checkins.length], at = Math.max(h.at, startAt - 20 * min) + i * min;
    const r = { ...s, performers: [h.uid], names: [`${h.first} ${h.last[0]}.`], at, status: 'queued', test: true };
    if (i < sungN) Object.assign(r, { status: 'sung', startedAt: startAt + i * 4 * min, sungAt: startAt + (i + 1) * 4 * min - 30000 });
    else if (i < sungN + nowN) Object.assign(r, { status: 'now', startedAt: startAt + i * 4 * min });
    return r;
  });
  if (state === 'mid' && requests[1]) { // a duet among the songs waiting, as nights have
    const w = requests.find((r) => r.status === 'queued'), h = checkins[checkins.length - 1];
    if (w && h && !w.performers.includes(h.uid)) { w.performers.push(h.uid); w.names.push(`${h.first} ${h.last[0]}.`); }
  }
  // Every sung (and on-stage) solo song is voted on: the guests who aren't singing it vote
  const onStage = requests.filter((r) => r.status === 'sung' || r.status === 'now'), voted = voting ? onStage.map((r) => r.id) : [];
  const votes = [], scores = [];
  if (voting) {
    const tie = [onStage[1]?.id, onStage[2]?.id].filter(Boolean); // two tied exactly, near the top: the same votes and scores
    const votersOf = (r) => checkins.filter((h) => !r.performers.includes(h.uid));
    const k = Math.min(...onStage.filter((r) => tie.includes(r.id)).map((r) => votersOf(r).length));
    onStage.forEach((r) => {
      const t = tie.length === 2 && tie.includes(r.id), lean = 5 + Math.floor(rand() * 4), at = r.startedAt + 3 * min;
      const who = t ? votersOf(r).slice(0, k) : votersOf(r);
      who.forEach((h, j) => votes.push({ rid: r.id, uid: h.uid, at, score: t ? [10, 9, 9, 8][j % 4] : Math.max(1, Math.min(10, lean + Math.round((rand() - 0.5) * 4))) }));
      judges.forEach((jd, x) => scores.push({ rid: r.id, jid: jd.id, uid: 'test', note: '', at, score: t ? 9 - (x % 2) : Math.max(1, Math.min(10, lean + Math.round((rand() - 0.5) * 3))) }));
    });
  }
  const cur = requests.find((r) => r.status === 'now');
  const live = {
    before: { section: 'preshow', preshow: true, requestsOpen: false },
    preshow: { section: 'preshow', preshow: true, requestsOpen: true },
    mid: { section: 'show', preshow: false, requestsOpen: true, ...(cur && voting ? { vote: { rid: cur.id, open: false, endsAt: null, at: cur.startedAt + 3 * min } } : {}) },
    after: { section: 'show', preshow: false, requestsOpen: false },
  }[state] || {};
  live.voted = voted;
  let reveal = null;
  if (state === 'after' && voting) {
    const voters = new Set(checkins.map((h) => h.uid));
    const scoreOf = (rid) => V.scoreFor(rid, { votes, scores, judges, voting: ev.voting, voters });
    const ranked = V.ranking(voted, requests, scoreOf);
    const places = V.revealPlaces(ranked), top = ranked.filter((x) => x.s.final != null).slice(0, 10).map((x) => x.r.id);
    if (places.length) {
      reveal = { places, top, slides: ev.slides?.finale || V.FINALE_ORDER, dressed: null, dressedName: '' };
      live.reveal = { on: true, step: Math.max(0, V.revealSteps(reveal).length - 1), shown: 0, music: null };
    }
  }
  const feedback = state === 'after' ? Array.from({ length: 12 }, () => ({ answers: testAnswers(rand), test: true })) : [];
  return { checkins, requests, votes, scores, feedback, live, reveal, feedbackOpen: state === 'after' };
}
