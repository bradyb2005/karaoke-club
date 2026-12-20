<p align="center">
  <picture>
    <img src="img/kc-regular-outline.png" alt="SUO Karaoke Club Logo with Outline" width="300">
  </picture>
</p>

# SUO Karaoke Club Website

The Karaoke Club's website, hosted on GitHub Pages: https://karaokeclubsuo.ca

- `/` : home page
- `/privacy/` : privacy policy (the club, this site and The Voice UBCO)
- `/the-voice/` : The Voice UBCO 2027 live voting (audience, judges, host controls; `?screen` is the projector view)
- `img/` : the home page's logos and icons (small web copies of the club's Canva assets)

This repo is the source: edit here and push to `main`, and GitHub Pages publishes it.

## Behind the scenes

- The Karaoke Club has its own Firebase project, `karaoke-club-suo-website` (Google sign-in, Firestore, Storage). Its config is in `the-voice/firebase-config.js`.
- Roles: the owner (Brady's account until ownership is handed over, then `site/admins` `owner`) and the admins (`site/admins` `hosts`). Only the owner changes who the admins are (Our Team's Admin (host) tickbox or the Admin switch on All members) or hands over ownership (a member's page on All members: a fresh Google sign-in and a one-time code the new owner types on their profile). Admins can do everything else the owner can.
- `misc/firestore.rules` and `misc/storage.rules` : its security rules. They don't publish themselves: paste each into the Firebase console (Firestore → Rules, Storage → Rules) and click Publish.
- `misc/voice-mailer/` : the Cloudflare Worker that emails a singer when a host changes their details.
- `the-voice/tools/now-playing.py` : the helper that lets the big screen show and fade the song playing in Music.

## Tests

- `node --test 'tests/*.test.js'` : unit tests (under a second).
- `misc/tests/the-voice/run.sh` : browser tests against the Firebase emulators (see its README).
- On GitHub, `.github/workflows/tests.yml` runs the unit tests on every push; the browser tests run from Actions → "Tests" → "Run workflow".
