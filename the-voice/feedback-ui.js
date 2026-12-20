// Feedback form pieces shared by The Voice UBCO and the event player (events/feedback.js): a question as a form field,
// the hosts' summary cards, the question editor (forms are editable on the site) and keeping unsent answers on this
// device. Styles: .fb-* and .fq-* (voice.css and events/events.css). Logic: feedback-logic.js.
import { TYPES, maxLen, optionsFromText, newQuestionId } from './feedback-logic.js?v=3';

// ---- the form people fill in
export function questionHtml(q, esc, { preview = false } = {}) {
  const req = q.required ? ' <span class="fb-req" aria-label="required">*</span>' : '';
  const head = `<span class="fb-label">${esc(q.label)}${req}</span>${q.hint ? `<span class="fb-hint">${esc(q.hint)}</span>` : ''}`;
  const cls = `fb-q${q.follow ? ' fb-follow' : ''}`;
  const opt = (type, o) => `<label class="fb-opt"><input type="${type}" name="${esc(q.id)}" value="${esc(o.value)}"><span>${esc(o.label)}</span></label>`;
  if (q.type === 'scale') {
    return `<fieldset class="${cls}"><legend>${head}</legend>
      <div class="fb-scale">${Array.from({ length: 11 }, (_, n) => `<label><input type="radio" name="${esc(q.id)}" value="${n}"${q.required && !preview ? ' required' : ''}><span>${n}</span></label>`).join('')}</div>
      <div class="fb-ends" aria-hidden="true"><span>${esc(q.lo)}</span><span>${esc(q.hi)}</span></div></fieldset>`;
  }
  if (q.type === 'choice' || q.type === 'multi') return `<fieldset class="${cls}"><legend>${head}</legend><div class="fb-opts">${q.options.map((o) => opt(q.type === 'choice' ? 'radio' : 'checkbox', o)).join('')}</div></fieldset>`;
  const max = maxLen(q);
  return `<label class="${cls}">${head}${q.type === 'long' ? `<textarea name="${esc(q.id)}" rows="4" maxlength="${max}"></textarea>` : `<input type="text" name="${esc(q.id)}" maxlength="${max}" autocomplete="off">`}</label>`;
}
// The form's values for cleanAnswers: a string per question, a list for "pick any"
export function readAnswers(form, questions) {
  const fd = new FormData(form);
  return Object.fromEntries(questions.map((q) => [q.id, q.type === 'multi' ? fd.getAll(q.id) : fd.get(q.id) ?? '']));
}
// Unsent answers stay on this device as they're filled in, so "Later", a reload or closing the tab doesn't lose them
export function saveDraft(key, form) {
  if (!form) return;
  const d = {};
  for (const [k, v] of new FormData(form)) if (v !== '') (d[k] ||= []).push(v);
  try { if (Object.keys(d).length) localStorage.setItem(key, JSON.stringify(d)); else localStorage.removeItem(key); } catch {}
}
export function restoreDraft(key, form) {
  if (!form) return;
  let d;
  try { d = JSON.parse(localStorage.getItem(key) || 'null'); } catch {}
  if (!d) return;
  for (const el of form.elements) {
    const vals = d[el.name];
    if (!vals) continue;
    if (el.type === 'radio' || el.type === 'checkbox') el.checked = vals.includes(el.value);
    else if ('value' in el) el.value = vals[0];
  }
}
export const dropDraft = (key) => { try { localStorage.removeItem(key); } catch {} };

