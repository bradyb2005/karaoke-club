#!/usr/bin/env python3
"""Karaoke Club event player: KaraFun helper for regular karaoke nights.

Run it on the Mac with KaraFun, before the night (the host page's KaraFun box has the command to copy):

    python3 karafun-helper.py

It needs The Voice's helper, now-playing.py, in the same folder: it uses that file's KaraFun code (searching,
picking the right version, Song > Add to Queue and the options box), so both get the same fixes.

What it does, for the host page open in a browser on this Mac (http://127.0.0.1:47614; nothing leaves your Mac):
  - "Add all to KaraFun": queues the night's songs in KaraFun in queue order, with the singers' names
  - reads each song's length from KaraFun's search results (the page saves it for every event's queue times)
  - looks up songs guests asked for that aren't in KaraFun's main list among KaraFun's community versions
  - takes songs out of KaraFun's queue when they're removed on the site
  - keeps KaraFun's queue in the site's order (by typing each song's new number in KaraFun's # column; while a song
    plays, KaraFun's #1 is left alone)
  - swaps the projector between KaraFun and the big screen (the browser): KaraFun to the front (and play) when the
    host presses Play in KaraFun, the browser back to the front when the song is done
  - the Music app (Apple Music) between songs, exactly as The Voice's helper does it (its Music code): what's playing
    for the big screen's "Now playing" card, and the host's Fade out / Fade in / Skip song buttons
Stop it with Ctrl+C.

The first time, switch on Terminal in System Settings > Privacy & Security > Accessibility (and Screen & System
Audio Recording, used to spot KaraFun Studio community versions by their purple cover). In KaraFun, keep
Playback > Ask Options on so the singers' names are filled in. Your browser may ask whether the site may reach
devices on your local network: allow it.

Try it from Terminal:
    python3 karafun-helper.py --lookup "Bohemian Rhapsody" "Queen"     (search only: what it would pick, and lengths)
    python3 karafun-helper.py --queue "Bohemian Rhapsody" "Queen" "Sam T."
    python3 karafun-helper.py --queue-list                (KaraFun's queue as the helper reads it)
    python3 karafun-helper.py --move "Mamma Mia" 1        (move a song in KaraFun's queue: 1 = the top)
    python3 karafun-helper.py --remove "Mamma Mia"        (take a song out of KaraFun's queue)
    python3 karafun-helper.py --dump      (everything it sees in KaraFun, for fixing problems)
Testing without a Mac or KaraFun: python3 karafun-helper.py --fake
"""
import importlib.util
import json
import os
import re
import sys
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

PORT = 47614
HERE = os.path.dirname(os.path.abspath(__file__))
FAKE = '--fake' in sys.argv


