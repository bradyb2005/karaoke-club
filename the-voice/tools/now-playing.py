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
Terminal in System Settings > Privacy & Security > Accessibility (and Screen & System Audio Recording, used to
spot KaraFun Studio community versions by their purple cover). In KaraFun, keep Playback > Ask Options on
so the singer's name, key and tempo can be filled in.
Try it from Terminal: python3 now-playing.py --karafun queue "Bohemian Rhapsody" "Queen" "Singer name" 0 0
(or --karafun show / back / play / pause / next; --karafun dump lists what the helper sees in KaraFun).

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


def kf_kind(c):
    """What a search result is, from the line under its title: 'karaoke' (KaraFun's own), 'community', or 'other'
    ("Song" and "Suggestion" entries can't be sung)."""
    sub = kf_norm(c.get('sub'))
    return 'karaoke' if sub.startswith('karaoke') else 'community' if sub.startswith('community') else 'other'


def kf_candidates(cands, song, artist):
    """The results that could be this song, best first: KaraFun's own karaoke version, then community ones (made in
    KaraFun Studio first, when known: c['studio']), then the rest in screen order. A matching artist and a plain title
    (no "(live)") count first of all."""
    ns, na = kf_norm(song), kf_norm(artist)
    out = []
    for i, c in enumerate(cands):
        kind = kf_kind(c)
        if kind == 'other' or kf_norm(c.get('t')) != ns:
            continue
        artist_ok = bool(na) and na in kf_norm(c.get('sub'))
        out.append(((not artist_ok, '(' in c.get('t', ''), kind != 'karaoke', not c.get('studio'), i), c))
    return [c for _, c in sorted(out, key=lambda x: x[0])]


def kf_pick(cands, song, artist):
    """The search result to queue, or None if no title matches."""
    best = kf_candidates(cands, song, artist)
    return best[0] if best else None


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


# macOS accessibility straight from Python (ctypes), no osascript: reading KaraFun's whole window takes a fraction of
# a second. Clicks and typing are real mouse and keyboard events. Both need Terminal in Privacy & Security > Accessibility.
import ctypes
from ctypes import POINTER, Structure, byref, c_bool, c_char_p, c_double, c_float, c_int, c_int32, c_long, c_uint16, c_uint32, c_uint64, c_ulong, c_void_p


class CGPoint(Structure):
    _fields_ = [('x', c_double), ('y', c_double)]


class CGSize(Structure):
    _fields_ = [('w', c_double), ('h', c_double)]


ATTRS = ['AXRole', 'AXSubrole', 'AXTitle', 'AXDescription', 'AXValue', 'AXPosition', 'AXSize', 'AXEnabled', 'AXChildren']
KEY_RETURN, KEY_TAB, KEY_A, CMD = 36, 48, 0, 0x100000


