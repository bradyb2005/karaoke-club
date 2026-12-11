# Tests

Run them all from the repo folder (needs only Node, nothing to install):

```bash
node --test 'tests/*.test.js'
```

- `voice-form.test.js`: The Voice sign-up form. Key/tempo sliders, the KaraFun song check (including the real `karafun-songs.txt`), Instagram usernames, Import emails, that the Firestore rules allow every field the form saves, and that `misc/storage.rules` matches the backing-track upload.
- `voice-show.test.js`: The Voice show rules. Scoring and weights, next singer, the results finale (who makes the top 10/5, reveal order, host labels, tie warnings), timers and countdowns, audio balance, and which pre-show slide runs when.
- `voice-mailer.test.js`: the mail worker in `misc/voice-mailer/` (who may send, what goes in the email).
- `quota.test.js`: Firestore quota error detection and midnight Pacific reset countdown.
- `pages.test.js`: every script, stylesheet, import and image the pages load exists.

The Firestore rules live in brady-website (`misc/firestore.rules`, shared by the whole Firebase project). `firestore-rules.mjs` reads them from a `brady-website` clone next to this repo, or from GitHub. They don't sign in, open a browser or touch the real Firebase data.
