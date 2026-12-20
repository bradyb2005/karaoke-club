// The club site's look, edited by organizers at /events/#look (phase 4 piece 3): the colours, fonts and page background
// of every club page (home, events, profile, privacy, terms, contact; not The Voice, and not an event's own colours).
// Changes show on this page as they're made; Save puts them on the site (Firestore site/theme, assets/theme-logic.js).
// "Back to club defaults" puts back the club's Canva look. Background pictures: Storage site/background/.
import * as T from '../assets/theme-logic.js?v=1';
import { applyTheme, loadTheme, themeSaved } from '../assets/site-theme.js?v=1';
import { CURATED_FONTS } from './events-logic.js?v=9';

export function siteLook(c) {
  // c: { fs, db, app, SDK, main, esc, user(), ask, toast }
  const { fs, db, main, esc } = c;
  let saved = null, draft = null, dirty = false, on = false, fonts = [];
  const blank = () => ({ colours: {}, fonts: {}, bg: { kind: 'colour' } });
  const fromSaved = (t) => { const x = T.cleanTheme(t) || {}; return { colours: { ...x.colours }, fonts: { ...x.fonts }, bg: { kind: 'colour', ...x.bg } }; };
  const $ = (id) => document.getElementById(id);
  window.addEventListener('beforeunload', (e) => { if (on && dirty) { e.preventDefault(); e.returnValue = ''; } });

  async function show() {
    on = true;
    main.innerHTML = '<p class="loading"><i></i><i></i><i></i><span>Loading the site\'s look…</span></p>';
    try {
      [saved, fonts] = await Promise.all([loadTheme(), fetch('google-fonts.json').then((r) => r.json()).then((l) => l.map(([n]) => n)).catch(() => [])]);
    } catch (e) { main.innerHTML = `<p class="bad">Couldn't load it: ${esc(e.code || e.message)}</p>`; return; }
    draft = fromSaved(saved); dirty = false;
    draw();
  }
  // Leaving the page: the saved look again (anything not saved is dropped)
  function revert() {
    if (!on) return;
    on = false; dirty = false;
    applyTheme(saved);
  }
  const live = () => { applyTheme(draft, { keep: false }); dirty = true; };

  function draw() {
    const col = T.themeColours(draft), bg = draft.bg;
    const swatch = ([k, label, note]) => `<div class="swatch look-sw">${esc(label)}<small>${esc(note)}</small><div class="pair">
      <input type="color" data-tc="${k}" value="${esc(col[k])}" aria-label="${esc(label)} colour"><input type="text" data-tc="${k}" value="${esc(col[k])}" maxlength="7" aria-label="${esc(label)} colour code"></div></div>`;
    const fontBox = (k, label) => `<label class="f">${label}<input type="text" list="lookFonts" data-tf="${k}" value="${esc(draft.fonts[k] || '')}" placeholder="Poppins (the club's)" autocomplete="off"><small class="muted" id="tfMsg-${k}"></small></label>`;
    main.innerHTML = `<div class="head-row"><div><a href="#" class="linkish" data-tl="back">← Events</a><h1>Site look</h1>
        <p class="muted" style="margin:0;max-width:70ch">The colours, fonts and background of every club page (not The Voice UBCO, and not an event's own page, which has its own look in the event form). Changes show here as you make them; <b>Save</b> puts them on the site for everyone.</p></div></div>
      <div class="form">
      <section class="panel"><h2>Colours</h2>
        <div class="swatches">${T.COLOURS.slice(0, T.MAIN_COLOURS).map(swatch).join('')}</div>
        <details class="look-more"><summary>More colours</summary><div class="swatches">${T.COLOURS.slice(T.MAIN_COLOURS).map(swatch).join('')}</div></details>
      </section>
      <section class="panel"><h2>Fonts</h2>
        <p class="hint">Type the name of any Google font (the list suggests them). Blank is the club's Poppins.</p>
        <div class="grid2">${fontBox('head', 'Headings')}${fontBox('body', 'Everything else')}</div>
        <datalist id="lookFonts">${[...new Set([...CURATED_FONTS, ...fonts])].map((f) => `<option value="${esc(f)}">`).join('')}</datalist>
      </section>
      <section class="panel"><h2>Background</h2>
        <div class="grid2"><label class="f">Page background<select data-tb="kind">${T.BG_KINDS.map(([v, l]) => `<option value="${v}"${bg.kind === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
        ${bg.kind === 'gradient' ? `<div class="swatch">Fades to<div class="pair"><input type="color" data-tb="to" value="${esc(bg.to || '#0f1d5c')}" aria-label="Second colour"></div></div>
          <label class="f">Direction<select data-tb="angle">${[[180, 'Top to bottom'], [135, 'Diagonal ↘'], [90, 'Left to right'], [45, 'Diagonal ↗'], [0, 'Bottom to top']].map(([v, l]) => `<option value="${v}"${Number(bg.angle ?? 180) === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
        ${bg.kind === 'image' ? `<div class="f"><span>Picture</span><div class="row">${bg.image ? `<img class="look-thumb" src="${esc(bg.image)}" alt="">` : ''}<button type="button" class="btn sm" data-tl="bgup">${bg.image ? 'Change picture' : 'Upload a picture'}</button><span id="bgMsg" role="status" class="muted"></span></div></div>
          <label class="f">Darken it <small>so text stays easy to read</small><span class="row"><input type="range" min="0" max="${T.DIM_MAX}" step="5" data-tb="dim" value="${esc(bg.dim ?? 40)}" style="flex:1"><b id="dimPct">${esc(bg.dim ?? 40)}%</b></span></label>` : ''}</div>
      </section>
      <section class="panel"><h2>Preview</h2>
        <div class="card look-sample"><span class="label">A label</span><h2>A heading</h2><p>Some text, a <a href="#look" onclick="return false">link</a> and <span class="muted">a quieter note</span>. <span class="tag">Tag</span></p>
          <div class="row"><button type="button" class="btn primary">Main button</button><button type="button" class="btn">Button</button><button type="button" class="btn launch">Light button</button></div>
          <input type="text" placeholder="A text box" style="margin-top:12px;max-width:320px"></div>
      </section>
      <div class="save-bar"><button type="button" class="btn primary" data-tl="save">Save</button><a href="#" class="btn" data-tl="back">Cancel</a>
        <button type="button" class="btn" data-tl="reset">Back to club defaults</button><span class="msg" id="lookMsg" role="status"></span></div>
      </div>`;
  }
  const say = (t, bad) => { const m = $('lookMsg'); if (m) { m.textContent = t; m.className = `msg ${bad ? 'bad' : 'muted'}`; } };

  function onInput(e) {
    const t = e.target;
    if (t.dataset.tc) {
      const v = t.value.trim().toLowerCase(), k = t.dataset.tc;
      if (!/^#[0-9a-f]{6}$/.test(v)) return; // not a colour code (yet)
      draft.colours[k] = v;
      main.querySelectorAll(`[data-tc="${k}"]`).forEach((x) => { if (x !== t) x.value = v; });
      live();
    } else if (t.dataset.tf) {
      const k = t.dataset.tf, typed = t.value.trim(), msg = $(`tfMsg-${k}`);
      const hit = [...CURATED_FONTS, ...fonts].find((f) => f.toLowerCase() === typed.toLowerCase());
      if (!typed) delete draft.fonts[k];
      else if (hit) draft.fonts[k] = hit;
      if (msg) msg.textContent = typed && !hit ? 'Not a Google font name yet.' : '';
      if (!typed || hit) live();
    } else if (t.dataset.tb) {
      const k = t.dataset.tb;
      draft.bg[k] = k === 'angle' || k === 'dim' ? Number(t.value) : t.value;
      if (k === 'dim') { const p = $('dimPct'); if (p) p.textContent = `${t.value}%`; }
      live();
      if (k === 'kind') draw();
    }
  }
  async function onClick(e) {
    const b = e.target.closest('[data-tl]');
    if (!b) return;
    e.preventDefault();
    const a = b.dataset.tl;
    if (a === 'back') {
      if (dirty && !await c.ask('Leave without saving the site\'s look?', { ok: 'Leave', cancel: 'Keep editing' })) return;
      revert();
      location.hash = '';
    } else if (a === 'reset') {
      if (!await c.ask('Go back to the club\'s own look (its Canva colours, Poppins and the plain blue background)? Save to put it on the site.', { ok: 'Club defaults', cancel: 'Keep these' })) return;
      draft = blank(); live(); draw();
      say('The club\'s own look. Save to put it back on the site.');
    } else if (a === 'bgup') uploadBg();
    else if (a === 'save') {
      const t = T.cleanTheme(draft);
      if (draft.bg.kind === 'image' && !draft.bg.image) { say('Upload a picture for the background first, or pick another background.', true); return; }
      b.disabled = true; say('Saving…');
      try {
        const ref = fs.doc(db, 'site', 'theme');
        if (t) await fs.setDoc(ref, { ...t, updatedAt: fs.serverTimestamp(), updatedBy: c.user().email });
        else await fs.deleteDoc(ref);
        saved = t; dirty = false;
        themeSaved(t);
        say(t ? '✓ Saved: every club page has this look now.' : '✓ Saved: the site is back to the club\'s own look.');
      } catch (err) { say(`Couldn't save: ${err.code || err.message}${/permission/.test(err.code || '') ? ' (have the new Firestore rules been published?)' : ''}`, true); }
      b.disabled = false;
    }
  }
  // A background picture: made at most 1920 px wide and saved as a JPEG in Storage
  function uploadBg() {
    const input = Object.assign(document.createElement('input'), { type: 'file', accept: 'image/png,image/jpeg,image/webp' });
    input.onchange = async () => {
      const f = input.files?.[0], msg = $('bgMsg');
      if (!f) return;
      msg.textContent = 'Uploading…';
      try {
        const src = URL.createObjectURL(f);
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Couldn\'t open that picture. Try a JPEG or PNG.')); i.src = src; });
        const k = Math.min(1, 1920 / Math.max(img.naturalWidth, img.naturalHeight));
        const cv = Object.assign(document.createElement('canvas'), { width: Math.round(img.naturalWidth * k), height: Math.round(img.naturalHeight * k) });
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        URL.revokeObjectURL(src);
        const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.82));
        const st = await import(`${c.SDK}/firebase-storage.js`), r = st.ref(st.getStorage(c.app), `site/background/${Date.now().toString(36)}.jpg`);
        await st.uploadBytes(r, blob, { contentType: 'image/jpeg' });
        draft.bg = { ...draft.bg, kind: 'image', image: await st.getDownloadURL(r) };
        live(); draw();
        say('Picture uploaded. Save to put it on the site.');
      } catch (err) { msg.textContent = `Couldn't upload: ${err.code || err.message}`; msg.className = 'bad'; }
    };
    input.click();
  }
  return { show: () => { main.oninput = onInput; main.onclick = onClick; return show(); }, revert };
}
