import { useEffect,useState } from "react";

// useBelow tells whether the window is narrower than one of Tailwind's widths.
function useBelow(width: number) {
  const query = `(min-width: ${width}px)`;
  const [below, setBelow] = useState(() => !window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setBelow(!mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return below;
}

// useMobile tells whether the window is phone sized (below sm).
export const useMobile = () => useBelow(640);

// usePanelCovers tells whether the side panel covers the thread instead of
// sitting beside it (below lg).
export const usePanelCovers = () => useBelow(1024);
