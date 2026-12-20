// Club roles on the club's pages: who's the owner and who are the admins (site/admins), saving changes to them, and
// handing over ownership. The rules that enforce all of it: misc/firestore.rules (Roles, site/admins, Ownership).
// Pure parts: roles-logic.js.
import { fb, fbAuth } from './fb.js?v=2';
import * as R from './roles-logic.js?v=1';

// site/admins as this person can see it: { members, hosts, owner? }; {} if there isn't one yet; null if they can't
// read it (only the owner and the admins can)
export async function readAdmins() {
  const { fs, db } = await fb();
  try {
    const s = await fs.getDoc(fs.doc(db, 'site', 'admins'));
    return s.exists() ? s.data() : {};
  } catch { return null; }
}

// { owner, admin, admins } for a signed-in user (admins: site/admins, or null if they can't read it)
export async function clubRoles(u) {
  if (!u) return { owner: false, admin: false, admins: null };
  const admins = await readAdmins();
  return { ...(admins ? R.rolesOf(admins, u) : { owner: false, admin: false }), admins };
}

// The owner saves site/admins (members: who's an admin) with voice/hosts' copy, in one write
export async function saveAdmins(admins) {
  const { fs, db } = await fb();
  const w = R.adminsWrite(admins), b = fs.writeBatch(db);
  b.set(fs.doc(db, 'site', 'admins'), { ...w.site, updatedAt: fs.serverTimestamp() });
  b.set(fs.doc(db, 'voice', 'hosts'), w.voice, { merge: true });
  await b.commit();
  admins.hosts = w.site.hosts;
}

// The owner's pages put voice/hosts' copy right if it's out of step (it didn't exist before these roles)
export async function syncCopy(admins) {
  const { fs, db } = await fb();
  const v = await fs.getDoc(fs.doc(db, 'voice', 'hosts')).catch(() => null);
  if (v && R.mirrorStale(admins, v.exists() ? v.data() : {})) await saveAdmins(admins);
}

// ---- Handing over ownership (see Ownership in misc/firestore.rules)

// The owner: sign in with Google again unless they did in the last few minutes (the rules check it)
async function freshSignIn() {
  const { authApi, auth } = await fbAuth();
  const u = auth.currentUser;
  const t = await u.getIdTokenResult();
  if (R.freshEnough(t.claims.auth_time, Date.now())) return;
  const provider = new authApi.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account', login_hint: u.email || '' });
  await authApi.reauthenticateWithPopup(u, provider);
  await u.getIdToken(true);
}

// Start: { code, expiresMs }. to: the new owner's uid (they need a club profile); keepAdmin: make the owner an admin
// first, so they still are one afterwards.
export async function startTransfer({ to, toName, keepAdmin, admins, me }) {
  await freshSignIn();
  const { fs, db } = await fb();
  if (keepAdmin && me.email && !R.isAdminEmail(admins, me.email)) admins.members = R.setAdmin(admins.members || {}, me.email, true);
  // Saved either way: the new owner's write changes site/admins and voice/hosts, so both must exist with the copy right
  await saveAdmins(admins);
  let code = null;
  while (!code) code = R.newCode(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const expiresMs = Date.now() + (R.TRANSFER_MINUTES - 1) * 60000; // a minute to spare for this device's clock
  const b = fs.writeBatch(db);
  b.set(fs.doc(db, 'site', 'ownerTransfer'), { from: me.uid, to, toName: String(toName || '').slice(0, 90), at: fs.serverTimestamp(), expiresAt: fs.Timestamp.fromMillis(expiresMs) });
  b.set(fs.doc(db, 'site', 'ownerTransferKey'), { hash: await R.sha256Hex(code), at: fs.serverTimestamp() });
  await b.commit();
  return { code, expiresMs };
}

// The transfer waiting, if this person may see it (the owner, or the person it's for): { from, to, toName, expiresMs, code? } or null
export async function readTransfer() {
  const { fs, db } = await fb();
  try {
    const s = await fs.getDoc(fs.doc(db, 'site', 'ownerTransfer'));
    if (!s.exists()) return null;
    const t = s.data();
    return { ...t, expiresMs: t.expiresAt?.toMillis?.() || 0 };
  } catch { return null; }
}

export async function cancelTransfer() {
  const { fs, db } = await fb();
  const b = fs.writeBatch(db);
  b.delete(fs.doc(db, 'site', 'ownerTransfer'));
  b.delete(fs.doc(db, 'site', 'ownerTransferKey'));
  await b.commit();
}

// The new owner types the code: in one write the transfer is used up and they're the owner
export async function acceptTransfer(code, uid) {
  const { fs, db } = await fb();
  const b = fs.writeBatch(db);
  b.update(fs.doc(db, 'site', 'ownerTransfer'), { code, acceptedAt: fs.serverTimestamp() });
  b.update(fs.doc(db, 'site', 'admins'), { owner: uid });
  b.set(fs.doc(db, 'voice', 'hosts'), { owner: uid }, { merge: true });
  await b.commit();
}
