import type { ChangeEvent, InputHTMLAttributes, Ref } from "react";
import { applyPairCodeEdit } from "../lib/pair-code";
import { Input } from "./ui";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange"> & {
  value: string;
  onValueChange: (value: string) => void;
  inputRef?: Ref<HTMLInputElement>;
};

// PairCodeInput formats pairing codes as XXXX-XXXX while typing or pasting.
export function PairCodeInput({ value, onValueChange, inputRef, ...props }: Props) {
  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    const el = e.currentTarget;
    const next = applyPairCodeEdit(value, el.value, el.selectionStart ?? el.value.length);
    el.value = next.value;
    el.setSelectionRange(next.caret, next.caret);
    onValueChange(next.value);
  };
  return <Input inputMode="numeric" {...props} ref={inputRef} value={value} onChange={handleChange} />;
}
