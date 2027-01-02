import { FolderPlus } from "@phosphor-icons/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { Icon } from "../../components/icon";
import { ProjectIcon } from "../../components/project-icon";
import { NewProject } from "../../pages/projects";
import { useProjectList } from "../../project";
import { Chip } from "./model-picker";

const createOption = "action:create-project";

// ProjectChip chooses the project something is created in, or none, and can
// register a new one, which stays chosen. onChange gets its node only then.
// The sidebar filter is another control: ProjectSwitcher.
export function ProjectChip({ value, onChange, variant, hint, triggerRef, initialNode }: {
  value: string;
  onChange: (id: string, createdNode?: string) => void;
  variant?: "chip" | "pill" | "text";
  hint?: string;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  initialNode?: string;
}) {
  const projects = useProjectList();
  const [creating, setCreating] = useState(false);
  const options = [
    { value: "", label: "Sin proyecto", icon: <ProjectIcon /> },
    { value: createOption, label: "Nuevo proyecto", icon: <Icon icon={FolderPlus} aria-hidden="true" className="size-4 shrink-0" /> },
    ...(projects ?? []).map((p) => ({ value: p.id, label: p.name, icon: <ProjectIcon project={p} /> })),
  ];
  return (
    <>
      <Chip at="bottom-right" variant={variant} title="Proyecto" hint={hint} triggerRef={triggerRef} icon={<ProjectIcon />} value={value} options={options}
        placeholder={variant === "pill" || variant === "text" ? "Elegir proyecto" : undefined}
        onChange={(id) => (id === createOption ? setCreating(true) : onChange(id))} />
      {creating && createPortal(
        <NewProject initialNode={initialNode} onClose={() => setCreating(false)} onCreated={(created, node) => onChange(created.id, node)} />,
        document.body,
      )}
    </>
  );
}
