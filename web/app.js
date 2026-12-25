// Opens a PDF, sends questions to server.py and shows the answers.

import { prepare, search } from './search.js';
import { clearMarks, closePdf, mark, openPdf, readPages, zoomBy } from './viewer.js';

const $ = (id) => document.getElementById(id);
const SAMPLE_QUESTIONS = ['How many books can I borrow?', 'What happens if I return a book late?', 'Can I drink coffee in the reading room?'];
const MAX_FILE = 20_000_000;

let namespace = null; // which document the server should search
let inBrowser = null; // the prepared text, when there is no server or it has no keys
let useServer = false;
let opened = 0; // goes up each time a PDF is opened, so late replies about an old one are ignored

// Text goes in as text, never as HTML, so nothing inside a PDF can run here
function make(tag, props = {}, ...children) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
}

async function call(url, options) {
  let response;
  try {
    response = await fetch(url, options);
  } catch {
    throw new Error('The app did not answer. Check that it is still running, then try again.');
  }
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof answer.detail === 'string' ? answer.detail : 'Something went wrong. Try again.');
  return answer;
}

function view(name) {
  document.body.dataset.view = name;
  document.querySelectorAll('.switch button').forEach((b) => b.setAttribute('aria-pressed', b.dataset.to === name));
}
document.querySelectorAll('.switch button').forEach((b) => (b.onclick = () => view(b.dataset.to)));

function turn(title) {
  const body = make('div');
  const el = make('article', { className: 'turn' });
  if (title) el.append(make('h3', { textContent: title }));
  el.append(body);
  $('talk').append(el);
  el.scrollIntoView({ block: 'start' });
  return body;
}
const note = (text, className) => make('p', { textContent: text, className });

function ready(on) {
  $('question').disabled = $('send').disabled = !on;
  $('question').placeholder = on ? 'Ask about this PDF' : namespace === null ? 'Open a PDF first' : '';
}

/* Opening a PDF */

