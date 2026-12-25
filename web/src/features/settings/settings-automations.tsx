import { Plus } from "@phosphor-icons/react";
import { useState } from "react";
import type { Automation } from "../../api/automations";
import { useAutomations } from "../../api/queries/automations";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Notice, Select } from "../../components/ui";
import { AutomationCard } from "../automations/automation-card";
import { AutomationForm } from "../automations/automation-form";
import { useNames } from "../automations/names";
import type { SectionProps } from "./settings-node";

const FILTERS: Record<string, (a: Automation) => boolean> = {
  all: () => true,
  threads: (a) => !!a.thread_id,
  active: (a) => a.status === "active",
};

// AutomationSettings lists every rule and subscription of the mesh (ADR-070).
export function AutomationSettings(_: SectionProps) {
  const list = useAutomations();
  const names = useNames();
  const [filter, setFilter] = useState("all");
  const [form, setForm] = useState<{ automation?: Automation } | null>(null);
  const shown = list.data?.filter(FILTERS[filter]);
  const create = (
    <Button onClick={() => setForm({})}><Icon icon={Plus} aria-hidden="true" className="size-4" />Nueva automatización</Button>
  );
  return (
    <section aria-labelledby="automations-title" className="min-w-0 space-y-5">
      <div className="space-y-1">
        <h2 id="automations-title" className="text-lg font-semibold">Automatizaciones</h2>
        <p className="text-sm text-slate-600 dark:text-muted">Reglas que actúan cuando pasa algo en GitHub, llega un webhook o toca una hora.</p>
      </div>
      {list.isLoading && <Notice loading />}
      {list.error && !list.data && (
        <div className="space-y-2">
          <ErrorText error={list.error} />
          <Button variant="ghost" onClick={() => void list.refetch()}>Reintentar</Button>
        </div>
      )}
      {list.data?.length === 0 && (
        <div className="space-y-2">
          <Notice>Dory no crea reglas por su cuenta. Las que definas tú o un agente aparecerán aquí.</Notice>
          {create}
        </div>
      )}
      {!!list.data?.length && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Select ariaLabel="Filtro" className="w-44" value={filter} onChange={setFilter}
              options={[{ value: "all", label: "Todas" }, { value: "threads", label: "De hilos" }, { value: "active", label: "Activas" }]} />
            {create}
          </div>
          {shown?.length === 0 && <Notice>Ninguna coincide con el filtro.</Notice>}
          <ul className="space-y-2">
            {shown?.map((a) => <li key={a.id}><AutomationCard a={a} names={names} onEdit={() => setForm({ automation: a })} /></li>)}
          </ul>
        </>
      )}
      {form && <AutomationForm {...form} onClose={() => setForm(null)} />}
    </section>
  );
}
