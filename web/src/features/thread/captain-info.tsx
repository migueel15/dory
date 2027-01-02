import { CheckCircle, WarningCircle } from "@phosphor-icons/react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import type { Thread } from "../../api/client";
import { qk } from "../../api/queries/keys";
import { needsAttention, useThreadCaptain } from "../../api/queries/threads";
import { Icon } from "../../components/icon";
import { ErrorText, focusRingInset, Notice } from "../../components/ui";
import { ago } from "../board/card-layout";
import { captainAttention, captainPullSource, groupCaptainCrew, keepPullOrder, pullKey, sortCaptainPulls } from "./captain";
import { DetailList, DetailSection } from "./detail-section";
import { StatusDot } from "./thread";
import { ThreadPull } from "./thread-pull";

const age = (t: Thread) => ago(t.last_activity_at ?? t.created_at);
const name = (t: Thread) => t.title || "Hilo sin título";

function Row({ icon, title, detail, end, clamp = false, onClick }: { icon: ReactNode; title: string; detail?: string; end?: string; clamp?: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} title={detail ? `${title} · ${detail}` : title}
      className={`flex min-h-9 w-full items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left hover:bg-slate-100 max-sm:min-h-11 dark:hover:bg-raised ${focusRingInset}`}>
      <span className="grid size-4 shrink-0 place-items-center">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className={`text-sm [overflow-wrap:anywhere] ${clamp ? "line-clamp-2 font-medium" : "block truncate"}`}>{title}</span>
        {detail && <span className="block truncate text-xs text-slate-500 dark:text-muted">{detail}</span>}
      </span>
      {end && <span className="shrink-0 text-xs tabular-nums text-slate-500 dark:text-muted">{end}</span>}
    </button>
  );
}

// CaptainInfo is what the details card of a captain says about its crew: who
// needs the user, who is working, their pull requests and who has finished.
export function CaptainInfo({ t, shown, onOpenThread }: { t: Thread; shown: boolean; onOpenThread: (id: string) => void }) {
  const qc = useQueryClient();
  const overview = useThreadCaptain(t.id, { enabled: shown, refetchInterval: shown ? 5000 : false });
  const data = overview.data;
  // The rows keep their place while the keyboard is on them.
  const [holdingPulls, setHoldingPulls] = useState(false);
  const pullOrder = useRef<string[]>([]);
  if (!data) return <div className="px-4 py-2">{overview.error ? <ErrorText error={overview.error} /> : <Notice>Cargando la tripulación…</Notice>}</div>;

  const groups = groupCaptainCrew(data.crew, needsAttention);
  const sorted = sortCaptainPulls(data.pulls);
  const pulls = holdingPulls ? keepPullOrder(pullOrder.current, sorted) : sorted;
  pullOrder.current = pulls.map(pullKey);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.threadCaptain(t.id) });

  const needing = (member: Thread) => {
    const what = captainAttention(member, data.requests, data.errors);
    return <Row key={member.id} clamp title={what.text} end={age(member)} onClick={() => onOpenThread(member.id)}
      detail={what.more > 0 ? `${name(member)} · ${what.more} más` : name(member)}
      icon={<StatusDot status={what.tone === "danger" ? "error" : "waiting"} />} />;
  };
  const plain = (member: Thread) => <Row key={member.id} title={name(member)} end={age(member)} onClick={() => onOpenThread(member.id)}
    icon={<StatusDot status={member.status} />} />;
  const finished = (member: Thread) => <Row key={member.id} title={name(member)} end={member.archived_at ? "Archivado" : "Terminado"} onClick={() => onOpenThread(member.id)}
    icon={<Icon icon={CheckCircle} className="size-4 text-slate-500 dark:text-muted" />} />;

  return (
    <div key={t.id} className="empty:hidden">
      <ErrorText error={overview.error} />
      {data.crew.length === 0 && pulls.length === 0 && <div className="px-4 py-2"><Notice>Este capitán no tiene hilos.</Notice></div>}
      {groups.needsYou.length > 0 && <DetailSection touch title="Te necesita" count={groups.needsYou.length} defaultOpen
        icon={<Icon icon={WarningCircle} className="size-3.5 shrink-0 text-warning-text" />}>
        {groups.needsYou.map(needing)}
      </DetailSection>}
      {groups.working.length > 0 && <DetailSection touch title="En curso" count={groups.working.length} defaultOpen>
        <DetailList touch items={groups.working} limit={5} renderRow={plain} />
      </DetailSection>}
      {groups.idle.length > 0 && <DetailSection touch title="En espera" count={groups.idle.length}>
        <DetailList touch items={groups.idle} limit={5} renderRow={plain} />
      </DetailSection>}
      {pulls.length > 0 && <div onFocusCapture={() => setHoldingPulls(true)}
        onBlurCapture={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setHoldingPulls(false); }}><DetailSection touch title="Pull requests" count={pulls.length} defaultOpen>
        <DetailList touch items={pulls} limit={3} renderRow={(pr, visible) => (
          <ThreadPull key={pullKey(pr)} pr={pr} history={false} visible={visible} onActed={refresh}
            caption={captainPullSource(pr, data.crew, t.id)} />
        )} />
      </DetailSection></div>}
      {groups.finished.length > 0 && <DetailSection touch title="Terminados" count={groups.finished.length}>
        <DetailList touch items={groups.finished} limit={5} renderRow={finished} />
      </DetailSection>}
    </div>
  );
}
