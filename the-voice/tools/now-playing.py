#!/usr/bin/env python3
"""The Voice UBCO: "Now playing" helper for the big screen.

Run this on the Mac that shows the big screen and plays the music, before the show:

    python3 now-playing.py

It reads what the Music app is playing (title, artist, cover art) and lets the host's
"Fade out music" / "Fade music in" buttons change the Music app's volume smoothly,
and "Skip song" go on to the next song in the Music app.
The big screen page in your browser talks to it at http://127.0.0.1:47613; nothing
leaves your Mac. Stop it with Ctrl+C.

The first time, macOS asks whether Terminal may control "Music": click OK.
Your browser may also ask whether the site may reach devices on your local network: allow it.

No installs needed beyond Python 3 (if macOS says it needs the Command Line Tools, let it install them).
KaraFun: the host's KaraFun buttons (show KaraFun / back to the show, play, pause, next song, and queue the
singer's song with their name, key and tempo) work KaraFun's own menus and windows. The first time, switch on
Terminal in System Settings > Privacy & Security > Accessibility. In KaraFun, keep Playback > Ask Options on
so the singer's name, key and tempo can be filled in.
Try it from Terminal: python3 now-playing.py --karafun queue "Bohemian Rhapsody" "Queen" "Singer name" 0 0
(or --karafun show / back / play / pause / next).

Testing without a Mac: python3 now-playing.py --fake
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

PORT = 47613
# Only these pages may use the helper (so another website can't pause your music): (scheme, host), any port
ALLOWED = {('https', 'bradyb2005.github.io'), ('https', 'karaokeclubsuo.ca'), ('https', 'www.karaokeclubsuo.ca'), ('http', '127.0.0.1'), ('http', 'localhost')}


def allowed_origin(origin):
    """The page's origin rebuilt from the allowlist if it's one of ours, else None.
    The host must match exactly, so a look-alike such as https://bradyb2005.github.io.example.com is refused."""
    try:
        u = urlparse(origin)
        port = u.port
    except ValueError:
        return None
    key = (u.scheme, (u.hostname or '').lower())
    if key not in ALLOWED or u.path or u.query or u.username or u.password:
        return None
    scheme, host = next(k for k in ALLOWED if k == key)
    return f'{scheme}://{host}' + (f':{int(port)}' if port else '')
FAKE = '--fake' in sys.argv


last_error = None


def report_error(msg):
    global last_error
    if msg != last_error:
        last_error = msg
        print(f"Couldn't read the Music app: {msg}", flush=True)


def osa_js(script):
    r = subprocess.run(['osascript', '-l', 'JavaScript', '-e', script], capture_output=True, text=True, timeout=60)
    if r.returncode:
        raise RuntimeError(r.stderr.strip())
    return r.stdout.strip()


def osa(script):
    r = subprocess.run(['osascript', '-e', script], capture_output=True, text=True, timeout=15)
    if r.returncode:
        raise RuntimeError(r.stderr.strip())
    return r.stdout.strip()


