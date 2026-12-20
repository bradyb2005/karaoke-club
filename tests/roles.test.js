// Club roles: the owner and the admins (assets/roles-logic.js), handing over ownership, and the rules that enforce them
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as R from '../assets/roles-logic.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const RULES = read('misc/firestore.rules'), STORAGE = read('misc/storage.rules');
const block = (from, to) => RULES.slice(RULES.indexOf(from), RULES.indexOf(to, RULES.indexOf(from) + 1));

test('who is the owner and who is an admin', () => {
  assert.equal(R.ownerOf({}), R.FIRST_OWNER);
  assert.equal(R.ownerOf(null), R.FIRST_OWNER);
  assert.equal(R.ownerOf({ owner: 'abc' }), 'abc');
  const admins = { hosts: ['amy@x.com'], owner: 'boss' };
  assert.deepEqual(R.rolesOf(admins, { uid: 'boss', email: 'amy@x.com' }), { owner: true, admin: false }); // owner, not "admin"
  assert.deepEqual(R.rolesOf(admins, { uid: 'u1', email: 'AMY@x.com' }), { owner: false, admin: true });
  assert.deepEqual(R.rolesOf(admins, { uid: R.FIRST_OWNER, email: 'b@x.com' }), { owner: false, admin: false }); // handed over
  assert.deepEqual(R.rolesOf({}, { uid: R.FIRST_OWNER }), { owner: true, admin: false });
  assert.deepEqual(R.rolesOf(admins, null), { owner: false, admin: false });
  assert.ok(R.isAdminEmail(admins, ' Amy@X.com ') && !R.isAdminEmail(admins, '') && !R.isAdminEmail({}, 'amy@x.com'));
});

test('the Admin switch on All members and Our Team\'s tickbox are one list', () => {
  const team = { t1: { email: 'amy@x.com', host: false }, t2: { email: 'bo@x.com', host: true } };
  // On All members: someone on the team (their card is ticked) ...
  let m = R.setAdmin(team, 'Amy@x.com', true);
  assert.deepEqual(m.t1, { email: 'amy@x.com', host: true });
  // ... and someone who isn't (an x- entry), removed again when switched off
  m = R.setAdmin(m, 'cy@x.com', true);
  assert.deepEqual(m[R.outsideKey('cy@x.com')], { email: 'cy@x.com', host: true });
  assert.deepEqual(R.setAdmin(m, 'cy@x.com', false)[R.outsideKey('cy@x.com')], undefined);
  assert.deepEqual(R.setAdmin(m, 'bo@x.com', false).t2, { email: 'bo@x.com', host: false }); // team cards stay, unticked
  assert.equal(Object.keys(R.setAdmin(team, 'not an email', true)).length, 2);
  // Our Team gives a card the email of someone made admin on All members: the card takes the tick, no duplicate
  const merged = R.setTeamEmail(m, 't3', 'CY@x.com');
  assert.deepEqual(merged.t3, { email: 'cy@x.com', host: true });
  assert.equal(merged[R.outsideKey('cy@x.com')], undefined);
  assert.deepEqual(R.setTeamEmail(team, 't1', 'new@x.com').t1, { email: 'new@x.com', host: false });
  // What's saved: the hosts list, the owner only if there is one, and voice/hosts' copy of both
  const w = R.adminsWrite({ members: merged, owner: 'boss' });
  assert.deepEqual(w.site.hosts, ['amy@x.com', 'bo@x.com', 'cy@x.com']);
  assert.equal(w.site.owner, 'boss');
  assert.deepEqual(w.voice, { club: w.site.hosts, owner: 'boss' });
  assert.ok(!('owner' in R.adminsWrite({ members: team }).site));
  assert.equal(R.adminsWrite({ members: team }).voice.owner, R.FIRST_OWNER);
  assert.ok(R.mirrorStale({ members: team }, {}));
  assert.ok(!R.mirrorStale({ members: team }, { club: ['bo@x.com'], owner: R.FIRST_OWNER }));
  assert.ok(R.mirrorStale({ members: team, owner: 'boss' }, { club: ['bo@x.com'], owner: R.FIRST_OWNER }));
});

