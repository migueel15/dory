import { wav } from "./audio-wav";
import { dictationDb, joinAudio, type StoredDictation } from "./dictation-db";
import { openDictationMicrophone } from "./dictation-microphone";
import { expired, isWorking, pieceEnd, type DictationRecord } from "./dictation-records";
import { sendDictation, sendErrors } from "./dictation-send";
import { dictationLevel, dictations, type DictationDetails, type Recorder } from "./dictation-store";
import { getTranscriptStyle, modelsPath, type SpeechModel } from "./speech-models";

// Dictation recorded by this page and transcribed by the node (ADR-011). The
// audio is saved in the browser while the user speaks, so closing the page, a
// lost connection or a model that fails leave something to go on from (ADR-063).

const rate = 16000;
const maxDurationMs = 30 * 60 * 1000;
// Each piece fits in the 12 MiB the node takes.
const pieceSamples = 5 * 60 * rate;
const pieceSearch = 20 * rate;
const minSamples = rate / 4;

type Stored = StoredDictation & { streaming?: boolean; transcribed?: boolean };
type Session = {
  abort: AbortController;
  audio: Int16Array[];
  // unsaved is the audio not written to the browser's storage yet.
  unsaved: Int16Array[];
  seq: number;
  samples: number;
  paused: boolean;
  finishing: boolean;
  live?: LiveStream;
  listening?: () => boolean;
  stopCapture?: () => void;
  onFrame?: () => void;
  timeout?: number;
};

const stored = new Map<string, Stored>();
const sessions = new Map<string, Session>();
const locks = new Map<string, () => void>();

const path = (model: string, action: string) => `/api${modelsPath}/${encodeURIComponent(model)}/${action}`;

function shown(record: Stored): DictationRecord {
  const { model: _m, style: _s, streaming: _t, transcribed: _d, outbound: _o, ...rest } = record;
  const session = sessions.get(record.id);
  return session ? { ...rest, duration: (session.samples / rate) * 1000 } : rest;
}

async function save(id: string, patch: Partial<Stored>) {
  const previous = stored.get(id);
  if (!previous) return;
  const next = { ...previous, ...patch };
  stored.set(id, next);
  const written = dictationDb.put(next);
  dictations.apply(shown(next), recorder);
  await written;
}

// lock marks a dictation as handled by this tab, so another one that opens
// meanwhile does not take it for an abandoned one.
async function lock(id: string): Promise<boolean> {
  if (locks.has(id) || !navigator.locks) return true;
  return new Promise((resolve) => {
    void navigator.locks.request(`dory-dictation:${id}`, { ifAvailable: true }, (held) => {
      if (!held) { resolve(false); return; }
      return new Promise<void>((release) => { locks.set(id, release); resolve(true); });
    });
  });
}

function unlock(id: string) {
  locks.get(id)?.();
  locks.delete(id);
}

function resample(input: Float32Array, sampleRate: number) {
  const ratio = sampleRate / rate;
  const out = new Int16Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) out[i] = Math.round(Math.max(-1, Math.min(1, input[Math.floor(i * ratio)])) * 32767);
  return out;
}

function flush(id: string, session: Session) {
  if (!session.unsaved.length) return Promise.resolve();
  const pcm = joinAudio(session.unsaved);
  session.unsaved = [];
  return dictationDb.append(id, session.seq++, pcm);
}

// LiveStream sends audio to a streaming model and collects its text.
type LiveStream = { push: (pcm: Int16Array) => boolean; full: () => boolean; commit: () => Promise<string>; close: () => void };