class Music:
    """The Mac's Music app."""

    def __init__(self):
        self.art_id, self.art, self.art_type = None, b'', 'image/jpeg'
        self.fading = False
        self.skipping = False  # a skip's quick fade: the big screen keeps the Now playing card up
        self._lock = threading.Lock()

    def now(self):
        # While fading, don't interrupt Music with questions (it makes the fade stutter)
        if self.fading and getattr(self, 'last', None):
            return {**self.last, 'fading': True, 'skipping': self.skipping}
        with self._lock:
            self.last = self.read_now()
            return self.last

    def get_art(self):
        with self._lock:
            return self.art, self.art_type

    def read_now(self):
        # Each field is read on its own: streamed Apple Music songs can refuse some of them
        out = osa('''
if application "Music" is not running then return "stopped"
tell application "Music"
  set vpState to player state as string
  if vpState is not "playing" and vpState is not "paused" then return vpState
  set vpName to ""
  set vpArtist to ""
  set vpAlbum to ""
  set vpId to ""
  try
    set vpTrack to current track
    try
      set vpName to name of vpTrack
    end try
    try
      set vpArtist to artist of vpTrack
    end try
    try
      set vpAlbum to album of vpTrack
    end try
    try
      set vpId to persistent ID of vpTrack
    end try
  end try
  if vpName is "" then
    try
      set vpName to current stream title
    end try
  end if
  return vpState & tab & vpName & tab & vpArtist & tab & vpAlbum & tab & vpId
end tell''')
        parts = (out.split('\t') + [''] * 5)[:5]
        state, title, artist, album, tid = parts
        state = state or 'stopped'
        if not title:
            return {'state': state, 'playing': False}
        tid = tid or f'{title}|{artist}'
        if tid != self.art_id:
            print(f'Now playing: {title}' + (f' by {artist}' if artist else ''), flush=True)
            self.load_art(tid)
        return {'state': state, 'playing': state == 'playing', 'fading': self.fading,
                'title': title, 'artist': artist, 'album': album, 'id': tid, 'art': bool(self.art)}

    def load_art(self, tid):
        self.art_id, self.art = tid, b''
        fd, path = tempfile.mkstemp(prefix='voice-now-playing-art-')
        os.close(fd)
        try:
            ok = osa(f'''
tell application "Music"
  set vpTrack to current track
  if (count of artworks of vpTrack) is 0 then return "none"
  set vpData to raw data of artwork 1 of vpTrack
end tell
set vpFile to open for access (POSIX file "{path}") with write permission
set eof of vpFile to 0
write vpData to vpFile
close access vpFile
return "ok"''')
            if ok == 'ok':
                with open(path, 'rb') as fh:
                    self.art = fh.read()
                self.art_type = 'image/png' if self.art[:4] == b'\x89PNG' else 'image/jpeg'
        except Exception:
            self.art = b''
        finally:
            try:
                os.unlink(path)
            except OSError:
                pass

    def fade(self, out, seconds):
        # One JavaScript-for-Automation run does the whole fade: no new process per step, timed by the
        # clock (so it takes the time asked for), and only sends Music a change when the level moves
        if self.fading:
            return
        self.fading = True
        try:
            osa_js(f"""
const m = Application('Music');
const out = {'true' if out else 'false'}, ms = {seconds * 1000:.0f};
if (!(out && m.playerState() !== 'playing')) {{
  let full = m.soundVolume();
  if (!out) {{ full = full || 70; m.soundVolume = 0; m.play(); }}
  const t0 = Date.now();
  let last = -1;
  for (;;) {{
    const x = Math.min(1, (Date.now() - t0) / ms);
    const k = 0.5 - 0.5 * Math.cos(Math.PI * x);  // eases in and out
    const level = Math.round(full * (out ? 1 - k : k));
    if (level !== last) {{ m.soundVolume = level; last = level; }}
    if (x >= 1) break;
    delay(0.01);
  }}
  if (out) {{
    // Music keeps sounding for a moment after pause(): wait until it has really stopped (plus a little),
    // so putting the volume back doesn't give a loud blip at the end of the fade
    m.pause();
    for (let i = 0; i < 50 && m.playerState() === 'playing'; i++) delay(0.02);
    delay(0.6);
  }}
  m.soundVolume = full;
}}""")
        finally:
            self.fading = False


    def skip(self, seconds=1.0):
        # A 1-second fade out, then the next song plays at the volume it was at before the fade
        if self.fading:
            return
        self.fading = self.skipping = True
        try:
            osa_js(f"""
const m = Application('Music');
if (m.playerState() === 'playing') {{
  const full = m.soundVolume(), ms = {seconds * 1000:.0f}, t0 = Date.now();
  let last = -1;
  for (;;) {{
    const x = Math.min(1, (Date.now() - t0) / ms);
    const level = Math.round(full * (1 - x));
    if (level !== last) {{ m.soundVolume = level; last = level; }}
    if (x >= 1) break;
    delay(0.01);
  }}
  try {{ m.nextTrack(); }} finally {{ delay(0.3); m.soundVolume = full; }}
}} else {{
  m.nextTrack();
}}""")
        finally:
            self.fading = self.skipping = False


