// "Our Team" on the home page: the parts that don't need a browser (tested in tests/team.test.js)

// Up to two letters for a member without a photo: "Brady Bracken" → "BB"
export function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  return (words[0][0] + (words.length > 1 ? words[words.length - 1][0] : '')).toUpperCase();
}

// The team in its saved order (members without one go last, then by name)
export function sortTeam(list) {
  return [...list].sort((a, b) => (a.order ?? 1e9) - (b.order ?? 1e9) || String(a.name || '').localeCompare(String(b.name || '')));
}

// A copy of the list with the item at `from` moved to `to`
export function moveItem(list, from, to) {
  const out = [...list];
  if (from === to || from < 0 || from >= out.length) return out;
  const [it] = out.splice(from, 1);
  out.splice(Math.max(0, Math.min(out.length, to)), 0, it);
  return out;
}

// Which saved orders changed after a reorder: [{ id, order }] for just the members that moved
export function orderChanges(list) {
  return list.map((m, i) => ({ id: m.id, order: i * 10, was: m.order })).filter((c) => c.was !== c.order).map(({ id, order }) => ({ id, order }));
}

// The order for a new member: after everyone else
export const nextOrder = (list) => (list.length ? Math.max(...list.map((m) => m.order ?? 0)) + 10 : 0);

export const PHOTO_MAX = 300000; // characters of the data URL (the Firestore rules allow the same)
export const validPhoto = (s) => typeof s === 'string' && s.length <= PHOTO_MAX && /^data:image\/(jpeg|png|webp);base64,/.test(s);