def load_now_playing():
    # Next to this file (downloaded together), or where it lives in the site's code
    path = next((p for p in (os.path.join(HERE, 'now-playing.py'), os.path.join(HERE, '..', '..', 'the-voice', 'tools', 'now-playing.py'))
                 if os.path.exists(p)), None)
    if not path:
        sys.exit("now-playing.py isn't next to this file. Copy the whole command from the host page's KaraFun box "
                 "(it downloads both files) and paste it in Terminal again.")
    spec = importlib.util.spec_from_file_location('now_playing', path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


NP = load_now_playing()


# ---------------------------------------------------------------- song lengths
LEN_RE = re.compile(r'^\s*(?:(\d{1,2}):)?(\d{1,2}):(\d{2})\s*$')


def parse_len(t):
    """'3:45' -> 225, '1:02:03' -> 3723, anything else -> 0. Same as parseLen in queue-logic.js."""
    m = LEN_RE.match(str(t or ''))
    if not m or int(m.group(3)) >= 60:
        return 0
    return int(m.group(1) or 0) * 3600 + int(m.group(2)) * 60 + int(m.group(3))


SUB_KINDS = ('karaoke', 'community', 'song', 'suggestion')


def title_rows(cands):
    """The results that are titles. kf_results gives every line in the results pane, the line under each title
    (its "sub": "Karaoke · Queen") included, so leave out the lines that are the previous one's sub."""
    out = []
    for i, c in enumerate(cands):
        if i and cands[i - 1].get('sub') == c.get('t') and NP.kf_norm(c.get('t')).startswith(SUB_KINDS):
            continue
        out.append(c)
    return out


def attach_lengths(cands, lens):
    """Give each title result the song length shown on its row. lens is [(x, y, secs)] for the lengths on screen.
    KaraFun lays results out in two columns, each row ending in its length ("06:02"), level with the title and the line
    under it: a title's length is the first one to its right, on its row (from a few points above it to 40 below)."""
    for c in title_rows(cands):
        if 'x' not in c or 'y' not in c:
            continue
        right = [(x - c['x'], secs) for x, y, secs in lens if x > c['x'] and -8 <= y - c['y'] <= 40]
        if right:
            c['secs'] = min(right)[1]
    return cands


def read_lengths(cands):
    """Read the lengths on screen next to the search results just found (KaraFun shows them on each row)."""
    if not cands:
        return cands
    ax = NP.Ax(NP.kf_pid())
    try:
        _, nodes, _ = NP.kf_main(ax)
        xs = [c['x'] for c in cands if 'x' in c]
        left = min(xs) - 400 if xs else -1e9
        lens = [(n['x'], n['y'] + n['h'] / 2, parse_len(NP.text_of(n))) for n in nodes
                if n['role'] == 'AXStaticText' and n['x'] > left and parse_len(NP.text_of(n))]
        return attach_lengths(cands, lens)
    except Exception:
        return cands  # lengths are a nice-to-have: never fail a queue or lookup over them
    finally:
        ax.close()


# ---------------------------------------------------------------- KaraFun's queue
def queue_rows(nodes):
    """KaraFun's queue as [{pos, title, artist, singer, field, x, y, w, h}], top first. nodes: kf_main's (screen-reader
    order). The queue is the table after the "Queue" pop-up button; each row reads #, (options), title, artist, singer,
    and the # and the singer are text fields."""
    start = next((i for i, n in enumerate(nodes) if n['role'] == 'AXPopUpButton' and NP.text_of(n) == 'Queue'), None)
    if start is None:
        return None
    table = next((n for n in nodes[start:] if n['role'] == 'AXTable'), None)
    if not table:
        return None
    t0 = nodes.index(table)
    end = next((i for i in range(t0 + 1, len(nodes)) if nodes[i]['role'] in ('AXColumn', 'AXToolbar')), len(nodes))
    rows, cur = [], None
    for n in nodes[t0 + 1:end]:
        if n['role'] == 'AXRow':
            cur = {'x': n['x'], 'y': n['y'], 'w': n['w'], 'h': n['h'], 'texts': [], 'el': n['el'], 'table': table['el']}
            rows.append(cur)
        elif cur is not None and n['role'] in ('AXStaticText', 'AXTextField'):
            cur['texts'].append(n)
    out = []
    for r in rows:
        t = r.pop('texts')
        if not t or not str(NP.text_of(t[0])).strip().isdigit():
            continue
        vals = [NP.text_of(n) for n in t[1:]] + ['', '', '']
        out.append({**r, 'pos': int(NP.text_of(t[0])), 'field': t[0], 'title': vals[0], 'artist': vals[1],
                    'singer': NP.text_of(t[-1]) if len(t) >= 4 and t[-1]['role'] == 'AXTextField' else ''})
    return out


def read_queue_now():
    ax = NP.Ax(NP.kf_pid())
    try:
        return read_queue(ax)
    finally:
        ax.close()


def read_queue(ax):
    _, nodes, _ = NP.kf_main(ax)
    rows = queue_rows(nodes)
    if rows is None:
        raise RuntimeError("Couldn't find KaraFun's queue. Show it on the right (View > Queue).")
    return rows


def find_row(rows, title, singer=''):
    nt, ns = NP.kf_norm(title), NP.kf_norm(singer)
    return next((i for i, r in enumerate(rows) if NP.kf_norm(r['title']) == nt and (not ns or NP.kf_norm(r['singer']) == ns)), None)


def match_rows(want, rows):
    """For each song the site wants in KaraFun ([{title, singer}]), the index of its row in KaraFun's queue, or None:
    the same title and singer, else the only row left with that title (KaraFun may not have the singer's name).
    Same as kfMatch in queue-logic.js."""
    used, out = set(), []
    for w in want:
        t, sg = NP.kf_norm(w.get('title')), NP.kf_norm(w.get('singer'))
        i = next((k for k, r in enumerate(rows) if k not in used and NP.kf_norm(r['title']) == t and NP.kf_norm(r['singer']) == sg), None)
        if i is None:
            same = [k for k, r in enumerate(rows) if k not in used and NP.kf_norm(r['title']) == t]
            i = same[0] if len(same) == 1 else None
        if i is not None:
            used.add(i)
        out.append(i)
    return out


def target_order(want, rows, lock_first):
    """KaraFun's rows (their indexes now) in the order they should be: the site's songs in the site's order, then any
    others (added by hand) as they are. lock_first: a song is playing, so KaraFun's #1 stays put.
    Same as kfTarget in queue-logic.js."""
    head = [0] if lock_first and rows else []
    mine = [i for i in match_rows(want, rows) if i is not None and i not in head]
    return head + mine + [k for k in range(len(rows)) if k not in mine and k not in head]


def type_pos(ax, row, to):
    """Move a queue row to position `to` by typing it in the row's # box (KaraFun can stay in the background)."""
    f = row['field']
    ax.focus(f['el'])
    ok = ax.set_text(f['el'], str(to))
    ax.action(f['el'], 'AXConfirm')
    ax.key_to_app(NP.KEY_RETURN)
    time.sleep(0.5)
    return ok


def sync_queue(want):
    """Put KaraFun's queue in the site's order, one move at a time, checking KaraFun's queue before each."""
    ax = NP.Ax(NP.kf_pid())
    try:
        rows = read_queue(ax)
        lock = bool(rows) and NP.kf_playing()
        target = target_order(want, rows, lock)
        if target == list(range(len(rows))):
            return {'ok': True, 'moved': 0, 'msg': "KaraFun's order already matches."}
        ident = lambda r: (r['title'], r['artist'], r['singer'])
        goal = [ident(rows[k]) for k in target]
        moved = 0
        for i in range(len(goal)):
            cur = read_queue(ax)
            ids = [ident(r) for r in cur]
            if i < len(ids) and ids[i] == goal[i]:
                continue
            j = next((k for k in range(i, len(ids)) if ids[k] == goal[i]), None)
            if j is None:
                return {'ok': False, 'moved': moved, 'error': "KaraFun's queue changed while I was moving songs. Try again."}
            type_pos(ax, cur[j], i + 1)
            moved += 1
        ok = [ident(r) for r in read_queue(ax)] == goal
        return {'ok': ok, 'moved': moved, **({'msg': f'Moved {moved} song{"s" if moved != 1 else ""} in KaraFun.'} if ok else
                                             {'error': "KaraFun didn't take every move. Check its queue."})}
    finally:
        ax.close()


KEY_ESCAPE = 53


def right_click(ax, x, y):
    """A real right-click (two-finger click) at (x, y): the app in front gets it."""
    pt = NP.CGPoint(round(x), round(y))
    for kind in (5, 3, 4):  # moved, right down, right up
        ax.post(ax.CG.CGEventCreateMouseEvent(None, kind, pt, 1))
        time.sleep(0.05)


def menu_item_named(ax, name):
    """The open context menu's item with exactly this name, or None (the menu bar's menus don't have queue items)."""
    for n in ax.walk(ax.app, 12000):
        if n['role'] == 'AXMenuItem' and NP.text_of(n) == name and n['enabled'] is not False:
            return n
    return None


def remove_from_queue(title, singer='', back=None):
    """Take a song out of KaraFun's queue the way a person does: right-click its row (KaraFun comes to the front for
    that) and choose "Remove from Queue", exactly that item, nothing else; if it isn't there, Esc closes the menu.
    Checks the queue got one shorter. Never the song playing now. Returns (how, message); back() puts the show's
    browser back in front afterwards."""
    ax = NP.Ax(NP.kf_pid())
    try:
        rows = read_queue(ax)
        i = find_row(rows, title, singer)
        if i is None:
            return 'gone', f'"{title}" isn\'t in KaraFun\'s queue.'
        if i == 0 and NP.kf_playing():
            return '', f'"{title}" is playing in KaraFun right now, so I left it.'
        n, r = len(rows), rows[i]
        NP.kf_in_front()
        try:
            right_click(ax, r['x'] + r['w'] * 0.45, r['y'] + r['h'] / 2)  # the title column, away from the # and singer boxes
            item = None
            for _ in range(10):
                time.sleep(0.15)
                item = menu_item_named(ax, 'Remove from Queue')
                if item:
                    break
            if not item:
                ax.key(KEY_ESCAPE)
                return '', f'Couldn\'t take "{title}" out of KaraFun\'s queue (no "Remove from Queue" in its right-click menu). Remove it in KaraFun.'
            ax.press(item['el'])
            time.sleep(0.6)
        finally:
            if back:
                back()
        if len(read_queue(ax)) == n - 1:
            return 'menu', f'Took "{title}" out of KaraFun\'s queue.'
        return '', f'Chose "Remove from Queue" for "{title}", but KaraFun\'s queue didn\'t get shorter. Check KaraFun.'
    finally:
        ax.close()


def drag(ax, x0, y0, x1, y1):
    """A real mouse drag from (x0, y0) to (x1, y1) (KaraFun must be in front)."""
    CG, P = ax.CG, NP.CGPoint
    ax.post(CG.CGEventCreateMouseEvent(None, 5, P(round(x0), round(y0)), 0))  # moved
    time.sleep(0.05)
    ax.post(CG.CGEventCreateMouseEvent(None, 1, P(round(x0), round(y0)), 0))  # left down
    time.sleep(0.15)
    for k in range(1, 13):
        f = k / 12
        ax.post(CG.CGEventCreateMouseEvent(None, 6, P(round(x0 + (x1 - x0) * f), round(y0 + (y1 - y0) * f)), 0))  # dragged
        time.sleep(0.03)
    time.sleep(0.15)
    ax.post(CG.CGEventCreateMouseEvent(None, 2, P(round(x1), round(y1)), 0))  # left up
    time.sleep(0.4)


def move_in_queue(title, to, singer='', ways=('number', 'drag')):
    """Move a song to position `to` (1 = top) in KaraFun's queue. Tries typing the new number in its # box, then
    dragging its row; checks KaraFun's queue after each. Returns (how, message)."""
    ax = NP.Ax(NP.kf_pid())
    try:
        rows = read_queue(ax)
        i = find_row(rows, title, singer)
        if i is None:
            return '', f'"{title}" isn\'t in KaraFun\'s queue.'
        to = max(1, min(len(rows), int(to)))
        if i + 1 == to:
            return 'already', f'"{title}" is already #{to}.'
        order = lambda rs: [NP.kf_norm(r['title']) for r in rs]
        want = order(rows)
        want.insert(to - 1, want.pop(i))
        tried = []
        if 'number' in ways:
            f = rows[i]['field']
            ok = ax.focus(f['el']) and ax.set_text(f['el'], str(to))
            ax.action(f['el'], 'AXConfirm')
            ax.key_to_app(NP.KEY_RETURN)
            time.sleep(0.6)
            if order(read_queue(ax)) == want:
                return 'number', f'Moved "{title}" to #{to} by typing its number.'
            tried.append('typing its number' + ('' if ok else " (KaraFun wouldn't let me change it)"))
            rows = read_queue(ax)
            i = find_row(rows, title, singer)
        if 'drag' in ways and i is not None:
            NP.kf_in_front()
            r, t = rows[i], rows[to - 1]
            y1 = t['y'] + (4 if to - 1 < i else t['h'] - 4)  # top edge of the row it goes above, or bottom of the one it goes under
            drag(ax, r['x'] + r['w'] * 0.45, r['y'] + r['h'] / 2, r['x'] + r['w'] * 0.45, y1)
            if order(read_queue(ax)) == want:
                return 'drag', f'Moved "{title}" to #{to} by dragging it.'
            tried.append('dragging it')
        return '', f'Couldn\'t move "{title}" ({" and ".join(tried)} didn\'t change KaraFun\'s order).'
    finally:
        ax.close()


def dump():
    """Everything the helper can see in KaraFun, with what each thing lets it do, and every menu:
    python3 karafun-helper.py --dump > ~/Developer/brady-website-local/karafun-dump.txt"""
    ax = NP.Ax(NP.kf_pid())
    try:
        for w in ax.windows():
            print(f'== Window {NP.text_of(ax.node(w) or {"value": "", "title": "", "desc": ""})!r}')
            for n in ax.walk(w, 8000):
                acts = [a for a in (ax.get(n['el'], 'AXActionNames') or []) if isinstance(a, str) and a not in ('AXScrollToVisible', 'AXShowDefaultUI', 'AXShowAlternateUI')]
                t = NP.text_of(n)
                if not t and not acts and n['role'] in ('AXGroup', 'AXImage', 'AXScrollArea', 'AXSplitGroup', 'AXUnknown', 'AXLayoutArea'):
                    continue
                print(f"{n['role']:<16} {n['subrole'][:14]:<15} {t[:50]!r:<53} at {int(n['x'])},{int(n['y'])} {int(n['w'])}x{int(n['h'])}"
                      + (f"  actions: {', '.join(acts)}" if acts else ''))
        bar = ax.get(ax.app, 'AXMenuBar')
        for top in (ax.node(bar[1])['kids'] if bar else []):
            t = ax.node(top)
            if t:
                print(f"== Menu {t['title']!r}:", [NP.text_of(n) for n in ax.walk(top, 400) if n['role'] == 'AXMenuItem'])
    finally:
        ax.close()


def artist_ok(c, artist):
    na = NP.kf_norm(artist)
    return not na or na in NP.kf_norm(c.get('sub'))


def lookup_pick(cands, song, artist):
    """For a song a guest asked about: the best KaraFun result with the same title AND artist (official or community),
    or None. Stricter than queueing, so a same-named song by someone else doesn't count as found."""
    return next((c for c in NP.kf_candidates(cands, song, artist) if artist_ok(c, artist)), None)


# ---------------------------------------------------------------- jobs
def clean(item):
    s = lambda k, n: str(item.get(k) or '').strip()[:n]
    return {'id': s('id', 200), 'song': s('song', 200), 'artist': s('artist', 200), 'singer': s('singer', 60)}


class Jobs:
    """Songs to queue and songs to look up, done one at a time (KaraFun can only do one thing at once).
    The page asks for /status about every two seconds and picks up the results it hasn't seen (seq)."""

    def __init__(self):
        self.todo = deque()
        self.cv = threading.Condition()
        self.current = None
        self.results = []  # the last 300: {seq, kind, id, ...}
        self.seq = 0
        self.kf = NP.KaraFun()
        self.kfq, self.kfq_at = None, 0  # KaraFun's queue as last read: {rows, playing} or {error}

    def add_remove(self, items):
        """Songs to take out of KaraFun's queue: [{id, title, singer}]."""
        n = 0
        with self.cv:
            have = {j['id'] for j in self.todo if j['kind'] == 'remove'}
            for it in items[:200]:
                if not isinstance(it, dict) or not str(it.get('title') or '').strip():
                    continue
                j = {'kind': 'remove', 'id': str(it.get('id') or it['title'])[:200], 'song': str(it['title'])[:200], 'artist': '',
                     'singer': str(it.get('singer') or '')[:60]}
                if j['id'] not in have:
                    have.add(j['id'])
                    self.todo.append(j)
                    n += 1
            self.cv.notify()
        return n

    def add_sync(self, want):
        """Put KaraFun in this order: replaces a sync that hasn't started yet (only the newest order matters)."""
        want = [{'title': str(w.get('title') or '')[:200], 'singer': str(w.get('singer') or '')[:60]} for w in want[:200] if isinstance(w, dict)]
        with self.cv:
            self.todo = deque(j for j in self.todo if j['kind'] != 'sync')
            self.todo.append({'kind': 'sync', 'id': 'sync', 'song': "KaraFun's order", 'artist': '', 'want': want})
            self.cv.notify()
        return 1

    def add_screen(self, cmd):
        """KaraFun or the big screen on the projector: goes first (before songs waiting to be queued); only the newest counts."""
        if cmd not in ('show', 'play', 'back'):
            return 0
        with self.cv:
            self.todo = deque(j for j in self.todo if j['kind'] != 'screen')
            self.todo.appendleft({'kind': 'screen', 'id': 'screen', 'song': {'show': 'Show KaraFun', 'play': 'Play in KaraFun', 'back': 'Back to the big screen'}[cmd],
                                  'artist': '', 'cmd': cmd})
            self.cv.notify()
        return 1

    def read_kf(self):
        rows = read_queue_now()
        return {'rows': [{k: r[k] for k in ('title', 'artist', 'singer')} for r in rows], 'playing': bool(rows) and NP.kf_playing()}

    def kf_queue(self):
        """KaraFun's queue for the page (read at most every 3 seconds, and not while a job is working KaraFun)."""
        if time.time() - self.kfq_at > 3 and not self.current:
            self.kfq_at = time.time()
            try:
                self.kfq = self.read_kf()
            except Exception as e:
                self.kfq = {'error': NP.kf_err(e)}
        return self.kfq

    def add(self, kind, items):
        n = 0
        with self.cv:
            have = {(j['kind'], j['id']) for j in self.todo}
            if self.current:
                have.add((self.current['kind'], self.current['id']))
            for it in items[:200]:
                if not isinstance(it, dict):
                    continue
                j = {'kind': kind, **clean(it)}
                if j['id'] and j['song'] and (kind, j['id']) not in have:
                    have.add((kind, j['id']))
                    self.todo.append(j)
                    n += 1
            self.cv.notify()
        return n

    def status(self, since):
        kfq = self.kf_queue()
        with self.cv:
            return {'helper': 'events', 'screen': True, 'music': True, 'fake': FAKE, 'running': True if FAKE else NP.kf_running(),
                    'busy': self.current and {k: self.current[k] for k in ('kind', 'id', 'song')},
                    'todo': [{'kind': j['kind'], 'id': j['id']} for j in self.todo],
                    'seq': self.seq, 'results': [r for r in self.results if r['seq'] > since], 'kfq': kfq}

    def worker(self):
        while True:
            with self.cv:
                while not self.todo:
                    self.cv.wait()
                self.current = j = self.todo.popleft()
            try:
                r = self.run(j)
            except Exception as e:
                r = {'ok': False, 'error': NP.kf_err(e)}
            with self.cv:
                self.seq += 1
                r = {'seq': self.seq, 'kind': j['kind'], 'id': j['id'], 'song': j['song'], 'artist': j['artist'], **r}
                self.results = (self.results + [r])[-300:]
                self.current = None
                self.kfq_at = 0  # read KaraFun's queue again on the next /status
            what = f'"{j["song"]}"' + (f' by {j["artist"]}' if j['artist'] else '')
            if r.get('error'):
                print(f'{j["kind"]} {what}: failed: {r["error"]}', flush=True)
            else:
                print(f'{j["kind"]} {what}: {r.get("msg", "")}', flush=True)

    def run(self, j):
        if j['kind'] == 'screen':
            ok, msg = self.kf.do(j['cmd'], {'show': True})
            return {'ok': bool(ok), **({'msg': msg} if ok else {'error': msg})}
        if j['kind'] == 'lookup':
            return self.lookup(j)
        if j['kind'] == 'remove':
            if not NP.kf_running():
                return {'ok': False, 'error': "KaraFun isn't open on this Mac."}
            was_front = NP.front_app() == NP.KF_BUNDLE
            how, msg = remove_from_queue(j['song'], j['singer'], back=None if was_front else self.kf.back)
            return {'ok': bool(how), 'how': how, **({'msg': msg} if how else {'error': msg})}
        if j['kind'] == 'sync':
            if not NP.kf_running():
                return {'ok': False, 'error': "KaraFun isn't open on this Mac."}
            return sync_queue(j['want'])
        return self.queue(j)

    def lookup(self, j):
        if not NP.kf_running():
            return {'error': "KaraFun isn't open on this Mac."}
        cands = read_lengths(NP.kf_search(f'{j["song"]} {j["artist"]}'.strip()))
        pick = lookup_pick(cands, j['song'], j['artist'])
        if not pick:
            return {'found': False, 'msg': 'Not on KaraFun.'}
        community = NP.kf_kind(pick) == 'community'
        return {'found': True, 'title': pick['t'], 'sub': pick.get('sub', ''), 'secs': pick.get('secs') or 0, 'community': community,
                'msg': f'Found "{pick["t"]}" ({pick.get("sub", "")})' + (f', {pick["secs"] // 60}:{pick["secs"] % 60:02d}' if pick.get('secs') else '') + '.'}

    def queue(self, j):
        if not NP.kf_running():
            return {'ok': False, 'error': "KaraFun isn't open on this Mac."}
        was_front = NP.front_app() == NP.KF_BUNDLE
        cands = read_lengths(NP.kf_search(f'{j["song"]} {j["artist"]}'.strip()))
        if not NP.kf_pick(cands, j['song'], j['artist']):
            return {'ok': False, 'error': f'Couldn\'t find "{j["song"]}" by {j["artist"]} in KaraFun. Add it by hand.'}
        pick, res = NP.kf_add(cands, j['song'], j['artist'], j['singer'], 0, 0, self.kf.show, (lambda: None) if was_front else self.kf.back)
        if res.get('added') is False:
            return {'ok': False, 'error': f'Tried to queue "{pick["t"]}", but the KaraFun queue didn\'t get longer. Check KaraFun.'}
        notes = []
        if NP.kf_kind(pick) == 'community':
            notes.append('KaraFun Studio community version' if res.get('studio') else 'community version')
        if not res.get('options'):
            notes.append("singer's name not set: turn on Playback > Ask Options in KaraFun")
        return {'ok': True, 'title': pick['t'], 'secs': pick.get('secs') or 0, 'community': NP.kf_kind(pick) == 'community',
                'named': bool(res.get('options')), 'msg': f'Queued "{pick["t"]}"' + (f' ({"; ".join(notes)})' if notes else '') + '.'}


class FakeJobs(Jobs):
    """Pretend KaraFun, for trying the page without a Mac: every song is found (3:35) except titles with "nope"."""

    def __init__(self):
        super().__init__()
        self.fq = []  # the pretend KaraFun queue

    def read_kf(self):
        return {'rows': list(self.fq), 'playing': False}

    def run(self, j):
        time.sleep(0.8)
        if j['kind'] == 'screen':
            return {'ok': True, 'msg': f'(fake) {j["song"]}.'}
        if j['kind'] == 'remove':
            k = find_row(self.fq, j['song'], j['singer'])
            if k is not None:
                self.fq.pop(k)
            return {'ok': True, 'how': 'menu' if k is not None else 'gone', 'msg': '(fake) Taken out of KaraFun\'s queue.'}
        if j['kind'] == 'sync':
            t = target_order(j['want'], self.fq, False)
            moved = sum(1 for i, k in enumerate(t) if i != k)
            self.fq = [self.fq[k] for k in t]
            return {'ok': True, 'moved': moved, 'msg': f'(fake) Put KaraFun in the site\'s order ({moved} out of place).'}
        if j['kind'] == 'queue':
            self.fq.append({'title': j['song'], 'artist': j['artist'], 'singer': j['singer']})
        if j['kind'] == 'lookup':
            if 'nope' in j['song'].lower():
                return {'found': False, 'msg': '(fake) Not on KaraFun.'}
            return {'found': True, 'title': j['song'], 'secs': 215, 'community': True, 'msg': '(fake) Found a community version.'}
        return {'ok': True, 'title': j['song'], 'secs': 180 + len(j['song']) * 3 % 120, 'community': False, 'named': True, 'msg': '(fake) Queued.'}


jobs = FakeJobs() if FAKE else Jobs()


class Handler(BaseHTTPRequestHandler):
    def origin(self):
        o = self.headers.get('Origin', '')
        return (True, None) if not o else ((True, NP.allowed_origin(o)) if NP.allowed_origin(o) else (False, None))

    def reply(self, code, body=None):
        data = json.dumps(body if body is not None else {}).encode()
        ok, allow = self.origin()
        self.send_response(code)
        if allow:
            self.send_header('Access-Control-Allow-Origin', allow)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(204 if self.origin()[0] else 403)

    def raw(self, code, data, ctype):
        ok, allow = self.origin()
        self.send_response(code)
        if allow:
            self.send_header('Access-Control-Allow-Origin', allow)
            self.send_header('Vary', 'Origin')
        self.send_header('Access-Control-Allow-Private-Network', 'true')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.origin()[0]:
            return self.reply(403)
        u = urlparse(self.path)
        # The Music app, for the big screen's Now playing card (The Voice's helper's /now and /art)
        if u.path == '/now':
            try:
                return self.reply(200, NP.music.now())
            except Exception as e:
                msg = str(e)
                if '-1743' in msg or 'not allowed' in msg.lower() or 'not authori' in msg.lower():
                    msg = 'macOS is blocking Terminal from reading Music. Open System Settings > Privacy & Security > Automation, find Terminal and switch on Music.'
                return self.reply(200, {'state': 'error', 'playing': False, 'error': msg})
        if u.path == '/art':
            art, art_type = NP.music.get_art() if hasattr(NP.music, 'get_art') else (NP.music.art, NP.music.art_type)
            return self.raw(200, art, art_type) if art else self.reply(404)
        if u.path != '/status':
            return self.reply(404)
        try:
            since = int((parse_qs(u.query).get('since') or ['0'])[0])
        except ValueError:
            since = 0
        self.reply(200, jobs.status(since))

    def do_POST(self):
        if not self.origin()[0]:
            return self.reply(403)
        path = urlparse(self.path).path
        if path not in ('/queue', '/lookup', '/sync', '/remove', '/screen', '/fade-out', '/fade-in', '/next'):
            return self.reply(404)
        try:
            body = json.loads(self.rfile.read(min(200000, int(self.headers.get('Content-Length') or 0))) or b'{}')
        except ValueError:
            body = {}
        if path in ('/fade-out', '/fade-in', '/next'):  # the Music app, as The Voice's helper does it
            try:
                seconds = min(20.0, max(0.5, float((body or {}).get('seconds') or 4))) if isinstance(body, dict) else 4.0
            except (TypeError, ValueError):
                seconds = 4.0
            if path == '/next':
                threading.Thread(target=NP.music.skip, args=(1.0,), daemon=True).start()  # always a 1-second fade
            else:
                threading.Thread(target=NP.music.fade, args=(path == '/fade-out', seconds), daemon=True).start()
            return self.reply(202, {'ok': True})
        if path == '/screen':
            n = jobs.add_screen(body.get('cmd') if isinstance(body, dict) else None)
            return self.reply(202 if n else 400, {'ok': bool(n)})
        songs = body.get('songs') if isinstance(body, dict) else None
        if not isinstance(songs, list):
            return self.reply(400, {'ok': False})
        self.reply(202, {'ok': True, 'added': jobs.add_sync(songs) if path == '/sync' else jobs.add_remove(songs) if path == '/remove' else jobs.add(path[1:], songs)})

    def log_message(self, *args):
        pass


def main():
    if '--queue-list' in sys.argv or '--move' in sys.argv or '--remove' in sys.argv:
        try:
            if '--remove' in sys.argv:
                rest = sys.argv[sys.argv.index('--remove') + 1:]
                how, msg = remove_from_queue(rest[0], rest[1] if len(rest) > 1 else '')
                print(msg)
            if '--move' in sys.argv:
                rest = sys.argv[sys.argv.index('--move') + 1:]
                print(move_in_queue(rest[0], rest[1], rest[2] if len(rest) > 2 else '')[1])
            ax = NP.Ax(NP.kf_pid())
            try:
                for r in read_queue(ax):
                    print(f"  {r['pos']:>2}. {r['title']!r} by {r['artist']!r}, sung by {r['singer']!r}")
            finally:
                ax.close()
        except Exception as e:
            print(NP.kf_err(e))
        return
    if '--dump' in sys.argv:
        try:
            dump()
        except Exception as e:
            print(NP.kf_err(e))
        return
    for flag in ('--lookup', '--queue'):
        if flag in sys.argv:
            rest = sys.argv[sys.argv.index(flag) + 1:]
            j = {'kind': flag[2:], **clean(dict(zip(['song', 'artist', 'singer'], rest), id='x'))}
            if flag == '--lookup' and not FAKE:
                try:
                    cands = read_lengths(NP.kf_search(f'{j["song"]} {j["artist"]}'.strip()))
                    for c in title_rows(cands):
                        print(f"  {c['t'][:45]!r:<48} {c.get('sub', '')[:40]!r:<43} {c.get('secs') or '-'}")
                except Exception as e:
                    print(NP.kf_err(e))
            try:
                print(json.dumps(jobs.run(j), indent=1))
            except Exception as e:
                print(NP.kf_err(e))
            return
    threading.Thread(target=jobs.worker, daemon=True).start()
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    print(f'KaraFun helper for the event player is running{" (fake KaraFun)" if FAKE else ""}. '
          'Leave this window open during the night; Ctrl+C stops it.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nStopped.')


if __name__ == '__main__':
    main()
