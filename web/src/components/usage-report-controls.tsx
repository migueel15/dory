import { ArrowSquareOut, Coins, Ticket, X } from "@phosphor-icons/react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { api, type ProviderUsageReport, type QuotaReset, type ResetOutcome, type UsageAmount } from "../api/client";
import { qk } from "../api/queries/keys";
import { errorText } from "../lib/errors";
import { askConfirm } from "./confirm";
import { Icon } from "./icon";
import { Button } from "./ui";

const EXPIRY_WARNING_MS = 72 * 60 * 60 * 1000;

const OUTCOME_MESSAGES: Record<ResetOutcome, string> = {
  reset: "Recarga aplicada.",
  alreadyRedeemed: "Esta recarga ya estaba canjeada.",
  noCredit: "No hay recargas disponibles.",
  nothingToReset: "No había cuota que restaurar.",
};

function makeIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// useNowTick updates a local timestamp only while active, avoiding extra network requests.
export function useNowTick(active: boolean, intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(id);
  }, [active, intervalMs]);
  return now;
}

export function isExpired(item: QuotaReset, now: number): boolean {
  if (!item.expires_at) return false;
  const ms = Date.parse(item.expires_at);
  return Number.isFinite(ms) && ms <= now;
}

export function isExpiringSoon(item: QuotaReset, now: number): boolean {
  if (item.status !== "available" || !item.expires_at) return false;
  const ms = Date.parse(item.expires_at) - now;
  return Number.isFinite(ms) && ms > 0 && ms <= EXPIRY_WARNING_MS;
}

export function sortResets(items: QuotaReset[]): QuotaReset[] {
  return [...items].sort((a, b) => {
    const ta = a.expires_at ? Date.parse(a.expires_at) : Number.POSITIVE_INFINITY;
    const tb = b.expires_at ? Date.parse(b.expires_at) : Number.POSITIVE_INFINITY;
    return ta - tb;
  });
}

export function earliestExpiring(items: QuotaReset[] | undefined, now: number): QuotaReset | undefined {
  if (!items?.length) return undefined;
  return sortResets(items.filter((i) => i.status === "available" && i.expires_at && !isExpired(i, now)))[0];
}

