// Match notify.eventID without putting the user's text on the wire. When
// Web Crypto isn't available we keep the alert and require explicit reading.
async function noticeID(kind: string, thread: string, stamp: string) {
  if (!globalThis.crypto?.subtle) return;
  const bytes = new TextEncoder().encode([kind, thread, stamp].join("\0"));
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash.slice(0, 16), b => b.toString(16).padStart(2, "0")).join("");
}

export function exposed(el: HTMLElement) {
  const box = el.getBoundingClientRect();
  if (!box.width || !box.height || !el.isConnected) return false;
  const x = box.left + box.width / 2;
  const y = box.bottom - Math.min(12, box.height / 2);
  return el.contains(document.elementFromPoint(x, y));
}

// A matching thread status alone is not evidence that its last item arrived.
// Only the expanded question and the final, rendered result can acknowledge.
export async function visibleNotices() {
  const visible = new Set<string>();
  for (const chat of document.querySelectorAll<HTMLElement>("[data-chat-scope]")) {
    const { chatScope: thread, noticeStatus: status, noticeActivity: at } = chat.dataset;
    if (!thread || !status) continue;
    const scroller = chat.querySelector<HTMLElement>("[data-scroller]");
    if (!scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 40) continue;
    const question = chat.querySelector<HTMLElement>("[data-notice-question]");
    const items = scroller.querySelectorAll<HTMLElement>("[data-notice-item]");
    const result = items[items.length - 1];
    const record = async (el: HTMLElement, kind: string, stamp: string) => {
      const id = await noticeID(kind, thread, stamp);
      if (!id || !exposed(el) || chat.dataset.noticeStatus !== status || chat.dataset.noticeActivity !== at) return;
      if (el.dataset.noticeQuestion === stamp || at + "\0" + el.dataset.noticeItem === stamp) visible.add(id);
    };
    if (question?.dataset.noticeQuestion) await record(question, "thread.waiting", question.dataset.noticeQuestion);
    if (at && result?.dataset.noticeItem && (status === "idle" || status === "error")) {
      await record(result, "thread." + status, at + "\0" + result.dataset.noticeItem);
    }
  }
  return visible;
}
