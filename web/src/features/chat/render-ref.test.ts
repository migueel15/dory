import { describe, expect, it } from "vitest";
import type { Message } from "../../api/client";
import { renderRef } from "./render-ref";

const msg = (extra: Partial<Message> = {}): Message => ({
  id: "m1",
  thread_id: "t1",
  role: "tool",
  text: "",
  streaming: false,
  created_at: "2026-01-01T00:00:00Z",
  ...extra,
});

const ref = { attachment_id: "v1", name: "clip.webm", title: "Demo" };

describe("renderRef", () => {
  it("finds a reference in direct JSON", () => {
    const m = msg({ text: JSON.stringify({ status: "shown", video_render: ref }) });
    expect(renderRef(m, "video_render")).toEqual(ref);
  });

  it("finds a reference in an MCP result with content blocks", () => {
    const m = msg({
      text: `{"content":[{"type":"text","text":"{\\"status\\":\\"shown\\",\\"video_render\\":{\\"attachment_id\\":\\"v2\\",\\"name\\":\\"clip.mp4\\"}}"}],"isError":false}`,
    });
    expect(renderRef(m, "video_render")).toEqual({ attachment_id: "v2", name: "clip.mp4" });
  });

  it("finds JSON escaped inside a string", () => {
    const m = msg({
      detail: `{"result":"{\\"video_render\\":{\\"attachment_id\\":\\"v3\\",\\"title\\":\\"Escapado\\"}}"}`
    });
    expect(renderRef(m, "video_render")).toEqual({ attachment_id: "v3", title: "Escapado" });
  });

  it("ignores messages that are not tool results", () => {
    const m = msg({ role: "assistant", text: JSON.stringify({ video_render: ref }) });
    expect(renderRef(m, "video_render")).toBeUndefined();
  });

  it("does not read an image reference as a video or the reverse", () => {
    const image = msg({ text: JSON.stringify({ image_render: ref }) });
    const video = msg({ text: JSON.stringify({ video_render: ref }) });
    expect(renderRef(image, "video_render")).toBeUndefined();
    expect(renderRef(video, "image_render")).toBeUndefined();
    expect(renderRef(image, "image_render")).toEqual(ref);
    expect(renderRef(video, "video_render")).toEqual(ref);
  });
});
