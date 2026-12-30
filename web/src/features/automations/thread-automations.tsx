// The subscriptions of one thread, opened from its details card.
import { useState } from "react";
import { createPortal } from "react-dom";
import type { Automation, AutomationInput } from "../../api/automations";
import { useAutomations } from "../../api/queries/automations";
import { Button, ErrorText, Modal, Notice } from "../../components/ui";
import { AutomationCard } from "./automation-card";
import { AutomationForm, type FormThread } from "./automation-form";
import { useNames } from "./names";

type Pull = { repo: string; number: number };

export function ThreadAutomations({ thread, pulls, onClose }: { thread: FormThread; pulls: Pull[]; onClose: () => void }) {
  const list = useAutomations(thread.id);
  const names = useNames();
  const [form, setForm] = useState<{ automation?: Automation; initial?: AutomationInput } | null>(null);
  // Kept from the moment it opened: the details card that loads them may close.
  const [pull] = useState(() => pulls[0]);
  const followCI = () => setForm({
    initial: {
      name: "",
      thread_id: thread.id,
      node_id: thread.node_id,
      trigger: { source: "github", types: ["ci.finished"], repo: pull.repo.toLowerCase(), number: pull.number },
      actions: [
        { kind: "thread", thread_id: thread.id, results: ["failure"], instructions: "Revisa el resultado de la CI y, si ha fallado, corrígelo." },
        { kind: "notify", results: ["success"], finish: true, instructions: `CI en verde en la PR #${pull.number}.` },
      ],
      limits: {},
    },
  });
  // Only one dialog at a time: the form replaces the list.
  // Portaled: the thread header is its own stacking context.
  if (form) return createPortal(<AutomationForm {...form} thread={thread} onClose={() => setForm(null)} />, document.body);
  return createPortal(
    <Modal title="Suscripciones del hilo" onClose={onClose}>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setForm({})}>Nueva suscripción</Button>
        {pull && <Button variant="ghost" className="!whitespace-normal" onClick={followCI}>Cuando termine la CI de esta PR (#{pull.number})</Button>}
      </div>
      {list.isLoading && <Notice loading />}
      <ErrorText error={list.error} />
      {list.data?.length === 0 && <Notice>Este hilo no sigue ningún evento. Dory no crea suscripciones por su cuenta.</Notice>}
      {list.data?.map((a) => <AutomationCard key={a.id} a={a} names={names} onEdit={() => setForm({ automation: a })} />)}
    </Modal>,
    document.body,
  );
}
