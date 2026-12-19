// The club pages' own messages and questions, in place of the browser's alert(), confirm() and prompt() boxes.
// Styles: assets/club.css (.club-toast, .club-ask).
//   toast('Saved')                         a message that drops in from the top for a few seconds (tap to close)
//   toast('Couldn't save', 'bad')          the same with an orange edge ('good' for green)
//   await ask('Delete it?', { ok: 'Delete' })   true or false
//   await askText('Its date', '2027-04-01')                    what they typed, or null if they cancelled

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let toastEl = null, toastTimer = 0;
export function toast(text, kind = '') {
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.setAttribute('role', 'status');
    toastEl.addEventListener('click', () => toastEl.classList.remove('in'));
    document.body.append(toastEl);
  }
  toastEl.className = `club-toast ${kind}`;
  toastEl.textContent = text;
  requestAnimationFrame(() => requestAnimationFrame(() => toastEl.classList.add('in')));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('in'), Math.min(9000, 3500 + text.length * 40));
}

function dialog(html, read) {
  return new Promise((resolve) => {
    const d = document.createElement('dialog');
    d.className = 'club-ask';
    d.innerHTML = `<form method="dialog">${html}</form>`;
    document.body.append(d);
    let answer = null;
    d.querySelector('form').addEventListener('submit', (e) => { answer = read(d, e.submitter?.value === 'ok'); });
    d.addEventListener('close', () => { d.remove(); resolve(answer ?? read(d, false)); });
    d.addEventListener('click', (e) => { if (e.target === d || e.target.value === 'cancel') d.close(); }); // Cancel, or a tap outside the box
    d.showModal();
    (d.querySelector('input') || d.querySelector('[value=ok]')).focus();
  });
}

// Cancel is type=button (it just closes), so Enter always means OK
const buttons = (ok, cancel) => `<div class="row"><button type="button" class="btn ghost" value="cancel">${esc(cancel)}</button>`
  + `<button class="btn primary" value="ok">${esc(ok)}</button></div>`;

export function ask(text, { ok = 'OK', cancel = 'Cancel' } = {}) {
  return dialog(`<p>${esc(text)}</p>${buttons(ok, cancel)}`, (_d, yes) => yes);
}

export function askText(label, value = '', { ok = 'OK', cancel = 'Cancel' } = {}) {
  return dialog(`<label>${esc(label)}<input type="text" value="${esc(value)}"></label>${buttons(ok, cancel)}`,
    (d, yes) => (yes ? d.querySelector('input').value.trim() : null));
}