class FakeMusic(Music):
    """Pretend music, for testing the page without a Mac."""

    def __init__(self):
        super().__init__()
        self.state = 'playing'
        self.art = bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010806000000'
                                 '1f15c4890000000d49444154789c63f8cf50ff1f0005fe02fea7d6a8'
                                 'cf0000000049454e44ae426082')
        self.art_type = 'image/png'
        self.log = []

    def now(self):
        return {'state': self.state, 'playing': self.state == 'playing', 'fading': self.fading,
                'title': 'Mr. Brightside', 'artist': 'The Killers', 'album': 'Hot Fuss', 'id': 'FAKE1', 'art': True}

    def fade(self, out, seconds):
        self.log.append(('out' if out else 'in', seconds))
        self.fading = True
        time.sleep(seconds)
        self.state = 'paused' if out else 'playing'
        self.fading = False

    def skip(self, seconds=1.0):
        self.log.append(('next', seconds))


music = FakeMusic() if FAKE else Music()


# ---------------------------------------------------------------- KaraFun
# KaraFun has no way for other programs to control it, so the helper works its menus and windows the way a
# person would, through macOS accessibility (System Events). That needs Terminal switched on in
# System Settings > Privacy & Security > Accessibility. Songs are found by their names in KaraFun's
# accessibility info, not by fixed screen positions, so moving or resizing its panes doesn't matter.
KF_BUNDLE = 'com.recisio.kfiphone'
KF_AX_HELP = ('macOS is blocking Terminal from controlling KaraFun. Open System Settings > Privacy & Security > '
              'Accessibility, switch on Terminal, then try again.')
BROWSERS = ['com.brave.Browser', 'com.google.Chrome', 'com.apple.Safari', 'company.thebrowser.Browser',
            'com.microsoft.edgemac', 'org.mozilla.firefox']


def kf_norm(t):
    """Same as kfNorm in form-logic.js: lowercase, no accents, no (brackets), & -> and, no "feat. ...", only a-z 0-9."""
    import re
    import unicodedata
    t = unicodedata.normalize('NFKD', str(t or '').lower())
    t = ''.join(c for c in t if not unicodedata.combining(c))
    t = re.sub(r'\(.*?\)|\[.*?\]', ' ', t).replace('&', ' and ')
    t = re.sub(r'\b(feat|ft|featuring)\b.*$', ' ', t)
    return re.sub(r'[^a-z0-9]+', ' ', t).strip()


def kf_pick(cands, song, artist):
    """The search result to queue: its title must match the song (brackets like "(live)" ignored); the
    artist line ("Karaoke · Queen") breaks ties, and plain titles beat bracketed versions. None if no title matches."""
    ns, na = kf_norm(song), kf_norm(artist)
    best, best_score = None, -1
    for i, c in enumerate(cands):
        if kf_norm(c.get('t')) != ns:
            continue
        sub = kf_norm(c.get('sub'))
        score = (4 if na and na in sub else 0) + (2 if '(' not in c.get('t', '') else 0) + (1 if 'karaoke' in sub else 0)
        if score > best_score:
            best, best_score = c, score
    return best


def kf_err(msg):
    m = str(msg)
    if '-1719' in m or '-25211' in m or 'assistive' in m.lower():
        return KF_AX_HELP
    return m


def front_app():
    try:
        asn = subprocess.run(['lsappinfo', 'front'], capture_output=True, text=True, timeout=5).stdout.strip()
        out = subprocess.run(['lsappinfo', 'info', '-only', 'bundleid', asn], capture_output=True, text=True, timeout=5).stdout
        import re
        m = re.search(r'"?(?:bundleID|CFBundleIdentifier)"?\s*=\s*"([^"]+)"', out)
        return m.group(1) if m else ''
    except Exception:
        return ''


def kf_running():
    return subprocess.run(['pgrep', '-x', 'KaraFun'], capture_output=True).returncode == 0


def activate(bundle):
    subprocess.run(['open', '-b', bundle], capture_output=True, timeout=10)


