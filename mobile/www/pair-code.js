// Pairing codes are XXXX-XXXX, shown as eight individual digit boxes with a
// fixed hyphen in the middle. These helpers handle typing, deleting and paste.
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

  function pairCodeSlots(raw) {
    const digits = String(raw || "").replace(/\D/g, "").slice(0, 8);
    return Array.from({ length: 8 }, (_, i) => digits[i] || "");
  }

  function pairCodeValue(slots) {
    return formatPairCode(slots.join(""));
  }

  function enterPairCodeDigit(slots, index, raw) {
    const digits = String(raw || "").replace(/\D/g, "").slice(0, 8);
    const next = slots.slice();
    if (!digits) {
      next[index] = "";
      return { slots: next, focus: index };
    }
    if (digits.length === 1) {
      next[index] = digits;
      return { slots: next, focus: index < 7 ? index + 1 : index };
    }
    const start = digits.length >= 8 ? 0 : index;
    const filled = Math.min(digits.length, 8 - start);
    for (let i = 0; i < filled; i++) next[start + i] = digits[i];
    return { slots: next, focus: start + filled < 8 ? start + filled : 7 };
  }

  function backspacePairCode(slots, index) {
    const next = slots.slice();
    if (next[index]) {
      next[index] = "";
      return { slots: next, focus: index };
    }
    if (index === 0) return { slots: next, focus: 0 };
    next[index - 1] = "";
    return { slots: next, focus: index - 1 };
  }

  return { formatPairCode, pairCodeSlots, pairCodeValue, enterPairCodeDigit, backspacePairCode };
});
