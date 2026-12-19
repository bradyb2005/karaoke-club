// The round logo on the home page: the images a click goes through (Firestore heroLogos/{id} { src, alt, order }).
// Admins change them with the pencil that appears when they click the circle (assets/hero-logos.js).
export const HERO_DEFAULTS = [
  { src: 'img/kc-square.webp', alt: 'SUO Karaoke Club logo' },
  { src: 'img/kc-christmas-square.webp', alt: 'SUO Karaoke Club Christmas logo' },
];
export const HERO_MAX = 12; // images
export const HERO_SRC_MAX = 300000; // characters of a cropped image's data URL
// An image the page made (a cropped JPEG) or one of the site's own files in img/
export const validLogoSrc = (s) => typeof s === 'string' && s.length <= HERO_SRC_MAX
  && (/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(s) || /^img\/[\w.-]+\.(webp|png|jpe?g)$/.test(s));
// Saved order: what the list shows, top to bottom; blank descriptions get a plain one
export const cleanLogos = (list) => list.filter((l) => validLogoSrc(l.src)).slice(0, HERO_MAX)
  .map((l, i) => ({ ...l, src: l.src, alt: String(l.alt || '').trim().slice(0, 120) || 'SUO Karaoke Club logo', order: i, hidden: !!l.hidden }));
// What the circle goes through: the ones not hidden (an admin's "Hide" keeps an image saved but off the page)
export const publicLogos = (list) => list.filter((l) => !l.hidden);