function openStream(model: string, signal: AbortSignal, partial: (text: string) => void, lost: (error: Error) => void): Promise<LiveStream> {
  const address = new URL(path(model, "stream"), location.href);
  address.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(address);
  let transcript = "", tail = "";
  let committed: { resolve: (text: string) => void; reject: (error: Error) => void } | undefined;
  const text = () => [transcript, tail].filter(Boolean).join(" ");
  return new Promise((resolve, reject) => {
    const fail = (message: string) => {
      const error = new Error(message);
      window.clearTimeout(timeout);
      socket.close();
      reject(error);
      if (committed) committed.reject(error); else lost(error);
    };
    const timeout = window.setTimeout(() => fail("El modelo no abrió la sesión de dictado."), 40000);
    signal.addEventListener("abort", () => fail("Dictado cancelado."), { once: true });
    socket.onopen = () => socket.send(JSON.stringify({ type: "session.update", session: { sample_rate: rate, language: "es-ES" } }));
    socket.onclose = () => fail("Se perdió la conexión con el modelo de dictado.");
    socket.onerror = () => fail("No se pudo conectar con el modelo de dictado.");
    socket.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      const type: string = event.type;
      if (type === "session.updated") {
        window.clearTimeout(timeout);
        resolve({
          push(pcm) {
            if (socket.readyState !== WebSocket.OPEN) return false;
            socket.send(pcm.slice().buffer);
            return true;
          },
          full: () => socket.bufferedAmount > 512 * 1024,
          commit: () => new Promise((done, failed) => {
            const limit = window.setTimeout(() => fail("El modelo tardó demasiado en terminar el dictado."), 60000);
            committed = {
              resolve: (final) => { window.clearTimeout(limit); done(final); },
              reject: (error) => { window.clearTimeout(limit); failed(error); },
            };
            if (socket.readyState !== WebSocket.OPEN) fail("Se perdió la conexión con el modelo de dictado.");
            else socket.send(JSON.stringify({ type: "input_audio_buffer.commit" }));
          }),
          close: () => { socket.onclose = socket.onerror = socket.onmessage = null; socket.close(); },
        });
      } else if (type.endsWith(".delta")) {
        tail += event.delta ?? "";
        partial(text());
      } else if (type.endsWith(".completed")) {
        transcript = [transcript, event.transcript].filter(Boolean).join(" ");
        tail = "";
        partial(transcript);
      } else if (type === "input_audio_buffer.committed") {
        socket.onclose = socket.onerror = null;
        socket.close();
        committed?.resolve(text());
      } else if (type === "error") {
        fail(event.error?.message ?? "Falló el dictado en directo.");
      }
    };
  });
}

// transcribe turns saved audio into text, whatever happened while recording.
async function transcribe(record: Stored, audio: Int16Array): Promise<string> {
  const model = record.model ?? "";
  if (record.streaming) {
    const abort = new AbortController();
    let failure: Error | undefined;
    const stream = await openStream(model, abort.signal, () => {}, (error) => { failure = error; });
    try {
      for (let start = 0; start < audio.length; start += rate / 2) {
        while (stream.full() && !failure) await new Promise((resolve) => window.setTimeout(resolve, 50));
        if (failure || !stream.push(audio.subarray(start, start + rate / 2))) throw failure ?? new Error("Se perdió la conexión con el modelo de dictado.");
      }
      return await stream.commit();
    } finally {
      stream.close();
    }
  }
  const texts: string[] = [];
  for (let start = 0; start < audio.length;) {
    if (start) void save(record.id, { progress: Math.round((100 * start) / audio.length) });
    const rest = audio.subarray(start);
    const piece = rest.subarray(0, pieceEnd(rest, pieceSamples, pieceSearch));
    const body = new FormData();
    body.set("file", wav(Float32Array.from(piece, (sample) => sample / 32768)), "dictation.wav");
    body.set("response_format", "json");
    if (record.style) body.set("transcript_mode", record.style);
    const response = await fetch(path(model, "transcribe"), { method: "POST", body });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error?.message ?? "No se pudo transcribir el audio.");
    if (data.text?.trim()) texts.push(data.text.trim());
    start += piece.length;
  }
  return texts.join(" ");
}

// complete takes a recorded dictation to its end: text, and message if it was asked to.
async function complete(id: string, known?: string) {
  try {
    let record = stored.get(id);
    if (!record) return;
    if (!record.transcribed) {
      await save(id, { state: "transcribing", error: undefined, wait: undefined });
      const text = known ?? await transcribe(record, sessions.get(id)?.audio.length ? joinAudio(sessions.get(id)!.audio) : await dictationDb.audio(id));
      await save(id, { text: text.trim(), transcribed: true, progress: undefined });
    }
    record = stored.get(id);
    if (!record) return;
    if (!record.send || !record.outbound) {
      await save(id, { state: "done", wait: undefined, error: record.text ? undefined : sendErrors.empty });
      return;
    }
    await save(id, { state: "sending", error: undefined, wait: undefined });
    const result = await sendDictation(record.outbound, record.text ?? "");
    if (result === "sent") await save(id, { state: "sent" });
    else if (result === "refused" || result === "empty") await save(id, { state: "done", send: false, error: sendErrors[result] });
    else await save(id, { state: "failed", error: sendErrors[result], wait: result === "network" ? "network" : undefined });
  } catch (failure) {
    const reason = failure instanceof Error ? failure.message : "Falló la transcripción.";
    // fetch fails with a TypeError when it does not reach the node.
    const offline = failure instanceof TypeError;
    await save(id, {
      state: "failed", progress: undefined, wait: offline ? "network" : undefined,
      error: offline ? "Sin conexión con el nodo. El audio está guardado y se transcribirá al recuperarla." : `${reason} El audio está guardado.`,
    });
  } finally {
    sessions.delete(id);
    unlock(id);
  }
}