test('transfer codes: random, unbiased, easy to read and type', async () => {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => i * 8);
  const code = R.newCode(bytes);
  assert.equal(code.length, R.CODE_LENGTH);
  assert.ok(R.codeOk(code));
  assert.equal(R.newCode(new Uint8Array(4)), null); // not enough bytes
  assert.equal(R.newCode(new Uint8Array(40).fill(255)), null); // 255 is past the last whole round of letters: skipped
  assert.ok(!/[01OIL]/.test(R.CODE_LETTERS));
  assert.equal(R.showCode('ABCDEFGHJK'), 'ABCDE-FGHJK');
  assert.equal(R.cleanCode(' abcde-fghjk '), 'ABCDEFGHJK');
  assert.ok(!R.codeOk('ABCDE') && !R.codeOk('ABCDEFGHJO'));
  assert.equal(await R.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  const now = Date.UTC(2027, 0, 1);
  assert.ok(R.freshEnough(now / 1000 - 60, now));
  assert.ok(!R.freshEnough(now / 1000 - 10 * 60, now));
  assert.equal(R.transferState(null, now), 'none');
  assert.equal(R.transferState({ expiresMs: now + 1 }, now), 'open');
  assert.equal(R.transferState({ expiresMs: now - 1 }, now), 'expired');
  assert.equal(R.transferState({ expiresMs: now + 1, code: 'X' }, now), 'used');
});

