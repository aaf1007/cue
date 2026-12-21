// External-writer fixture for watcher and undo races in a sandbox. Ordinary
// STUDIO_CHAT_STUB turns use the same structured edit planner as live turns.
// Only messages prefixed [external-write] run this child. Its fixed edit lands
// before the reply, or with (late write), just before the process exits.
// "(slow)" makes it work on for 20 s after its edit, well past the 3 s the chat waits for the copy from
// after a stopped turn, so a test can tell that Stop really ended it.
import fs from 'node:fs';
import {normalizeEdit, orderEdit, patchText} from '../shared/texts.ts';

const args = process.argv.slice(2);
const prompt = args.includes('-p') ? args[args.indexOf('-p') + 1] : '';
const file = process.env.STUDIO_STUB_EDIT || '';
const project = process.env.STUDIO_STUB_PROJECT || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n');

const late = prompt.includes('(late write)');
const slow = prompt.includes('(slow)');
send({type: 'system', subtype: 'init', session_id: 'stub'});
await sleep(late ? 1500 : 500);
let changed = 'nothing';
if (late) send({type: 'assistant', message: {content: [{type: 'text', text: 'Stub reply (Claude was not called). Writing last.'}]}});
if (file && fs.existsSync(file)) {
  const edit = normalizeEdit(JSON.parse(fs.readFileSync(file, 'utf8'))).edit;
  const t = edit.texts[0];
  if (t) {
    fs.writeFileSync(`${file}.stub`, JSON.stringify(orderEdit(patchText(edit, t.id, {text: `${t.text} (stub)`})), null, 2) + '\n');
    fs.renameSync(`${file}.stub`, file);
    changed = `text ${t.id}`;
  }
  send({type: 'assistant', message: {content: [{type: 'tool_use', name: 'Edit', input: {file_path: `videos/${project}/edit.json`}}]}});
}
if (!late) await sleep(slow ? 20000 : 1000);
send({type: 'assistant', message: {content: [{type: 'text', text: `Stub reply (Claude was not called). Changed ${changed}.\nI was told: ${prompt.split('\n')[0]}`}]}});
send({type: 'result', subtype: 'success', is_error: false, result: 'stub'});
