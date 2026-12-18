// The song queue at a regular event (tested in tests/queue.test.js).
// Requests: Firestore clubEvents/{eid}/requests/{id}, id = the song's key, so a song can only be requested once per event.
//   { song, artist, performers: [uid], names: ['Alex B.'], by: uid, at, status: 'queued' | 'now' | 'sung', pinAfter?, sungAt? }
// The live state: clubEventLive/{eid} { requestsOpen }
import { kfNorm } from '../the-voice/form-logic.js?v=5';

export const MAX_PERFORMERS = 4;
export const DEFAULT_SONG_SECS = 4 * 60; // a song whose length we don't know yet (the KaraFun helper fills them in later)
export const CHANGEOVER_SECS = 45; // between songs
export const CUSTOM_KARAOKE_FORM = 'https://docs.google.com/forms/d/e/1FAIpQLSfNx6Iey9J3-B__FzZ6ZHE-TPu_eW8oH0pbSeYwyVjs4jBxHw/viewform';

// The request's id: the song and artist, normalised ("Mr. Brightside" by The Killers → "mr-brightside--the-killers")
export function songKey(song, artist) {
  const part = (s) => kfNorm(s).replace(/ /g, '-').slice(0, 70);
  return `${part(song)}--${part(artist)}`;
}

const ms = (t) => (t?.toMillis ? t.toMillis() : Number(t) || 0);

// Where each song goes. Songs are taken in the order they were requested, and each gets a tier:
//   0  everyone on it hasn't sung (or isn't already in the queue) yet: the priority part, solo or duet
//   1  a duet (or more) where someone already has a song: the top of the rest
//   n  someone's nth song (2nd song → 2, 3rd → 3, …)
// "Already has a song" counts songs sung tonight and songs still waiting.
export function tiers(reqs) {
  const count = new Map(), out = new Map();
  for (const r of [...reqs].sort((a, b) => ms(a.at) - ms(b.at) || String(a.id).localeCompare(String(b.id)))) {
    const prior = Math.max(0, ...r.performers.map((p) => count.get(p) || 0));
    out.set(r.id, prior === 0 ? 0 : r.performers.length > 1 ? 1 : prior + 1);
    for (const p of r.performers) count.set(p, (count.get(p) || 0) + 1);
  }
  return out;
}

// The queue, next song first: by tier, then by when it was requested. A song the host dragged keeps its place:
// pinAfter = the id of the song it sits under ('' = the top). If that song has been sung or removed, it goes to the top.
export function queueOrder(reqs) {
  const tier = tiers(reqs);
  const waiting = reqs.filter((r) => r.status === 'queued')
    .sort((a, b) => tier.get(a.id) - tier.get(b.id) || ms(a.at) - ms(b.at) || String(a.id).localeCompare(String(b.id)));
  const out = waiting.filter((r) => r.pinAfter == null);
  const pinned = waiting.filter((r) => r.pinAfter != null);
  const ids = new Set(waiting.map((r) => r.id));
  out.unshift(...pinned.filter((r) => r.pinAfter === '' || !ids.has(r.pinAfter)));
  let left = pinned.filter((r) => r.pinAfter !== '' && ids.has(r.pinAfter));
  while (left.length) {
    const next = [];
    for (const r of left) {
      const i = out.findIndex((x) => x.id === r.pinAfter);
      if (i >= 0) out.splice(i + 1, 0, r); else next.push(r);
    }
    if (next.length === left.length) { out.unshift(...next); break; } // pinned under each other in a loop: shouldn't happen
    left = next;
  }
  return out;
}
// What a host's drag saves: the song now sits under the one above it in the list (or at the top)
export function pinFor(order, id, toIndex) {
  const rest = order.filter((r) => r.id !== id);
  return toIndex <= 0 ? '' : rest[Math.min(toIndex, rest.length) - 1].id;
}

// The night's tier label, for the host
export const tierLabel = (t) => (t === 0 ? 'First song' : t === 1 ? 'Group, repeat singer' : `${['', '', '2nd', '3rd'][t] || `${t}th`} song`);

// When each waiting song should start (ms), from now, the song on stage and the songs' lengths (secs, when known)
export function startTimes(order, { now, current = null, lens = {} }) {
  let t = now;
  if (current) t += Math.max(0, (lens[current.id] || DEFAULT_SONG_SECS) * 1000 - (now - ms(current.startedAt || now))) + CHANGEOVER_SECS * 1000;
  return order.map((r) => { const s = t; t += ((lens[r.id] || DEFAULT_SONG_SECS) + CHANGEOVER_SECS) * 1000; return s; }).concat(t);
}
// Requests close once a new song couldn't finish before the event's end ("HH:MM" on the event's date), or the host closed them
export function requestsClosed({ open, end, date, finishAt }) {
  if (!open) return 'closed';
  if (end && date) {
    const endMs = new Date(`${date}T${end}:00`).getTime() + (end < '06:00' ? 86400000 : 0); // ends after midnight: the next day
    if (finishAt + DEFAULT_SONG_SECS * 1000 > endMs) return 'full';
  }
  return '';
}

// A guest's request: what's wrong with it, or '' if it's fine
export function requestProblem({ song, artist, performers, found, taken }) {
  if (!String(song || '').trim()) return 'Pick a song.';
  if (!String(artist || '').trim()) return 'Add the artist.';
  if (!found) return 'not-found';
  if (taken) return 'Someone has already requested that song tonight. Pick another one!';
  if (performers.length > MAX_PERFORMERS) return `Up to ${MAX_PERFORMERS} people can sing one song.`;
  return '';
}

export const fmtClock = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
