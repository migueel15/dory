import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const sourceFiles = [
  "src/features/thread/thread-groups.test.ts",
  "src/stack.ts",
  "src/stack.test.ts",
  "src/lib/merge3.ts",
  "src/lib/merge3.test.ts",
  "src/lib/turn-changes.ts",
  "src/lib/turn-changes.test.ts",
  "src/lib/errors.ts",
  "src/lib/errors.test.ts",
  "src/lib/error-codes.test.ts",
  "src/i18n/es.ts",
  "src/i18n/es.test.ts",
  "src/api/types.gen.ts",
  "src/api/thread-reducer.ts",
  "src/api/thread-reducer.test.ts",
  "src/lib/storage.ts",
  "src/lib/files/tree.ts",
  "src/lib/files/tree.test.ts",
  "src/lib/files/buffers.ts",
  "src/lib/files/buffers.test.ts",
  "src/features/chat/ask.ts",
  "src/features/chat/ask.test.ts",
  "src/features/chat/answer-drafts.ts",
  "src/features/chat/answer-drafts.test.ts",
  "src/features/chat/question-stack.ts",
  "src/features/chat/question-stack.test.ts",
  "src/features/chat/artifact-quote.ts",
  "src/features/chat/artifact-quote.test.ts",
  "src/lib/zone-capture.ts",
  "src/lib/zone-capture.test.ts",
  "src/features/chat/zone-quote.ts",
  "src/features/chat/zone-quote.test.ts",
  "src/lib/visual-blocks.ts",
  "src/lib/visual-blocks.test.ts",
  "src/features/instructions/logic.ts",
  "src/features/instructions/logic.test.ts",
  "src/features/settings/input-normalize.ts",
  "src/features/settings/input-normalize.test.ts",
  "src/features/composer/speech-selection.ts",
  "src/features/composer/speech-selection.test.ts",
  "src/lib/folder-path.ts",
  "src/lib/folder-path.test.ts",
  "src/lib/zoom-slider.ts",
  "src/lib/zoom-slider.test.ts",
];

const testFiles = [
  ".test/features/thread/thread-groups.test.js",
  ".test/stack.test.js",
  ".test/lib/merge3.test.js",
  ".test/lib/turn-changes.test.js",
  ".test/lib/errors.test.js",
  ".test/lib/error-codes.test.js",
  ".test/i18n/es.test.js",
  ".test/api/thread-reducer.test.js",
  ".test/lib/files/tree.test.js",
  ".test/lib/files/buffers.test.js",
  ".test/features/chat/ask.test.js",
  ".test/features/chat/answer-drafts.test.js",
  ".test/features/chat/question-stack.test.js",
  ".test/features/chat/artifact-quote.test.js",
  ".test/lib/zone-capture.test.js",
  ".test/features/chat/zone-quote.test.js",
  ".test/lib/visual-blocks.test.js",
  ".test/features/instructions/logic.test.js",
  ".test/features/settings/input-normalize.test.js",
  ".test/features/composer/speech-selection.test.js",
  ".test/lib/folder-path.test.js",
  ".test/lib/zoom-slider.test.js",
];

const tscBin = resolve("node_modules/typescript/bin/tsc");

let status = 1;
try {
  const compile = spawnSync(
    process.execPath,
    [
      tscBin,
      ...sourceFiles,
      "--outDir",
      ".test",
      "--module",
      "nodenext",
      "--moduleResolution",
      "nodenext",
      "--target",
      "es2022",
      "--strict",
      "--skipLibCheck",
    ],
    { stdio: "inherit" },
  );
  if (compile.status !== 0) {
    status = compile.status ?? 1;
  } else {
    writeFileSync(".test/package.json", '{"type":"module"}\n');
    const run = spawnSync(process.execPath, ["--test", ...testFiles], {
      stdio: "inherit",
    });
    status = run.status ?? 1;
  }
} finally {
  rmSync(".test", { recursive: true, force: true });
}

process.exit(status);
