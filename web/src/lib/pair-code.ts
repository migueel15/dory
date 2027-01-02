// Pairing codes are XXXX-XXXX. The input mask adds the hyphen after the fourth
// digit, formats pasted codes and deletes across the hyphen on backspace.

export type PairCodeEdit = { value: string; caret: number };
export type PairCodeEditOptions = {
  inputType?: string;
  selectionStart?: number;
  selectionEnd?: number;
};

export function formatPairCode(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 3) return digits;
  if (digits.length === 4) return `${digits}-`;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

function withCaret(raw: string, caret: number): PairCodeEdit {
  const value = formatPairCode(raw);
  const digitsBefore = Math.min(raw.slice(0, Math.max(0, caret)).replace(/\D/g, "").length, 8);
  let next = digitsBefore;
  if (digitsBefore === 4) next = 5;
  else if (digitsBefore > 4) next = digitsBefore + 1;
  return { value, caret: Math.min(next, value.length) };
}

// applyPairCodeEdit formats raw after a browser edit. Only a collapsed
// Backspace right after a hyphen deletes the preceding digit, so the separator
// never sticks while paste, cut or forward delete keep every digit.
export function applyPairCodeEdit(
  prev: string,
  raw: string,
  caret: number,
  options: PairCodeEditOptions = {},
): PairCodeEdit {
  const next = withCaret(raw, caret);
  const { inputType, selectionStart, selectionEnd } = options;
  if (inputType !== "deleteContentBackward" || selectionStart === undefined || selectionEnd === undefined) return next;
  if (selectionStart !== selectionEnd) return next;
  const start = selectionStart;
  if (start <= 0 || prev[start - 1] !== "-") return next;
  if (prev.slice(0, start - 1) + prev.slice(start) !== raw) return next;
  const edited = prev.slice(0, start - 2) + prev.slice(start - 1);
  return withCaret(edited, start - 2);
}
