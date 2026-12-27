// This entry runs in a short-lived child process with no imports. The language
// accepts numbers, names and a fixed set of math operations. Neither a generated
// string nor a generated object is ever interpreted as JavaScript or markup.
type Row = Record<string, unknown>;
type Variables = Map<string, number>;
type Term = (time: number) => number;

function fail(reason: string): never {
  throw new Error(reason);
}

function row(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('Expected an object.');
  return value as Row;
}

function quantity(value: unknown, name: string, maximum: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > maximum) {
    fail(`${name} must be an integer from 1 to ${maximum}.`);
  }
  return value;
}

function finite(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail('Expected a finite number.');
  return value;
}

function random(seed: number, index: number): number {
  let x = (seed ^ Math.imul(Math.floor(index) + 1, 0x9e3779b9)) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  return ((x ^ (x >>> 15)) >>> 0) / 0x100000000;
}

const operators = new Map<string, (a: number, b: number) => number>([
  ['+', (a, b) => a + b], ['-', (a, b) => a - b], ['*', (a, b) => a * b],
  ['/', (a, b) => a / b], ['%', (a, b) => a % b],
]);

function formula(input: string, vars: Variables): {read: Term; timed: boolean} {
  if (input.length > 256) fail('Shorten the expression to 256 characters.');
  const tokens = input.match(/(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|[a-z][a-z0-9_]*|\S/gi) ?? [];
  if (tokens.length > 128) fail('Too many expression tokens.');
  let timed = false;
  let cursor = 0;
  const functions = new Map<string, (...args: number[]) => number>([
    ['sin', Math.sin], ['cos', Math.cos], ['sqrt', Math.sqrt], ['abs', Math.abs],
    ['min', Math.min], ['max', Math.max], ['clamp', (x, lo, hi) => Math.max(lo, Math.min(hi, x))],
    ['lerp', (a, b, t) => a + (b - a) * t], ['rand', i => random(vars.get('seed')!, i)],
  ]);

  function atom(): Term {
    const token = tokens[cursor++];
    if (!token) fail('Incomplete expression.');
    if (token === '-' || token === '+') {
      const value = atom();
      return token === '-' ? t => -value(t) : value;
    }
    if (token === '(') {
      const nested = expression();
      if (tokens[cursor++] !== ')') fail('Missing closing parenthesis.');
      return nested;
    }
    if (/^[\d.]/.test(token)) {
      const value = finite(Number(token));
      return () => value;
    }
    if (tokens[cursor] === '(') {
      const fn = functions.get(token);
      if (!fn) fail('Unknown math function.');
      cursor++;
      const args = [expression()];
      while (tokens[cursor] === ',') {
        cursor++;
        args.push(expression());
      }
      if (tokens[cursor++] !== ')' || args.length !== fn.length) fail(`Use ${fn.length} arguments for ${token}.`);
      return t => finite(fn(...args.map(arg => arg(t))));
    }
    if (token === 't') {
      timed = true;
      return t => t;
    }
    const value = vars.get(token);
    if (value === undefined) fail('Unknown variable or operator.');
    return () => value;
  }

  function expression(minimum = 1): Term {
    let left = atom();
    while (operators.has(tokens[cursor])) {
      const op = tokens[cursor];
      const precedence = op === '+' || op === '-' ? 1 : 2;
      if (precedence < minimum) break;
      cursor++;
      const right = expression(precedence + 1);
      const before = left;
      const apply = operators.get(op)!;
      left = t => finite(apply(before(t), right(t)));
    }
    return left;
  }

  const read = expression();
  if (cursor !== tokens.length) fail('Unexpected expression token.');
  return {read, timed};
}

function constant(value: unknown, vars: Variables): number {
  if (typeof value !== 'string') return finite(value);
  const result = formula(value, vars);
  if (result.timed) fail('Use t only on motion fields.');
  return result.read(0);
}

const motion = ['x', 'y', 'rotate', 'scale', 'scaleX', 'scaleY', 'opacity', 'draw'];

// A one-pixel bar stretched into a waveform can exceed the transform limit
// even when it fits on the canvas. Enlarge the primitive uniformly and use
// reciprocal axis scales so its outline and interpolation stay identical.
function fitPrimitive(layer: Row, samples: Record<string, number[]>): void {
  if ((layer.type !== 'rect' && layer.type !== 'circle') || layer.mask || layer.stroke || layer.strokeWidth) return;
  const geometry = layer.type === 'rect' ? ['width', 'height'] : ['r'];
  const keys = (layer.keys as Row[] | undefined) ?? [];
  const axes = ['scaleX', 'scaleY'];
  let peak = 1;
  for (const axis of axes) {
    for (const pose of [layer, ...keys]) if (axis in pose) peak = Math.max(peak, Math.abs(finite(pose[axis])));
    for (const sample of samples[axis] ?? []) peak = Math.max(peak, Math.abs(sample));
  }
  // Leave oversized or malformed input to normal validation.
  if (peak <= 64 || peak > 512 || geometry.some(field => finite(layer[field]) < .01 || finite(layer[field]) > 64)) return;
  const factor = 2 ** Math.ceil(Math.log2(peak / 64));
  if (layer.type === 'rect' && 'rx' in layer) geometry.push('rx');
  for (const field of geometry) layer[field] = finite(layer[field]) * factor;
  for (const axis of axes) {
    layer[axis] = (axis in layer ? finite(layer[axis]) : 1) / factor;
    for (const key of keys) if (axis in key) key[axis] = finite(key[axis]) / factor;
    if (samples[axis]) samples[axis] = samples[axis].map(value => value / factor);
  }
}
const geometry = ['width', 'height', 'r', 'rx', 'size', 'weight', 'spacing', 'strokeWidth'];

function compile(input: unknown): Row {
  const program = row(input);
  if ('source' in program) fail('Submit an original program without nested source.');
  const frames = quantity(program.frames, 'Duration', 7200);
  const vars = new Map<string, number>([
    ['w', finite(program.width ?? 1920)], ['h', finite(program.height ?? 1080)], ['pi', Math.PI],
    ['seed', finite(program.seed ?? 0)], ['i', 0], ['n', 1],
  ]);
  if ('params' in program) {
    for (const [name, value] of Object.entries(row(program.params))) {
      if (vars.has(name) || ['t', 'j', 'u'].includes(name)) fail('Reserved parameter name.');
      vars.set(name, finite(value));
    }
  }
  let layersLeft = 256;
  let samplesLeft = 32768;
  let pathSpace = 65536;
  function expand(data: unknown, scope: Variables, suffix = '', depth = 1): Row[] {
    if (depth > 6 || !Array.isArray(data) || data.length < 1 || data.length > 256) fail('Invalid layer group.');
    const result: Row[] = [];
    for (const item of data) {
      const original = row(item);
      if (typeof original.id !== 'string' || !original.id) fail('Every layer needs an ID.');
      if ('samples' in original) fail('Submit formulas or keys instead of compiled samples.');
      const count = 'repeat' in original ? quantity(constant(original.repeat, scope), 'Repeat', 128) : 1;
      const copies = 'copies' in original ? quantity(original.copies, 'Copies', count) : count;
      for (let k = 0; k < copies; k++) {
        // When simplifying a dense pattern keep both endpoints and the original
        // index space, including random seeds and absolute spacing.
        const i = Math.round(k * (count - 1) / Math.max(1,copies - 1));
        if (--layersLeft < 0) fail('Use at most 256 layers including groups.');
        const repeated = 'repeat' in original;
        const local = repeated ? new Map(scope).set('i', i).set('n', count) : scope;
        const index = repeated ? suffix + '.' + (i + 1) : suffix;
        const layer: Row = {...original, id: original.id + index};
        delete layer.repeat;
        delete layer.copies;
        if (layer.type === 'group') layer.layers = expand(layer.layers, local, index, depth + 1);
        if ('gradient' in layer) {
          const gradient = row(layer.gradient);
          if ('angle' in gradient) layer.gradient = {...gradient, angle: constant(gradient.angle, local)};
        }
        const samples: Record<string, number[]> = {};
        function sample(read:Term):number[] {
          const size = Math.min(frames,900);
          samplesLeft -= size;
          if (samplesLeft < 0) fail('Too many animation samples. Use fewer copies or keyframes.');
          return Array.from({length:size},(_,frame)=>+read(frame/Math.max(1,size-1)).toFixed(6));
        }
        for (const name of geometry) {
          const value = layer[name];
          if (!(name in layer)) continue;
          if (typeof value!=='string') {
            layer[name]=finite(value);
            continue;
          }
          const expr = formula(value,local);
          if (!expr.timed) {
            layer[name]=expr.read(0);
            continue;
          }
          const axis = layer.type==='rect' && name==='width' ? 'scaleX' :
            layer.type==='rect' && name==='height' ? 'scaleY' : layer.type==='circle' && name==='r' ? 'scale' : undefined;
          if (!axis || axis in layer || (Array.isArray(layer.keys) && layer.keys.some(key=>axis in row(key)))) {
            fail('Use t only on motion fields or an unscaled shape dimension.');
            continue;
          }
          const values = sample(expr.read);
          if (values.some(size=>size<0)) fail('Animated dimensions cannot be negative.');
          const extent = Math.max(.01,...values);
          layer[name]=extent;
          samples[axis]=values.map(size=>+(size/extent).toFixed(6));
        }
        for (const key of ['d', 'mask']) {
          const pattern = layer[key];
          if (typeof pattern !== 'string') continue;
          const path = pattern.replace(/\{([^{}]+)\}/g, (_, expr: string) => String(constant(expr, local)));
          pathSpace -= path.length;
          if (pathSpace < 0) fail('Too much path data.');
          layer[key] = path;
        }
        if ('plot' in layer) {
          if (layer.type !== 'path' || 'd' in layer) fail('Use plot in place of d on a path.');
          const plot = row(layer.plot);
          if (Object.keys(plot).some(key => !['count', 'x', 'y', 'close'].includes(key)) ||
              ('close' in plot && typeof plot.close !== 'boolean')) fail('Unknown plot option.');
          const count = quantity(constant(plot.count, local), 'Point count', 256);
          const points = new Map(local);
          let path = '';
          for (let j = 0; j < count; j++) {
            points.set('j', j).set('u', j / Math.max(1, count - 1));
            const x = constant(plot.x, points);
            const y = constant(plot.y, points);
            path += `${j ? 'L' : 'M'}${+x.toFixed(4)} ${+y.toFixed(4)}`;
          }
          layer.d = path + (plot.close ? 'Z' : '');
          pathSpace -= path.length;
          if (pathSpace < 0) fail('Too much path data.');
          delete layer.plot;
        }
        if ('keys' in layer) {
          if (!Array.isArray(layer.keys) || layer.keys.length > 256) fail('Invalid keyframes.');
          samplesLeft -= layer.keys.length;
          if (samplesLeft < 0) fail('Too many keyframes.');
          layer.keys = layer.keys.map(item => {
            const key = {...row(item)};
            for (const name of ['at', ...motion]) if (name in key) key[name] = constant(key[name], local);
            return key;
          });
        }
        for (const key of motion) {
          const value = layer[key];
          if (typeof value !== 'string') continue;
          const {timed, read} = formula(value, local);
          if (!timed) {
            layer[key] = read(0);
            continue;
          }
          samples[key] = sample(read);
          delete layer[key];
        }
        fitPrimitive(layer, samples);
        if (Object.keys(samples).length) layer.samples = samples;
        result.push(layer);
      }
    }
    return result;
  }
  return {...program, layers: expand(program.layers, vars)};
}

try {
  let source = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    source += chunk;
    if (source.length > 65536) fail('Shorten the program to 64 KiB.');
  }
  const result = JSON.stringify(compile(JSON.parse(source)));
  if (Buffer.byteLength(result) > 1024 * 1024) fail('Compiled scene exceeds 1 MiB.');
  process.stdout.write(result);
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message.slice(0, 180) : 'Invalid scene program.');
  process.exitCode = 1;
}
