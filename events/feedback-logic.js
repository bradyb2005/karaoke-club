// The feedback form after a karaoke night (event player, phase 4 piece 3). Guests who checked in fill it in on the
// event's page once a host opens it (#host/ID's Feedback tab); the questions are the event's own (the event form's
// Feedback form panel) or these defaults. Anonymous: an answer sheet is { answers, at }, nothing that says who sent it.
// The question types, cleaning and the hosts' summary are The Voice's (the-voice/feedback-logic.js), with one section.
// Pure functions, tested in tests/event-feedback.test.js.
import * as F from '../the-voice/feedback-logic.js?v=3';

const pick = (...pairs) => pairs.map(([value, label]) => ({ value, label }));
export const DEFAULT_QUESTIONS = [
  { id: 'overall', type: 'scale', label: 'Overall, how was the night?', lo: 'Terrible', hi: 'Amazing', required: true },
  { id: 'best', type: 'text', label: 'What was the best part of the night?' },
  { id: 'change', type: 'text', label: "What's one thing we should change or improve?" },
  { id: 'requests', type: 'scale', label: 'Requesting a song on your phone was…', lo: 'Frustrating', hi: 'Easy' },
  { id: 'wait', type: 'choice', label: 'The wait for your turn to sing was…', options: pick(['short', 'Short'], ['fine', 'Fine'], ['long', 'Too long'], ['none', "I didn't sing"]) },
  { id: 'length', type: 'choice', label: 'The length of the night felt…', options: pick(['short', 'Too short'], ['right', 'Just right'], ['long', 'Too long']) },
  { id: 'lengthWhy', type: 'text', label: 'Why?', follow: true },
  { id: 'venue', type: 'scale', label: 'How were the venue, the sound and the snacks?', lo: 'Poor', hi: 'Excellent' },
  { id: 'venueNote', type: 'text', label: 'Anything we should add or change?', follow: true },
  { id: 'heard', type: 'multi', label: 'How did you hear about tonight?', hint: 'Pick any',
    options: pick(['instagram', 'Instagram'], ['friend', 'A friend'], ['posters', 'Posters'], ['member', 'Karaoke Club member'], ['events', 'UBCO / SUO events'], ['other', 'Other']) },
  { id: 'again', type: 'choice', label: 'Would you come to another karaoke night?', options: pick(['yes', 'Yes'], ['maybe', 'Maybe'], ['no', 'No']) },
  { id: 'other', type: 'long', label: "Anything else you'd like to tell us?" },
];
export const ROLE = 'guest'; // one form for everyone: The Voice's functions take a role, and 'all' covers it

// The event's questions as saved (its own, or the defaults when it has none)
export const questionsOf = (ev) => {
  const own = F.cleanQuestions(ev?.feedback);
  return own.length ? own : F.cleanQuestions(DEFAULT_QUESTIONS);
};
export const sectionsOf = (ev) => [{ role: 'all', questions: questionsOf(ev) }];
// What the event form saves: null when the questions are the defaults (so most events don't carry a copy of them)
export function feedbackToSave(list) {
  const q = F.cleanQuestions(list);
  return !q.length || JSON.stringify(q) === JSON.stringify(F.cleanQuestions(DEFAULT_QUESTIONS)) ? null : q;
}
export const cleanAnswers = (ev, raw) => F.cleanAnswers(ROLE, raw, sectionsOf(ev));
export const summarize = (ev, list) => F.summarize(list, '', sectionsOf(ev));
export const csvRows = (ev, list) => F.feedbackRows(list, sectionsOf(ev), { role: false });
export const testAnswers = (ev, rand) => F.testAnswers(ROLE, rand, sectionsOf(ev));
// The message when a required question is blank
export function missingText(ev, missing) {
  const qs = questionsOf(ev).filter((q) => missing.includes(q.id));
  return qs.length ? `Please answer ${qs.length === 1 ? 'this question' : 'these questions'}: ${qs.map((q) => `“${q.label}”`).join(', ')}` : '';
}
