import { Plus } from "@phosphor-icons/react";
import { Icon } from "../../components/icon";
import { useLayoutEffect,useRef,useState,type ComponentPropsWithRef,type ReactNode,type RefObject } from "react";
import { useCommand } from "../../components/shortcuts";
import { useAnchor } from "../../lib/anchor";
import { composerMenu } from "./composer-menu";
import { composerFrame } from "./composer-styles";
import { useOutside } from "./model-picker";

export const mobileSendButton = "grid size-9 max-sm:[&>svg]:size-[1.375rem] shrink-0 place-items-center rounded-full bg-slate-900 text-white transition-colors disabled:bg-slate-200 disabled:text-slate-400 dark:bg-accent dark:disabled:bg-raised dark:disabled:text-muted";
// What the box over a full screen artifact asks, for a new thread or an open one.
export const artifactPlaceholder = "Pregunta o pide cambios…";
const plusButton = "pointer-events-auto [-webkit-tap-highlight-color:transparent] grid size-9 shrink-0 place-items-center rounded-full bg-slate-100 text-slate-600 dark:bg-raised dark:text-text-secondary sm:hover:bg-slate-200 sm:hover:text-slate-900 dark:sm:hover:bg-hover dark:sm:hover:text-white";

// The same one-line box on phones and over a full-screen artifact. On a
// phone the field moves above the controls while typing. On desktop it stays
// between them and grows upwards as the text wraps.
export function CompactComposer({ form, menu, top, field, actions, below, active, inline, status, branchTrigger }: {
  form: ComponentPropsWithRef<"form"> & Record<`data-${string}`, unknown>;
  branchTrigger?: RefObject<HTMLButtonElement | null>;
  menu: (close: () => void) => ReactNode;
  top?: ReactNode;
  field: ReactNode;
  actions: ReactNode;
  below?: ReactNode;
  // active keeps the field on its own line without focus: a draft or a dictation.
  active?: boolean;
  inline?: boolean;
  // status goes beside the +: what the agent is doing.
  status?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const leftRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const [insets, setInsets] = useState({ left: 43, right: 140, bar: 36 });
  // Like a pop-up: a tap anywhere else closes the menu and folds the field.
  // Folding on blur instead would move the buttons under a finger mid-tap.
  const box = useOutside(focused, () => setFocused(false));
  const options = useOutside(open, () => setOpen(false));
  const expanded = !inline && (focused || !!active);
  const panel = useRef<HTMLDivElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  useAnchor({ open: open && !!inline, trigger: box, panel, at: "top-right", gap: 8 });
  // The branch selector lives inside the menu, so mount it before opening it.
  useCommand("branch", () => {
    if (!box.current?.getClientRects().length) return false;
    setOpen(true);
    requestAnimationFrame(() => branchTrigger?.current?.click());
  }, !!branchTrigger && !open);
  const toggle = () => {
    // The keyboard goes away so the whole list fits.
    if (!inline && !open && document.activeElement instanceof HTMLElement && box.current?.contains(document.activeElement)) document.activeElement.blur();
    setOpen(!open);
  };

  useLayoutEffect(() => {
    if (inline) return;
    const leftEl = leftRef.current;
    const actionsEl = actionsRef.current;
    const bar = barRef.current;
    if (!leftEl || !actionsEl || !bar) return;
    const measure = () => {
      const leftW = Math.ceil(leftEl.getBoundingClientRect().width) + 7;
      const right = Math.ceil(actionsEl.getBoundingClientRect().width) + 8;
      const barH = Math.ceil(bar.getBoundingClientRect().height) || 36;
      setInsets((prev) => (prev.left === leftW && prev.right === right && prev.bar === barH ? prev : { left: leftW, right, bar: barH }));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(leftEl);
    ro.observe(actionsEl);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [inline]);

  // The keyboard shrinks the screen frame. Let that constraint reach the
  // scrollable field through each flex column, keeping the action row intact.
  return (
    <div ref={box} className="relative flex min-h-0 flex-col" onKeyDown={(e) => { if (open && e.key === "Escape") { e.stopPropagation(); setOpen(false); plus.current?.focus(); } }}>
      <form {...form} className={`${composerFrame} flex min-h-0 flex-col !rounded-[1.75rem]`}>
        {top}
        <div className={inline ? "grid min-h-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-1 p-[0.4375rem]" : "flex min-h-0 flex-col p-[0.5625rem]"}>
          {/* Collapsed, a negative bottom margin pulls the button row behind the
              field while left/right margins nestle it between + and the actions.
              Expanding transitions those margins to a full-width row above the
              buttons so the screen above rises gradually instead of jumping. */}
          <div
            onFocus={() => { setOpen(false); if (!inline) setFocused(true); }}
            style={inline ? undefined : {
              marginBottom: expanded ? 4 : -insets.bar,
              marginLeft: expanded ? 0 : insets.left,
              marginRight: expanded ? 0 : insets.right,
            }}
            className={inline ? "col-start-2 row-start-1 min-w-0" : `flex min-h-9 min-w-0 flex-col justify-center transition-[margin,padding] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${expanded ? "px-2" : "px-0"}`}
          >
            <div className="relative flex min-h-0 w-full min-w-0 flex-col">{field}</div>
          </div>
          <div ref={barRef} className={inline ? "contents" : "pointer-events-none flex shrink-0 items-end justify-between gap-0.5"}>
            <div ref={leftRef} className="pointer-events-auto col-start-1 row-start-1 flex shrink-0 items-end gap-1">
              <div ref={options}>
                <button ref={plus} type="button" title="Más opciones" aria-label="Más opciones" aria-expanded={open} onClick={toggle} className={plusButton}>
                  <Icon icon={Plus} className={`size-6 sm:size-5 transition-transform duration-200 motion-reduce:transition-none ${open ? "rotate-45" : ""}`} />
                </button>
                {open && <div ref={panel} className={composerMenu}>{menu(() => setOpen(false))}</div>}
              </div>
              {status}
            </div>
            <div ref={actionsRef} className="pointer-events-auto col-start-3 row-start-1 ml-auto flex items-end gap-3 sm:items-center sm:gap-1">{actions}</div>
          </div>
        </div>
        {below}
      </form>
    </div>
  );
}
