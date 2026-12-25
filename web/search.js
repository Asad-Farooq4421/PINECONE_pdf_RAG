// Finds the lines that match a question, inside the browser and without any keys or AI.
// Rare words count for more than common ones, and a heading helps the lines under it.

const COMMON = new Set(
  `a about am an and any are as at be been but by can could did do does for from get had has have how i if in into is it its
  may me more most much many my of on or our should so some than that the their them then there these they this to up us was
  we were what when where which who why will with would you your happen happens tell explain`.split(/\s+/),
);

/** "Returned", "returns" and "returning" should all match "return". */
function root(word) {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ied')) return `${word.slice(0, -3)}y`;
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}
const wordsOf = (text) => (text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !COMMON.has(w)).map(root);

/** Join the scattered pieces of a page into lines, keeping the letter height of each. */
function linesOf(items) {
  const lines = [];
  for (const { str, transform, height } of items) {
    if (!str) continue;
    const y = transform[5];
    const last = lines.at(-1);
    if (last && Math.abs(last.y - y) < Math.max(2, last.height * 0.5)) {
      last.text += str;
      last.height = Math.max(last.height, height);
    } else {
      lines.push({ text: str, y, height });
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() })).filter((l) => l.text);
}

/** Turn the pages into short sections, each with a heading and its sentences. */
export function prepare(pages) {
  const all = pages.map(linesOf);
  const heights = all.flat().flatMap((l) => Array(Math.ceil(l.text.length / 10)).fill(l.height)).sort((a, b) => a - b);
  const normal = heights[Math.floor(heights.length / 2)] ?? 0;
  const sections = [];
  all.forEach((lines, i) => {
    let heading = '';
    let body = [];
    const close = () => {
      const sentences = body.join(' ').split(/(?<=[.!?;:])\s+(?=[\p{Lu}\p{N}“"(•-])/u).filter((s) => wordsOf(s).length);
      for (let part = []; sentences.length; part = []) {
        while (sentences.length && (!part.length || part.join(' ').length + sentences[0].length < 700)) part.push(sentences.shift());
        sections.push({ page: i + 1, heading, sentences: part });
      }
      body = [];
    };
    for (const line of lines) {
      if (line.height > normal * 1.12 && line.text.length < 120) {
        close();
        heading = line.text;
      } else {
        body.push(line.text);
      }
    }
    close();
  });

  const seenIn = new Map();
  for (const s of sections) for (const w of new Set(wordsOf(`${s.heading} ${s.sentences.join(' ')}`))) seenIn.set(w, (seenIn.get(w) ?? 0) + 1);
  return { sections, seenIn };
}

/** The best matching sections, each with its closest sentence. Empty when nothing matches well. */
export function search({ sections, seenIn }, question, limit = 3) {
  const asked = [...new Set(wordsOf(question))];
  const worth = (w) => Math.log(1 + sections.length / ((seenIn.get(w) ?? 0) + 0.5));
  const total = asked.reduce((sum, w) => sum + worth(w), 0);
  if (!total) return [];

  return sections
    .map((section) => {
      const heading = new Set(wordsOf(section.heading));
      const nearby = new Set(wordsOf(section.sentences.join(' ')));
      let best = { score: 0 };
      for (const sentence of section.sentences) {
        const own = new Set(wordsOf(sentence));
        let score = 0;
        for (const w of asked) score += worth(w) * (own.has(w) ? 1 : heading.has(w) ? 0.6 : nearby.has(w) ? 0.3 : 0);
        score /= 1 + own.size / 60;
        if (score > best.score) best = { sentence, score };
      }
      const found = asked.filter((w) => heading.has(w) || nearby.has(w));
      return {
        page: section.page,
        text: section.sentences.join(' '),
        sentence: best.sentence,
        score: best.score / total,
        found: found.length,
        asked: asked.length,
      };
    })
    .filter((r) => r.score >= 0.3)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .filter((r, _, all) => r.score >= all[0].score * 0.5);
}
