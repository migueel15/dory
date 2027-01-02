import { events } from "../../lib/store";

// FileReference is a file to look at in the «Vista previa» tab of a thread. It
// is only read: saving it as an artifact is up to the user.
export type FileReference = {
  thread: string;
  path: string;
  // The thread whose folder has the file, when it is not the one that shows it.
  sourceThread?: string;
  // Reads what is not a file of the thread, like an attachment.
  read?: () => Promise<Blob>;
};

const waiting = new Map<string, FileReference>();

// openReference shows a file in the panel of its thread, or as soon as that
// thread is on screen.
export function openReference(file: FileReference) {
  waiting.set(file.thread, file);
  events.referenceOpened.emit(file);
}

export function takeReference(thread: string) {
  const file = waiting.get(thread);
  waiting.delete(thread);
  return file;
}