export function formatRemaining(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const ms = Date.parse(iso) - now;
  if (!Number.isFinite(ms)) return "";
  if (ms <= 0) return "Caducada";
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ${min % 60} min`;
  const d = Math.floor(h / 24);
  return `${d} d ${h % 24} h`;
}

export function formatExactDate(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  return d.toLocaleString("es-ES", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function formatAmount(amount: UsageAmount | undefined): string {
  if (!amount) return "";
  if (amount.unlimited) return "Ilimitado";
  const n = Number(amount.value);
  const unit = amount.unit === "credits" ? "créditos" : amount.unit.trim();
  if (Number.isFinite(n) && (unit === "USD" || unit === "EUR")) {
    return new Intl.NumberFormat("es-ES", { style: "currency", currency: unit }).format(n);
  }
  const formatted = Number.isFinite(n) ? new Intl.NumberFormat("es-ES", { maximumFractionDigits: 4 }).format(n) : amount.value;
  return unit ? `${formatted} ${unit}` : formatted;
}

export function canRedeemItem(report: ProviderUsageReport | undefined, item: QuotaReset, now: number): boolean {
  return Boolean(
    report &&
    report.can_redeem &&
    report.revision &&
    !report.stale &&
    item.status === "available" &&
    !isExpired(item, now),
  );
}

export function hasExpiringReset(report: ProviderUsageReport | undefined, now: number): boolean {
  const items = report?.resets?.value?.items;
  if (!items?.length) return false;
  return items.some((i) => isExpiringSoon(i, now));
}

export function useRefreshUsage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (provider?: string) => api.refreshUsage(provider, "local"),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.node() });
    },
  });
}

export function useRedeemReset() {
  const qc = useQueryClient();
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const mutation = useMutation({
    mutationFn: ({ provider, revision, resetId }: { provider: string; revision: string; resetId: string }) =>
      api.redeemReset(provider, { revision, reset_id: resetId, idempotency_key: makeIdempotencyKey() }, "local"),
    onSuccess: (res) => {
      setFeedback({ kind: "ok", text: OUTCOME_MESSAGES[res.outcome] ?? res.outcome });
    },
    onError: (err) => {
      setFeedback({ kind: "error", text: errorText(err) });
    },
    onSettled: () => {
      qc.invalidateQueries({ queryKey: qk.node() });
    },
  });

  const redeem = async (provider: string, providerName: string, report: ProviderUsageReport, item: QuotaReset, now: number) => {
    if (!canRedeemItem(report, item, now) || !report.revision || mutation.isPending) return;
    setFeedback(null);
    const title = item.title || "Recarga de cuota";
    const scope = item.scope ? `\nAlcance: ${item.scope}` : "";
    const ok = await askConfirm(
      `¿Canjear esta recarga? Se consumirá "${title}" en ${providerName}.${scope}`,
      "Canjear",
      false,
    );
    if (!ok) return;
    mutation.mutate({ provider, revision: report.revision, resetId: item.id });
  };

  return { redeem, isPending: mutation.isPending, pendingId: mutation.variables?.resetId, feedback, clearFeedback: () => setFeedback(null) };
}

export function ResetCard({
  provider,
  providerName,
  report,
  item,
  now,
  onRedeem,
  isPending,
}: {
  provider: string;
  providerName: string;
  report: ProviderUsageReport;
  item: QuotaReset;
  now: number;
  onRedeem: (provider: string, providerName: string, report: ProviderUsageReport, item: QuotaReset, now: number) => void;
  isPending: boolean;
}) {
  const expired = isExpired(item, now);
  const soon = isExpiringSoon(item, now);
  const redeemable = canRedeemItem(report, item, now);
  const remaining = formatRemaining(item.expires_at, now);
  const exactDate = formatExactDate(item.expires_at);
  return (
    <div className={`flex items-start justify-between gap-2 rounded-md border p-2 text-xs ${soon ? "border-amber-300 bg-amber-50/60 dark:border-amber-500/40 dark:bg-amber-950/20" : "border-slate-200 bg-slate-50/50 dark:border-border dark:bg-raised/40"}`}>
      <div className="min-w-0 space-y-0.5">
        <p className="truncate font-medium text-slate-900 dark:text-text">{item.title || "Recarga de cuota"}</p>
        {(item.scope || item.description) && <p className="line-clamp-2 text-slate-500 dark:text-muted">{item.scope || item.description}</p>}
        {(remaining || exactDate) && (
          <p className={`tabular-nums ${soon ? "font-medium text-amber-700 dark:text-amber-400" : "text-slate-500 dark:text-muted"}`}>
            {remaining && !expired ? "Caduca en " + remaining : remaining}{exactDate ? ` · ${exactDate}` : ""}
          </p>
        )}
        {expired && !remaining && <p className="text-red-600 dark:text-red-400">Caducada</p>}
      </div>
      {report.can_redeem && item.status === "available" && (
        <Button
          type="button"
          variant="ghost"
          disabled={!redeemable || isPending}
          onClick={() => onRedeem(provider, providerName, report, item, now)}
          className="shrink-0 px-2.5 py-1 text-xs"
        >
          Canjear
        </Button>
      )}
    </div>
  );
}

function UsagePopover({
  credits = false,
  anchor,
  panelRef,
  provider,
  providerName,
  report,
  now,
  onClose,
}: {
  credits?: boolean;
  anchor: HTMLElement | null;
  panelRef?: React.RefObject<HTMLDivElement | null>;
  provider: string;
  providerName: string;
  report: ProviderUsageReport;
  now: number;
  onClose: () => void;
}) {
  const heading = credits ? "Créditos" : "Uso";
  const popRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<CSSProperties>({});
  const { redeem, isPending, feedback } = useRedeemReset();
  const items = sortResets(report.resets?.value?.items ?? []);
  const available = report.resets?.value?.available ?? 0;

  useLayoutEffect(() => {
    if (!anchor) return;
    const width = Math.min(300, window.innerWidth - 16);
    const parentRect = panelRef?.current?.getBoundingClientRect() ?? anchor.getBoundingClientRect();
    const fitsRight = parentRect.right + 8 + width <= window.innerWidth - 8;
    if (fitsRight) {
      setPos({
        width,
        left: parentRect.right + 8,
        top: Math.max(8, Math.min(parentRect.top, window.innerHeight - 280)),
      });
    } else {
      setPos({
        width,
        left: Math.max(8, Math.min(parentRect.left, window.innerWidth - width - 8)),
        top: Math.max(8, Math.min(anchor.getBoundingClientRect().bottom + 6, window.innerHeight - 280)),
      });
    }
  }, [anchor, panelRef]);

  useEffect(() => {
    const away = (e: MouseEvent) => {
      const target = e.target as Element;
      if (target.closest("[role=alertdialog], dialog")) return;
      if (!popRef.current?.contains(target) && !anchor?.contains(target)) onClose();
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    document.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc, true);
    return () => { document.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc, true); };
  }, [anchor, onClose]);

  return createPortal(
    <div
      ref={popRef} data-usage-detail
      role="dialog"
      aria-label={`${heading} de ${providerName}`}
      style={pos}
      className="notif-in fixed z-[105] max-h-[min(17rem,calc(100dvh-1rem))] overflow-y-auto space-y-2 rounded-lg border border-slate-200 bg-white p-3 shadow-xl dark:border-border dark:bg-surface"
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-slate-900 dark:text-text">{heading} · {providerName}</p>
        <button
          type="button"
          onClick={onClose}
          aria-label="Cerrar"
          title="Cerrar" className="grid size-11 sm:size-6 place-items-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-raised dark:hover:text-white"
        >
          <Icon icon={X} className="size-3.5" />
        </button>
      </div>
      {report.stale && (
        <p className="text-[11px] text-amber-700 dark:text-amber-400">Datos desactualizados.</p>
      )}
      {feedback && (
        <p className={`text-xs ${feedback.kind === "error" ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
          {feedback.text}
        </p>
      )}
      {(report.balance || report.spending) && (
        <div className="space-y-1 text-sm">
          {report.balance?.value && <p>Saldo disponible · {formatAmount(report.balance.value)}</p>}
          {report.spending?.value?.used && <p>Gasto adicional · {formatAmount(report.spending.value.used)}</p>}
          {report.spending?.value?.limit && <p>Tope mensual · {formatAmount(report.spending.value.limit)}</p>}
          {report.balance && !report.balance.value && <p className="text-xs">Saldo sin confirmar</p>}
        </div>
      )}
      {!credits && report.manage_url && <a className="inline-flex items-center gap-1 text-xs text-slate-500 hover:underline dark:text-muted" href={report.manage_url} target="_blank" rel="noopener noreferrer">Gestionar en el proveedor <Icon icon={ArrowSquareOut} className="size-3.5" /></a>}
      {!credits && report.resets && <p className="text-xs font-medium">Recargas · {report.resets.value?.available ?? "Sin confirmar"}</p>}
      {!credits && items.length > 0 && (
        <div className="max-h-64 space-y-1.5 overflow-y-auto">
          {items.map((item) => (
            <ResetCard
              key={item.id}
              provider={provider}
              providerName={providerName}
              report={report}
              item={item}
              now={now}
              onRedeem={redeem}
              isPending={isPending}
            />
          ))}
        </div>
      )}
      {!credits && available > items.length && <p className="text-xs text-slate-500 dark:text-muted">Faltan detalles de algunas recargas.</p>}
    </div>,
    anchor?.closest("dialog") ?? document.body,
  );
}

