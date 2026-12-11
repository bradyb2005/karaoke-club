# SUO Karaoke Club

The Karaoke Club's website, hosted on GitHub Pages: https://karaokeclubsuo.ca

- `/` : home page
- `/privacy/` : privacy policy (the club, this site and The Voice UBCO)
- `/the-voice/` : The Voice UBCO 2027 live voting (audience, judges, host controls; `?screen` is the projector view)
- `img/` : the home page's logos and icons (small web copies of the club's Canva assets)

This repo is the source: edit here and push to `main`, and GitHub Pages publishes it.

## Behind the scenes

- `misc/storage.rules` : Firebase Storage rules for singers' backing tracks (paste into the Firebase console to publish).
- The Firestore rules are shared with Brady's site (one Firebase project), so they live in [brady-website](https://github.com/bradyb2005/brady-website) at `misc/firestore.rules`. The tests here read them from a `brady-website` clone next to this one, or from GitHub (`tests/firestore-rules.mjs`).
- `misc/voice-mailer/` : the Cloudflare Worker that emails a singer when a host changes their details.
- `the-voice/tools/now-playing.py` : the helper that lets the big screen show and fade the song playing in Music.

## Tests

- `node --test 'tests/*.test.js'` : unit tests (under a second).
- `misc/tests/the-voice/run.sh` : browser tests against the Firebase emulators (see its README).
- On GitHub, `.github/workflows/tests.yml` runs the unit tests on every push; the browser tests run from Actions → "Tests" → "Run workflow".