# The JavaScript run through osascript. Common parts: find KaraFun's main window (the one with the search box) and
# read its text and controls with their screen positions.
KF_JS_COMMON = r"""
const se = Application('System Events');
const p = se.processes.byName('KaraFun');
function info(e) {
  let role = '', name = '', value = '', pos = [0, 0], size = [0, 0], sub = '';
  try { role = e.role(); } catch (_) {}
  return { e, role, get name() { try { return e.name() || e.description() || ''; } catch (_) { return ''; } },
    get value() { try { const v = e.value(); return v == null ? '' : String(v); } catch (_) { return ''; } },
    get pos() { try { return e.position(); } catch (_) { return [0, 0]; } },
    get size() { try { return e.size(); } catch (_) { return [0, 0]; } },
    get subrole() { try { return e.subrole() || ''; } catch (_) { return ''; } } };
}
function mainWindow() {
  for (const w of p.windows()) {
    const all = w.entireContents().map(info);
    const sf = all.find((x) => x.role === 'AXTextField' && x.subrole === 'AXSearchField');
    if (sf) return { w, all, sf };
  }
  throw new Error("Couldn't find KaraFun's search box. Open KaraFun's main window and show its sidebar.");
}
const sleep = (s) => delay(s);
// A real mouse click at a screen point (System Events' own "click at" fails from JavaScript with "Can't convert types")
ObjC.import('CoreGraphics');
function clickAt(x, y) {
  const pt = $.CGPointMake(Math.round(x), Math.round(y));
  $.CGEventPost(0, $.CGEventCreateMouseEvent(null, 5, pt, 0)); // 0 = HID event tap, 5 = mouse moved, 0 = left button
  sleep(0.05);
  for (const t of [1, 2]) { // left button down, up
    $.CGEventPost(0, $.CGEventCreateMouseEvent(null, t, pt, 0));
    sleep(0.05);
  }
}
// Errors say which step they happened at, so a problem can be told apart from the others
let step = '';
function at(name, fn) { step = name; try { return fn(); } catch (e) { throw new Error(`${name}: ${e.message || e}`); } }
function menuItem(menu, name) { return p.menuBars[0].menuBarItems.byName(menu).menus[0].menuItems.byName(name); }
function menuClick(menu, names) {
  for (const n of names) { const it = menuItem(menu, n); try { if (it.exists() && it.enabled()) { it.click(); return n; } } catch (_) {} }
  return '';
}
"""

# Search the catalog and list the results (title, the line under it, where it is on screen)
KF_JS_SEARCH = KF_JS_COMMON + r"""
function run(argv) {
  const a = JSON.parse(argv[0]);
  const { sf } = at('finding the search box', () => mainWindow());
  at('clicking the search box', () => {
    try { sf.e.focused = true; } catch (_) {}
    const [x, y] = sf.pos, [w, h] = sf.size;
    clickAt(x + w / 2, y + h / 2);
    sleep(0.2);
  });
  at('typing the search', () => {
    se.keystroke('a', { using: 'command down' });
    se.keystroke(a.query);
    sleep(0.1);
    se.keyCode(36);
  });
  // The results page's title names the search; wait for it so results from an earlier search aren't used
  const isHead = (v) => /^Results for /.test(v) && v.toLowerCase().includes(a.query.toLowerCase());
  for (let i = 0; i < 40; i++) {
    sleep(0.25);
    const m = at('reading the search results', () => mainWindow());
    const play = m.all.find((e) => e.role === 'AXButton' && /^(play|pause)$/i.test(e.name));
    const left = m.sf.pos[0] + m.sf.size[0] + 10, right = play ? play.pos[0] - 5 : 1e9;
    const texts = m.all.filter((e) => e.role === 'AXStaticText');
    if (!texts.some((e) => isHead(e.value))) continue;
    const inPane = texts.map((e) => ({ e, v: e.value, p: e.pos, s: e.size })).filter((t) => t.p[0] > left && t.p[0] < right && t.p[1] > m.sf.pos[1] + 20);
    const out = [];
    for (let k = 0; k < inPane.length; k++) {
      const t = inPane[k];
      if (!t.v || /^\d+:\d\d$/.test(t.v) || /^Results for /.test(t.v)) continue;
      const next = inPane[k + 1];
      out.push({ t: t.v, sub: next ? next.v : '', x: t.p[0] + t.s[0] / 2, y: t.p[1] + t.s[1] / 2 });
    }
    if (out.length && i >= 3) return JSON.stringify(out);
  }
  return JSON.stringify([]);
}
"""

