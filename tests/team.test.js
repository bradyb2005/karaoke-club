import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initials, sortTeam, moveItem, orderChanges, nextOrder, validPhoto } from '../assets/team-logic.js';

test('team initials', () => {
  assert.equal(initials('Brady Bracken'), 'BB');
  assert.equal(initials('  cher '), 'C');
  assert.equal(initials('Mary Jo Smith'), 'MS');
  assert.equal(initials(''), '?');
});

test('team order: saved order first, then by name', () => {
  const t = sortTeam([{ id: 'c', name: 'Cy' }, { id: 'b', name: 'Bo', order: 10 }, { id: 'a', name: 'Al', order: 0 }, { id: 'd', name: 'Ay' }]);
  assert.deepEqual(t.map((m) => m.id), ['a', 'b', 'd', 'c']);
});

test('dragging a member saves only the orders that changed', () => {
  const t = [{ id: 'a', order: 0 }, { id: 'b', order: 10 }, { id: 'c', order: 20 }, { id: 'd', order: 30 }];
  const moved = moveItem(t, 0, 2);
  assert.deepEqual(moved.map((m) => m.id), ['b', 'c', 'a', 'd']);
  assert.deepEqual(orderChanges(moved), [{ id: 'b', order: 0 }, { id: 'c', order: 10 }, { id: 'a', order: 20 }]);
  assert.deepEqual(moveItem(t, 3, 0).map((m) => m.id), ['d', 'a', 'b', 'c']);
  assert.deepEqual(moveItem(t, 1, 1).map((m) => m.id), ['a', 'b', 'c', 'd']);
  assert.equal(nextOrder(t), 40);
  assert.equal(nextOrder([]), 0);
});

test('team photos must be small image data URLs', () => {
  assert.ok(validPhoto('data:image/jpeg;base64,AAAA'));
  assert.ok(!validPhoto('https://example.com/a.jpg'));
  assert.ok(!validPhoto(`data:image/jpeg;base64,${'A'.repeat(300000)}`));
});

test('organizers (the owner and the admins) change the team; everyone can read it', () => {
  const rules = readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
  const block = rules.slice(rules.indexOf('match /clubTeam/{id}'), rules.indexOf('match /heroLogos/{id}'));
  assert.match(block, /allow read: if true;/);
  assert.match(block, /allow delete: if isClubOrganizer\(\);/);
  assert.match(block, /allow create, update: if isClubOrganizer\(\)/);
  assert.match(block, /size\(\) <= 300000/);
});

test('the home logo images: only cropped images or the site\'s own files, in the order shown', async () => {
  const H = await import('../assets/hero-logic.js');
  assert.ok(H.validLogoSrc('img/kc-square.webp'));
  assert.ok(H.validLogoSrc('data:image/jpeg;base64,AAAA'));
  assert.ok(!H.validLogoSrc('javascript:alert(1)'));
  assert.ok(!H.validLogoSrc('https://example.com/x.png'));
  const out = H.cleanLogos([{ src: 'img/b.webp', alt: ' ' }, { src: 'bad' }, { id: 'x', src: 'img/a.png', alt: 'A' }]);
  assert.deepEqual(out.map((l) => [l.src, l.alt, l.order]), [['img/b.webp', 'SUO Karaoke Club logo', 0], ['img/a.png', 'A', 1]]);
  assert.equal(out[1].id, 'x');
  assert.deepEqual(H.publicLogos([{ src: 'a' }, { src: 'b', hidden: true }]).map((l) => l.src), ['a']);
  const rules = (await import('node:fs')).readFileSync(new URL('../misc/firestore.rules', import.meta.url), 'utf8');
  const block = rules.slice(rules.indexOf('match /heroLogos/{id}'), rules.indexOf('match /site/admins'));
  assert.match(block, /allow read: if true;/);
  assert.match(block, /allow create, update: if isClubOrganizer\(\)/);
});
