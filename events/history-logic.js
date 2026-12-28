// A member's history on their profile (events/accounts.js), and The Voice UBCO's card in the event player. No page or
// database in here. Tests: tests/history.test.js
//   members/{uid}/attended/{eid} { name, date, at, place?, dressed?, was? }: a club night they checked in to. place (1-3) and
//     dressed (true) are prizes, saved by the host page. was: the id they were checked in under before they first signed in.
//   clubEvents/{eid}/requests: the songs, read for the nights they checked in to.
//   pastRecords/{email}: The Voice UBCO's history, imported after a show.

// The Voice UBCO is its own page with its own host tools: the event player only links to it, and saves nothing for it.
// (The home page has its own card for it, in index.html: change the date in both.)
export const VOICE_EVENT = { id: 'the-voice', fixed: true, name: 'The Voice UBCO 2027', date: '2027-04-01', when: 'April 2027', logo: '/img/voice-logo.webp', href: '/the-voice/' };

const ms = (t) => (t?.toMillis ? t.toMillis() : Number(t) || 0);
// The songs someone sang at one event, in the order they were sung. ids: their uid (and the id from before they signed in)
export function songsSung(reqs = [], ids = []) {
  return reqs.filter((r) => r.status === 'sung' && r.performers?.some((p) => ids.includes(p)))
    .sort((a, b) => ms(a.sungAt) - ms(b.sungAt))
    .map((r) => ({ song: r.song || '', artist: r.artist || '', with: (r.names || []).filter((_, i) => !ids.includes(r.performers[i])) }));
}
// Club nights and Voice shows in one list, newest first: { name, date, at, songs: [{ song, artist, with }], place, dressed }
export function historyList(attended = [], past = {}) {
  const nights = attended.map((a) => ({ name: a.name || 'Karaoke Club event', date: a.date || '', at: a.at || null, songs: a.songs || [],
    place: [1, 2, 3].includes(a.place) ? a.place : null, dressed: a.dressed === true }));
  const voice = Object.values(past || {}).map((p) => ({ name: p.event || 'The Voice UBCO', date: p.date || '', at: null,
    songs: p.role === 'singer' && p.song ? [{ song: p.song, artist: p.artist || '', with: [] }] : [], place: p.place || null, dressed: false }));
  return [...nights, ...voice].sort((a, b) => String(b.date).localeCompare(String(a.date)));
}