# Select the picked result, Song > Add to Queue, fill in who sings it, the key and tempo, then add it
KF_JS_ADD = KF_JS_COMMON + r"""
function queueCount(all) {
  for (const e of all) if (e.role === 'AXStaticText') { const m = /^(\d+) songs?\b/i.exec(e.value); if (m) return +m[1]; }
  return null;
}
function readout(sheet, re) {
  for (const e of sheet.entireContents().map(info)) if (e.role === 'AXStaticText' && re.test(e.value)) return parseInt(e.value.replace('−', '-'), 10);
  return null;
}
function nudge(sheet, title, re, target, max) {
  // Step the slider until the number shown next to it is the one asked for (whatever size its steps are)
  const sliders = sheet.entireContents().map(info).filter((e) => e.role === 'AXSlider');
  const i = sliders.findIndex((e) => e.name === title);
  if (i < 0) return false;
  const cand = [sliders[i], sliders[i + 1]].filter(Boolean);
  for (let n = 0; n < max; n++) {
    const now = readout(sheet, re);
    if (now === null) return false;
    if (now === target) return true;
    const act = now < target ? 'AXIncrement' : 'AXDecrement';
    let done = false;
    for (const s of cand) { try { s.e.actions.byName(act).perform(); done = true; break; } catch (_) {} }
    if (!done) return false;
    sleep(0.08);
  }
  return readout(sheet, re) === target;
}
function run(argv) {
  const a = JSON.parse(argv[0]);
  const before = at('reading the queue', () => queueCount(mainWindow().all));
  at('selecting the song', () => { clickAt(a.x, a.y); sleep(0.4); });
  if (!at('Song menu > Add to Queue', () => menuClick('Song', ['Add to Queue']))) throw new Error("KaraFun didn't let me add that song to the queue (nothing was selected).");
  const { w } = at('finding the window', () => mainWindow());
  let sheet = null;
  for (let i = 0; i < 20 && !sheet; i++) { sleep(0.15); try { if (w.sheets.length) sheet = w.sheets[0]; } catch (_) {} }
  const res = { options: !!sheet, singer: false, key: a.key === 0, tempo: a.tempo === 0 };
  if (sheet) at('filling in the options', () => {
    const all = sheet.entireContents().map(info);
    const cb = all.find((e) => e.role === 'AXComboBox' || (e.role === 'AXTextField'));
    if (cb && a.singer) {
      try { cb.e.focused = true; } catch (_) {}
      const [x, y] = cb.pos, [, h] = cb.size;
      clickAt(x + 20, y + h / 2); // left part: the right end opens the list of past singers
      sleep(0.15);
      se.keystroke('a', { using: 'command down' });
      se.keystroke(a.singer);
      se.keyCode(48); // Tab, so the name sticks
      res.singer = true;
    }
    if (a.key) res.key = nudge(sheet, 'Key', /^[+\-−]?\d+$/, a.key, 15);
    if (a.tempo) res.tempo = nudge(sheet, 'Tempo', /^[+\-−]?\d+ ?%$/, a.tempo, 120);
    const add = sheet.entireContents().map(info).find((e) => e.role === 'AXButton' && e.name === 'Add to Queue');
    if (!add) throw new Error("Couldn't find the Add to Queue button in KaraFun's options box.");
    add.e.click();
  });
  sleep(0.8);
  const after = queueCount(mainWindow().all);
  res.added = before === null || after === null ? null : after > before;
  return JSON.stringify(res);
}
"""

KF_JS_STATUS = KF_JS_COMMON + r"""
function run() {
  const names = p.menuBars[0].menuBarItems.byName('Playback').menus[0].menuItems.name();
  return JSON.stringify({ pause: names.includes('Pause') });
}
"""

KF_JS_MENU = KF_JS_COMMON + r"""
function run(argv) { return menuClick(argv[0], JSON.parse(argv[1])); }
"""


def jxa(script, *args, timeout=60):
    r = subprocess.run(['osascript', '-l', 'JavaScript', '-e', script, *args], capture_output=True, text=True, timeout=timeout)
    if r.returncode:
        err = r.stderr.strip()
        err = err.split('Error: ', 1)[-1] if 'Error: ' in err else err
        raise RuntimeError(err)
    return r.stdout.strip()