class Ax:
    """One look at an app through accessibility. Everything it copies is released by close()."""
    lib = None

    @classmethod
    def load(cls):
        if cls.lib:
            return cls.lib
        CF = ctypes.cdll.LoadLibrary('/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation')
        AS = ctypes.cdll.LoadLibrary('/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices')
        CG = ctypes.cdll.LoadLibrary('/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics')
        for f, res, args in [
            (CF.CFStringCreateWithCString, c_void_p, [c_void_p, c_char_p, c_uint32]),
            (CF.CFStringGetLength, c_long, [c_void_p]),
            (CF.CFStringGetCString, c_bool, [c_void_p, c_char_p, c_long, c_uint32]),
            (CF.CFGetTypeID, c_ulong, [c_void_p]),
            (CF.CFStringGetTypeID, c_ulong, []), (CF.CFArrayGetTypeID, c_ulong, []),
            (CF.CFNumberGetTypeID, c_ulong, []), (CF.CFBooleanGetTypeID, c_ulong, []),
            (CF.CFArrayGetCount, c_long, [c_void_p]),
            (CF.CFArrayGetValueAtIndex, c_void_p, [c_void_p, c_long]),
            (CF.CFArrayCreate, c_void_p, [c_void_p, POINTER(c_void_p), c_long, c_void_p]),
            (CF.CFNumberGetValue, c_bool, [c_void_p, c_int, c_void_p]),
            (CF.CFBooleanGetValue, c_bool, [c_void_p]),
            (CF.CFRelease, None, [c_void_p]),
            (AS.AXIsProcessTrusted, c_bool, []),
            (AS.AXUIElementCreateApplication, c_void_p, [c_int]),
            (AS.AXUIElementCopyAttributeValue, c_int32, [c_void_p, c_void_p, POINTER(c_void_p)]),
            (AS.AXUIElementCopyMultipleAttributeValues, c_int32, [c_void_p, c_void_p, c_uint32, POINTER(c_void_p)]),
            (AS.AXUIElementSetAttributeValue, c_int32, [c_void_p, c_void_p, c_void_p]),
            (AS.AXUIElementPerformAction, c_int32, [c_void_p, c_void_p]),
            (AS.AXUIElementSetMessagingTimeout, c_int32, [c_void_p, c_float]),
            (AS.AXValueGetTypeID, c_ulong, []), (AS.AXUIElementGetTypeID, c_ulong, []),
            (AS.AXValueGetType, c_uint32, [c_void_p]),
            (AS.AXValueGetValue, c_bool, [c_void_p, c_uint32, c_void_p]),
            (CG.CGEventCreateMouseEvent, c_void_p, [c_void_p, c_uint32, CGPoint, c_uint32]),
            (CG.CGEventCreateKeyboardEvent, c_void_p, [c_void_p, c_uint16, c_bool]),
            (CG.CGEventKeyboardSetUnicodeString, None, [c_void_p, c_ulong, POINTER(c_uint16)]),
            (CG.CGEventSetFlags, None, [c_void_p, c_uint64]),
            (CG.CGEventPost, None, [c_uint32, c_void_p]),
            (CG.CGEventPostToPid, None, [c_int, c_void_p]),
        ]:
            f.restype, f.argtypes = res, args
        t = {k: getattr(CF, f'CF{k}GetTypeID')() for k in ('String', 'Array', 'Number', 'Boolean')}
        t['AXValue'], t['AXElement'] = AS.AXValueGetTypeID(), AS.AXUIElementGetTypeID()
        cbs = ctypes.addressof(ctypes.c_char.in_dll(CF, 'kCFTypeArrayCallBacks'))
        true = c_void_p.in_dll(CF, 'kCFBooleanTrue').value
        cls.lib = (CF, AS, CG, t, cbs, true)
        return cls.lib

    def __init__(self, pid):
        self.CF, self.AS, self.CG, self.t, self.cbs, self.true = self.load()
        if not self.AS.AXIsProcessTrusted():
            raise RuntimeError(KF_AX_HELP)
        self.own = []
        self.strs = {}
        self.pid = pid
        self.app = self.keep(self.AS.AXUIElementCreateApplication(pid))
        self.AS.AXUIElementSetMessagingTimeout(self.app, 3.0)
        names = [self.s(a) for a in ATTRS]
        arr = (c_void_p * len(names))(*names)
        self.attrs = self.keep(self.CF.CFArrayCreate(None, arr, len(names), self.cbs))

    def keep(self, ref):
        if ref:
            self.own.append(ref)
        return ref

    def close(self):
        for r in reversed(self.own):
            self.CF.CFRelease(r)
        self.own = []

    def s(self, text):
        if text not in self.strs:
            self.strs[text] = self.keep(self.CF.CFStringCreateWithCString(None, text.encode(), 0x08000100))
        return self.strs[text]

    def py(self, v):
        """A CoreFoundation value as Python (element references stay pointers)."""
        if not v:
            return None
        tid, t, CF = self.CF.CFGetTypeID(v), self.t, self.CF
        if tid == t['String']:
            n = CF.CFStringGetLength(v) * 4 + 1
            buf = ctypes.create_string_buffer(n)
            return buf.value.decode('utf-8', 'replace') if CF.CFStringGetCString(v, buf, n, 0x08000100) else ''
        if tid == t['Boolean']:
            return bool(CF.CFBooleanGetValue(v))
        if tid == t['Number']:
            d = c_double()
            CF.CFNumberGetValue(v, 13, byref(d))
            return d.value
        if tid == t['Array']:
            return [self.py(CF.CFArrayGetValueAtIndex(v, i)) for i in range(CF.CFArrayGetCount(v))]
        if tid == t['AXElement']:
            return ('el', v)
        if tid == t['AXValue']:
            kind = self.AS.AXValueGetType(v)
            if kind == 1:
                pt = CGPoint()
                self.AS.AXValueGetValue(v, 1, byref(pt))
                return (pt.x, pt.y)
            if kind == 2:
                sz = CGSize()
                self.AS.AXValueGetValue(v, 2, byref(sz))
                return (sz.w, sz.h)
        return None

    def get(self, el, attr):
        out = c_void_p()
        err = self.AS.AXUIElementCopyAttributeValue(el, self.s(attr), byref(out))
        if err == -25211:
            raise RuntimeError(KF_AX_HELP)
        return self.py(self.keep(out.value)) if not err else None

    def node(self, el):
        out = c_void_p()
        err = self.AS.AXUIElementCopyMultipleAttributeValues(el, self.attrs, 0, byref(out))
        if err == -25211:
            raise RuntimeError(KF_AX_HELP)
        if err:
            return None
        vals = self.py(self.keep(out.value)) or []
        d = dict(zip(ATTRS, vals + [None] * len(ATTRS)))
        pos, size = d['AXPosition'] or (0, 0), d['AXSize'] or (0, 0)
        v = d['AXValue']
        return {'el': el, 'role': d['AXRole'] or '', 'subrole': d['AXSubrole'] or '', 'title': d['AXTitle'] or '',
                'desc': d['AXDescription'] or '', 'value': v if isinstance(v, (str, float, bool)) else None,
                'x': pos[0], 'y': pos[1], 'w': size[0], 'h': size[1], 'enabled': d['AXEnabled'],
                'kids': [k[1] for k in (d['AXChildren'] or []) if isinstance(k, tuple) and k and k[0] == 'el']}

    def walk(self, el, limit=4000):
        """Every element under el, in screen-reader order."""
        out, stack = [], [el]
        while stack and len(out) < limit:
            n = self.node(stack.pop())
            if not n:
                continue
            out.append(n)
            stack.extend(reversed(n['kids']))
        return out

    def windows(self):
        return [w[1] for w in (self.get(self.app, 'AXWindows') or []) if isinstance(w, tuple)]

    def press(self, el):
        return self.AS.AXUIElementPerformAction(el, self.s('AXPress')) == 0

    def action(self, el, name):
        return self.AS.AXUIElementPerformAction(el, self.s(name)) == 0

    def focus(self, el):
        return self.AS.AXUIElementSetAttributeValue(el, self.s('AXFocused'), self.true) == 0

    def set_text(self, el, text):
        return self.AS.AXUIElementSetAttributeValue(el, self.s('AXValue'), self.s(text)) == 0

    def menu_items(self, menu):
        bar = self.get(self.app, 'AXMenuBar')
        if not bar:
            return []
        for top in self.node(bar[1])['kids']:
            t = self.node(top)
            if t and t['title'] == menu:
                return [n for n in self.walk(top, 400) if n['role'] == 'AXMenuItem']
        return []

    # Real input (goes to the app in front)
    def post(self, ev):
        self.CG.CGEventPost(0, ev)
        self.CF.CFRelease(ev)

    def click(self, x, y):
        pt = CGPoint(round(x), round(y))
        for kind in (5, 1, 2):  # moved, left down, left up
            self.post(self.CG.CGEventCreateMouseEvent(None, kind, pt, 0))
            time.sleep(0.05)

    def key(self, code, flags=0):
        for down in (True, False):
            ev = self.CG.CGEventCreateKeyboardEvent(None, code, down)
            self.CG.CGEventSetFlags(ev, flags)
            self.post(ev)
            time.sleep(0.02)

    def key_to_app(self, code):
        # A key sent straight to the app, which can stay in the background
        for down in (True, False):
            ev = self.CG.CGEventCreateKeyboardEvent(None, code, down)
            self.CG.CGEventSetFlags(ev, 0)
            self.CG.CGEventPostToPid(self.pid, ev)
            self.CF.CFRelease(ev)
            time.sleep(0.02)

    def type(self, text):
        units = text.encode('utf-16-le')
        codes = [int.from_bytes(units[i:i + 2], 'little') for i in range(0, len(units), 2)]
        for i in range(0, len(codes), 16):
            chunk = codes[i:i + 16]
            arr = (c_uint16 * len(chunk))(*chunk)
            for down in (True, False):
                ev = self.CG.CGEventCreateKeyboardEvent(None, 0, down)
                self.CG.CGEventSetFlags(ev, 0)
                self.CG.CGEventKeyboardSetUnicodeString(ev, len(chunk), arr)
                self.post(ev)
            time.sleep(0.03)


