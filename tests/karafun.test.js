// Event player phase 3b: KaraFun on the host's Mac (events/tools/karafun-helper.py) and what the pages do with it
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as Q from '../events/queue-logic.js';
import { parseSongList, findSong } from '../the-voice/form-logic.js';

const r = (id, extra = {}) => ({ id, song: `Song ${id}`, artist: 'Band', performers: ['u1'], names: ['Alex B.'], status: 'queued', ...extra });

test('Add all to KaraFun: the song on stage, then the queue in order, skipping songs already in KaraFun or on their way', () => {
  const order = [r('a'), r('b', { kf: 1 }), r('c', { names: ['Sam T.', 'Jo K.'] }), r('d')];
  const out = Q.toKaraFun(order, r('now'), new Set(['d']));
  assert.deepEqual(out.map((x) => x.id), ['now', 'a', 'c']);
  assert.deepEqual(out[2], { id: 'c', song: 'Song c', artist: 'Band', singer: 'Sam T. & Jo K.' });
  assert.deepEqual(Q.toKaraFun([], null).length, 0);
  assert.equal(Q.kfSinger({ names: ['x'.repeat(50), 'y'.repeat(50)] }).length, 60);
});

test('song lengths: read like KaraFun shows them, saved on requests, used for start times', () => {
  assert.equal(Q.parseLen('3:45'), 225);
  assert.equal(Q.parseLen(' 1:02:03 '), 3723);
  assert.equal(Q.parseLen('3:75'), 0);
  assert.equal(Q.parseLen('Queen'), 0);
  assert.equal(Q.fmtLen(225), '3:45');
  assert.equal(Q.fmtLen(0), '');
  const lens = Q.lensOf([r('a', { secs: 200 }), r('b'), r('c', { secs: 0 })]);
  assert.deepEqual(lens, { a: 200 });
  const t = Q.startTimes([r('a'), r('b')], { now: 0, lens });
  assert.deepEqual(t, [0, (200 + Q.CHANGEOVER_SECS) * 1000, (200 + Q.DEFAULT_SONG_SECS + 2 * Q.CHANGEOVER_SECS) * 1000]);
});

test('what gets saved to karafunSongs from a helper result', () => {
  assert.deepEqual(Q.songInfo({ kind: 'queue', ok: true, song: 'Creep', artist: 'Radiohead', title: 'Creep', secs: 238.4, community: false }),
    { song: 'Creep', artist: 'Radiohead', community: false, secs: 238 });
  assert.deepEqual(Q.songInfo({ kind: 'lookup', found: true, song: 'Obscure', artist: 'Indie', title: 'Obscure (Acoustic)', secs: 0, community: true }),
    { song: 'Obscure', artist: 'Indie', community: true, title: 'Obscure (Acoustic)' });
  assert.equal(Q.songInfo({ kind: 'lookup', found: false, song: 'Nope', artist: 'X' }), null);
  assert.equal(Q.songInfo({ kind: 'queue', ok: false, song: 'Creep', artist: 'Radiohead' }), null);
  assert.equal(Q.songInfo({ kind: 'queue', ok: true, song: 'Long', artist: 'X', secs: 99999 }).secs, undefined);
});

test('community finds join the song list (no doubles) and count as KaraFun songs; the download lists only them', () => {
  const list = parseSongList('Creep\tRadiohead\nHello\tAdele\n');
  const extra = [{ song: 'Creep', artist: 'Radiohead', community: false, secs: 238 }, { song: 'Obscure Song', artist: 'Indie Band', community: true }];
  const all = Q.mergeSongs(list, extra);
  assert.equal(all.length, 3);
  assert.equal(findSong(all, 'obscure song', 'Indie Band').community, true);
  assert.equal(Q.communityTxt([...extra, { song: 'abba\tsong', artist: 'ABBA', community: true }, { song: 'Obscure Song', artist: 'Indie Band', community: true }]),
    'abba song\tABBA\nObscure Song\tIndie Band\n');
  assert.equal(Q.communityTxt([]), '\n');
});

