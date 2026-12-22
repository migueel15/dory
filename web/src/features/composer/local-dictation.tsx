import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { uuid } from "../../components/ui";
import { events } from "../../lib/store";
import { startBrowserDictation } from "./browser-dictation";
import { deviceDictation, deviceDictationName, useDeviceDictation } from "./device-dictation";
import { insertDictation, isRecording, isWorking, placeDictation, type DictationOutbound, type DictationRecord } from "./dictation-records";
import { hasDictationPopupOutside, isTextInput, useDictationShortcut } from "./dictation-shortcut";
import { prepareDictationSound } from "./dictation-sound";
import { dictationLevel, dictations, useDictationPartial, useDictations, type DictationDetails } from "./dictation-store";
import { useSpeechModel, useSpeechModels, useSpeechPreference } from "./speech-models";

export type Phase = "idle" | "starting" | "recording" | "paused" | "finishing";

let microphoneOwner: symbol | undefined;
const isDictating = () => microphoneOwner !== undefined || dictations.busy();
const subscribeActivity = (notify: () => void) => events.dictationActivityChanged.on(notify);

export function useDictationInProgress() {
  return useSyncExternalStore(subscribeActivity, isDictating);
}

export function reserveDictation() {
  if (isDictating()) return undefined;
  const owner = Symbol();
  microphoneOwner = owner;
  events.dictationActivityChanged.emit();
  return () => {
    if (microphoneOwner !== owner) return;
    microphoneOwner = undefined;
    events.dictationActivityChanged.emit();
  };
}

export const meterBars = 5;
const meterInterval = 0.08;

function voiceLevel(samples: Float32Array) {
  let energy = 0;
  for (const sample of samples) energy += sample * sample;
  const decibels = 20 * Math.log10(Math.sqrt(energy / samples.length));
  return Math.max(0, Math.min(1, (decibels + 48) / 30));
}

// Both recorders feed their captured audio to the same button animation.
export function createDictationMeter(meter: RefObject<HTMLSpanElement | null>) {
  const levels = Array<number>(meterBars).fill(0);
  let lastFrame = -Infinity;
  return (samples: Float32Array | number, time: number) => {
    const bars = meter.current?.children;
    if (!bars || time - lastFrame < meterInterval) return;
    lastFrame = time;
    levels.push(typeof samples === "number" ? samples : voiceLevel(samples));
    levels.shift();
    levels.forEach((level, index) => {
      const bar = bars.item(index);
      if (bar instanceof HTMLElement) bar.style.setProperty("--meter-level", String(0.16 + 0.84 * level));
    });
  };
}

export type DictationOptions = {
  panelShortcut?: boolean;
  onEnter?: (steer: boolean) => void;
  // target names the box so its dictation finds the way back after leaving it.
  // A box without it finishes when it closes, and the text stays in the history.
  target?: string;
  // place is where the dictation starts: undefined when this time the text
  // does not belong to the target, such as the answer to a question.
  place?: () => { title: string; quotes?: string[] } | undefined;
  // aside is the draft of the target while the box is showing another one.
  aside?: () => { text: string; setText: (text: string) => void } | undefined;
  // outbound is the request that sends this draft, when whoever records can
  // make it without the page.
  outbound?: (id: string, render: DictationDetails["draft"] & object, steer: boolean) => DictationOutbound | undefined;
  // onSent runs once a message with outbound left.
  onSent?: (record: DictationRecord) => void;
};

const phaseOf = (record?: DictationRecord): Phase =>
  !record ? "idle" : record.state === "starting" || record.state === "recording" || record.state === "paused" ? record.state : isWorking(record) ? "finishing" : "idle";

