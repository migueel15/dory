import { useCallback, useEffect, useRef } from "react";
import type { ChangeEvent, CompositionEvent, InputHTMLAttributes, Ref } from "react";
import { applyPairCodeEdit } from "../lib/pair-code";
import { Input } from "./ui";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
};

type EditMeta = {
  inputType: string;
  selectionStart: number;
  selectionEnd: number;
  composing: boolean;
  prev: string;
  fresh: boolean;
};

// PairCodeInput formats pairing codes as XXXX-XXXX while typing or pasting.
export function PairCodeInput({ value, onValueChange, inputRef, ...props }: Props) {
  const elRef = useRef<HTMLInputElement | null>(null);
  const meta = useRef<EditMeta>({ inputType: "", selectionStart: 0, selectionEnd: 0, composing: false, prev: "", fresh: false });
  const setRef = useCallback((el: HTMLInputElement | null) => {
    elRef.current = el;
    if (typeof inputRef === "function") inputRef(el);
    else if (inputRef && typeof inputRef === "object") (inputRef as { current: HTMLInputElement | null }).current = el;
  }, [inputRef]);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const onBeforeInput = (e: Event) => {
      const ev = e as InputEvent;
      meta.current.inputType = ev.inputType || "";
      meta.current.selectionStart = el.selectionStart ?? el.value.length;
      meta.current.selectionEnd = el.selectionEnd ?? el.value.length;
      meta.current.prev = el.value;
      meta.current.fresh = true;
    };
    el.addEventListener("beforeinput", onBeforeInput);
    return () => el.removeEventListener("beforeinput", onBeforeInput);
  }, []);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const native = e.nativeEvent as InputEvent;
    if (meta.current.composing || native.isComposing) {
      onValueChange(el.value);
      return;
    }
    const prev = meta.current.fresh ? meta.current.prev : value;
    const next = applyPairCodeEdit(prev, el.value, el.selectionStart ?? el.value.length, {
      inputType: native.inputType || meta.current.inputType,
      selectionStart: meta.current.selectionStart,
      selectionEnd: meta.current.selectionEnd,
    });
    meta.current.fresh = false;
    meta.current.inputType = "";
    el.value = next.value;
    el.setSelectionRange(next.caret, next.caret);
    onValueChange(next.value);
  };

  const handleCompositionEnd = (e: CompositionEvent<HTMLInputElement>) => {
    meta.current.composing = false;
    meta.current.fresh = false;
    const el = e.currentTarget;
    const next = applyPairCodeEdit(el.value, el.value, el.selectionStart ?? el.value.length, { inputType: "insertCompositionText" });
    el.value = next.value;
    el.setSelectionRange(next.caret, next.caret);
    onValueChange(next.value);
  };

  return (
    <Input
      inputMode="numeric"
      autoComplete="off"
      {...props}
      ref={setRef}
      value={value}
      onChange={handleChange}
      onCompositionStart={() => { meta.current.composing = true; }}
      onCompositionEnd={handleCompositionEnd}
    />
  );
}
