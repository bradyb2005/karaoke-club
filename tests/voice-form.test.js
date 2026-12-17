// The Voice sign-up form checks. Run all tests with:  node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const RULES = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
import {
  splitName, isOldDefault, keyNum, tempoNum, keyText, tempoText,
  kfNorm, parseSongList, findSong, suggestFor, igClean, igCheck, parseImport, kfQueueArgs,
} from '../the-voice/form-logic.js';
import { spawnSync } from 'node:child_process';

const root = new URL('../', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');

test('splitName splits first name from the rest', () => {
  assert.deepEqual(splitName('Jane Doe'), ['Jane', 'Doe']);
  assert.deepEqual(splitName('  Mary  Ann   Smith '), ['Mary', 'Ann Smith']);
  assert.deepEqual(splitName('Cher'), ['Cher', '']);
  assert.deepEqual(splitName(''), ['', '']);
});

test('old info text is treated as unchanged, edited text is kept', () => {
  const old = 'x tie-breaker: We will call up the tied competitors y ... can not be more than 5 minutes long.';
  assert.equal(isOldDefault(old), true);
  assert.equal(isOldDefault('My own text, not more than 5 minutes long'), false);
  assert.equal(isOldDefault(null), false);
});

test('key slider: stored text round-trips and is limited to -6..+6', () => {
  for (let n = -6; n <= 6; n++) assert.equal(keyNum(keyText(n)), n);
  assert.equal(keyText(0), '0 (Original Key)');
  assert.equal(keyText(2), '+2');
  assert.equal(keyText(-3), '-3');
  assert.equal(keyNum('+9'), 6);
  assert.equal(keyNum('−2'), -2); // typographic minus from the old dropdown
  assert.equal(keyNum(''), 0);
  assert.equal(keyNum(undefined), 0);
});

test('tempo slider: steps of 5 from -50% to +50%', () => {
  for (let n = -50; n <= 50; n += 5) assert.equal(tempoNum(tempoText(n)), n);
  assert.equal(tempoText(0), '0% (Original tempo)');
  assert.equal(tempoText(10), '+10%');
  assert.equal(tempoNum('+12%'), 10);
  assert.equal(tempoNum('80%'), 50);
  assert.equal(tempoNum('speed it up'), 0);
});

test('song names are compared loosely', () => {
  assert.equal(kfNorm("Don't Stop Believin'"), 'don t stop believin');
  assert.equal(kfNorm('Señorita'), 'senorita');
  assert.equal(kfNorm('Uptown Funk (feat. Bruno Mars)'), 'uptown funk');
  assert.equal(kfNorm('Simon & Garfunkel'), 'simon and garfunkel');
  assert.equal(kfNorm('Eminem ft. Rihanna'), 'eminem');
});

const sample = parseSongList('Valerie\tAmy Winehouse\nValerie\tGlee\nUptown Funk\tBruno Mars\nUptown Funk (live)\tBruno Mars\nFunkytown\tLipps Inc.\n');

test('findSong: title must match, artist matches loosely', () => {
  assert.equal(findSong(sample, 'valerie', 'Amy Winehouse')?.artist, 'Amy Winehouse');
  assert.equal(findSong(sample, 'Valerie', 'Amy Winehouse & Mark Ronson')?.artist, 'Amy Winehouse');
  assert.equal(findSong(sample, 'Valerie', 'Glee')?.artist, 'Glee');
  assert.equal(findSong(sample, 'Valerie', '')?.artist, 'Amy Winehouse'); // no artist: first one
  assert.equal(findSong(sample, 'Valerie', 'Nobody'), null);
  assert.equal(findSong(sample, 'My Made Up Song', 'Nobody'), null);
});

test('suggestions: titles starting with the text come first, at most 8', () => {
  assert.deepEqual(suggestFor(sample, 'funk').map((x) => x.title), ['Funkytown', 'Uptown Funk', 'Uptown Funk (live)']);
  assert.deepEqual(suggestFor(sample, 'u'), []); // too short
  const many = parseSongList(Array.from({ length: 20 }, (_, i) => `Love ${i}\tX`).join('\n'));
  assert.equal(suggestFor(many, 'love').length, 8);
});

test('the real KaraFun list loads and has well-known songs', () => {
  const list = parseSongList(read('the-voice/karafun-songs.txt'));
  assert.ok(list.length > 80000, `only ${list.length} songs`);
  assert.ok(list.every((x) => x.title), 'a line has no title');
  assert.ok(findSong(list, 'Valerie', 'Amy Winehouse'));
  assert.ok(findSong(list, 'Bohemian Rhapsody', 'Queen'));
  assert.ok(findSong(list, "Don't Stop Believin'", 'Journey'));
  assert.equal(suggestFor(list, 'uptown f')[0].title, 'Uptown Funk');
});

test('Instagram usernames: accepted forms', () => {
  assert.equal(igClean('@karaokeclub_suo'), 'karaokeclub_suo');
  assert.equal(igClean('https://www.instagram.com/jane.doe/?hl=en'), 'jane.doe');
  for (const ok of ['jane', 'jane.doe', 'jane_doe_99', 'a'.repeat(30), '@Jane.Doe']) assert.equal(igCheck(ok).ok, true, ok);
  assert.deepEqual(igCheck(''), { ok: true, empty: true, user: '', msg: '' }); // optional question
});

test('Instagram usernames: rejected forms', () => {
  for (const bad of ['my name', 'jane..doe', '.jane', 'jane.', 'jane!', 'a'.repeat(31)]) assert.equal(igCheck(bad).ok, false, bad);
  assert.match(igCheck('a'.repeat(31)).msg, /30 characters/);
  assert.match(igCheck('my name').msg, /letters, numbers/);
});

test('Import emails: names optional, duplicates and junk skipped', () => {
  const rows = parseImport([
    'Jane Doe, jane@gmail.com',
    'Kim, Alex, ALEX.KIM@gmail.com',
    'Sam Lee <sam.lee@student.ubc.ca>',
    'solo@gmail.com',
    'jane@gmail.com',
    'no email here',
    'First\tLast\ttab@gmail.com',
  ].join('\n'), new Set(['solo@gmail.com']));
  assert.deepEqual(rows, [
    { email: 'jane@gmail.com', first: 'Jane', last: 'Doe', dup: false },
    { email: 'alex.kim@gmail.com', first: 'Kim', last: 'Alex', dup: false },
    { email: 'sam.lee@student.ubc.ca', first: 'Sam', last: 'Lee', dup: false },
    { email: 'solo@gmail.com', first: '', last: '', dup: true },
    { email: 'tab@gmail.com', first: 'First', last: 'Last', dup: false },
  ]);
});

test('Firestore rules allow every field the sign-up form saves', () => {
  const js = read('the-voice/voice.js');
  const fields = [...js.match(/const SFIELDS = \[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const rules = RULES;
  const block = rules.slice(rules.indexOf('voiceSingers/{pid}'));
  const allowed = [...block.match(/hasOnly\(\[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  const missing = fields.filter((f) => !allowed.includes(f));
  assert.deepEqual(missing, [], `add these to voiceSingers in brady-website's misc/firestore.rules (then republish): ${missing}`);
});

test("Firestore rules let a singer's change notice name every form answer (and photos)", () => {
  const js = read('the-voice/voice.js');
  const fields = [...js.match(/const SFIELDS = \[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]).concat('photos');
  const block = RULES.slice(RULES.indexOf('match /voiceNotes/{id}'));
  const allowed = [...block.match(/fields\.hasOnly\(\[([^\]]+)\]/)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
  assert.deepEqual(fields.filter((f) => !allowed.includes(f)), [], 'add these to voiceNotes fields.hasOnly in misc/firestore.rules (then republish)');
});

test('judge emails are not in the public setup: the rules check a private voiceJudgeAccess doc', () => {
  assert.match(RULES, /match \/voiceJudgeAccess\/\{email\}/);
  assert.match(RULES, /function isVoiceJudge\(\) \{\s*return signedInEmail\(\) && isJudgeEmail\(/);
  const js = read('the-voice/voice.js');
  assert.doesNotMatch(js, /judgeEmails: (emails|js\.map)/, 'voice.js must not write judge emails into voice/config');
});

import { checkTrackFile, fileSize, TRACK_MAX_MB } from '../the-voice/form-logic.js';

test('backing track: audio files only, up to the size limit', () => {
  assert.deepEqual(checkTrackFile({ name: 'My Song.MP3', size: 5e6, type: '' }), { ok: true, contentType: 'audio/mpeg', ext: 'mp3' });
  assert.equal(checkTrackFile({ name: 'song.m4a', size: 1e6 }).contentType, 'audio/mp4');
  assert.equal(checkTrackFile({ name: 'voice memo', size: 1e6, type: 'audio/webm' }).contentType, 'audio/webm');
  assert.equal(checkTrackFile({ name: 'photo.jpg', size: 1e6, type: 'image/jpeg' }).ok, false);
  assert.equal(checkTrackFile({ name: 'song.mp3', size: 0 }).ok, false);
  const big = checkTrackFile({ name: 'song.wav', size: (TRACK_MAX_MB + 1) * 1048576 });
  assert.equal(big.ok, false);
  assert.match(big.msg, /limit is 30 MB/);
  assert.equal(fileSize(5.3 * 1048576), '5.3 MB');
  assert.equal(fileSize(300), '1 KB');
});

test('storage rules match what the form uploads', () => {
  const rules = readFileSync(new URL('misc/storage.rules', new URL('../', import.meta.url)), 'utf8');
  const js = readFileSync(new URL('the-voice/voice.js', new URL('../', import.meta.url)), 'utf8');
  assert.match(js, /`voiceTracks\/\$\{myPid\(\)\}\/track`/);
  assert.match(rules, /match \/voiceTracks\/\{pid\}\/\{file\}/);
  assert.match(rules, new RegExp(`size < ${TRACK_MAX_MB} \\* 1024 \\* 1024`));
});

import { pickLength, fmtLength, lengthWarning } from '../the-voice/form-logic.js';

test('song length: middle value of matching studio recordings', () => {
  const rec = (title, artist, sec, disambiguation = '') => ({ title, length: sec * 1000, disambiguation, 'artist-credit': [{ name: artist }] });
  const list = [
    rec('Valerie', 'Amy Winehouse', 230), rec('Valerie', 'Amy Winehouse', 226), rec('Valerie', 'Amy Winehouse', 227),
    rec('Valerie (Live at BBC)', 'Amy Winehouse', 300), rec('Valerie', 'Amy Winehouse', 400, 'live, 2008'),
    rec('Valerie', 'The Zutons', 260), rec('Rehab', 'Amy Winehouse', 214), { title: 'Valerie', length: null, 'artist-credit': [{ name: 'Amy Winehouse' }] },
  ];
  assert.equal(pickLength(list, 'valerie', 'Amy Winehouse'), 227);
  assert.equal(pickLength(list, 'Valerie', 'The Zutons'), 260);
  assert.equal(pickLength(list, 'Unknown Song', 'Nobody'), null);
  assert.equal(pickLength([rec('A', 'B', 200), rec('A', 'B', 210)], 'A', 'B'), 205);
});

test('song length: wording and the 4-minute warning', () => {
  assert.equal(fmtLength(270), '4m 30s');
  assert.equal(fmtLength(240), '4m');
  assert.equal(fmtLength(226), '3m 45s');
  assert.equal(lengthWarning(270), "⚠️ The original recording is about 4m 30s. If the KaraFun version is over 4m, you'll need to pick a different song.");
  assert.equal(lengthWarning(242), ''); // rounds to 4m: not over
  assert.equal(lengthWarning(245), "⚠️ The original recording is about 4m 5s. If the KaraFun version is over 4m, you'll need to pick a different song.");
  assert.equal(lengthWarning(null), '');
});

import { teamProblems, GROUP_SIZES, CAPTAIN_YES, NO_CAPTAIN_MSG } from '../the-voice/form-logic.js';

test('duos: the captain enters their teammate, and "No" needs a captain who entered you', () => {
  const [solo, duo] = GROUP_SIZES;
  assert.deepEqual(teamProblems({ groupSize: solo }), {});
  assert.deepEqual(teamProblems({ groupSize: duo, captain: '' }), { captain: 'Please answer this question.' });
  assert.deepEqual(teamProblems({ groupSize: duo, captain: 'No' }), { captain: NO_CAPTAIN_MSG });
  assert.deepEqual(teamProblems({ groupSize: duo, captain: CAPTAIN_YES, teammateEmail: 'nope' }), { teammateEmail: "Please enter your teammate's email." });
  assert.match(teamProblems({ groupSize: duo, captain: CAPTAIN_YES, teammateEmail: 'Me@x.ca' }, { me: 'me@x.ca' }).teammateEmail, /your own email/);
  assert.deepEqual(teamProblems({ groupSize: duo, captain: CAPTAIN_YES, teammateEmail: 'mate@x.ca' }, { me: 'me@x.ca' }), {});
  // A teammate: "No" and the prize agreement
  assert.deepEqual(teamProblems({ groupSize: duo, captain: 'No', prizeAgree: false }, { captain: 'a' }), { prizeAgree: 'Please check "I agree".' });
  assert.deepEqual(teamProblems({ groupSize: duo, captain: 'No', prizeAgree: true }, { captain: 'a' }), {});
});

test('Firestore rules: a captain can add their teammate, and a teammate can\'t vote on their own act', () => {
  const access = RULES.slice(RULES.indexOf('match /voiceSingerAccess/{email}'));
  assert.match(access, /allow create: if isCaptainSinger\(\)/);
  assert.match(access, /pid\.matches\(singerPid\(\) \+ 'tm\[a-z0-9\]\{1,8\}'\)/);
  assert.match(RULES, /request\.resource\.data\.pid != singerCaptain\(\)/);
});

test('KaraFun queue: song, artist, singer, key and tempo from the form; nothing for their own backing track', () => {
  const OWN = 'No, I will provide an audio file for my backing track below.';
  assert.deepEqual(kfQueueArgs({ song: ' Creep ', artist: 'Radiohead', key: '−2', tempo: '+10%' }, { song: 'Old' }, 'Maya', OWN),
    { song: 'Creep', artist: 'Radiohead', singer: 'Maya', key: -2, tempo: 10 });
  assert.deepEqual(kfQueueArgs(undefined, { song: 'Hello', artist: 'Adele' }, ' Sam & Alex ', OWN),
    { song: 'Hello', artist: 'Adele', singer: 'Sam & Alex', key: 0, tempo: 0 });
  assert.equal(kfQueueArgs({ karafun: OWN, song: 'Mine' }, {}, 'Jo', OWN), null);
  assert.equal(kfQueueArgs({}, {}, 'Jo', OWN), null);
});

test('KaraFun helper picks the search result whose title matches: artist, plain version, official karaoke, then KaraFun Studio community', (t) => {
  const py = `
import importlib.util, json, sys
sys.argv = ['x']
spec = importlib.util.spec_from_file_location('np', ${JSON.stringify(new URL('../the-voice/tools/now-playing.py', import.meta.url).pathname)})
m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
c = [{'t': 'Bohemian Rhapsody (live)', 'sub': 'Karaoke · Queen'}, {'t': 'Bohemian Rhapsody', 'sub': 'Community · fan'},
     {'t': 'Bohemian Rhapsody', 'sub': 'Karaoke · Queen'}, {'t': 'Radio Ga Ga', 'sub': 'Karaoke · Queen'}]
s = [{'t': 'Shake It Off', 'sub': 'Community • Taylor Swift (mdkoon)', 'studio': False},
     {'t': 'Shake It Off', 'sub': 'Community • Taylor Swift (grm3)', 'studio': True},
     {'t': 'Shake It Off', 'sub': 'Song • Taylor Swift'}, {'t': 'Shake It Off', 'sub': 'Community • Taylor Swift (x)', 'studio': True}]
u = [dict(x, studio=None) for x in s]
print(json.dumps([m.kf_pick(c, 'bohemian rhapsody', 'Queen'), m.kf_pick(c, 'Bohemian Rhapsody (Remastered 2011)', ''),
  m.kf_pick(c, 'Under Pressure', 'Queen'), m.kf_norm('Beyoncé & Jay-Z feat. X'),
  m.kf_pick(s, 'Shake It Off', 'Taylor Swift')['sub'], m.kf_pick(u, 'Shake It Off', 'Taylor Swift')['sub'],
  m.kf_pick([s[2]], 'Shake It Off', 'Taylor Swift')]))
`;
  const r = spawnSync('python3', ['-I', '-c', py], { encoding: 'utf8' });
  if (r.error) return t.skip('python3 not available');
  assert.equal(r.status, 0, r.stderr);
  const [a, b, none, norm, studio, unknown, songOnly] = JSON.parse(r.stdout);
  assert.equal(studio, 'Community • Taylor Swift (grm3)'); // only community versions: the first KaraFun Studio one
  assert.equal(unknown, 'Community • Taylor Swift (mdkoon)'); // colours unknown: the first community one
  assert.equal(songOnly, null); // "Song" entries can't be sung
  assert.deepEqual(a, { t: 'Bohemian Rhapsody', sub: 'Karaoke · Queen' });
  assert.equal(b.t, 'Bohemian Rhapsody');
  assert.equal(none, null);
  assert.equal(norm, kfNorm('Beyoncé & Jay-Z feat. X'));
});
