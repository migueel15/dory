import { useId, useRef, type ComponentProps } from "react";
import { useLocalDictation } from "./local-dictation";
import { DictationMic, DictationPreview, useEnterFinishesDictation } from "./dictation-ui";
import { ErrorText, Textarea } from "../../components/ui";

type Props = Omit<ComponentProps<typeof Textarea>, "value" | "onChange" | "ref"> & {
  value: string;
  onValue: (text: string) => void;
  label?: string;
};

export function DictationField({ value, onValue, label, id, className, disabled, readOnly, onKeyDown, ...rest }: Props) {
  const fallbackId = useId();
  const inputId = id ?? fallbackId;
  const input = useRef<HTMLTextAreaElement>(null);
  const dictation = useLocalDictation(value, onValue, input);
  useEnterFinishesDictation(dictation, input);
  return (
    <div data-dictation-panel className="min-w-0 space-y-1">
      {label && <label htmlFor={inputId} className="block text-sm text-slate-600 dark:text-text-secondary">{label}</label>}
      <div className="relative">
        {dictation.preview && <DictationPreview value={dictation.value} range={dictation.preview}
          className={`rounded-md border border-slate-300 bg-white !py-1.5 !pl-2 !pr-10 !text-sm dark:border-border-strong dark:bg-surface ${className ?? ""}`} />}
        <Textarea {...rest} id={inputId} ref={input} value={dictation.value} disabled={disabled}
          readOnly={readOnly || dictation.active} onChange={(e) => onValue(e.currentTarget.value)}
          onKeyDown={(e) => { if (!dictation.active || e.key === "Escape") onKeyDown?.(e); }}
          className={dictation.preview ? "sr-only" : `block pr-10 ${className ?? ""}`} />
        <div className="absolute bottom-1 right-1 flex items-center">
          <DictationMic dictation={dictation} disabled={disabled || readOnly} />
        </div>
      </div>
      <ErrorText error={dictation.error} />
    </div>
  );
}
