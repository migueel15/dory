import { defineConfig } from "vitest/config";

// The rest of the frontend tests run with node:test through `npm test`.
export default defineConfig({
  test: {
    include: [
      "src/thread-mode.test.ts",
      "src/features/chat/message-detail.test.ts",
      "src/features/chat/render-ref.test.ts",
      "src/features/chat/progressive.test.ts",
      "src/features/chat/thread-index.test.ts",
      "src/features/thread/thread-prefetch.test.ts",
      "src/api/thread-patch.test.ts",
      "src/lib/query-cache-writer.test.ts",
      "src/features/chat/stream.test.ts",
    ],
  },
});
