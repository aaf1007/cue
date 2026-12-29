// Copied into one disposable Cue home as either CLI. Never resolve a command via PATH.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const root = process.env.HOME;
const provider = path.basename(import.meta.filename);
assert.equal(import.meta.dirname, path.join(root, '.local/bin'));
assert.equal(fs.readFileSync(path.join(root, '.cue-test-root'), 'utf8'), 'isolated\n');
assert.ok(['claude', 'codex'].includes(provider));
const claude = provider === 'claude';
const args = process.argv.slice(2);
const input = fs.readFileSync(0, 'utf8');
const cwd = fs.realpathSync('.');
const status = args[1] === 'status';
assert.equal(path.dirname(cwd), root);
assert.ok(path.basename(cwd).startsWith(status ? 'cue-status-' : 'studio-agent-'));
const files = fs.readdirSync(cwd).sort();
// Follow the actual attachment order. Directory listings put 10.jpg before 2.jpg.
const images = args.flatMap((arg,i)=>{
  if (arg!=='--image') return [];
  const file = args[i+1];
  assert.equal(path.dirname(file),cwd);
  assert.match(path.basename(file),/^\d+\.jpg$/);
  return [fs.readFileSync(file,'base64')];
});
const call = {provider, status, args, input, files, images};
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(call) + '\n');

if (status) {
  const signedIn = !fs.existsSync(path.join(root, provider + '.expired'));
  if (claude) console.log(JSON.stringify({loggedIn:signedIn}));
  else console.error(signedIn ? 'Logged in using ChatGPT' : 'Not logged in');
  process.exitCode = signedIn ? 0 : 1;
} else {
  const {reply, gate, byGuidance} = JSON.parse(fs.readFileSync(path.join(root, 'reply.json'), 'utf8'));
  // A held turn can finish only after the driver observes the edit or video change.
  const timeout = Date.now() + 30000;
  while (gate && fs.existsSync(path.join(root, gate))) {
    assert.ok(Date.now() < timeout, 'Timed out waiting for ' + gate);
    await delay(25);
  }
  const match = byGuidance?.find(entry=>input.includes(entry.contains));
  if (byGuidance) assert.ok(match, 'Expected one of the supplied workflows');
  const text = JSON.stringify(match?.reply ?? reply);
  console.log(JSON.stringify(claude ? {result:text} : {type:'item.completed', item:{type:'agent_message', text}}));
}
