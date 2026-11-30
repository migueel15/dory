const segmenter = new Intl.Segmenter();

// firstCharacters keeps whole characters, so accents and emojis are not split.
export const firstCharacters = (text: string, count: number) => [...segmenter.segment(text)].slice(0, count).map((s) => s.segment).join("");

// monogramOf gives the letters of a name: the initials of its first two words,
// or its first two letters when it has one word.
export function monogramOf(name: string) {
  const words = name.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const letters = words.length > 1 ? firstCharacters(words[0], 1) + firstCharacters(words[1], 1) : firstCharacters(words[0] ?? "?", 2);
  return letters.toUpperCase();
}