export function ProviderUsageBadges({
  provider,
  providerName,
  report,
  now,
  panelRef,
}: {
  provider: string;
  providerName: string;
  report: ProviderUsageReport | undefined;
  now: number;
  panelRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const [open, setOpen] = useState(false);
  const [showCredits, setShowCredits] = useState(false);
  const coinsRef = useRef<HTMLButtonElement>(null);
  const ticketRef = useRef<HTMLButtonElement>(null);

  if (!report || !(report.resets || report.balance || report.spending || report.manage_url || report.stale))
    return panelRef ? <span>{providerName}</span> : null;

  const resets = report.resets?.value;
  const soon = hasExpiringReset(report, now);
  const soonest = earliestExpiring(resets?.items, now);
  const resetTitle = soonest
    ? `${resets?.available ?? 0} recargas · próxima caduca en ${formatRemaining(soonest.expires_at, now)}`
    : `${resets?.available ?? 0} recargas`;

  const balance = report.balance?.value;
  const spending = report.spending?.value;

  if (panelRef) {
    const hint = [providerName, resets && resetTitle, balance && formatAmount(balance), report.stale && "Sin actualizar", "Ver detalles"].filter(Boolean).join(" · ");
    const warning = soon || report.stale || report.balance?.state === "error";
    return <>
      <button ref={ticketRef} type="button" aria-expanded={open} aria-haspopup="dialog"
        title={hint} aria-label={hint} onClick={() => setOpen(v => !v)}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-1.5 rounded text-left hover:underline sm:min-h-6">
        <span className="truncate">{providerName}</span>
        {(warning || !!resets?.available) && <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${warning ? "bg-amber-500 dark:bg-amber-400" : "bg-slate-400 dark:bg-muted"}`} />}
      </button>
      {open && <UsagePopover anchor={ticketRef.current} panelRef={panelRef} provider={provider}
        providerName={providerName} report={report} now={now} onClose={() => setOpen(false)} />}
    </>;
  }
  return (
    <span className="ml-auto inline-flex flex-wrap items-center gap-1.5">
      {resets !== undefined && (
          <span
            title={resetTitle}
            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums ${soon ? "bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300" : "bg-slate-100 text-slate-700 dark:bg-raised dark:text-text-secondary"}`}
          >
            <Icon icon={Ticket} className="size-3.5" />
            {resets.available}
          </span>
      )}
      {(balance || spending?.used || spending?.limit) && (
        <>
          <button type="button" ref={coinsRef} aria-expanded={showCredits}
            className="inline-flex min-h-11 items-center gap-1 rounded px-1 text-xs font-medium tabular-nums hover:bg-slate-100 sm:min-h-6 dark:hover:bg-raised"
            title="Consultar créditos" aria-label="Consultar créditos" onClick={() => setShowCredits(v => !v)}>
            <Icon icon={Coins} className="size-3.5" />
            {balance ? formatAmount(balance).replace(/ créditos$/, "") : spending?.used ? "Gasto " + formatAmount(spending.used) : null}
          </button>
          {showCredits && <UsagePopover credits anchor={coinsRef.current} panelRef={panelRef} provider={provider}
            providerName={providerName} report={report} now={now} onClose={() => setShowCredits(false)} />}
        </>
      )}
      {(report.stale || report.balance?.state === "error") && <span className="text-xs text-amber-700 dark:text-amber-400">{report.stale ? "Sin actualizar" : "Saldo sin actualizar"}</span>}
      {report.manage_url && (
        <a
          href={report.manage_url}
          target="_blank"
          rel="noopener noreferrer"
          title="Gestionar en el proveedor"
          aria-label="Gestionar en el proveedor"
          className="inline-flex size-11 sm:size-6 items-center justify-center rounded text-slate-400 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-raised dark:hover:text-white"
        >
          <Icon icon={ArrowSquareOut} className="size-3.5" />
        </a>
      )}
    </span>
  );
}

export function ProviderLimitsResets({
  provider,
  providerName,
  report,
  now,
}: {
  provider: string;
  providerName: string;
  report: ProviderUsageReport | undefined;
  now: number;
}) {
  const { redeem, isPending, feedback } = useRedeemReset();
  const items = sortResets(report?.resets?.value?.items ?? []);
  if (!report || (!feedback && items.length === 0 && !report.stale)) return null;
  return (
    <div className="mt-3 space-y-2 border-t border-slate-100 pt-3 dark:border-border">
      {report.stale && (
        <p className="text-xs text-amber-700 dark:text-amber-400">Datos desactualizados.</p>
      )}
      {feedback && (
        <p className={`text-xs ${feedback.kind === "error" ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}`}>
          {feedback.text}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {items.map((item) => (
          <ResetCard
            key={item.id}
            provider={provider}
            providerName={providerName}
            report={report}
            item={item}
            now={now}
            onRedeem={redeem}
            isPending={isPending}
          />
        ))}
      </div>
    </div>
  );
}
