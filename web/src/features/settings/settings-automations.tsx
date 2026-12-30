import { Plus } from "@phosphor-icons/react";
import { useState } from "react";
import type { Automation } from "../../api/automations";
import { useAutomations } from "../../api/queries/automations";
import { Icon } from "../../components/icon";
import { Button, ErrorText, Notice, Segmented, SettingGroup } from "../../components/ui";
import { AutomationCard } from "../automations/automation-card";
import { AutomationForm } from "../automations/automation-form";
import { useNames } from "../automations/names";
import type { SectionProps } from "./settings-node";

const FILTERS: Record<string, (a: Automation) => boolean> = {
  all: () => true,
  threads: (a) => !!a.thread_id,
  active: (a) => a.status === "active",
};

const FILTER_OPTIONS = [
  ["all", "Todas"],
  ["threads", "De hilos"],
  ["active", "Activas"],
] as const;

// AutomationSettings lists every rule and subscription of the mesh (ADR-070).
export function AutomationSettings(_: SectionProps) {
  const list = useAutomations();
  const names = useNames();
  const [filter, setFilter] = useState<"all" | "threads" | "active">("all");
  const [form, setForm] = useState<{ automation?: Automation } | null>(null);
  const shown = list.data?.filter(FILTERS[filter]);
  const create = (
    <Button className="sm:h-8" onClick={() => setForm({})}>
      <Icon icon={Plus} aria-hidden="true" className="size-3.5" />Nueva automatización
    </Button>
  );
  return (
    <div className="min-w-0 space-y-6">
      <SettingGroup
        title="Reglas y suscripciones"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {!!list.data?.length && (
              <Segmented label="Filtro de automatizaciones" value={filter} options={FILTER_OPTIONS} onChange={setFilter} />
            )}
            {create}
          </div>
        }
      >
        {list.isLoading ? (
          <div className="px-4 py-3"><Notice loading /></div>
        ) : list.error && !list.data ? (
          <div className="space-y-2 px-4 py-3">
            <ErrorText error={list.error} />
            <Button variant="ghost" className="sm:h-8" onClick={() => void list.refetch()}>Reintentar</Button>
          </div>
        ) : list.data?.length === 0 ? (
          <div className="px-4 py-3">
            <Notice>Dory no crea reglas por su cuenta. Las que definas tú o un agente aparecerán aquí.</Notice>
          </div>
        ) : shown?.length === 0 ? (
          <div className="px-4 py-3"><Notice>Ninguna coincide con el filtro.</Notice></div>
        ) : (
          shown?.map((a) => <AutomationCard key={a.id} a={a} names={names} onEdit={() => setForm({ automation: a })} bare />)
        )}
      </SettingGroup>
      {form && <AutomationForm {...form} onClose={() => setForm(null)} />}
    </div>
  );
}
