import { Fragment, useEffect, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, CompositionEvent, KeyboardEvent, Ref } from "react";
import { backspacePairCode, enterPairCodeDigit, pairCodeSlots, pairCodeValue } from "../lib/pair-code";
import { Input } from "./ui";

type Props = {
  value: string;
  onValueChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
  className?: string;
  "aria-label"?: string;
  disabled?: boolean;
};

// PairCodeInput shows the code as eight digit boxes with the hyphen fixed in
// the middle, advancing on typing, going back on backspace and pasting runs.
export function PairCodeInput({ value, onValueChange, inputRef, className, "aria-label": ariaLabel = "Código de emparejamiento", disabled }: Props) {
  const [slots, setSlotsState] = useState<string[]>(() => pairCodeSlots(value));
  const [draft, setDraft] = useState<{ index: number; value: string } | null>(null);
  const slotsRef = useRef(slots);
  const lastEmitted = useRef(value);
  const inputs = useRef<Array<HTMLInputElement | null>>([]);
  const pendingFocus = useRef<number | null>(null);
  const composing = useRef<number | null>(null);

  useEffect(() => {
    if (value === lastEmitted.current) return;
    const next = pairCodeSlots(value);
    slotsRef.current = next;
    setSlotsState(next);
    setDraft(null);
    lastEmitted.current = value;
  }, [value]);

  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    const el = inputs.current[index];
    el?.focus({ preventScroll: true });
    el?.select();
  });

  const focusBox = (index: number) => {
    const el = inputs.current[index];
    el?.focus({ preventScroll: true });
    el?.select();
  };

  const update = (nextSlots: string[], focus: number) => {
    slotsRef.current = nextSlots;
    setSlotsState(nextSlots);
    const out = pairCodeValue(nextSlots);
    lastEmitted.current = out;
    pendingFocus.current = focus;
    onValueChange(out);
  };

  const handleChange = (index: number, e: ChangeEvent<HTMLInputElement>) => {
    const native = e.nativeEvent as InputEvent;
    if (composing.current === index || native.isComposing) {
      composing.current = index;
      setDraft({ index, value: e.currentTarget.value });
      return;
    }
    setDraft(null);
    const next = enterPairCodeDigit(slotsRef.current, index, e.currentTarget.value);
    update(next.slots, next.focus);
  };

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Backspace") {
      e.preventDefault();
      const next = backspacePairCode(slotsRef.current, index);
      update(next.slots, next.focus);
    } else if (e.key === "Delete") {
      e.preventDefault();
      const next = [...slotsRef.current];
      next[index] = "";
      update(next, index);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      focusBox(Math.max(0, index - 1));
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      focusBox(Math.min(7, index + 1));
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !/^\d$/.test(e.key)) {
      e.preventDefault();
    }
  };

  const handlePaste = (index: number, e: ClipboardEvent<HTMLInputElement>) => {
    e.preventDefault();
    const next = enterPairCodeDigit(slotsRef.current, index, e.clipboardData.getData("text"));
    update(next.slots, next.focus);
  };

  const handleCompositionEnd = (index: number, e: CompositionEvent<HTMLInputElement>) => {
    if (composing.current !== null && composing.current !== index) return;
    composing.current = null;
    setDraft(null);
    const next = enterPairCodeDigit(slotsRef.current, index, e.currentTarget.value);
    update(next.slots, next.focus);
  };

  const setBoxRef = (index: number) => (el: HTMLInputElement | null) => {
    inputs.current[index] = el;
    if (index !== 0) return;
    if (typeof inputRef === "function") inputRef(el);
    else if (inputRef && typeof inputRef === "object") (inputRef as { current: HTMLInputElement | null }).current = el;
  };

  return (
    <div role="group" aria-label={ariaLabel} className={`flex items-center gap-1 sm:gap-1.5 ${className ?? ""}`}>
      {slots.map((digit, index) => (
        <Fragment key={index}>
          {index === 4 && <span aria-hidden="true" className="font-mono text-sm text-slate-500 dark:text-muted">-</span>}
          <Input
            ref={setBoxRef(index)}
            value={draft?.index === index ? draft.value : digit}
            disabled={disabled}
            inputMode="numeric"
            autoComplete="off"
            aria-label={`${ariaLabel} ${index + 1} de 8`}
            className="!w-9 min-w-0 shrink-0 px-0 text-center font-mono text-base sm:!w-8 sm:h-8 sm:text-sm"
            onChange={(e) => handleChange(index, e)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={(e) => handlePaste(index, e)}
            onFocus={(e) => e.currentTarget.select()}
            onClick={(e) => e.currentTarget.select()}
            onCompositionStart={() => {
              composing.current = index;
              setDraft({ index, value: slotsRef.current[index] });
            }}
            onCompositionEnd={(e) => handleCompositionEnd(index, e)}
          />
        </Fragment>
      ))}
    </div>
  );
}
