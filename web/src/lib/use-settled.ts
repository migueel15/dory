import { useEffect, useState } from "react";

// useSettled follows a value once it has stayed the same for ms: what is left
// when an animation or a drag ends.
export function useSettled<T>(value: T, ms: number) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(t);
  }, [value, ms]);
  return settled;
}
