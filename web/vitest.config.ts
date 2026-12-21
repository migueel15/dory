import { defineConfig } from "vitest/config";

// The rest of the frontend tests run with node:test through `npm test`.
export default defineConfig({
  test: { include: ["src/thread-mode.test.ts", "src/features/chat/message-detail.test.ts"] },
});
