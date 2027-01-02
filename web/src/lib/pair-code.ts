// Pairing codes are XXXX-XXXX, shown as eight individual digit boxes with a
// fixed hyphen in the middle. These helpers handle typing, deleting and paste.

export type PairCodeEdit = { slots: string[]; focus: number };

export function formatPairCode(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  if (digits.length <= 3) return digits;
  if (digits.length === 4) return `${digits}-`;
  return `${digits.slice(0, 4)}-${digits.slice(4)}`;
}

export function pairCodeSlots(raw: string): string[] {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  return Array.from({ length: 8 }, (_, i) => digits[i] ?? "");
}

export function pairCodeValue(slots: string[]): string {
  return formatPairCode(slots.join(""));
}

// enterPairCodeDigit puts one typed digit in its box and advances, or spreads
// several pasted digits consecutively from the current box (a full code always
// fills all eight boxes, wherever it is pasted).
export function enterPairCodeDigit(slots: string[], index: number, raw: string): PairCodeEdit {
  const digits = raw.replace(/\D/g, "").slice(0, 8);
  const next = [...slots];
  if (!digits) {
    next[index] = "";
    return { slots: next, focus: index };
  }
  if (digits.length === 1) {
    next[index] = digits;
    return { slots: next, focus: index < 7 ? index + 1 : index };
  }
  const start = digits.length >= 8 ? 0 : Math.max(0, Math.min(index, 8 - digits.length));
  for (let i = 0; i < digits.length && start + i < 8; i++) next[start + i] = digits[i];
  const end = start + digits.length;
  return { slots: next, focus: Math.min(end, 7) };
}

// backspacePairCode clears the current box, or moves back and clears the
// previous one when the current box is already empty.
export function backspacePairCode(slots: string[], index: number): PairCodeEdit {
  const next = [...slots];
  if (next[index]) {
    next[index] = "";
    return { slots: next, focus: index };
  }
  if (index === 0) return { slots: next, focus: 0 };
  next[index - 1] = "";
  return { slots: next, focus: index - 1 };
}
