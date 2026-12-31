import {readFileSync} from 'node:fs';
import path from 'node:path';
import {build, type OutputFile, type Plugin} from 'esbuild';

// Both the in-memory save tests and the staged launch check use the real timeline,
// with optional live chat. Load local fonts without an HTTP asset server.
export async function desktopEditorBundle(fixture: string, origin: string, {chat=false, plugins=[]}: {
  chat?:boolean; plugins?:Plugin[];
} = {}): Promise<OutputFile[]> {
  const root = path.resolve(import.meta.dirname, '..');
  const {outputFiles} = await build({
    stdin: {contents: fixture, resolveDir: root, loader: 'tsx'},
    bundle: true, write: false, outdir: 'fixture', format: 'iife', jsx: 'automatic', loader: {'.woff2': 'dataurl'},
    define: {'process.env.NODE_ENV': '"production"', 'import.meta.url': JSON.stringify(origin)}, logLevel: 'error',
    plugins: [...plugins, {name: 'local-workspace', setup(builder) {
      if (!chat) builder.onLoad({filter: /\/desktop\/AgentChat\.tsx$/}, () => ({
        loader: 'tsx', contents: 'export function AgentChat() { return <aside className="chat cue-chat"/>; }',
      }));
      builder.onLoad({filter: /\/remotion\/fonts\.ts$/}, file => ({
        loader: 'ts',
        contents: readFileSync(file.path, 'utf8').replace(/new URL\('([^']+)', import\.meta\.url\)/g, (_, name: string) =>
          "new URL('data:font/woff2;base64," + readFileSync(path.join(root, 'node_modules', name), 'base64') + "')"),
      }));
    }}],
  });
  return outputFiles;
}
