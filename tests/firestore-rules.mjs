// The Firestore rules are one file for the whole Firebase project (shared with Daily Agenda and Family Feud),
// so they live in brady-website: misc/firestore.rules. The tests read them from a brady-website clone
// next to this repo if there is one (so unpublished edits are tested), otherwise from GitHub.
//   import { firestoreRules } from './firestore-rules.mjs'   → the rules text
//   node tests/firestore-rules.mjs > firestore.rules          → a copy (what misc/tests/the-voice/run.sh does)
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LOCAL = new URL('../../brady-website/misc/firestore.rules', import.meta.url);
const REMOTE = 'https://raw.githubusercontent.com/bradyb2005/brady-website/main/misc/firestore.rules';

export async function firestoreRules() {
  if (process.env.FIRESTORE_RULES) return readFileSync(process.env.FIRESTORE_RULES, 'utf8');
  if (existsSync(LOCAL)) return readFileSync(LOCAL, 'utf8');
  const res = await fetch(REMOTE);
  if (!res.ok) throw new Error(`Couldn't get the Firestore rules from ${REMOTE} (${res.status})`);
  return res.text();
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.stdout.write(await firestoreRules());
