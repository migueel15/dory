import { api } from "../../api/client";
import { uuid } from "../../components/ui";
import type { ZoneCommentSubmission } from "../../components/zone-comment";
import { addDraftQuote } from "../../lib/draft-quotes";
import type { QuoteMark } from "./quote-selection";
import { formatZoneQuote, ZONE_CONTEXT_FILENAME, ZONE_CROP_FILENAME } from "./zone-quote";

export function zoneFiles(capture: ZoneCommentSubmission["capture"]): [File, File] {
  const cropFile = new File([capture.crop], ZONE_CROP_FILENAME, { type: capture.crop.type || "image/jpeg" });
  const contextFile = new File([capture.context], ZONE_CONTEXT_FILENAME, { type: capture.context.type || "image/jpeg" });
  return [cropFile, contextFile];
}

// submitZoneComment uploads the crop and context images of a zone selection
// and either sends the message immediately or appends it to the thread's draft.
export async function submitZoneComment(
  threadId: string,
  submission: ZoneCommentSubmission,
  mark?: QuoteMark,
): Promise<void> {
  const { mode, comment, rect, capture } = submission;
  const [cropFile, contextFile] = zoneFiles(capture);
  const [cropUploaded, contextUploaded] = await Promise.all([
    api.upload(threadId, cropFile),
    api.upload(threadId, contextFile),
  ]);

  const fileIds = [cropUploaded.id, contextUploaded.id];
  const { source, label, detail } = capture.meta;

  if (mode === "send") {
    const message = formatZoneQuote({ source, label, detail, rect, reply: comment });
    await api.send(threadId, message, fileIds);
    return;
  }

  addDraftQuote(threadId, {
    id: uuid(),
    text: label,
    reply: comment,
    mark,
    zone: {
      source,
      label,
      detail,
      rect,
      files: fileIds,
    },
  });
}
