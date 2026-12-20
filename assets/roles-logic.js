// Club roles: the owner and the admins (tested in tests/roles.test.js). No browser or Firebase in here.
//   site/admins { members: { key: { email, host } }, hosts: [emails], owner? }   only the owner changes it
//     key: an Our Team card's id, or "x-<email>" for an admin who isn't on the team (added from All members)
//     hosts: the admins' emails (members with host ticked); owner: set by an ownership transfer, else FIRST_OWNER
//   voice/hosts { emails, club, owner }   The Voice's extra hosts, plus a copy of hosts (club) and owner for the
//     Storage rules, which may only look at two documents. misc/firestore.rules refuses a write that gets them out of step.
import { adminHosts, validEmail } from '../events/events-logic.js?v=9';

export const FIRST_OWNER = 'JeT60M1osIfmDjqYrrXXtjaD3Sp2'; // Brady's account: the owner until ownership is handed over
export const TRANSFER_MINUTES = 15; // how long a transfer code works (the rules allow at most 15)
export const FRESH_MINUTES = 5; // starting a transfer needs a Google sign-in this recent (the rules check it too)

const low = (e) => String(e || '').trim().toLowerCase();

// The owner's uid from site/admins (missing or unreadable: the first owner)
export const ownerOf = (admins) => (typeof admins?.owner === 'string' && admins.owner) || FIRST_OWNER;

// { owner, admin } for a signed-in user, from site/admins ({} if they can't read it: then they're neither, unless
// they're the first owner and no one else has been made owner)
export function rolesOf(admins, user) {
  if (!user) return { owner: false, admin: false };
  const owner = user.uid === ownerOf(admins);
  return { owner, admin: !owner && (admins?.hosts || []).includes(low(user.email)) };
}

export const isAdminEmail = (admins, email) => !!email && (admins?.hosts || []).includes(low(email));

// A key for an admin who isn't on Our Team
export const outsideKey = (email) => `x-${low(email).replace(/[^a-z0-9]+/g, '-')}`;

// Make someone an admin or not, by email (the Admin switch on All members). Every entry with that email changes, so
// Our Team's tickbox and All members always agree; someone who isn't on the team gets an "x-" entry, removed again
// when they stop being an admin. Returns a new members map.
export function setAdmin(members = {}, email, on) {
  const em = low(email), out = {};
  let found = false;
  for (const [k, m] of Object.entries(members)) {
    if (low(m?.email) !== em || !em) { out[k] = m; continue; }
    found = true;
    if (!on && k.startsWith('x-')) continue;
    out[k] = { ...m, host: !!on };
  }
  if (on && !found && validEmail(em)) out[outsideKey(em)] = { email: em, host: true };
  return out;
}

// Our Team: a card's email changed. If that person was made an admin from All members (an "x-" entry), the card takes
// over their admin tick and the extra entry goes, so there's one entry per person.
export function setTeamEmail(members = {}, teamId, email) {
  const em = low(email), out = { ...members };
  const card = { email: em, host: !!members[teamId]?.host };
  for (const [k, m] of Object.entries(members)) {
    if (k.startsWith('x-') && em && low(m?.email) === em) { card.host = card.host || !!m.host; delete out[k]; }
  }
  out[teamId] = card;
  return out;
}

// What to save: site/admins and voice/hosts' copy, in one write (misc/firestore.rules refuses one without the other)
export function adminsWrite(admins) {
  const members = admins?.members || {}, hosts = adminHosts(members);
  const site = { members, hosts, ...(admins?.owner ? { owner: admins.owner } : {}) };
  return { site, voice: { club: hosts, owner: ownerOf(admins) } };
}
// Whether voice/hosts' copy is out of step with site/admins (e.g. made before the copy existed)
export function mirrorStale(admins, voiceHosts) {
  const w = adminsWrite(admins).voice;
  return JSON.stringify(voiceHosts?.club || []) !== JSON.stringify(w.club) || (voiceHosts?.owner || FIRST_OWNER) !== w.owner;
}

// ---- Handing over ownership: a one-time code the owner tells the new owner in person
export const CODE_LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no O/0 or I/L/1, which look alike
export const CODE_LENGTH = 10; // about 50 bits; only the one person can try it, for 15 minutes
// A new code from random bytes (crypto.getRandomValues), e.g. "K7MPX4RTQA"
export function newCode(bytes) {
  const max = 256 - (256 % CODE_LETTERS.length); // no bias: skip bytes past the last whole round of letters
  let out = '';
  for (const b of bytes) {
    if (b >= max) continue;
    out += CODE_LETTERS[b % CODE_LETTERS.length];
    if (out.length === CODE_LENGTH) return out;
  }
  return null; // not enough bytes: ask again with more
}
// What someone typed: capitals, no spaces or dashes
export const cleanCode = (s) => String(s || '').toUpperCase().replace(/[\s-]/g, '');
export const codeOk = (s) => s.length === CODE_LENGTH && [...s].every((c) => CODE_LETTERS.includes(c));
// Shown in two halves: "K7MPX-4RTQA"
export const showCode = (c) => `${c.slice(0, 5)}-${c.slice(5)}`;
// The SHA-256 of a code as lower-case hex (what the rules compare with hashing.sha256(code).toHexString())
export async function sha256Hex(s) {
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
// Whether a Google sign-in (auth_time, seconds) is recent enough to start a transfer, with a minute to spare
export const freshEnough = (authTimeSec, nowMs) => Number(authTimeSec) * 1000 + (FRESH_MINUTES - 1) * 60000 > nowMs;
// A transfer's state: 'none', 'open' (waiting for the code), 'used' or 'expired'
export function transferState(t, nowMs) {
  if (!t) return 'none';
  if (t.code) return 'used';
  return (t.expiresMs || 0) > nowMs ? 'open' : 'expired';
}
