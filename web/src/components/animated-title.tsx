import { useEffect, useRef, useState } from "react";

const suppressed = new Map<string, { text: string; until: number }>();

// Suppress the shimmer reveal for a short window after a manual user rename so
// every mounted AnimatedTitle for the same id updates directly.
export function suppressTitleAnimation(id: string, text: string) {
  suppressed.set(id, { text, until: Date.now() + 4000 });
}

function isSuppressed(id: string, text: string) {
  const entry = suppressed.get(id);
  if (!entry) return false;
  if (Date.now() > entry.until) {
    suppressed.delete(id);
    return false;
  }
  return entry.text === text;
}

// AnimatedTitle reveals a thread or group title from left to right with a
// shimmer sweep when the text changes externally (e.g. by an agent).
export function AnimatedTitle({ id, text }: { id: string; text: string }) {
  const prev = useRef({ id, text });
  const [animKey, setAnimKey] = useState(0);

  useEffect(() => {
    if (prev.current.id === id && prev.current.text !== text && !isSuppressed(id, text)) {
      setAnimKey((k) => k + 1);
    }
    prev.current = { id, text };
  }, [id, text]);

  if (animKey === 0) return <>{text}</>;
  return (
    <span key={animKey} className="title-reveal inline-block max-w-full align-bottom">
      {text}
    </span>
  );
}
