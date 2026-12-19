// Upcoming events on the home page: published events from Firestore (clubEvents, made in the event player) sit with
// the events written into the page (The Voice's card, data-date), soonest first. Past events fold away under them.
import { fb } from './fb.js?v=2';
import { splitEvents, eventWhen, todayStr } from '../events/events-logic.js?v=8';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const box = document.getElementById('eventList');

function card(e) {
  const a = document.createElement('a');
  a.className = 'upcoming';
  a.href = `events/?e=${encodeURIComponent(e.id)}`;
  a.dataset.date = e.date;
  a.innerHTML = `${e.logo ? `<img class="art" src="${esc(e.logo)}" alt="${esc(e.name)} logo">` : '<img class="art" src="img/logo-mic.png" alt="">'}
    <div><span class="tag">${esc(eventWhen(e))}</span><h3>${esc(e.name)}</h3>${e.short ? `<p>${esc(e.short)}</p>` : ''}<span class="go">Details →</span></div>`;
  return a;
}

async function load() {
  if (!box) return;
  let list = [];
  try {
    const { fs, db } = await fb();
    const snap = await fs.getDocs(fs.query(fs.collection(db, 'clubEvents'), fs.where('published', '==', true)));
    list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
  } catch (e) { console.warn('Events did not load', e); return; }
  const fixed = [...box.querySelectorAll('.upcoming[data-date]')].map((el) => ({ el, date: el.dataset.date }));
  const { upcoming, past } = splitEvents([...list, ...fixed], todayStr());
  box.replaceChildren(...upcoming.map((e) => e.el || card(e)));
  const pastBox = document.getElementById('pastEvents');
  if (past.length) {
    pastBox.hidden = false;
    pastBox.querySelector('.past-list').replaceChildren(...past.map((e) => e.el || card(e)));
  }
}
load();
