// Pairing codes are XXXX-XXXX. The input mask adds the hyphen after the fourth
// digit, formats pasted codes and deletes across the hyphen on backspace.

export type PairCodeEdit = { value: string; caret: number };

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

// applyPairCodeEdit formats raw after a browser edit. When the edit only removed
// a hyphen that the mask would add back, it deletes the preceding digit instead
// so backspace does not get stuck on the separator.
export function applyPairCodeEdit(prev: string, raw: string, caret: number): PairCodeEdit {
  const next = withCaret(raw, caret);
  if (next.value !== prev || prev.length !== raw.length + 1) return next;
  for (let i = 1; i < prev.length; i++) {
    if (prev[i] !== "-" || prev.slice(0, i) + prev.slice(i + 1) !== raw) continue;
    const edited = prev.slice(0, i - 1) + prev.slice(i);
    return withCaret(edited, i - 1);
  }
  return next;
}