// Only the browser recorder needs a web lock. The Android service manages
// its own window, even when the page that started it has gone away.
let screenRequest: Promise<WakeLockSentinel> | undefined;
function updateScreen() {
  if (!navigator.wakeLock || !(window.DoryAndroid || /Android/i.test(navigator.userAgent))) return;
  const active = document.visibilityState === "visible" && [...sessions.values()].some(
    (session) => !session.paused && !session.finishing && session.listening?.(),
  );
  if (!active) {
    // Release even a request that resolves after stop or after a new start.
    void screenRequest?.then((lock) => lock.release()).catch(() => {});
    screenRequest = undefined;
  } else if (!screenRequest) {
    const request = screenRequest = navigator.wakeLock.request("screen");
    const forget = () => { if (screenRequest === request) screenRequest = undefined; };
    void request.then((lock) => lock.addEventListener("release", forget, { once: true }), forget);
  }
}

function endCapture(session: Session) {
  window.clearTimeout(session.timeout);
  session.onFrame = undefined;
  const stop = session.stopCapture;
  session.stopCapture = undefined;
  session.listening = undefined;
  updateScreen();
  stop?.();
}

function drop(id: string) {
  const session = sessions.get(id);
  if (session) { endCapture(session); session.live?.close(); session.abort.abort(); }
  sessions.delete(id);
  stored.delete(id);
  void dictationDb.remove(id);
  dictations.forget(id);
  unlock(id);
}

async function commit(id: string, session: Session) {
  endCapture(session);
  await flush(id, session);
  await save(id, { state: "recorded", duration: (session.samples / rate) * 1000 });
  let text: string | undefined;
  if (session.live) {
    // When the live text fails, the saved audio gives it again.
    try { text = await session.live.commit(); } catch { text = undefined; }
    session.live?.close();
  } else if (!session.samples) {
    text = "";
  }
  await complete(id, text);
}

const recorder: Recorder = {
  finish(id) {
    const session = sessions.get(id);
    if (!session?.stopCapture || session.finishing) return;
    session.finishing = true;
    updateScreen();
    const end = () => { if (sessions.get(id) === session && session.stopCapture) void commit(id, session); };
    if (session.paused) { end(); return; }
    // Drain the queued frame and the frame still being filled at the stop request.
    let framesRemaining = 2;
    session.onFrame = () => { if (--framesRemaining === 0) end(); };
    window.clearTimeout(session.timeout);
    // A suspended audio context may stop delivering frames.
    session.timeout = window.setTimeout(end, 500);
  },
  send(id, { outbound }) {
    void save(id, { send: true, outbound });
    recorder.finish(id);
  },
  cancel(id) {
    const session = sessions.get(id);
    if (!session) return;
    if (session.samples < minSamples) { drop(id); return; }
    endCapture(session);
    session.live?.close();
    void flush(id, session).then(() => save(id, { state: "cancelled", duration: (session.samples / rate) * 1000 }))
      .finally(() => { sessions.delete(id); unlock(id); });
  },
  pause(id, paused) {
    const session = sessions.get(id);
    if (!session || session.finishing || session.paused === paused) return;
    session.paused = paused;
    updateScreen();
    void save(id, { state: paused ? "paused" : "recording" });
  },
  consume: (id) => { void save(id, { consumed: true }); },
  retry: (id) => { void resume(id); },
  remove: drop,
};

async function resume(id: string) {
  if (sessions.has(id) || locks.has(id) || !(await lock(id))) return;
  await complete(id);
}