test('a guest song not in the list: look it up once, not if taken, not past 2 waiting, the form if KaraFun has none', () => {
  const lk = (id, by, status) => ({ id, by, status });
  assert.equal(Q.lookupStep({ key: 'k', reqs: [], lookups: [], uid: 'u' }), 'ask');
  assert.equal(Q.lookupStep({ key: 'k', reqs: [{ id: 'k' }], lookups: [], uid: 'u' }), 'taken');
  assert.equal(Q.lookupStep({ key: 'k', reqs: [], lookups: [lk('k', 'v', 'pending')], uid: 'u' }), 'taken');
  assert.equal(Q.lookupStep({ key: 'k', reqs: [], lookups: [lk('k', 'u', 'none')], uid: 'u' }), 'none');
  assert.equal(Q.lookupStep({ key: 'k', reqs: [], lookups: [lk('a', 'u', 'pending'), lk('b', 'u', 'pending')], uid: 'u' }), 'wait');
  assert.equal(Q.lookupStep({ key: 'k', reqs: [], lookups: [lk('a', 'u', 'pending'), lk('b', 'u', 'none')], uid: 'u' }), 'ask');
});

test('a finished lookup: found → a request that keeps the guest\'s place (their request time); else none, or taken', () => {
  const l = { id: 'k', song: 'Obscure', artist: 'Indie', performers: ['u', 'v'], names: ['A B.', 'C D.'], by: 'u', at: 123, status: 'pending' };
  assert.deepEqual(Q.lookupRequest(l, { found: true, secs: 201, community: true }, []), {
    status: 'added', req: { song: 'Obscure', artist: 'Indie', performers: ['u', 'v'], names: ['A B.', 'C D.'], by: 'u', at: 123, status: 'queued', community: true, secs: 201 } });
  assert.equal(Q.lookupRequest(l, { found: true }, []).req.secs, undefined);
  assert.deepEqual(Q.lookupRequest(l, { found: false }, []), { status: 'none' });
  assert.deepEqual(Q.lookupRequest(l, { found: true }, [{ id: 'k' }]), { status: 'taken' });
});

test('KaraFun order: the site wins; KaraFun\'s #1 stays while a song plays; songs added by hand go last', () => {
  const want = Q.kfWant([r('b', { kf: 1, names: ['Bo'] }), r('x'), r('c', { kf: 1, kfTitle: 'Song C (Remastered)', names: ['Cy'] })], r('a', { kf: 1, names: ['Al'] }));
  assert.deepEqual(want.map((w) => [w.id, w.title, w.singer]), [['a', 'Song a', 'Al'], ['b', 'Song b', 'Bo'], ['c', 'Song C (Remastered)', 'Cy']]);
  const row = (title, singer) => ({ title, artist: 'Band', singer });
  const rows = [row('Song b', 'Bo'), row('Hand added', 'Zed'), row('Song a', 'Al'), row('Song C', '')];
  assert.deepEqual(Q.kfMatch(want, rows), [2, 0, 3]); // Song C: no singer in KaraFun, but the only one with that title
  assert.deepEqual(Q.kfTarget(want, rows, false), [2, 0, 3, 1]);
  assert.deepEqual(Q.kfTarget(want, rows, true), [0, 2, 3, 1]); // Song b is playing: it stays #1
  const c = Q.kfCheck(want, { rows, playing: false });
  assert.equal(c.inOrder, false);
  assert.deepEqual(c.extra.map((x) => x.title), ['Hand added']);
  assert.deepEqual(Q.kfCheck(want, { rows: [rows[2], rows[0], rows[3], rows[1]], playing: false }).inOrder, true);
  const gone = Q.kfCheck(want, { rows: [rows[2], rows[3]] });
  assert.deepEqual([gone.inOrder, gone.missing.map((w) => w.id)], [true, ['b']]);
  // two songs with the same title: the singer decides
  const dup = [{ id: 'p', title: 'Hello', singer: 'Pat' }, { id: 'q', title: 'Hello', singer: 'Quinn' }];
  assert.deepEqual(Q.kfMatch(dup, [row('Hello', 'Quinn'), row('Hello', 'Pat')]), [1, 0]);
});

test('songs removed here (taken back, removed, cleared) come out of KaraFun; sung ones and ones never in KaraFun don\'t', () => {
  const before = Q.kfTracked([r('a', { kf: 1, names: ['Al'] }), r('b', { kf: 1, kfTitle: 'B (Remastered)', names: ['Bo'] }), r('c'), r('d', { kf: 1, status: 'sung' })]);
  assert.deepEqual([...before.keys()], ['a', 'b']);
  assert.deepEqual(Q.kfGone(before, [r('a', { kf: 1 }), r('d', { kf: 1, status: 'sung' })]), [{ id: 'b', title: 'B (Remastered)', singer: 'Bo' }]);
  assert.deepEqual(Q.kfGone(before, [r('a'), r('b')]), []);
  assert.deepEqual(Q.kfGone(new Map(), []), []);
});

