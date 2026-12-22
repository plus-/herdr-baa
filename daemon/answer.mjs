// A dictation that answers a waiting agent's question: the whole of it names one choice, by its number
// ("deux", "option 2", "the second") or by its label ("Vert"). Anything else is dropped: typed into the question, it would be its answer.
// Whisper hears a lone word badly ("deux" came out "d."; "un" comes out "A"): it's told what to expect.
const NUMBERS = {
  1: "1 un une premier premiere one first a",
  2: "2 deux deuxieme second seconde two",
  3: "3 trois troisieme three third",
  4: "4 quatre quatrieme four fourth",
  5: "5 cinq cinquieme five fifth",
  6: "6 six sixieme sixth",
  7: "7 sept septieme seven seventh",
  8: "8 huit huitieme eight eighth",
  9: "9 neuf neuvieme nine ninth",
};
const BY_WORD = new Map(Object.entries(NUMBERS).flatMap(([n, words]) => words.split(" ").map((w) => [w, Number(n)])));
const FILLER = new Set("option choix choice numero number reponse answer le la l the c est it s is".split(" "));

const norm = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** The key to press for `text` in question `seen` (screen.mjs), or null. */
export function answerOf(text, seen) {
  if (!seen?.choices?.length) return null;
  const said = norm(text);
  if (!said) return null;
  const words = said.split(" ").filter((w) => !FILLER.has(w));
  const at = seen.choices.findIndex((c) => norm(c) === said || norm(c) === words.join(" "));
  if (at >= 0) return seen.keys[at];
  const n = words.length === 1 ? BY_WORD.get(words[0]) : undefined;
  return n && n <= seen.choices.length ? seen.keys[n - 1] : null;
}

const SAID = {
  fr: { or: "ou", n: ["un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf"], answer: "Réponse :" },
  en: { or: "or", n: ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"], answer: "Answer:" },
};

/** Whisper's prompt while question `seen` waits: its choices and their numbers, then "Answer:". */
export function promptFor(seen, lang) {
  const w = SAID[lang] ?? SAID.en;
  const list = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(", ")} ${w.or} ${xs.at(-1)}` : xs.join(""));
  return `${list(seen.choices)} ? ${list(w.n.slice(0, seen.choices.length))} ? ${w.answer}`;
}
