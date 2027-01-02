// Pairing codes are XXXX-XXXX. The mask adds the hyphen after the fourth digit,
// formats pasted codes and deletes across it on backspace.
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.DoryPairCode = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function formatPairCode(raw) {
    const digits = String(raw || "").replace(/\D/g, "").slice(0, 8);
    if (digits.length <= 3) return digits;
    if (digits.length === 4) return `${digits}-`;
    return `${digits.slice(0, 4)}-${digits.slice(4)}`;
  }

  function withPairCodeCaret(raw, caret) {
    const value = formatPairCode(raw);
    const digitsBefore = Math.min(String(raw).slice(0, Math.max(0, caret)).replace(/\D/g, "").length, 8);
    let next = digitsBefore;
    if (digitsBefore === 4) next = 5;
    else if (digitsBefore > 4) next = digitsBefore + 1;
    return { value, caret: Math.min(next, value.length) };
  }

  function applyPairCodeEdit(prev, raw, caret, options) {
    const next = withPairCodeCaret(raw, caret);
    const { inputType, selectionStart, selectionEnd } = options || {};
    if (inputType !== "deleteContentBackward" || selectionStart === undefined || selectionEnd === undefined) return next;
    if (selectionStart !== selectionEnd) return next;
    const start = selectionStart;
    if (start <= 0 || prev[start - 1] !== "-") return next;
    if (prev.slice(0, start - 1) + prev.slice(start) !== raw) return next;
    const edited = prev.slice(0, start - 2) + prev.slice(start - 1);
    return withPairCodeCaret(edited, start - 2);
  }

  return { formatPairCode, applyPairCodeEdit };
});
