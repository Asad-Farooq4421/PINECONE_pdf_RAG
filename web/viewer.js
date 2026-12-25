// Draws the PDF with Mozilla's PDF.js, and marks passages on it like a highlighter pen.

import * as pdfjs from './vendor/pdf.min.mjs';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('vendor/pdf.worker.min.mjs', import.meta.url).href;

const box = document.getElementById('pages');
const still = matchMedia('(prefers-reduced-motion: reduce)');
let pdf = null;
let pages = []; // one entry per page: its element, its PDF.js page and its size at 100%
let zoom = 1;
let nearby = null;
let task = null;

// Letters and digits only. The server and the browser read spaces and line breaks differently.
const plain = (text) => text.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

export async function openPdf(data) {
  await closePdf();
  task = pdfjs.getDocument({ data, standardFontDataUrl: new URL('vendor/standard_fonts/', import.meta.url).href });
  pdf = await task.promise;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const view = page.getViewport({ scale: 1 });
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.number = n;
    el.setAttribute('role', 'img');
    el.setAttribute('aria-label', `Page ${n}`);
    pages.push({ el, page, view, drawn: 0 });
  }
  box.replaceChildren(...pages.map((p) => p.el));
  box.scrollTop = 0;
  // Only pages near the screen are drawn, so long documents stay quick
  nearby = new IntersectionObserver(
    (seen) => seen.forEach((s) => {
      const p = pages.find((x) => x.el === s.target);
      if (p) p.near = s.isIntersecting;
      if (p?.near) draw(p);
    }),
    { root: box, rootMargin: '600px' },
  );
  layout();
  pages.forEach((p) => nearby.observe(p.el));
}

export async function closePdf() {
  nearby?.disconnect();
  pages.forEach((p) => p.job?.cancel());
  pages = [];
  zoom = 1;
  box.replaceChildren();
  const old = task;
  task = pdf = null;
  await old?.destroy().catch(() => {});
}

function layout() {
  const style = getComputedStyle(box);
  const room = box.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  if (room <= 0) return;
  for (const p of pages) {
    p.width = Math.min(room, 900) * zoom;
    p.el.style.width = `${p.width}px`;
    p.el.style.height = `${(p.width * p.view.height) / p.view.width}px`;
    if (p.near) draw(p);
  }
}

async function draw(p) {
  const scale = (p.width / p.view.width) * Math.min(devicePixelRatio || 1, 3);
  if (p.drawn === scale) return;
  p.drawn = scale;
  p.job?.cancel();
  const viewport = p.page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  p.job = p.page.render({ canvas, viewport });
  try {
    await p.job.promise;
    p.el.querySelector('canvas')?.remove();
    p.el.prepend(canvas);
  } catch (error) {
    if (error?.name !== 'RenderingCancelledException') {
      p.drawn = 0;
      throw error;
    }
  }
}

export function zoomBy(factor) {
  const middle = (box.scrollTop + box.clientHeight / 2) / box.scrollHeight;
  zoom = Math.min(3, Math.max(0.5, zoom * factor));
  layout();
  box.scrollTop = middle * box.scrollHeight - box.clientHeight / 2;
}

new ResizeObserver(layout).observe(box);

/** Every letter on the page in reading order, and which piece of text it belongs to. */
async function lettersOf(p) {
  if (p.letters) return p.letters;
  const { items } = await p.page.getTextContent();
  let text = '';
  const from = [];
  items.forEach((item, i) => {
    if (!item.str) return;
    const chars = [...item.str];
    chars.forEach((c, at) => {
      for (const letter of plain(c)) {
        text += letter;
        for (let k = 0; k < letter.length; k++) from.push({ i, start: at / chars.length, end: (at + 1) / chars.length });
      }
    });
  });
  return (p.letters = { items, text, from });
}

/** The raw text pieces of every page, for searching in the browser. */
export async function readPages() {
  const all = [];
  for (const p of pages) all.push((await lettersOf(p)).items);
  return all;
}

function find(text, wanted, near = 0) {
  const at = text.indexOf(wanted, near);
  return at < 0 ? text.indexOf(wanted) : at;
}

/** The stretches of the page covered by a passage. Falls back to line by line when the order differs. */
function stretches(text, passage) {
  const whole = plain(passage);
  if (!whole) return [];
  const at = text.indexOf(whole);
  if (at >= 0) return [[at, at + whole.length]];
  const found = [];
  let near = 0;
  for (const piece of passage.split(/\n|\s{2,}/)) {
    const wanted = plain(piece);
    if (wanted.length < 6) continue;
    const start = find(text, wanted, near);
    if (start < 0) continue;
    near = start + wanted.length;
    found.push([start, near]);
  }
  return found;
}

/** The sentence in a passage that shares most words with the answer. */
function closestSentence(passage, answer) {
  const words = (t) => new Set(t.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []);
  const wanted = words(answer);
  let best = null;
  let top = 0;
  for (const sentence of passage.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/)) {
    const mine = words(sentence);
    const shared = [...mine].filter((w) => wanted.has(w)).length;
    const score = shared / Math.sqrt(mine.size + 4);
    if (shared > 1 && score > top) [best, top] = [sentence, score];
  }
  return best;
}

/** A point in the PDF's own measurements, as a position on the page at 100% size. */
function onScreen(view, x, y) {
  const [a, b, c, d, e, f] = view.transform;
  return [a * x + c * y + e, b * x + d * y + f];
}

export function clearMarks() {
  box.querySelectorAll('.mark').forEach((m) => m.remove());
}

/** Highlight a passage and scroll to it. Returns false when only the page could be shown. */
export async function mark(number, passage, answer) {
  const p = pages[number - 1];
  if (!p) return false;
  const letters = await lettersOf(p);
  clearMarks();
  const paint = (ranges, kind) => {
    for (const [start, end] of ranges) {
      const parts = new Map();
      for (const l of letters.from.slice(start, end)) {
        const part = parts.get(l.i);
        if (part) part.end = l.end;
        else parts.set(l.i, { start: l.start, end: l.end });
      }
      for (const [i, part] of parts) {
        const { transform: t, width } = letters.items[i];
        const height = Math.hypot(t[2], t[3]);
        const [x1, y1] = onScreen(p.view, t[4] + width * Math.max(0, part.start - 0.012), t[5] - height * 0.25);
        const [x2, y2] = onScreen(p.view, t[4] + width * Math.min(1, part.end + 0.02), t[5] + height * 0.95);
        const el = document.createElement('div');
        el.className = `mark ${kind}`;
        el.style.left = `${(Math.min(x1, x2) / p.view.width) * 100}%`;
        el.style.top = `${(Math.min(y1, y2) / p.view.height) * 100}%`;
        el.style.width = `${(Math.abs(x2 - x1) / p.view.width) * 100}%`;
        el.style.height = `${(Math.abs(y2 - y1) / p.view.height) * 100}%`;
        p.el.append(el);
      }
    }
  };
  paint(stretches(letters.text, passage), '');
  const sentence = closestSentence(passage, answer);
  if (sentence) paint(stretches(letters.text, sentence), 'best');

  const target = p.el.querySelector('.mark.best') ?? p.el.querySelector('.mark');
  const top = target
    ? target.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight * 0.3
    : p.el.offsetTop - box.offsetTop;
  box.scrollTo({ top, behavior: still.matches ? 'auto' : 'smooth' });
  return Boolean(target);
}