test('KaraFun helper (Python): lengths go to the right row, lookups need the artist too, fake jobs report results', (t) => {
  const py = `
import importlib.util, json, sys, time, threading
sys.argv = ['x', '--fake']
spec = importlib.util.spec_from_file_location('kh', ${JSON.stringify(new URL('../events/tools/karafun-helper.py', import.meta.url).pathname)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
# kf_results gives every line: titles and the line under each (its sub)
c = [{'t': 'Shake It Off', 'sub': 'Community • Taylor Swift (x)', 'x': 100, 'y': 100},
     {'t': 'Community • Taylor Swift (x)', 'sub': 'Shake It Off', 'x': 100, 'y': 116},
     {'t': 'Shake It Off', 'sub': 'Karaoke · Taylor Swift', 'x': 100, 'y': 150},
     {'t': 'Karaoke · Taylor Swift', 'sub': 'Shake It Off (Live)', 'x': 100, 'y': 166},
     {'t': 'Shake It Off (Live)', 'sub': 'Karaoke · Someone Else', 'x': 100, 'y': 200},
     {'t': 'Karaoke · Someone Else', 'sub': '', 'x': 100, 'y': 216}]
m.attach_lengths(c, [(400, 108, 219), (400, 158, 242), (400, 207, 300)])
# KaraFun's two columns: each title takes the first length to its right on its row
g = [{'t': 'Bohemian Rhapsody', 'sub': 'Karaoke • Queen', 'x': 490, 'y': 276}, {'t': 'Karaoke • Queen', 'sub': 'Bohemian Rhapsody (45 edit)', 'x': 460, 'y': 301},
     {'t': 'Bohemian Rhapsody (45 edit)', 'sub': 'Karaoke • Queen', 'x': 1020, 'y': 276}, {'t': 'Karaoke • Queen', 'sub': 'Radio Ga Ga', 'x': 950, 'y': 301},
     {'t': 'Radio Ga Ga', 'sub': 'Karaoke • Queen', 'x': 950, 'y': 1170}, {'t': 'Karaoke • Queen', 'sub': '', 'x': 950, 'y': 1195}]
m.attach_lengths(g, [(713, 287, 362), (1205, 287, 298), (1205, 1181, 352)])
pick = m.NP.kf_pick(c, 'Shake It Off', 'Taylor Swift')
other = m.lookup_pick(c, 'Shake It Off', 'Someone Else')
none = m.lookup_pick([c[4], c[5]], 'Shake It Off', 'Taylor Swift')
# KaraFun's queue panel, as --dump showed it (the # and singer are text fields)
N = lambda role, v='', x=0, y=0, w=10, h=10: {'role': role, 'subrole': '', 'value': v, 'title': '', 'desc': '', 'x': x, 'y': y, 'w': w, 'h': h, 'el': None}
nodes = [N('AXTable'), N('AXRow'), N('AXStaticText', 'Mamma Mia'), N('AXPopUpButton', 'Queue'), N('AXStaticText', '3 songs — 13min'), N('AXTable', '', 980, 627)]
for k, (t, a, sg) in enumerate([('Shake It Off', 'sung by Test', 'Test'), ('Bohemian Rhapsody', 'Queen', 'Test 2'), ('Mamma Mia', 'Mamma Mia! (film) (Meryl Streep)', 'Hello')]):
  y = 633 + 40 * k
  nodes += [N('AXRow', '', 981, y, 504, 40), N('AXCell'), N('AXTextField', str(k + 1)), N('AXCell'), N('AXButton'), N('AXCell'), N('AXStaticText', t),
            N('AXCell'), N('AXStaticText', a), N('AXCell'), N('AXTextField', sg)]
nodes += [N('AXColumn'), N('AXButton', '#'), N('AXToolbar'), N('AXStaticText', 'Favorites')]
q = m.queue_rows(nodes)
kq = [{'title': 'Song b', 'singer': 'Bo'}, {'title': 'Hand added', 'singer': 'Zed'}, {'title': 'Song a', 'singer': 'Al'}, {'title': 'Song C', 'singer': ''}]
kw = [{'title': 'Song a', 'singer': 'Al'}, {'title': 'Song b', 'singer': 'Bo'}, {'title': 'Song C (Remastered)', 'singer': 'Cy'}]
targets = [m.target_order(kw, kq, False), m.target_order(kw, kq, True), m.match_rows(kw, kq)]
j = m.FakeJobs()
threading.Thread(target=j.worker, daemon=True).start()
n = j.add('queue', [{'id': 'a', 'song': 'Creep', 'artist': 'Radiohead', 'singer': 'Sam'}, {'id': 'a', 'song': 'Creep'}, {'id': '', 'song': 'x'}, 'junk'])
j.add('lookup', [{'id': 'b', 'song': 'Nope Song', 'artist': 'X'}])
for _ in range(60):
  if j.status(0)['seq'] >= 2: break
  time.sleep(0.1)
st = j.status(0)
j.add_sync([{'title': 'Nope Song'}]); j.add_sync([{'title': 'Creep', 'singer': 'Sam'}])
j.add('queue', [{'id': 'h', 'song': 'Hello', 'artist': 'Adele', 'singer': 'Jo'}])
j.add_remove([{'id': 'h', 'title': 'Hello', 'singer': 'Jo'}, {'id': 'h', 'title': 'Hello'}, {'title': ''}])
for _ in range(80):
  if j.status(0)['seq'] >= 5: break
  time.sleep(0.1)
syncs = [x for x in j.status(0)['results'] if x['kind'] == 'sync']
print(json.dumps({'targets': targets, 'syncs': len(syncs), 'fq': j.status(0)['kfq'], 'queue': [[r['pos'], r['title'], r['artist'], r['singer'], r['y']] for r in q], 'row': [m.find_row(q, 'mamma mia'), m.find_row(q, 'Bohemian Rhapsody', 'test 2'), m.find_row(q, 'Bohemian Rhapsody', 'Hello')], 'grid': [x.get('secs') for x in g], 'secs': [x.get('secs') for x in c], 'rows': len(m.title_rows(c)), 'pick': [pick['sub'], pick['secs']], 'other': other, 'none': none,
  'lens': [m.parse_len('3:45'), m.parse_len('1:02:03'), m.parse_len('3:75'), m.parse_len('x')], 'n': n,
  'results': [[x['kind'], x['id'], x.get('ok'), x.get('found')] for x in st['results']], 'later': len(j.status(j.status(0)['seq'])['results'])}))
`;
  const out = spawnSync('python3', ['-I', '-c', py], { encoding: 'utf8', timeout: 20000 });
  if (out.error) return t.skip('python3 not available');
  assert.equal(out.status, 0, out.stderr);
  const res = JSON.parse(out.stdout.trim().split("\n").pop()); // the helper also logs each job
  assert.deepEqual(res.secs, [219, null, 242, null, 300, null]);
  assert.deepEqual(res.queue, [[1, 'Shake It Off', 'sung by Test', 'Test', 633], [2, 'Bohemian Rhapsody', 'Queen', 'Test 2', 673],
    [3, 'Mamma Mia', 'Mamma Mia! (film) (Meryl Streep)', 'Hello', 713]]); // only the table after the Queue button
  assert.deepEqual(res.row, [2, 1, null]);
  assert.deepEqual(res.grid, [362, null, 298, null, 352, null]); // the right-hand column gets its own lengths
  assert.equal(res.rows, 3);
  assert.deepEqual(res.pick, ['Karaoke · Taylor Swift', 242]); // KaraFun's own version first, with its length
  assert.equal(res.other.sub, 'Karaoke · Someone Else'); // (brackets) don't count in titles, but the artist must match
  assert.equal(res.none, null); // Taylor Swift's isn't among someone else's
  assert.deepEqual(res.lens, [225, 3723, 0, 0]);
  assert.equal(res.n, 1); // the double and the bad ones are left out
  assert.deepEqual(res.results.slice(0, 2), [['queue', 'a', true, null], ['lookup', 'b', null, false]]);
  assert.deepEqual(res.targets, [[2, 0, 3, 1], [0, 2, 3, 1], [2, 0, 3]]); // the same as kfTarget / kfMatch in queue-logic.js
  assert.equal(res.syncs, 1); // a newer order replaces one that hasn't started
  // queued then removed: only Creep is left in the pretend KaraFun
  assert.deepEqual(res.fq, { rows: [{ title: 'Creep', artist: 'Radiohead', singer: 'Sam' }], playing: false });
  assert.equal(res.later, 0); // the page only gets results it hasn't seen
});
