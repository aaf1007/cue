// Run with node --test scripts/effort.test.ts. PATH holds only fake CLIs that record
// their arguments, so the real chat code runs without a provider or credentials.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test, {after} from 'node:test';
import type {Response} from 'express';
import {EFFORTS, MODELS, type ModelId} from '../shared/assistant.ts';

const sandbox = await fs.mkdtemp(path.join(os.tmpdir(), 'cue-effort-'));
after(() => fs.rm(sandbox, {recursive: true, force: true}));
await fs.mkdir(path.join(sandbox, 'videos', 'effort'), {recursive: true});
process.env.STUDIO_REPO = sandbox;
process.env.PATH = sandbox;
delete process.env.STUDIO_CHAT_STUB;
const {runChat} = await import('../server/chat.ts');

const replies = {
  claude: {type: 'result', result: 'ok'},
  codex: {type: 'item.completed', item: {type: 'agent_message', text: 'ok'}},
};
for (const [name, reply] of Object.entries(replies)) {
  const script = `#!/bin/sh\nprintf '%s\\n' "$@" > "$0.args"\necho '${JSON.stringify(reply)}'\n`;
  await fs.writeFile(path.join(sandbox, name), script, {mode: 0o755});
}

type ChatEvent = {type: string; text?: string; message?: string};
type Turn = {claude: string[] | null; codex: string[] | null; last?: ChatEvent};

async function recordedArgs(name: string): Promise<string[] | null> {
  const file = path.join(sandbox, name + '.args');
  const args = await fs.readFile(file, 'utf8').catch(() => null);
  await fs.rm(file, {force: true});
  return args === null ? null : args.split('\n').slice(0, -1);
}

async function ask(model: ModelId, effort?: unknown): Promise<Turn> {
  const events: ChatEvent[] = [];
  const ignore = (): void => {};
  const res = {
    on: ignore, setHeader: ignore, flushHeaders: ignore, end: ignore,
    write: (line: string): void => {events.push(JSON.parse(line));},
  } as unknown as Response;
  // Untyped JSON, like the body of a real request.
  const request = JSON.parse(JSON.stringify({message: 'Suggest a hook', context: '', project: 'effort', turn: 'turn-1', base: '', model, effort, role: 'Director', policy: 'Ask'}));
  await runChat(request, res);
  return {claude: await recordedArgs('claude'), codex: await recordedArgs('codex'), last: events.at(-1)};
}

function option(args: string[] | null, name: string): string | undefined {
  const index = args?.indexOf(name) ?? -1;
  return index < 0 ? undefined : args?.[index + 1];
}

for (const {id, provider} of MODELS) {
  if (provider === 'Claude') {
    test(id + ' gets --effort only for an explicit choice', async () => {
      const standard = await ask(id);
      assert.equal(option(standard.claude, '--model'), id);
      assert.ok(!standard.claude?.includes('--effort'));
      assert.equal(standard.last?.text, 'ok');
      for (const effort of EFFORTS) {
        const turn = await ask(id, effort.id);
        assert.equal(option(turn.claude, '--model'), id);
        assert.equal(option(turn.claude, '--effort'), effort.id);
        assert.equal(turn.last?.text, 'ok');
      }
    });
    continue;
  }
  test(id + ' never gets an effort', async () => {
    const standard = await ask(id);
    assert.equal(option(standard.codex, '--model'), id);
    for (const effort of ['high', 'unknown']) {
      const turn = await ask(id, effort);
      assert.deepEqual(turn.codex, standard.codex);
      assert.equal(turn.claude, null);
      assert.equal(turn.last?.text, 'ok');
    }
  });
}

test('an unsupported effort is refused before the CLI starts', async () => {
  for (const effort of ['', 'unknown', 'HIGH', 'high ', '--tools', 'high --tools Bash', 3, true, ['high'], {id: 'high'}]) {
    const turn = await ask('claude-opus-5-6', effort);
    assert.equal(turn.claude, null, JSON.stringify(effort));
    assert.equal(turn.last?.type, 'studio_error');
    assert.equal(turn.last?.message, 'Choose a supported effort.');
  }
});
