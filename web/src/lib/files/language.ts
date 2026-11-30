import { LanguageDescription, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";

const cache = new Map<string, Promise<LanguageSupport | null>>();

export function loadLanguageForPath(path: string): Promise<LanguageSupport | null> {
  const filename = path.split("/").pop() ?? path;
  const desc = LanguageDescription.matchFilename(languages, filename);
  if (!desc) return Promise.resolve(null);
  let pending = cache.get(desc.name);
  if (!pending) {
    pending = desc.load().catch(() => null);
    cache.set(desc.name, pending);
  }
  return pending;
}
