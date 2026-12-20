// Which icon names a file: exact names first, then the extension. The icons are
// in assets/file-icons, from Material Icon Theme (MIT), cropped to their drawing.
const byName: Record<string, string> = {
  "go.mod": "go-mod", "go.sum": "go-mod", "package.json": "nodejs", "package-lock.json": "nodejs",
  dockerfile: "docker", "docker-compose.yml": "docker", "compose.yml": "docker", "compose.yaml": "docker",
  makefile: "makefile", ".gitignore": "git", ".gitattributes": "git", ".gitmodules": "git",
};

const byExtension: Record<string, string> = {};
const add = (icon: string, extensions: string) => { for (const e of extensions.split(" ")) byExtension[e] = icon; };
add("typescript", "ts mts cts");
add("react_ts", "tsx");
add("javascript", "js mjs cjs");
add("react", "jsx");
add("go", "go");
add("python", "py pyi ipynb");
add("rust", "rs");
add("java", "java");
add("kotlin", "kt kts");
add("swift", "swift");
add("dart", "dart");
add("c", "c");
add("h", "h hpp");
add("cpp", "cpp cc cxx");
add("csharp", "cs");
add("php", "php");
add("ruby", "rb");
add("lua", "lua");
add("vue", "vue");
add("svelte", "svelte");
add("html", "html htm");
add("css", "css");
add("sass", "scss sass");
add("json", "json jsonc json5 jsonl");
add("yaml", "yaml yml");
add("toml", "toml");
add("xml", "xml plist");
add("markdown", "md mdx");
add("document", "txt rtf");
add("database", "sql sqlite db");
add("console", "sh bash zsh fish bat ps1");
add("graphql", "graphql gql");
add("proto", "proto");
add("terraform", "tf tfvars");
add("gradle", "gradle");
add("svg", "svg");
add("image", "png jpg jpeg gif webp avif ico bmp");
add("video", "mp4 mov webm mkv");
add("audio", "mp3 wav ogg flac m4a");
add("pdf", "pdf");
add("word", "docx doc odt");
add("table", "csv tsv xlsx xls ods");
add("powerpoint", "pptx ppt odp");
add("zip", "zip tar gz tgz 7z rar");
add("lock", "lock");

const own = (table: Record<string, string>, key: string) => (Object.hasOwn(table, key) ? table[key] : undefined);
export const baseName = (path: string) => path.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || path;

// fileIconName is the icon of a known kind of file, or undefined.
export function fileIconName(path: string): string | undefined {
  const name = baseName(path).toLowerCase();
  const exact = own(byName, name);
  if (exact) return exact;
  if (name === ".env" || name.startsWith(".env.")) return "tune";
  if (name.startsWith("dockerfile.")) return "docker";
  if (/^tsconfig\b.*\.json$/.test(name)) return "tsconfig";
  if (/^vite\.config\./.test(name)) return "vite";
  const dot = name.lastIndexOf(".");
  return dot < 0 ? undefined : own(byExtension, name.slice(dot + 1));
}

// fileLabel is the short name of a file. Names that repeat across folders keep
// theirs, so `chat/index.ts` and `composer/index.ts` stay apart.
export function fileLabel(path: string): string {
  const parts = path.replace(/[/\\]+$/, "").split(/[/\\]/).filter(Boolean);
  const name = parts.at(-1) ?? path;
  return parts.length > 1 && /^(index|main|mod|page|layout|route|readme|package|skill|types)\./i.test(name) ? `${parts.at(-2)}/${name}` : name;
}

// looksLikeFile tells inline code that names a file (`app.go`, `web/src/x.foo`)
// from code that only looks like a path (`React.memo`, `origin/main`).
export const looksLikeFile = (path: string) => !!fileIconName(path) || (/[/\\]/.test(path) && /\.[A-Za-z]\w*$/.test(baseName(path)));
