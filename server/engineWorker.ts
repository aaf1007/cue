// The child hosts an interpreter compiled to WebAssembly. Give the guest no
// host functions or module loader. Only JSON crosses either boundary.
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import {newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline} from 'quickjs-emscripten-core';

async function render(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const {source, input} = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  const interpreter = await newQuickJSWASMModuleFromVariant(variant.default);
  const context = interpreter.newContext();
  try {
    context.runtime.setMemoryLimit(16 * 1024 * 1024);
    context.runtime.setMaxStackSize(256 * 1024);
    context.runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 1000));
    const result = context.evalCode(`
      "use strict";
      const render = (\n${source}\n);
      const output = render(JSON.parse(${JSON.stringify(JSON.stringify(input))}));
      if (output && typeof output.then === 'function') throw Error();
      JSON.stringify(output)
    `, 'engine.js', {type: 'global'});
    if (result.error) {
      result.error.dispose();
      throw new Error();
    }
    const text = result.value.consume(value => context.typeof(value) === 'string' ? context.getString(value) : '');
    if (!text || Buffer.byteLength(text) > 65536) throw new Error();
    process.stdout.write(text);
  } finally {
    context.dispose();
  }
}

render().catch(() => {
  process.stderr.write('The engine failed or exceeded its time, memory or output limit.');
  process.exitCode = 1;
});
