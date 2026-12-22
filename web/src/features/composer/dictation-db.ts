import type { DictationOutbound, DictationRecord } from "./dictation-records";

// Dictations recorded by this browser: their state and their audio (16 kHz
// mono PCM in short chunks), written while the user speaks. Everything here
// tolerates a browser without IndexedDB: then dictations are just not kept.

export type StoredDictation = DictationRecord & { model?: string; style?: string; outbound?: DictationOutbound };

let opening: Promise<IDBDatabase> | undefined;

function open() {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("dory-dictations", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("records", { keyPath: "id" });
      request.result.createObjectStore("audio", { keyPath: ["id", "seq"] });
    };
    request.onsuccess = () => {
      // Another tab may need to delete or upgrade it.
      request.result.onversionchange = () => { request.result.close(); opening = undefined; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
  opening.catch(() => { opening = undefined; });
  return opening;
}

async function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(["records", "audio"], mode);
    const request = work(tx);
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = tx.onabort = () => reject(tx.error);
  });
}

const audioOf = (id: string) => IDBKeyRange.bound([id, 0], [id, Infinity]);

export const dictationDb = {
  async list(): Promise<StoredDictation[]> {
    try { return (await run<StoredDictation[]>("readonly", (tx) => tx.objectStore("records").getAll())) ?? []; } catch { return []; }
  },
  async get(id: string): Promise<StoredDictation | undefined> {
    try { return await run<StoredDictation>("readonly", (tx) => tx.objectStore("records").get(id)); } catch { return undefined; }
  },
  async put(record: StoredDictation) {
    try { await run("readwrite", (tx) => { tx.objectStore("records").put(record); }); } catch { /* kept in memory only */ }
  },
  async append(id: string, seq: number, pcm: Int16Array) {
    try { await run("readwrite", (tx) => { tx.objectStore("audio").put({ id, seq, pcm }); }); } catch { /* kept in memory only */ }
  },
  async audio(id: string): Promise<Int16Array> {
    let chunks: { pcm: Int16Array }[] = [];
    try { chunks = (await run<{ pcm: Int16Array }[]>("readonly", (tx) => tx.objectStore("audio").getAll(audioOf(id)))) ?? []; } catch { /* nothing kept */ }
    return joinAudio(chunks.map((chunk) => chunk.pcm));
  },
  async remove(id: string) {
    try { await run("readwrite", (tx) => { tx.objectStore("records").delete(id); tx.objectStore("audio").delete(audioOf(id)); }); } catch { /* nothing kept */ }
  },
};

export function joinAudio(chunks: Int16Array[]) {
  const all = new Int16Array(chunks.reduce((size, chunk) => size + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { all.set(chunk, offset); offset += chunk.length; }
  return all;
}
