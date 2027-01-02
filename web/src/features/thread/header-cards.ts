// The pop-ups of the thread header whose open state lives in it: the task card
// and the captain one. They never show together.
export type HeaderCards = { task: boolean; captain: boolean };

export type HeaderCardsAction =
  | { type: "task"; open: boolean }
  | { type: "captain"; open: boolean }
  // Another thread or another breakpoint: the task card comes back as it was
  // remembered and the captain one, which is never remembered, closes.
  | { type: "restore"; task: boolean };

export function headerCards(state: HeaderCards, action: HeaderCardsAction): HeaderCards {
  if (action.type === "restore") return { task: action.task, captain: false };
  if (action.type === "task") return { task: action.open, captain: action.open ? false : state.captain };
  return { captain: action.open, task: action.open ? false : state.task };
}

// closeOnEscape closes a pop-up and gives the focus back to what opened it.
export function closeOnEscape(key: string, close: () => void, trigger: { focus: () => void } | null) {
  if (key !== "Escape") return;
  close();
  trigger?.focus();
}
