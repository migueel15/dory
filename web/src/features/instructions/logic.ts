// Pure helpers of the instructions screen: how the two documents compose the
// file a node installs and whether the editor has unsaved text.

export type InstructionBodies = { general: { body_md: string }; code: { body_md: string } };

// composeInstructions is what Dory installs in one provider file: the general
// instructions followed by the code ones. Either may be empty; both empty mean
// Dory installs nothing.
export function composeInstructions(docs: InstructionBodies | undefined): string {
  if (!docs) return "";
  return [docs.general.body_md, docs.code.body_md]
    .map((body) => body.trim())
    .filter(Boolean)
    .join("\n\n");
}

// instructionsDirty compares the editor text with the saved one. A trailing
// newline is the browser, not an edit.
export function instructionsDirty(draft: string, saved: string): boolean {
  return draft.trimEnd() !== saved.trimEnd();
}

// sameContent compares the node's file with what Dory has, ignoring line
// endings and trailing whitespace, so a conflict without a real difference is
// not shown as a content change.
export function sameContent(a: string | undefined, b: string | undefined): boolean {
  const normalize = (value: string | undefined) => (value ?? "").replace(/\r\n/g, "\n").trimEnd();
  return normalize(a) === normalize(b);
}
