import { rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const sourceFiles = [
  "src/components/notice-visibility.test.ts",
  "src/lib/connector-routing.ts",
  "src/lib/connector-routing.test.ts",
  "src/lib/connector-import.ts",
  "src/lib/connector-import.test.ts",
  "src/features/thread/thread-groups.test.ts",
  "src/features/github/ci-state.ts",
  "src/features/thread/captain.ts",
  "src/features/thread/captain.test.ts",
  "src/features/thread/header-cards.ts",
  "src/features/thread/header-cards.test.ts",
  "src/features/thread/panel-state.ts",
  "src/features/thread/panel-state.test.ts",
  "src/features/palette/palette-search.ts",
  "src/features/palette/palette-search.test.ts",
  "src/stack.ts",
  "src/stack.test.ts",
  "src/lib/anchor.ts",
  "src/lib/anchor.test.ts",
  "src/lib/block-mark.ts",
  "src/lib/block-mark.test.ts",
  "src/lib/merge3.ts",
  "src/lib/merge3.test.ts",
  "src/lib/turn-changes.ts",
  "src/lib/turn-changes.test.ts",
  "src/lib/errors.ts",
  "src/lib/errors.test.ts",
  "src/lib/pair-code.ts",
  "src/lib/pair-code.test.ts",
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
  "src/features/settings/relay-update.ts",
  "src/features/settings/relay-update.test.ts",
  "src/features/composer/speech-selection.ts",
  "src/features/composer/speech-selection.test.ts",
  "src/features/composer/dictation-records.ts",
  "src/features/composer/dictation-records.test.ts",
  "src/features/composer/token-text.ts",
  "src/features/composer/token-text.test.ts",
  "src/lib/github-refs.ts",
  "src/lib/github-refs.test.ts",
  "src/lib/file-icons.ts",
  "src/lib/file-icons.test.ts",
  "src/lib/file-refs.ts",
  "src/lib/file-refs.test.ts",
  "src/lib/folder-path.ts",
  "src/lib/folder-path.test.ts",
];

const testFiles = sourceFiles
  .filter((file) => file.endsWith(".test.ts"))
  .map((file) => file.replace(/^src\//, ".test/").replace(/\.ts$/, ".js"));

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