class KaraFun:
    """The KaraFun app on this Mac."""

    def __init__(self):
        self.lock = threading.Lock()
        self.busy = ''
        self.last = None  # the last command's result: {cmd, ok, msg, t}
        self.back_to = ''  # the app that was in front before KaraFun was shown (the big screen's browser)
        self.state = {'running': False}
        self.state_at = 0

    def status(self):
        # Asked about every second by the big screen: read KaraFun at most every 2 seconds, never while it's busy
        if time.time() - self.state_at > 2 and not self.busy:
            self.state_at = time.time()
            st = {'running': kf_running()}
            if st['running']:
                st['front'] = front_app() == KF_BUNDLE
                try:
                    st['playing'] = json.loads(jxa(KF_JS_STATUS, timeout=10)).get('pause', False)
                except Exception as e:
                    st['error'] = kf_err(e)
            self.state = st
        return {**self.state, 'busy': self.busy, 'last': self.last}

    def run(self, cmd, args):
        if not self.lock.acquire(blocking=False):
            self.finish(cmd, False, 'KaraFun is still busy with the last button. Try again in a moment.')
            return
        self.busy = cmd
        try:
            ok, msg = self.do(cmd, args)
        except Exception as e:
            ok, msg = False, kf_err(e)
        finally:
            self.busy = ''
            self.lock.release()
            self.state_at = 0
        self.finish(cmd, ok, msg)

    def finish(self, cmd, ok, msg):
        self.last = {'cmd': cmd, 'ok': ok, 'msg': msg, 't': time.time()}
        print(f"KaraFun {cmd}: {'' if ok else 'failed: '}{msg}", flush=True)

    def show(self):
        f = front_app()
        if f and f != KF_BUNDLE:
            self.back_to = f
        activate(KF_BUNDLE)
        time.sleep(0.6)

    def back(self):
        to = self.back_to
        if not to:
            running = subprocess.run(['lsappinfo', 'list'], capture_output=True, text=True, timeout=5).stdout
            to = next((b for b in BROWSERS if f'"{b}"' in running), '')
        if to:
            activate(to)
        return to

    def do(self, cmd, a):
        if cmd == 'back':
            return (True, 'Back to the show.') if self.back() else (False, "Couldn't tell which browser shows the big screen.")
        if not kf_running():
            if cmd != 'show':
                return False, "KaraFun isn't open on the big-screen Mac."
            activate(KF_BUNDLE)
            time.sleep(4)
        if cmd == 'show':
            self.show()
            return True, 'KaraFun is on the screen.'
        if cmd in ('play', 'pause', 'next'):
            if cmd == 'play' and a.get('show'):
                self.show()
            names = {'play': ['Play'], 'pause': ['Pause', 'Play'], 'next': ['Play Next Song']}[cmd]
            done = jxa(KF_JS_MENU, 'Playback', json.dumps(names), timeout=15)
            if not done:
                return False, {'play': "KaraFun couldn't play (is anything in its queue?)", 'pause': "KaraFun couldn't pause.",
                               'next': 'There is no next song in the KaraFun queue.'}[cmd]
            return True, {'play': 'Playing.', 'pause': 'Paused.', 'next': 'Next song.'}[cmd]
        if cmd == 'queue':
            song, artist = str(a.get('song') or '').strip(), str(a.get('artist') or '').strip()
            if not song:
                return False, 'No song to look up.'
            was_front = front_app() == KF_BUNDLE
            self.show()
            try:
                cands = json.loads(jxa(KF_JS_SEARCH, json.dumps({'query': f'{song} {artist}'.strip()}), timeout=30))
                pick = kf_pick(cands, song, artist)
                if not pick:
                    return False, f'Couldn\'t find "{song}"{f" by {artist}" if artist else ""} in KaraFun. Add it by hand.'
                key = max(-6, min(6, int(a.get('key') or 0)))
                tempo = max(-50, min(50, int(a.get('tempo') or 0)))
                res = json.loads(jxa(KF_JS_ADD, json.dumps({'x': pick['x'], 'y': pick['y'], 'singer': str(a.get('singer') or '')[:60],
                                                             'key': key, 'tempo': tempo}), timeout=45))
            finally:
                if not was_front and not a.get('show'):
                    self.back()
            what = f'"{pick["t"]}"' + (f' ({pick["sub"]})' if pick.get('sub') else '')
            if res.get('added') is False:
                return False, f'Tried to queue {what}, but the KaraFun queue didn\'t get longer. Check KaraFun.'
            notes = []
            if not res.get('options'):
                notes.append("KaraFun didn't ask for options (turn on Playback > Ask Options), so the singer's name isn't set")
            else:
                if not res.get('key'):
                    notes.append('set the key by hand')
                if not res.get('tempo'):
                    notes.append('set the tempo by hand')
            return True, f'Queued {what}' + (f' for {a["singer"]}' if a.get('singer') and res.get('options') else '') + '.' + (
                f' ({"; ".join(notes)})' if notes else '')
        return False, f'Unknown KaraFun command: {cmd}'