def kf_pid():
    out = subprocess.run(['pgrep', '-x', 'KaraFun'], capture_output=True, text=True).stdout.split()
    if not out:
        raise RuntimeError("KaraFun isn't open on the big-screen Mac.")
    return int(out[0])


def text_of(n):
    v = n['value']
    return v if isinstance(v, str) and v else n['title'] or n['desc'] or ''


class Rect(Structure):
    _fields_ = [('x', c_double), ('y', c_double), ('w', c_double), ('h', c_double)]


def screen_colour(x, y, w, h):
    """The average colour (r, g, b) of a part of the screen, or None without Screen Recording permission."""
    CG = Ax.load()[2]
    if not getattr(screen_colour, 'ready', False):
        for f, res, args in [(CG.CGPreflightScreenCaptureAccess, c_bool, []), (CG.CGRequestScreenCaptureAccess, c_bool, []),
                             (CG.CGWindowListCreateImage, c_void_p, [Rect, c_uint32, c_uint32, c_uint32]),
                             (CG.CGColorSpaceCreateDeviceRGB, c_void_p, []), (CG.CGColorSpaceRelease, None, [c_void_p]),
                             (CG.CGBitmapContextCreate, c_void_p, [c_void_p, c_ulong, c_ulong, c_ulong, c_ulong, c_void_p, c_uint32]),
                             (CG.CGContextDrawImage, None, [c_void_p, Rect, c_void_p]),
                             (CG.CGContextRelease, None, [c_void_p]), (CG.CGImageRelease, None, [c_void_p])]:
            f.restype, f.argtypes = res, args
        screen_colour.ready = True
    if not CG.CGPreflightScreenCaptureAccess():
        if not getattr(screen_colour, 'asked', False):
            screen_colour.asked = True
            CG.CGRequestScreenCaptureAccess()  # macOS asks once to let Terminal record the screen
        return None
    img = CG.CGWindowListCreateImage(Rect(x, y, w, h), 1, 0, 0)  # what's on screen there
    if not img:
        return None
    buf = (ctypes.c_ubyte * 64)()
    space = CG.CGColorSpaceCreateDeviceRGB()
    ctx = CG.CGBitmapContextCreate(buf, 4, 4, 8, 16, space, 1)
    CG.CGContextDrawImage(ctx, Rect(0, 0, 4, 4), img)
    CG.CGContextRelease(ctx)
    CG.CGColorSpaceRelease(space)
    CG.CGImageRelease(img)
    return tuple(sum(buf[i + k] for i in range(0, 64, 4)) // 16 for k in range(3))


def kf_studio(c):
    """Whether a community result was made in KaraFun Studio: its cover is a purple gradient (others are light blue).
    None when the screen can't be read."""
    if 'icon' not in c:
        return None
    x, y, w, h = c['icon']
    rgb = screen_colour(x + 3, y + 3, min(10, w / 4), min(10, h / 4))  # a corner, away from the white globe
    if not rgb or max(rgb) < 60:
        return None
    r, g, b = rgb
    return r > g + 25


def kf_main(ax):
    """KaraFun's main window (the one with the search box) and everything in it."""
    for w in ax.windows():
        nodes = ax.walk(w)
        sf = next((n for n in nodes if n['subrole'] == 'AXSearchField'), None)
        if sf:
            return w, nodes, sf
    raise RuntimeError("Couldn't find KaraFun's search box. Open KaraFun's main window and show its sidebar.")


def kf_results(nodes, sf, query):
    """The search results on screen as [{t, sub, x, y}], or None while the results for this search aren't up yet."""
    q = query.lower()
    texts = [n for n in nodes if n['role'] == 'AXStaticText']
    if not any(text_of(n).startswith('Results for ') and q in text_of(n).lower() for n in texts):
        return None
    play = next((n for n in nodes if n['role'] == 'AXButton' and (n['title'] or n['desc']).lower() in ('play', 'pause')), None)
    left, right = sf['x'] + sf['w'] + 10, (play['x'] - 5) if play else 1e9
    pane = [n for n in texts if left < n['x'] < right and n['y'] > sf['y'] + 20]
    images = [n for n in nodes if n['role'] == 'AXImage' and left < n['x'] < right]
    out = []
    for i, n in enumerate(pane):
        t = text_of(n)
        if not t or t.startswith('Results for ') or (len(t) <= 6 and ':' in t and t.replace(':', '').isdigit()):
            continue
        sub = text_of(pane[i + 1]) if i + 1 < len(pane) else ''
        c = {'t': t, 'sub': sub, 'x': n['x'] + n['w'] / 2, 'y': n['y'] + n['h'] / 2}
        # The cover picture just left of the title (KaraFun Studio community songs have a purple one)
        im = next((m for m in images if m['x'] < n['x'] and n['x'] - (m['x'] + m['w']) < 40 and abs((m['y'] + m['h'] / 2) - c['y']) < m['h'] / 2 + 10), None)
        if im:
            c['icon'] = (im['x'], im['y'], im['w'], im['h'])
        out.append(c)
    return out


def kf_queue_count(nodes):
    import re
    for n in nodes:
        m = re.match(r'^(\d+) songs?\b', text_of(n), re.I) if n['role'] == 'AXStaticText' else None
        if m:
            return int(m.group(1))
    return None


def kf_steps(step, fn):
    try:
        return fn()
    except Exception as e:
        msg = str(e)
        raise RuntimeError(msg if msg == KF_AX_HELP or msg.startswith("KaraFun isn't") else f'{step}: {msg}')


def kf_in_front():
    """Clicks and typing go to the app in front: never send them unless that's KaraFun."""
    for _ in range(15):
        if front_app() == KF_BUNDLE:
            return
        activate(KF_BUNDLE)
        time.sleep(0.2)
    raise RuntimeError("KaraFun didn't come to the front, so I didn't click or type anything.")


def kf_menu(menu, names):
    ax = Ax(kf_pid())
    try:
        items = {text_of(n): n for n in ax.menu_items(menu)}
        for name in names:
            it = items.get(name)
            if it and it['enabled'] is not False and ax.press(it['el']):
                return name
        return ''
    finally:
        ax.close()


def kf_playing():
    """Whether a song is playing: the player's button reads "pause" while it plays (the Playback menu always says Play)."""
    ax = Ax(kf_pid())
    try:
        _, nodes, _ = kf_main(ax)
        return any(n['role'] == 'AXButton' and (n['title'] or n['desc']).lower() == 'pause' for n in nodes)
    finally:
        ax.close()


def kf_wait_results(ax, query, seconds):
    seen, res = None, None
    for _ in range(int(seconds / 0.25)):
        time.sleep(0.25)
        w, nodes, sf = kf_steps('reading the search results', lambda: kf_main(ax))
        res = kf_results(nodes, sf, query)
        if res:
            if seen == len(res):  # the same twice in a row: the list has finished filling in
                return res
            seen = len(res)
    return res


def kf_search(query):
    """Search KaraFun's catalog and return the results on screen. Done in the background (KaraFun doesn't come to
    the front): the search box is filled in through accessibility and Return is sent straight to KaraFun."""
    ax = Ax(kf_pid())
    try:
        w, nodes, sf = kf_steps('finding the search box', lambda: kf_main(ax))
        kf_steps('filling in the search', lambda: (ax.focus(sf['el']), ax.set_text(sf['el'], query), time.sleep(0.1), ax.key_to_app(KEY_RETURN)))
        res = kf_wait_results(ax, query, 6)
        if res is None:
            # The background way didn't start the search: type it with KaraFun in front instead
            kf_in_front()
            kf_steps('typing the search', lambda: (ax.click(sf['x'] + sf['w'] / 2, sf['y'] + sf['h'] / 2), time.sleep(0.2),
                                                   ax.key(KEY_A, CMD), ax.type(query), time.sleep(0.1), ax.key(KEY_RETURN)))
            res = kf_wait_results(ax, query, 8)
        return res or []
    finally:
        ax.close()


def kf_add(cands, song, artist, singer, key, tempo, to_front, to_back):
    """Pick the result, select it and Song > Add to Queue (KaraFun is in front only for that: to_front() brings it,
    to_back() puts the show back), then fill in the options box in the background and add it.
    Returns (the result picked, what got set)."""
    import re
    ax = Ax(kf_pid())
    try:
        w, nodes, _ = kf_steps('reading the queue', lambda: kf_main(ax))
        before = kf_queue_count(nodes)
        to_front()
        try:
            kf_in_front()
            # Only community versions: tell the KaraFun Studio ones by their purple cover, now that KaraFun is on screen
            pool = kf_candidates(cands, song, artist)
            if pool and kf_kind(pool[0]) == 'community':
                for c in pool:
                    if kf_kind(c) == 'community':
                        c['studio'] = kf_studio(c)
            pick = kf_pick(cands, song, artist)
            res = {'studio': pick.get('studio') if kf_kind(pick) == 'community' else None}
            it = None
            for _ in range(2):  # a second try when the first click only closed a menu or got lost
                kf_steps('selecting the song', lambda: ax.click(pick['x'], pick['y']))
                time.sleep(0.3)
                it = {text_of(n): n for n in ax.menu_items('Song')}.get('Add to Queue')
                if it and it['enabled'] is not False:
                    break
            if not it or it['enabled'] is False or not ax.press(it['el']):
                raise RuntimeError("Song menu > Add to Queue: KaraFun didn't let me add the song (nothing was selected).")
        finally:
            to_back()
        sheet = None
        for _ in range(20):
            time.sleep(0.15)
            top = ax.node(w)
            sheet = next((n for n in (ax.node(k) for k in (top['kids'] if top else [])) if n and n['role'] == 'AXSheet'), None)
            if sheet:
                break
        res.update({'options': bool(sheet), 'key': key == 0, 'tempo': tempo == 0})
        if sheet:
            def fill():
                parts = ax.walk(sheet['el'])
                box = next((n for n in parts if n['role'] in ('AXComboBox', 'AXTextField')), None)
                if box and singer:
                    # KaraFun's singer box completes names it has seen before ("Sam" can become "Sam & Alex"): set it
                    # again until it reads back as exactly this name
                    for _ in range(3):
                        ax.set_text(box['el'], singer)
                        time.sleep(0.15)
                        res['singer_shown'] = text_of(ax.node(box['el']) or {'value': '', 'title': '', 'desc': ''})
                        if res['singer_shown'] == singer:
                            break

                def nudge(title, pattern, target, most):
                    # Step the slider until the number shown with it is the one asked for, whatever size its steps are
                    for _ in range(most):
                        parts = ax.walk(sheet['el'])
                        sl = next((n for n in parts if n['role'] == 'AXSlider' and n['desc'] == title), None)
                        if not sl or not re.fullmatch(pattern, str(sl['value'] or '')):
                            return False
                        now = int(re.sub(r'[^\d+\-]', '', str(sl['value']).replace('−', '-')) or 0)
                        if now == target:
                            return True
                        if not ax.action(sl['el'], 'AXIncrement' if now < target else 'AXDecrement'):
                            return False
                        time.sleep(0.05)
                    return False
                if key:
                    res['key'] = nudge('Key', r'[+\-−]?\d+', key, 15)
                if tempo:
                    res['tempo'] = nudge('Tempo', r'[+\-−]?\d+ ?%', tempo, 60)
                add = next((n for n in ax.walk(sheet['el']) if n['role'] == 'AXButton' and (n['title'] or n['desc']) == 'Add to Queue'), None)
                if not add or not ax.press(add['el']):
                    raise RuntimeError("couldn't press Add to Queue in KaraFun's options box")
            kf_steps('filling in the options', fill)
        time.sleep(0.8)
        _, nodes, _ = kf_main(ax)
        after = kf_queue_count(nodes)
        res['added'] = None if before is None or after is None else after > before
        return pick, res
    finally:
        ax.close()


def kf_dump():
    """What the helper sees in KaraFun, for fixing problems: python3 now-playing.py --karafun dump"""
    t0 = time.time()
    ax = Ax(kf_pid())
    try:
        print('Accessibility: allowed')
        for w in ax.windows():
            nodes = ax.walk(w)
            sf = next((n for n in nodes if n['subrole'] == 'AXSearchField'), None)
            print(f'Window: {len(nodes)} items, search box {"found" if sf else "not here"} ({time.time() - t0:.2f}s)')
            for n in nodes:
                if n['role'] in ('AXStaticText', 'AXButton', 'AXSearchField', 'AXTextField', 'AXComboBox', 'AXSlider', 'AXSheet') and (text_of(n) or n['role'] != 'AXStaticText'):
                    print(f"  {n['role']:<14} {text_of(n)[:50]!r:<54} at {int(n['x'])},{int(n['y'])} {int(n['w'])}x{int(n['h'])}")
        print('Playback menu:', [text_of(n) for n in ax.menu_items('Playback')])
        print('Song menu:', [text_of(n) for n in ax.menu_items('Song')])
        print(f'Took {time.time() - t0:.2f}s')
    finally:
        ax.close()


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
                    st['playing'] = kf_playing()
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
            if cmd in ('play', 'pause') and kf_playing() == (cmd == 'play'):
                return True, 'Already playing.' if cmd == 'play' else 'Already paused.'
            names = {'play': ['Play'], 'pause': ['Pause', 'Play'], 'next': ['Play Next Song']}[cmd]  # Play pauses too
            done = kf_menu('Playback', names)
            if not done:
                return False, {'play': "KaraFun couldn't play (is anything in its queue?)", 'pause': "KaraFun couldn't pause.",
                               'next': 'There is no next song in the KaraFun queue.'}[cmd]
            return True, {'play': 'Playing.', 'pause': 'Paused.', 'next': 'Next song.'}[cmd]
        if cmd == 'queue':
            song, artist = str(a.get('song') or '').strip(), str(a.get('artist') or '').strip()
            if not song:
                return False, 'No song to look up.'
            was_front = front_app() == KF_BUNDLE
            stay = was_front or a.get('show')
            cands = kf_search(f'{song} {artist}'.strip())
            pick = kf_pick(cands, song, artist)
            if not pick:
                return False, f'Couldn\'t find "{song}"{f" by {artist}" if artist else ""} in KaraFun. Add it by hand.'
            key = max(-6, min(6, int(a.get('key') or 0)))
            tempo = max(-50, min(50, int(a.get('tempo') or 0)))
            pick, res = kf_add(cands, song, artist, str(a.get('singer') or '')[:60], key, tempo, self.show, (lambda: None) if stay else self.back)
            what = f'"{pick["t"]}"' + (f' ({pick["sub"]})' if pick.get('sub') else '')
            if res.get('added') is False:
                return False, f'Tried to queue {what}, but the KaraFun queue didn\'t get longer. Check KaraFun.'
            notes = []
            if kf_kind(pick) == 'community':
                notes.append('a KaraFun Studio community version' if res.get('studio') else
                             'a community version: KaraFun has no official one' + (
                                 "; I couldn't see which are KaraFun Studio ones (allow Terminal in Privacy & Security > Screen Recording), so check it"
                                 if res.get('studio') is None else ''))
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
        if cmd == 'dump':
            try:
                kf_dump()
            except Exception as e:
                print(kf_err(e))
            sys.exit(0)
        args = dict(zip(['song', 'artist', 'singer', 'key', 'tempo'], rest[1:]))
        KaraFun().run(cmd, args)
        sys.exit(0)
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'Now playing helper is running{" (fake music)" if FAKE else ""}. Leave this window open during the show; Ctrl+C stops it.')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')
