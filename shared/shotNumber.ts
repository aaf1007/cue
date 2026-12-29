// Keep written shot numbers separate from duration parsing. A reference may
// have dozens of shots even in the first few seconds.
const units = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const ordinals = 'zeroth first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth'.split(' ');
const tens = 'twenty thirty forty fifty sixty seventy eighty ninety'.split(' ');
const cardinal = new Map(units.map((word,i)=>[word,i]));
const ordinal = new Map(ordinals.map((word,i)=>[word,i]));
for (const [i,ten] of tens.entries()) {
  const value = 20+i*10;
  cardinal.set(ten,value);
  ordinal.set(ten.slice(0,-1)+'ieth',value);
  for (let n=1;n<=9;n++) {
    cardinal.set(ten+' '+units[n],value+n);
    ordinal.set(ten+' '+ordinals[n],value+n);
  }
}

const words = (numbers:Map<string,number>) => [...numbers.keys()].sort((a,b)=>b.length-a.length).join('|');
const number = '(?:[0-9]+|'+words(cardinal)+')';
const rank = '(?:[0-9]+(?:st|nd|rd|th)|'+words(ordinal)+')';
const label = '(?:shot|scene)';
const numbered = new RegExp(String.raw`\b${label}\s*(?:number )?#?\s*(${number})\b`,'g');
const ordered = new RegExp(String.raw`\b(${rank}) ${label}\b`,'g');
const several = new RegExp(String.raw`\b${label}s ${number}\b|\b${label} #?${number}(?: (?:and|or|to|through|&) |; )${number}\b`);
const kept = new RegExp(String.raw`\b(?:keep(?:ing)?|preserv(?:e|ing)|leav(?:e|ing)|without (?:changing|touching)|(?:do not|don't) (?:change|touch)) (?:the )?(?:${label} #?(${number})|(${rank}) ${label})\b(?!['’]s)`,'g');

const single = new RegExp(`^(?:(?:the )?${label} (?:number )?#?${number}|(?:the )?(?:${rank}|final|last|middle|this) ${label})$`);
export function wholeShotLabel(text:string):boolean {
  return single.test(normalize(text));
}

function normalize(text:string):string {
  return text.toLowerCase().replaceAll('’',"'").replace(/(\d)[-–—](?=\d)/g,'$1 through ').replace(/[-–—\s]+/g,' ');
}

function value(word:string, numbers:Map<string,number>):number {
  return numbers.get(word) ?? Number.parseInt(word,10);
}

export function numberedShot(changes:string):number|null|undefined {
  const text = normalize(changes);
  // Do not silently fall back to the selection or interpret "one hundred"
  // as shot one when the request cannot identify a single shot.
  if (several.test(text) || /\b(?:hundred|thousand)(?:th)?\b/.test(text) && /\b(?:shot|scene)s?\b/.test(text)) return null;
  const found = new Set<number>();
  for (const match of text.matchAll(numbered)) found.add(value(match[1],cardinal));
  for (const match of text.matchAll(ordered)) found.add(value(match[1],ordinal));
  if (found.size>1) return null;
  return found.values().next().value;
}

export function preservesShot(message:string,index:number):boolean {
  for (const match of normalize(message).matchAll(kept)) {
    const number = match[1] ? value(match[1],cardinal) : value(match[2],ordinal);
    if (number===index+1) return true;
  }
  return false;
}