// ---- the hosts' summary: one card per question (summarize() in feedback-logic.js)
function bars(counts, labels, total, esc) {
  const max = Math.max(1, ...Object.values(counts));
  return `<ul class="fb-bars">${Object.entries(counts).map(([k, n]) => `<li><span class="fb-bar-label">${esc(labels(k))}</span>
    <span class="fb-bar"><span style="width:${(n / max) * 100}%"></span></span><span class="fb-bar-n">${n}${total ? ` <span class="muted small">(${Math.round((n / total) * 100)}%)</span>` : ''}</span></li>`).join('')}</ul>`;
}
export function summaryCard(x, esc) {
  const { q, n } = x, label = `${q.follow ? '↳ ' : ''}${esc(q.label)}`, s = n === 1 ? '' : 's';
  if (!n) return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">No answers yet.</p></article>`;
  if (q.type === 'scale') {
    return `<article class="card fb-res"><h3>${label}</h3><p class="fb-avg"><b>${x.avg == null ? '–' : x.avg.toFixed(1)}</b><span class="muted"> / 10 average · ${n} answer${s}</span></p>
      <div class="fb-hist" aria-label="How many gave each score">${x.counts.map((c, i) => `<div><span style="height:${(c / Math.max(1, ...x.counts)) * 100}%"></span><b>${i}</b><em>${c || ''}</em></div>`).join('')}</div>
      <div class="fb-ends"><span>${esc(q.lo)}</span><span>${esc(q.hi)}</span></div></article>`;
  }
  if (q.options) return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">${n} answer${s}${q.type === 'multi' ? ' (they could pick more than one)' : ''}</p>
    ${bars(x.counts, (k) => q.options.find((o) => o.value === k)?.label || k, n, esc)}</article>`;
  return `<article class="card fb-res"><h3>${label}</h3><p class="muted small">${n} answer${s}</p><ul class="fb-texts">${x.texts.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></article>`;
}
export function downloadCsv(text, name) {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/csv' })), download: name });
  a.click(); URL.revokeObjectURL(a.href);
}

// ---- the question editor. list: the questions being edited (changed in place). key names the list when a page has more
// than one (The Voice: one per role). The page passes input/change/click events from inside it to editInput / editClick.
export function editorHtml(list, esc, key = '') {
  const field = (i, k, ph, max, v) => `<input type="text" data-fq="${k}" data-i="${i}" value="${esc(v ?? '')}" maxlength="${max}" placeholder="${esc(ph)}">`;
  return `<ol class="fq-list" data-fqs="${esc(key)}">${list.map((q, i) => `<li class="fq${q.follow ? ' fq-follow' : ''}">
    <div class="fq-top"><span class="fq-n">${i + 1}</span>
      <select data-fq="type" data-i="${i}" aria-label="Kind of answer">${TYPES.map(([t, label]) => `<option value="${t}"${q.type === t ? ' selected' : ''}>${label}</option>`).join('')}</select>
      <label class="fq-tick"><input type="checkbox" data-fq="required" data-i="${i}"${q.required ? ' checked' : ''}> Required</label>
      ${i ? `<label class="fq-tick" title="Shown small, tucked under the question before it"><input type="checkbox" data-fq="follow" data-i="${i}"${q.follow ? ' checked' : ''}> Follow-up</label>` : ''}
      <span class="fq-btns"><button type="button" data-fqa="up" data-i="${i}" aria-label="Move up"${i ? '' : ' disabled'}>↑</button><button type="button" data-fqa="down" data-i="${i}" aria-label="Move down"${i < list.length - 1 ? '' : ' disabled'}>↓</button><button type="button" data-fqa="del" data-i="${i}" aria-label="Delete question">✕</button></span></div>
    ${field(i, 'label', 'The question', 200, q.label)}
    ${field(i, 'hint', 'A small note under it (optional)', 200, q.hint)}
    ${q.type === 'scale' ? `<div class="fq-ends">${field(i, 'lo', '0 means… (e.g. Terrible)', 40, q.lo)}${field(i, 'hi', '10 means… (e.g. Amazing)', 40, q.hi)}</div>` : ''}
    ${q.type === 'choice' || q.type === 'multi' ? `<textarea data-fq="options" data-i="${i}" rows="${Math.max(3, (q.options || []).length + 1)}" placeholder="One option per line">${esc((q.options || []).map((o) => o.label).join('\n'))}</textarea>` : ''}
  </li>`).join('')}</ol>
  <div class="row fq-add"><button type="button" class="btn sm" data-fqa="add" data-fqs="${esc(key)}">＋ Add a question</button><button type="button" class="linkish" data-fqa="reset" data-fqs="${esc(key)}">Back to the default questions</button></div>`;
}
// An edit typed or ticked: returns 'redraw' when the editor has to be drawn again (the kind of answer changed), else true
export function editInput(list, t) {
  const q = list[Number(t.dataset.i)], k = t.dataset.fq;
  if (!q || !k) return false;
  if (k === 'required' || k === 'follow') { q[k] = t.checked; return k === 'follow' ? 'redraw' : true; }
  if (k === 'options') { q.options = optionsFromText(t.value, q.options || []); return true; }
  if (k === 'type') {
    q.type = t.value;
    if ((q.type === 'choice' || q.type === 'multi') && !q.options) q.options = [];
    return 'redraw';
  }
  q[k] = t.value;
  return true;
}
// A button: move, delete or add (returns true; the page draws the editor again). 'reset' is the page's to do.
export function editClick(list, b) {
  const i = Number(b.dataset.i), a = b.dataset.fqa;
  if (a === 'up' && i > 0) [list[i - 1], list[i]] = [list[i], list[i - 1]];
  else if (a === 'down' && i < list.length - 1) [list[i + 1], list[i]] = [list[i], list[i + 1]];
  else if (a === 'del') list.splice(i, 1);
  else if (a === 'add') list.push({ id: newQuestionId(list), type: 'text', label: '' });
  else return false;
  if (list[0]) list[0].follow = false;
  return true;
}