export function useLocalDictation(text: string, setText: (text: string) => void, area: RefObject<HTMLTextAreaElement | null>, options?: DictationOptions) {
  const catalog = useSpeechModels();
  const nodeModel = useSpeechModel(catalog.data);
  const preference = useSpeechPreference();
  const onDevice = useDeviceDictation();
  const model = onDevice ? undefined : nodeModel;
  // A chosen model that is not installed must not be replaced in silence.
  const unavailable = !onDevice && !!preference && !!catalog.data?.runtime && !nodeModel;
  const target = options?.target;
  const all = useDictations();
  // own is the last dictation started here; one of the target may come from before.
  const [own, setOwn] = useState<string>();
  const [error, setError] = useState<unknown>(null);
  const mine = (record: DictationRecord) => record.id === own || (!!target && record.target === target);
  const record = all.find((r) => mine(r) && phaseOf(r) !== "idle");
  const phase = phaseOf(record);
  const active = phase !== "idle";
  const partial = useDictationPartial(record?.id);
  const caret = useRef<number | undefined>(undefined);
  const meter = useRef<HTMLSpanElement>(null);
  const submitting = useRef<{ id: string; submit: (text: string) => void } | null>(null);

  const latest = useRef({ text, setText, options, record });
  latest.current = { text, setText, options, record };

  // receive gets a finished dictation: its text goes in the box, or the box is
  // emptied because the message already left.
  const receive = useRef((finished: DictationRecord) => {
    const { text, setText, options } = latest.current;
    const waiting = submitting.current?.id === finished.id ? submitting.current : null;
    submitting.current = null;
    if (finished.state === "sent") { setError(null); options?.onSent?.(finished); return; }
    setError(finished.error ? new Error(finished.error) : null);
    const aside = finished.target ? options?.aside?.() : undefined;
    if (aside) {
      if (finished.text?.trim()) aside.setText(placeDictation(aside.text, finished).text);
      return;
    }
    const placed = finished.text?.trim() ? placeDictation(text, finished) : undefined;
    if (placed) {
      caret.current = placed.cursor;
      setText(placed.text);
    }
    // With nothing new transcribed, the text already written is still sent.
    waiting?.submit(placed?.text ?? text);
  });
  useLayoutEffect(() => (target ? dictations.claim(target, receive.current) : undefined), [target]);
  useLayoutEffect(() => (own ? dictations.claim(own, receive.current) : undefined), [own]);

  // Without a target nobody could bring the user back here: closing the box
  // ends the recording, and its text waits in the history.
  useEffect(() => () => {
    const { record } = latest.current;
    if (record && !record.target && isRecording(record)) dictations.recorder(record.id)?.finish(record.id);
  }, []);

  const failed = all.find((r) => r.id === own && r.volatile)?.error;
  useEffect(() => { if (failed) setError(new Error(failed)); }, [failed]);

  useLayoutEffect(() => {
    if (caret.current === undefined || active) return;
    area.current?.focus({ preventScroll: true });
    area.current?.setSelectionRange(caret.current, caret.current);
    caret.current = undefined;
  }, [area, active, text]);

  useEffect(() => {
    if (phase !== "recording") return;
    const update = createDictationMeter(meter);
    return dictationLevel.on((samples) => update(samples, performance.now() / 1000));
  }, [phase]);

  const details = (id: string, draft: DictationDetails["draft"] & object, steer = false): DictationDetails => {
    const place = options?.place ? options.place() : {} as { title?: string; quotes?: string[] };
    const placed = !!target && !!place;
    const full = { ...draft, quotes: place?.quotes };
    return {
      target: placed ? target : undefined, url: location.pathname + location.search, title: place?.title ?? "", draft: full,
      outbound: placed ? options?.outbound?.(id, full, steer) : undefined,
    };
  };

  // The notification of the phone also sends: keep what it would send up to date.
  const known = useRef("");
  useEffect(() => {
    if (!onDevice || !record?.draft || !isRecording(record) || record.state === "starting") return;
    const next = details(record.id, record.draft);
    const encoded = record.id + JSON.stringify(next);
    if (encoded === known.current) return;
    known.current = encoded;
    deviceDictation.details(record.id, next);
  });

  // A dictation that failed no longer sends by itself what this box holds later.
  const stopped = all.some((r) => r.id === submitting.current?.id && r.state === "failed");
  useEffect(() => { if (stopped) submitting.current = null; }, [stopped]);

  const start = () => {
    if (active || isDictating() || area.current?.hasAttribute("data-dictation-disabled")) return;
    if (!onDevice && !model) return;
    prepareDictationSound();
    const startAt = area.current?.selectionStart ?? text.length;
    const id = uuid();
    const draft = { source: text, start: startAt, end: area.current?.selectionEnd ?? startAt };
    submitting.current = null;
    if (own && dictations.get(own)?.volatile) dictations.forget(own);
    setOwn(id);
    setError(null);
    area.current?.focus({ preventScroll: true });
    if (onDevice) deviceDictation.start(id, details(id, draft));
    else if (model) void startBrowserDictation(id, details(id, draft), model);
  };

  // finish ends the recording as soon as it has started.
  const finish = (id: string, end: () => void) => {
    if (dictations.get(id)?.state !== "starting") { end(); return; }
    const off = events.dictationActivityChanged.on(() => {
      const state = dictations.get(id)?.state;
      if (state === "starting") return;
      off();
      if (state === "recording") end();
    });
  };

  // finishAndSubmit ends the dictation and sends it. With outbound, whoever
  // records sends the message and leaving the page changes nothing; otherwise
  // submit gets the final text while the box is still here.
  const finishAndSubmit = (submit: (text: string) => void, steer = false) => {
    if (!record || submitting.current?.id === record.id) return;
    const { id } = record;
    submitting.current = { id, submit };
    finish(id, () => {
      const recorder = dictations.recorder(id);
      const now = record.draft && record.target ? details(id, record.draft, steer) : undefined;
      if (now?.outbound) {
        // Its recorder sends it; if the node refuses, the text comes back to the box.
        submitting.current = { id, submit: () => {} };
        recorder?.send(id, now);
      }
      else recorder?.finish(id);
    });
  };

  const toggle = () => {
    if (!record) { start(); return; }
    const recorder = dictations.recorder(record.id);
    if (record.state === "starting") recorder?.cancel(record.id);
    else if (record.state === "paused") recorder?.pause(record.id, false);
    else if (isRecording(record)) recorder?.finish(record.id);
  };
  useDictationShortcut((event, context) => {
    const input = area.current;
    if (!input) return false;
    if (context === "active") {
      if (!active) return false;
    } else {
      if ((!model && !onDevice) || input.disabled || input.hasAttribute("data-dictation-disabled") || isDictating() || !(event.target instanceof Element)) return false;
      const target = event.target;
      const panel = input.closest("[data-dictation-panel]");
      if (context === "editor") {
        if (hasDictationPopupOutside(input) || (target !== input && (!panel || target.closest("[data-dictation-panel]") !== panel || isTextInput(target)))) return false;
      } else if (context === "panel") {
        if (!options?.panelShortcut || isTextInput(target) || hasDictationPopupOutside()) return false;
      } else {
        return false;
      }
    }
    void toggle();
    return true;
  });

  // Enter keeps sending while dictating even after a click or a text selection
  // took the focus away from the box.
  const onEnter = useRef(options?.onEnter);
  onEnter.current = options?.onEnter;
  useEffect(() => {
    if (phase === "idle" || !onEnter.current) return;
    const handle = (e: KeyboardEvent) => {
      if (e.key !== "Enter" || e.shiftKey || e.isComposing || e.defaultPrevented) return;
      const target = e.target instanceof Element ? e.target : null;
      if (target && (target === area.current || isTextInput(target) || hasDictationPopupOutside())) return;
      e.preventDefault();
      if (!e.repeat) onEnter.current?.(e.ctrlKey || e.metaKey);
    };
    window.addEventListener("keydown", handle, true);
    return () => window.removeEventListener("keydown", handle, true);
  });

  // unsettled are the dictations of this box that ended without reaching it.
  const unsettled = target ? all.filter((r) => r.target === target && !r.volatile && !r.consumed && (r.state === "failed" || !!r.wait)) : [];
  // recover brings the text of one to the box instead of waiting to send it.
  const recover = (unsettledRecord: DictationRecord) => {
    dictations.recorder(unsettledRecord.id)?.remove(unsettledRecord.id);
    const box = options?.aside?.() ?? { text, setText };
    box.setText(placeDictation(box.text, unsettledRecord).text);
  };

  const base = record?.draft ?? { source: text, start: text.length, end: text.length };
  const provisional = active && partial.trim() ? insertDictation(base, partial) : undefined;
  const provisionalRange = provisional ? { start: provisional.cursor - partial.trim().length, end: provisional.cursor } : undefined;
  return {
    active, phase, record, model: onDevice ? { name: deviceDictationName } : model, unavailable, error, meter,
    value: provisional?.text ?? text, preview: provisionalRange,
    toggle, start, finishAndSubmit, unsettled, recover,
  };
}