export async function startBrowserDictation(id: string, details: DictationDetails, model: SpeechModel) {
  const session: Session = { abort: new AbortController(), audio: [], unsaved: [], seq: 0, samples: 0, paused: false, finishing: false };
  sessions.set(id, session);
  stored.set(id, {
    ...details, id, created: Date.now(), state: "starting",
    model: model.id, streaming: model.streaming, style: model.styles ? getTranscriptStyle() : undefined,
  });
  dictations.apply(shown(stored.get(id)!), recorder);
  void lock(id);
  try {
    if (!window.isSecureContext || !navigator.mediaDevices) throw new Error("El micrófono requiere HTTPS o localhost.");
    const media = await openDictationMicrophone();
    const stopMedia = () => media.getTracks().forEach((track) => track.stop());
    if (session.abort.signal.aborted) { stopMedia(); return; }
    const context = new AudioContext();
    const source = context.createMediaStreamSource(media);
    const processor = context.createScriptProcessor(4096, 1, 1);
    const track = media.getAudioTracks()[0];
    const events = new AbortController();
    const stop = () => {
      events.abort();
      processor.onaudioprocess = null;
      processor.disconnect();
      source.disconnect();
      stopMedia();
      if (context.state !== "closed") void context.close().catch(() => {});
    };
    session.abort.signal.addEventListener("abort", stop, { once: true });
    try {
      await context.resume();
      if (model.streaming) {
        session.live = await openStream(model.id, session.abort.signal, (text) => dictations.setPartial(id, text), () => { session.live = undefined; });
      }
    } catch (failure) {
      stop();
      throw failure;
    }
    if (session.abort.signal.aborted) return;
    session.stopCapture = stop;
    // Another device or the system can take the microphone away: keep what there is.
    track?.addEventListener("ended", () => recorder.finish(id), { signal: events.signal });
    processor.onaudioprocess = (event) => {
      if (!session.paused) {
        const samples = event.inputBuffer.getChannelData(0);
        dictationLevel.emit(samples);
        const pcm = resample(samples, context.sampleRate);
        session.audio.push(pcm);
        session.unsaved.push(pcm);
        session.samples += pcm.length;
        if (session.unsaved.length * pcm.length >= rate) void flush(id, session);
        // A model that cannot follow loses the preview, not the dictation.
        if (session.live && (session.live.full() || !session.live.push(pcm))) { session.live.close(); session.live = undefined; }
      }
      session.onFrame?.();
    };
    source.connect(processor);
    processor.connect(context.destination);
    session.listening = () => context.state === "running" && track?.readyState === "live" && !track.muted;
    const options = { signal: events.signal };
    document.addEventListener("visibilitychange", updateScreen, options);
    context.addEventListener("statechange", updateScreen, options);
    track?.addEventListener("mute", updateScreen, options);
    track?.addEventListener("unmute", updateScreen, options);
    updateScreen();
    session.timeout = window.setInterval(() => { if ((session.samples / rate) * 1000 >= maxDurationMs) recorder.finish(id); }, 1000);
    await save(id, { state: "recording" });
  } catch (failure) {
    if (session.abort.signal.aborted) return;
    endCapture(session);
    sessions.delete(id);
    stored.delete(id);
    unlock(id);
    void dictationDb.remove(id);
    const record = dictations.get(id);
    if (record) dictations.apply({ ...record, state: "failed", volatile: true, error: failure instanceof Error ? failure.message : String(failure) }, recorder);
  }
}

async function purge() {
  for (const record of await dictationDb.list()) {
    if (expired(record.created, Date.now()) && !sessions.has(record.id)) drop(record.id);
  }
}

// restoreBrowserDictations continues what a closed page left half done and
// brings back the history of the last 24 hours.
let restored = false;
export function restoreBrowserDictations() {
  const load = async () => {
    await purge();
    for (const { id } of await dictationDb.list()) {
      if (sessions.has(id) || stored.has(id)) continue;
      const free = await lock(id);
      // Read again: the tab that had it may have just finished it.
      const record = await dictationDb.get(id) as Stored | undefined;
      if (!record || !free) { if (free) unlock(id); continue; }
      stored.set(id, record);
      const recording = record.state === "starting" || record.state === "recording" || record.state === "paused";
      if (recording || isWorking(record) || record.wait === "network") {
        const samples = (await dictationDb.audio(id)).length;
        if (!record.transcribed && samples < minSamples) { drop(id); continue; }
        if (recording) await save(id, { state: "recorded", duration: (samples / rate) * 1000 });
        await complete(id);
      } else {
        dictations.apply(shown(record), recorder);
        unlock(id);
      }
    }
  };
  const retryWaiting = () => { for (const record of [...stored.values()]) if (record.wait === "network") void resume(record.id); };
  if (!restored) { restored = true; void load(); }
  const hourly = window.setInterval(() => { void purge(); retryWaiting(); }, 10 * 60 * 1000);
  window.addEventListener("online", retryWaiting);
  return () => { window.clearInterval(hourly); window.removeEventListener("online", retryWaiting); };
}
