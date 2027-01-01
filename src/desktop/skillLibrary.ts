import type {SkillPackage} from '../../shared/skillLibrary.ts';

// removed and added hold one value each for a plain field, or the entries that differ in a list.
export type FieldChange = {label: string; removed: string[]; added: string[]};
export type DiffBlock = {kind: 'same' | 'remove' | 'add'; lines: string[]};
export type DiffPart = DiffBlock | {kind: 'gap'; count: number};

export const NO_LICENCE = 'Not declared';
export const fromGithub = (source: string): boolean => source.startsWith('https://github.com/');
export const shortSource = (source: string): string => source.replace('https://github.com/', 'GitHub · ').replace('/tree/', ' @ ');
export const shortVersion = (version: string): string => version.slice(0, 7);

export function sameInstallation(current:SkillPackage|undefined, candidate:SkillPackage):boolean {
  return current?.id===candidate.id && current.version===candidate.version && current.engine?.digest===candidate.engine?.digest;
}

export function engineAccess(engine:NonNullable<SkillPackage['engine']>):string[] {
  if (engine.operation==='analyze-timing') return ['Frame rate and frame counts for the shots you choose'];
  return ['Canvas size, timing, shot number, count and seed',
    ...(engine.permissions.includes('brand') ? ['Brand, copy and accent color'] : []),
    ...(engine.permissions.includes('pictures') ? ['Picture aliases'] : [])];
}

const fields: [label: string, read: (skill: SkillPackage) => string | string[]][] = [
  ['Name', skill => skill.name],
  ['Description', skill => skill.description],
  ['Source', skill => skill.source],
  ['Publisher (unverified)', ({release}) => release ? [release.publisher] : []],
  ['Package release', ({release}) => release ? [release.version+' · '+release.digest] : []],
  ['Licence', skill => skill.license ?? NO_LICENCE],
  ['Declared tools', skill => skill.tools],
  ['Proposed access', skill => skill.access],
  ['Graphics engine', ({engine}) => engine?.operation==='render-shot' ? [engine.id+' '+engine.version+' · '+engine.digest] : []],
  ['Timing analyzer', ({engine}) => engine?.operation==='analyze-timing' ? [engine.id+' '+engine.version+' · '+engine.digest] : []],
  ['Engine inputs', ({engine}) => engine ? engineAccess(engine) : []],
  ['Included files', skill => skill.files],
  ['Left-out files', skill => skill.omitted],
];

export function packageChanges(before: SkillPackage, after: SkillPackage): FieldChange[] {
  return fields.flatMap(([label, read]) => {
    const [old, next] = [before, after].map(skill => [read(skill)].flat());
    const removed = old.filter(value => !next.includes(value));
    const added = next.filter(value => !old.includes(value));
    return removed.length || added.length ? [{label, removed, added}] : [];
  });
}

// Guidance can be 32 KB of one-letter lines. Past this many comparisons, show
// the changed middle as one replacement instead of holding up the window.
const comparisons = 2_000_000;

export function diffLines(before: string, after: string): DiffBlock[] {
  const old = before.split('\n');
  const next = after.split('\n');
  const blocks: DiffBlock[] = [];
  function push(kind: DiffBlock['kind'], lines: string[]): void {
    if (!lines.length) return;
    const last = blocks.at(-1);
    if (last?.kind === kind) for (const line of lines) last.lines.push(line);
    else blocks.push({kind, lines: [...lines]});
  }

  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start++;
  let tail = 0;
  while (tail < Math.min(old.length, next.length) - start && old.at(-1 - tail) === next.at(-1 - tail)) tail++;
  const a = old.slice(start, old.length - tail);
  const b = next.slice(start, next.length - tail);

  push('same', old.slice(0, start));
  if (a.length * b.length > comparisons) {
    push('remove', a);
    push('add', b);
  } else {
    // shared[i * width + j] is the longest common run of lines after a[i] and b[j].
    const width = b.length + 1;
    const shared = new Uint32Array((a.length + 1) * width);
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        shared[i * width + j] = a[i] === b[j] ? shared[(i + 1) * width + j + 1] + 1
          : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
      }
    }
    let i = 0;
    let j = 0;
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        push('same', [a[i++]]);
        j++;
      } else if (i < a.length && (j === b.length || shared[(i + 1) * width + j] >= shared[i * width + j + 1])) push('remove', [a[i++]]);
      else push('add', [b[j++]]);
    }
  }
  push('same', old.slice(old.length - tail));
  return blocks;
}

// Keep a little unchanged text around each change and count the rest.
export function collapse(blocks: DiffBlock[], context = 2): DiffPart[] {
  return blocks.flatMap((block, index): DiffPart[] => {
    if (block.kind !== 'same') return [block];
    const {lines} = block;
    const head = index === 0 ? 0 : context;
    const tail = index === blocks.length - 1 ? 0 : context;
    const count = lines.length - head - tail;
    if (count < 2) return [block];
    return [
      ...(head ? [{kind: 'same' as const, lines: lines.slice(0, head)}] : []),
      {kind: 'gap', count},
      ...(tail ? [{kind: 'same' as const, lines: lines.slice(-tail)}] : []),
    ];
  });
}
