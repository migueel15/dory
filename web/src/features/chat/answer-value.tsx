import { Check, FileText } from "@phosphor-icons/react";
import { useFileMenu } from "../../components/file-menu";
import { Icon } from "../../components/icon";
import { api } from "../../api/client";
import { splitAnswer } from "./ask";

const isImage = (name: string) => /\.(png|jpe?g|webp|gif|avif|svg)$/i.test(name);

// AnswerValue shows a given answer with its files, not the paths the agent reads.
export function AnswerValue({ answer, threadId }: { answer: string[]; threadId?: string }) {
  const parts = answer.map(splitAnswer);
  const text = parts.map((p) => p.text).filter(Boolean).join(", ");
  const menu = useFileMenu();
  const files = parts.flatMap((p) => p.files);
  return (
    <div className="mt-0.5 flex items-start gap-1.5 font-medium text-slate-900 dark:text-white">
      <Icon icon={Check} className="mt-1 size-3.5 shrink-0" />
      <div className="min-w-0">
        {text && <p className="whitespace-pre-wrap">{text}</p>}
        {files.length > 0 && (
          <div className="mt-1 flex flex-wrap gap-2">
            {files.map((f) => {
              const url = threadId ? api.attachmentUrl(threadId, f.id) : undefined;
              return (
                <a key={f.id} href={url} target="_blank" rel="noreferrer" title={f.name} {...(url ? menu.props({ url, name: f.name, image: isImage(f.name) }) : undefined)} className="flex items-center gap-1 text-xs">
                  {url && isImage(f.name) ? <img src={url} alt={f.name} className="size-14 rounded-xl object-cover" /> : <><Icon icon={FileText} className="size-4" />{f.name}</>}
                </a>
              );
            })}
          </div>
        )}
        {menu.node}
      </div>
    </div>
  );
}
