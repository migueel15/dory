import { useEffect, useRef, useState } from "react";

// AnimatedTitle reveals a thread title from left to right with a shimmer sweep
// whenever the text changes for the same thread id.
export function AnimatedTitle({ id, text }: { id: string; text: string }) {
  const prev = useRef({ id, text });
  const [animKey, setAnimKey] = useState(0);

  useEffect(() => {
    if (prev.current.id === id && prev.current.text !== text) {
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
