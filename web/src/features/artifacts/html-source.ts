// Keep the original source as data inside a regular app artifact. The inner
// frame cannot use Dory's storage bridge or load neighbouring files.
const prefix = "const source = ";
const policy = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; base-uri 'none'; form-action 'none'">`;
// htmlPreview is the document of a frame that only shows the file.
export const htmlPreview = (source: string) => policy + source;
export function htmlApp(source: string) {
  return `${prefix}${JSON.stringify(source)};
const policy = ` + JSON.stringify(policy) + `;
export default function App() {
  return <iframe title="HTML" sandbox="allow-scripts" referrerPolicy="no-referrer" style={{position:"fixed",inset:0,width:"100%",height:"100%",border:0}} srcDoc={policy + source} />;
}`;
}

export function displaySource(body: string): string {
  if (!body.startsWith(prefix)) return body;
  try {
    const source = JSON.parse(body.slice(prefix.length, body.indexOf(";\n")));
    if (typeof source === "string" && htmlApp(source) === body) return source;
  } catch { /* Ordinary TSX. */ }
  return body;
}
