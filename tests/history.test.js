// Songs and prizes on profiles, and The Voice UBCO's card in the event player (events/history-logic.js)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as H from '../events/history-logic.js';

const file = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('songs sung: only theirs, only sung ones, in order, with who they sang with', () => {
  const reqs = [
    { song: 'B', artist: 'Y', status: 'sung', sungAt: 20, performers: ['amy', 'bo'], names: ['Amy A.', 'Bo B.'] },
    { song: 'A', artist: 'X', status: 'sung', sungAt: 10, performers: ['inv-1'], names: ['Amy A.'] },
    { song: 'C', artist: 'Z', status: 'queued', performers: ['amy'], names: ['Amy A.'] },
    { song: 'D', artist: 'Z', status: 'sung', sungAt: 5, performers: ['bo'], names: ['Bo B.'] },
  ];
  assert.deepEqual(H.songsSung(reqs, ['amy', 'inv-1']), [{ song: 'A', artist: 'X', with: [] }, { song: 'B', artist: 'Y', with: ['Bo B.'] }]);
  assert.deepEqual(H.songsSung(reqs, ['amy']).map((x) => x.song), ['B']);
});

test('club nights and Voice shows are one list, newest first', () => {
  const list = H.historyList(
    [{ name: 'Old night', date: '2026-10-01' }, { name: 'New night', date: '2027-05-01', place: 2, dressed: true, songs: [{ song: 'A', artist: 'X', with: [] }] }],
    { v: { event: 'The Voice UBCO 2027', date: '2027-04-01', role: 'singer', song: 'S', artist: 'T', place: 1 }, w: { event: 'Voice 26', date: '2026-04-01', role: 'audience' } });
  assert.deepEqual(list.map((x) => x.name), ['New night', 'The Voice UBCO 2027', 'Old night', 'Voice 26']);
  assert.deepEqual([list[0].place, list[0].dressed, list[1].place, list[1].songs[0].song, list[3].songs.length], [2, true, 1, 'S', 0]);
  assert.deepEqual(H.historyList(), []);
});

test('The Voice card has the same date and name as the home page\'s', () => {
  const home = file('index.html');
  assert.ok(home.includes(`href="the-voice/" data-date="${H.VOICE_EVENT.date}"`));
  assert.ok(home.includes(`<h3>${H.VOICE_EVENT.name}</h3>`));
});

test('guests can read the songs of an event they checked in to, but not change their own prizes', () => {
  const rules = file('misc/firestore.rules');
  assert.match(rules, /match \/clubEvents\/\{eid\}\/requests\/\{rid\} \{\s+allow read: if isClubOrganizer\(\) \|\| checkedIn\(eid\)/);
  const att = rules.slice(rules.indexOf('match /attended/{eid}'));
  assert.match(att.slice(0, 500), /allow update, delete: if isClubOrganizer\(\);/);
});