test('Firestore rules: the owner comes from site/admins; admins get the owner\'s powers but not over the owner', () => {
  assert.match(RULES, /function ownerUid\(\) \{\s*return exists\(adminsPath\(\)\) \? get\(adminsPath\(\)\)\.data\.get\('owner', "JeT60M1osIfmDjqYrrXXtjaD3Sp2"\)/);
  assert.match(RULES, /function isOwner\(\) \{\s*return request\.auth != null && request\.auth\.uid == ownerUid\(\);/);
  assert.match(RULES, /function isVoiceHost\(\) \{\s*return isOwner\(\) \|\| isClubAdmin\(\) \|\|/);
  // Only the owner changes who the admins are, and never the owner field that way
  const admins = block('match /site/admins', '// ---- Ownership');
  assert.match(admins, /allow create, update: if isOwner\(\) && .*hasOnly\(\['members', 'hosts', 'owner', 'updatedAt'\]\)/);
  assert.match(admins, /request\.resource\.data\.get\('owner', "JeT60M1osIfmDjqYrrXXtjaD3Sp2"\) == ownerUid\(\)/);
  assert.match(admins, /getAfter\(voiceHostsPath\(\)\)\.data\.get\('club', \[\]\) == request\.resource\.data\.hosts/);
  assert.ok(!/allow (write|delete)/.test(admins), 'nobody deletes site/admins');
  // The owner's profile: only they change it, nobody deletes it
  const members = block('match /members/{uid}', 'match /attended/{eid}');
  assert.match(members, /isClubOrganizer\(\) && uid != ownerUid\(\)\)\)\s*&& okMember/);
  assert.match(members, /allow delete: if isClubOrganizer\(\) && uid != ownerUid\(\);/);
  // Admins: KaraFun cleanup, Voice history, the Voice host list, the privacy page editor
  assert.match(block('match /karafunSongs/{key}', 'match /checkinTokens'), /allow delete: if isClubOrganizer\(\);/);
  assert.match(block('match /pastRecords/{email}', 'match /voice/{docId}'), /allow write: if isClubOrganizer\(\);/);
  assert.match(block('match /voice/{docId}', 'match /voiceSingerResults'), /docId == 'hosts'\s*\? \(\(isClubOrganizer\(\) \|\| .*okVoiceHosts\(request\.resource\.data\)\)/);
  assert.match(RULES, /function isSiteEditor\(\) \{\s*return isClubOrganizer\(\) \|\|/);
  // Every isOwner() left is about roles or ownership itself
  const ownerOnly = RULES.split('\n').filter((l) => /isOwner\(\)/.test(l) && !/function isOwner|isClubOrganizer\(\) \{/.test(l)).map((l) => l.trim());
  for (const l of ownerOnly) assert.match(l, /isOwner\(\) \|\| isClubAdmin\(\)|allow (create, update|get|delete): if isOwner\(\)/, l);
});

test('Firestore rules: handing over ownership needs a fresh sign-in, the right person and the one-time code, all in one write', () => {
  const own = block('// ---- Ownership', '// clubEvents/{id}');
  assert.match(own, /request\.auth\.token\.get\('auth_time', 0\) \* 1000 \+ 5 \* 60 \* 1000/);
  assert.match(own, /hashing\.sha256\(code\)\.toHexString\(\)\.lower\(\) == get\(transferKeyPath\(\)\)\.data\.hash/);
  assert.match(own, /code\.size\(\) == 10/);
  assert.equal(R.CODE_LENGTH, 10);
  assert.match(own, /get\(transferPath\(\)\)\.data\.from == ownerUid\(\)/); // only while its maker is still owner
  assert.match(own, /!\('code' in get\(transferPath\(\)\)\.data\)/); // once
  assert.match(own, /request\.time < get\(transferPath\(\)\)\.data\.expiresAt/);
  assert.match(own, /expiresAt <= request\.time \+ duration\.value\(15, 'm'\)/);
  assert.ok(R.TRANSFER_MINUTES <= 15);
  assert.match(own, /match \/site\/ownerTransferKey \{\s*allow read: if false;/); // nobody reads the hash
  assert.match(own, /allow create, update: if isOwner\(\) && freshSignIn\(\)/);
  assert.match(own, /exists\(\/databases\/\$\(database\)\/documents\/members\/\$\(request\.resource\.data\.to\)\)/);
  // Accepting: the transfer is marked used only in the write that makes them owner, and the other way round
  assert.match(own, /affectedKeys\(\)\.hasOnly\(\['code', 'acceptedAt'\]\)[\s\S]*codeMatches\(request\.resource\.data\.code\)[\s\S]*ownerUidAfter\(\) == request\.auth\.uid/);
  const admins = block('match /site/admins', '// ---- Ownership');
  assert.match(admins, /openTransferFor\(request\.auth\.uid\)[\s\S]*affectedKeys\(\)\.hasOnly\(\['owner'\]\)[\s\S]*codeMatches\(getAfter\(transferPath\(\)\)\.data\.get\('code', ''\)\)/);
  // The client writes exactly those fields
  const roles = read('assets/roles.js');
  assert.match(roles, /b\.update\(fs\.doc\(db, 'site', 'ownerTransfer'\), \{ code, acceptedAt: fs\.serverTimestamp\(\) \}\)/);
  assert.match(roles, /b\.update\(fs\.doc\(db, 'site', 'admins'\), \{ owner: uid \}\)/);
  assert.match(roles, /\{ from: me\.uid, to, toName: .*, at: fs\.serverTimestamp\(\), expiresAt: /);
  assert.match(roles, /\{ hash: await R\.sha256Hex\(code\), at: fs\.serverTimestamp\(\) \}/);
});

test('Storage rules look at no more than two documents, and voice/hosts\' copy keeps them right', () => {
  const docs = (fn) => {
    const body = STORAGE.slice(STORAGE.indexOf(`function ${fn}`), STORAGE.indexOf('\n    }', STORAGE.indexOf(`function ${fn}`)));
    return new Set([...body.matchAll(/firestore\.(?:get|exists)\((\w+)\(\)\)/g)].map((m) => m[1]));
  };
  assert.deepEqual([...docs('isVoiceHost')], ['hostsDoc']);
  assert.deepEqual([...docs('isClubOrganizer')], ['adminsDoc']);
  assert.deepEqual([...docs('isSingerFor')], ['accessDoc']);
  assert.match(STORAGE, /firestore\.get\(hostsDoc\(\)\)\.data\.get\('club', \[\]\)/);
  assert.match(RULES, /function okVoiceHosts\(d\) \{[\s\S]*d\.get\('club', \[\]\) == [\s\S]*d\.get\('owner', "JeT60M1osIfmDjqYrrXXtjaD3Sp2"\) == ownerUidAfter\(\)/);
});

test('pages get the owner from site/admins, not a fixed account', () => {
  for (const f of ['assets/header.js', 'assets/team.js', 'assets/hero-logos.js', 'assets/page-edit.js', 'events/events.js', 'the-voice/voice.js']) {
    assert.ok(!read(f).includes('OWNER_UID'), `${f} still uses OWNER_UID`);
  }
  assert.ok(read('the-voice/firebase-config.js').includes(R.FIRST_OWNER)); // still the first owner (and the emulator tests')
});