async function open(file, isSample = false) {
  const mine = ++opened;
  namespace = inBrowser = null;
  ready(false);
  $('talk').replaceChildren();
  $('ideas').hidden = true;
  $('file-name').textContent = file.name;
  $('drop').hidden = true;
  $('desk-bar').hidden = $('pages').hidden = false;
  document.body.classList.remove('empty');
  view('ask');
  const status = turn();

  try {
    if (file.size > MAX_FILE) throw new Error('This PDF is larger than 20 MB. Try a smaller file.');
    status.replaceChildren(note('Opening the PDF', 'waiting'));
    const data = await file.arrayBuffer();
    try {
      await openPdf(data.slice(0));
    } catch {
      throw new Error('This PDF could not be opened. It may be damaged or password protected. Try another copy.');
    }
    if (mine !== opened) return;
    if (!useServer) {
      const prepared = prepare(await readPages());
      if (mine !== opened) return;
      if (!prepared.sections.length) throw new Error('No text was found in this PDF. It may be a scan, and this app cannot read text from images.');
      inBrowser = prepared;
      namespace = '';
      status.replaceChildren(note('Ready. Ask a question and I will find the lines that match it.'));
      ready(true);
      if (isSample) showIdeas();
      $('question').focus({ preventScroll: true });
      return;
    }
    status.replaceChildren(note('Reading the text. The first PDF takes longer, because the app downloads its text model', 'waiting'));
    const read = await call(`api/read?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    if (mine !== opened) return;
    namespace = read.namespace;
    const pages = read.pages === 1 ? '1 page' : `${read.pages} pages`;
    status.replaceChildren(note(`Ready. I read ${pages} and split the text into ${read.passages} passages to search.`));
    ready(true);
    if (isSample) showIdeas();
    $('question').focus({ preventScroll: true });
  } catch (error) {
    if (mine === opened) status.replaceChildren(note(error.message, 'problem'));
  }
}

function showIdeas() {
  $('ideas').hidden = false;
  $('ideas').replaceChildren(
    ...SAMPLE_QUESTIONS.map((q) => {
      const button = make('button', { type: 'button', textContent: q });
      button.onclick = () => ask(q);
      return button;
    }),
  );
}

async function reset() {
  opened++;
  namespace = null;
  await closePdf();
  $('talk').replaceChildren(start);
  $('desk-bar').hidden = $('pages').hidden = $('ideas').hidden = true;
  $('drop').hidden = false;
  document.body.classList.add('empty');
  ready(false);
}
const start = $('start');

$('file').onchange = () => {
  const [file] = $('file').files;
  if (file) open(file);
  $('file').value = '';
};
$('sample').onclick = async () => {
  try {
    const response = await fetch('sample.pdf');
    if (!response.ok) throw new Error();
    await open(new File([await response.blob()], 'Library guide (sample).pdf', { type: 'application/pdf' }), true);
  } catch {
    $('talk').replaceChildren(note('The sample could not be loaded. Check that the app is still running.', 'problem'));
  }
};
$('change').onclick = reset;
$('smaller').onclick = () => zoomBy(1 / 1.2);
$('bigger').onclick = () => zoomBy(1.2);

const desk = $('desk');
desk.addEventListener('dragover', (e) => {
  e.preventDefault();
  desk.classList.add('over');
});
desk.addEventListener('dragleave', (e) => desk.contains(e.relatedTarget) || desk.classList.remove('over'));
desk.addEventListener('drop', (e) => {
  e.preventDefault();
  desk.classList.remove('over');
  const [file] = e.dataTransfer.files;
  if (file) open(file);
});
// A file dropped beside the target would otherwise replace the page
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => e.preventDefault());

/* Asking */

async function ask(question) {
  if (namespace === null || !question) return;
  const mine = opened;
  ready(false);
  $('ideas').hidden = true;
  $('question').value = '';
  clearMarks();
  document.querySelectorAll('.sources [aria-pressed=true]').forEach((b) => b.setAttribute('aria-pressed', false));
  const body = turn(question);
  if (inBrowser) {
    showMatches(body, search(inBrowser, question));
    ready(true);
    $('question').focus({ preventScroll: true });
    return;
  }
  body.append(note('Looking through the PDF', 'waiting'));
  try {
    const result = await call('api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, namespace, passages: Number($('passages').value), minimum: Number($('minimum').value) }),
    });
    if (mine !== opened) return;
    showAnswer(body, question, result);
  } catch (error) {
    if (mine !== opened) return;
    body.replaceChildren(note(error.message, 'problem'));
    $('question').value = question;
  }
  ready(true);
  $('question').focus({ preventScroll: true });
}

function showAnswer(body, question, { status, answer, sources, best_score }) {
  if (status === 'below_minimum') {
    const closest = best_score === null ? '' : ` The closest part scored ${best_score.toFixed(2)}, and the minimum is ${Number($('minimum').value).toFixed(2)}.`;
    body.replaceChildren(note(`Nothing in this PDF matches your question well enough to answer it.${closest}`, 'answer'));
    return;
  }
  const found = status === 'answered';
  body.replaceChildren(note(found ? answer : 'The answer was not found in this PDF.', 'answer'));

  const buttons = sources.map((s) => sourceButton(s.page, `${s.score.toFixed(2)} match`, s.text, `${found ? answer : ''} ${question}`));
  body.append(sourceList(found ? 'Based on these parts of the PDF, best match first:' : 'The closest parts were:', buttons));
  if (found && buttons.length) {
    buttons[0].setAttribute('aria-pressed', true);
    mark(sources[0].page, sources[0].text, `${answer} ${question}`);
  }
}

/** Search in the browser: show the matching line word for word, not a written answer. */
function showMatches(body, matches) {
  if (!matches.length) {
    body.replaceChildren(note('No lines in this PDF match your question. Try other words, such as the ones the document might use.', 'answer'));
    return;
  }
  const [best] = matches;
  const buttons = matches.map((m) => sourceButton(m.page, `${m.found} of ${m.asked} ${m.asked === 1 ? 'word' : 'words'}`, m.text, m.sentence));
  body.replaceChildren(
    note('The closest line in the PDF:', 'lead'),
    make('blockquote', { textContent: best.sentence }),
    sourceList('Where your words were found:', buttons),
  );
  buttons[0].setAttribute('aria-pressed', true);
  mark(best.page, best.text, best.sentence);
}

const sourceList = (title, buttons) => make('div', { className: 'sources' }, note(title), make('div', {}, ...buttons));

function sourceButton(page, detail, text, closestTo) {
  const button = make('button', { type: 'button' }, make('b', { textContent: `Page ${page}` }), detail);
  button.setAttribute('aria-pressed', false);
  button.onclick = async () => {
    document.querySelectorAll('.sources [aria-pressed=true]').forEach((b) => b.setAttribute('aria-pressed', false));
    button.setAttribute('aria-pressed', true);
    view('read');
    // Wait for the PDF side to appear on phones before scrolling it
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    await mark(page, text, closestTo);
  };
  return button;
}

$('ask').onsubmit = (e) => {
  e.preventDefault();
  ask($('question').value.trim());
};
$('question').onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $('ask').requestSubmit();
  }
};
for (const [id, show] of [['passages', (v) => v], ['minimum', (v) => Number(v).toFixed(2)]]) {
  $(id).oninput = () => ($(`${id}-value`).textContent = show($(id).value));
}
document.addEventListener('click', (e) => $('settings').contains(e.target) || ($('settings').open = false));

document.body.classList.add('empty');
view('ask');
// With a server that has both keys, answers are written by AI. Otherwise search runs here in the browser.
$('drop').inert = true;
call('api/status')
  .then(({ missing_keys: missing }) => (useServer = Array.isArray(missing) && !missing.length))
  .catch(() => {})
  .finally(() => {
    $('drop').inert = false;
    $('settings').hidden = !useServer;
    $('about-server').hidden = !useServer;
    $('about-browser').hidden = useServer;
    $('promise').textContent = useServer ? 'You get an answer, with the source highlighted on the page.' : 'It finds the lines that match and highlights them on the page.';
  });