class FakeKaraFun(KaraFun):
    """Pretend KaraFun, for testing the page without a Mac."""

    def __init__(self):
        super().__init__()
        self.log = []
        self.playing = False

    def status(self):
        return {'running': True, 'front': False, 'playing': self.playing, 'busy': self.busy, 'last': self.last}

    def do(self, cmd, a):
        self.log.append([cmd, a])
        if cmd in ('play', 'pause'):
            self.playing = cmd == 'play'
        return True, f'(fake) {cmd}'


karafun = FakeKaraFun() if FAKE else KaraFun()


class Handler(BaseHTTPRequestHandler):
    def origin_ok(self):
        o = self.headers.get('Origin', '')
        return not o or allowed_origin(o) is not None

    def cors(self):
        o = self.headers.get('Origin', '')
        ok = allowed_origin(o) if o else None
        if ok:
            self.send_header('Access-Control-Allow-Origin', ok)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Cache-Control', 'no-store')

    def reply(self, code, body=b'', ctype='application/json'):
        self.send_response(code)
        self.cors()
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.reply(204 if self.origin_ok() else 403)

    def do_GET(self):
        if not self.origin_ok():
            return self.reply(403)
        path = urlparse(self.path).path
        if path == '/now':
            try:
                kf = karafun.status()
            except Exception as e:
                kf = {'running': False, 'error': kf_err(e)}
            try:
                return self.reply(200, json.dumps({**music.now(), 'karafun': kf}).encode())
            except Exception as e:
                msg = str(e)
                if '-1743' in msg or 'not allowed' in msg.lower() or 'not authori' in msg.lower():
                    msg = 'macOS is blocking Terminal from reading Music. Open System Settings > Privacy & Security > Automation, find Terminal and switch on Music.'
                report_error(msg)
                return self.reply(200, json.dumps({'state': 'error', 'playing': False, 'error': msg, 'karafun': kf}).encode())
        if path == '/art':
            art, art_type = music.get_art() if hasattr(music, 'get_art') else (music.art, music.art_type)
            return self.reply(200, art, art_type) if art else self.reply(404)
        if path == '/log' and FAKE:
            return self.reply(200, json.dumps(music.log).encode())
        if path == '/karafun-log' and FAKE:
            return self.reply(200, json.dumps(karafun.log).encode())
        self.reply(404)

    def do_POST(self):
        if not self.origin_ok():
            return self.reply(403)
        path = urlparse(self.path).path
        if path not in ('/fade-out', '/fade-in', '/next', '/karafun'):
            return self.reply(404)
        try:
            body = json.loads(self.rfile.read(int(self.headers.get('Content-Length') or 0)) or b'{}')
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        if path == '/karafun':
            cmd = str(body.get('cmd') or '')
            if cmd not in ('show', 'back', 'play', 'pause', 'next', 'queue'):
                return self.reply(400, b'{"ok":false}')
            threading.Thread(target=karafun.run, args=(cmd, body), daemon=True).start()
            return self.reply(202, b'{"ok":true}')
        seconds = min(20.0, max(0.5, float(body.get('seconds') or 4)))
        if path == '/next':
            threading.Thread(target=music.skip, args=(1.0,), daemon=True).start()  # always a 1-second fade
        else:
            threading.Thread(target=music.fade, args=(path == '/fade-out', seconds), daemon=True).start()
        self.reply(202, b'{"ok":true}')

    def log_message(self, *args):
        pass


if __name__ == '__main__':
    if '--karafun' in sys.argv:
        # Try one KaraFun command from Terminal, without the big screen: --karafun queue SONG ARTIST [SINGER] [KEY] [TEMPO]
        rest = sys.argv[sys.argv.index('--karafun') + 1:]
        cmd = rest[0] if rest else 'show'
        args = dict(zip(['song', 'artist', 'singer', 'key', 'tempo'], rest[1:]))
        KaraFun().run(cmd, args)
        sys.exit(0)
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'Now playing helper is running{" (fake music)" if FAKE else ""}. Leave this window open during the show; Ctrl+C stops it.')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
