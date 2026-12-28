// The cards and pictures that go on top of the video. They are texts (texts.ts) with a design of their own: a card is drawn
// by remotion/cards.tsx, and `text` and `sub` are the lines it shows.
import {CARD_NAMES, PICTURE_EDGES, type CardName, type PictureEdge, type TextItem} from './types.ts';

export type CardPart = 'sub' | 'text';
type Card = {
  name: string;
  does: string;
  parts: CardPart[]; // the lines it shows, top to bottom
  asks: Partial<Record<CardPart, string>>; // what each line is
  list?: string; // `text` is one thing per line, typed in the panel; how to write them
  start: Partial<TextItem>; // a new one
  w: number; // its width, in px of a 1080 px wide frame
  y: number; // where its top edge goes, of the frame's height
};

export const CARDS: Record<CardName, Card> = {
  note: {name: 'Sticky note', does: 'A handwritten note', parts: ['text'], asks: {text: 'Note'}, start: {text: 'buy more\noat milk', turn: -4}, w: 430, y: 0.2},
  checklist: {
    name: 'Checklist', does: 'Things to do, ticked or not', parts: ['sub', 'text'], asks: {sub: 'Heading', text: 'Things to do'},
    list: 'One on each line. Start a line with [x] to tick it.', start: {sub: 'Today', text: '[x] gym\n[x] standup\nlunch with the team\nship the fix'}, w: 640, y: 0.2,
  },
  steps: {
    name: 'Steps', does: 'A recipe or a how-to', parts: ['sub', 'text'], asks: {sub: 'Heading', text: 'Steps'},
    list: 'One on each line. They are numbered for you.', start: {sub: 'Egg fried rice', text: 'Day-old rice, high heat\nEggs in the middle\nSoy sauce and scallions'}, w: 700, y: 0.2,
  },
  receipt: {
    name: 'Receipt', does: 'What it came to', parts: ['sub', 'text'], asks: {sub: 'Heading', text: 'What was bought'},
    list: 'One on each line, with its price at the end. A line that starts with “Total” is set apart.', start: {sub: 'Lunch', text: 'Salmon bowl 14.50\nIced latte 6.25\nTotal 20.75'}, w: 520, y: 0.2,
  },
  quote: {name: 'Quote', does: 'Something somebody said', parts: ['text', 'sub'], asks: {text: 'Quote', sub: 'Who said it'}, start: {text: 'the ramen here is *unreal*', sub: 'me, every Friday'}, w: 760, y: 0.3},
  stat: {name: 'Big number', does: 'One number that matters', parts: ['text', 'sub'], asks: {text: 'Number', sub: 'What it counts'}, start: {text: '12,480', sub: 'steps before lunch'}, w: 820, y: 0.3},
  rating: {name: 'Rating', does: 'Stars out of five', parts: ['sub', 'text'], asks: {sub: 'What is rated', text: 'Stars, 0 to 5'}, start: {sub: 'Tonkotsu ramen', text: '4.5'}, w: 620, y: 0.22},
  name: {name: 'Name', does: 'Who or what this is', parts: ['text', 'sub'], asks: {text: 'Name', sub: 'Line under it'}, start: {text: 'Ferry Building', sub: 'lunch spot no. 1', x: 0.08, align: 'left'}, w: 760, y: 0.66},
  place: {name: 'Place', does: 'Where this is', parts: ['text'], asks: {text: 'Place'}, start: {text: 'San Francisco'}, w: 760, y: 0.2},
  search: {name: 'Search', does: 'Something typed into a search box', parts: ['text'], asks: {text: 'Search'}, start: {text: 'best ramen near me', enter: 'type'}, w: 780, y: 0.2},
  comment: {name: 'Comment', does: 'A comment to reply to', parts: ['sub', 'text'], asks: {sub: 'Who wrote it', text: 'Comment'}, start: {sub: 'hungryintern', text: 'what do you eat in a day??'}, w: 680, y: 0.2},
  alert: {name: 'Alert', does: 'What pops up on a phone', parts: ['sub', 'text'], asks: {sub: 'Heading', text: 'Message'}, start: {sub: 'Reminder', text: 'Standup in 5 minutes'}, w: 860, y: 0.12},
  arrow: {name: 'Arrow', does: 'Points at something', parts: ['text'], asks: {text: 'Words over it'}, start: {text: 'this one'}, w: 340, y: 0.3},
  circle: {name: 'Circle', does: 'Drawn around something', parts: [], asks: {}, start: {text: ''}, w: 420, y: 0.38},
};

export const EDGE_NAMES: Record<PictureEdge, string> = {plain: 'None', round: 'Rounded', print: 'Print', instant: 'Instant', sticker: 'Sticker'};
export const PICTURE = {w: 0.5, y: 0.26}; // of the frame, where a new one goes

export const scalesByWidth = (text: Pick<TextItem, 'kind'>): boolean => text.kind === 'picture' || text.kind === 'drawing';
export const isLaid = (text: Pick<TextItem, 'kind'>): boolean => text.kind === 'card' || scalesByWidth(text); // on top of the video with a design of its own
export const cardOf = ({card}: Pick<TextItem, 'card'>): Card => CARDS[card && Object.hasOwn(CARDS, card) ? card : 'note'];
export const isDrawn = (text: TextItem): boolean => text.kind === 'drawing' || (text.kind === 'card' && (text.card === 'arrow' || text.card === 'circle')); // by hand, a stroke at a time

// A picture Studio imported and named itself: never another folder, a parent path or an address.
const PICTURE_SRC = /^pictures\/([a-z\d]+(?:-[a-z\d]+)*)-[\da-f]{8}\.(?:png|jpg)$/;
export const isPictureSrc = (src: unknown): src is string => typeof src === 'string' && src.length < 200 && PICTURE_SRC.test(src);
export const pictureName = (src = ''): string => PICTURE_SRC.exec(src)?.[1].replaceAll('-', ' ') ?? 'picture';

const byName = <T extends string>(names: readonly T[], shown: (name: T) => string, value: unknown): T | undefined => {
  const wanted = String(value).trim().toLowerCase();
  return names.find((name) => name === wanted || shown(name).toLowerCase() === wanted.replace(/[-_\s]+/g, ' '));
};
export const readCard = (value: unknown): CardName | undefined => byName(CARD_NAMES, (name) => CARDS[name].name, value);
export const readEdge = (value: unknown): PictureEdge | undefined => byName(PICTURE_EDGES, (name) => EDGE_NAMES[name], value);
export const isRatio = (value: unknown): value is number => typeof value === 'number' && value > 0.02 && value < 50;

// ---------- lists ----------
export const linesOf = (text: string): string[] => text.split('\n').filter((line) => line.trim());

// "[x] gym": a tick and the words. "[ ] gym" is not ticked.
export function readTick(line: string): {done: boolean; words: string} {
  const [, mark = ' ', words = line] = /^\s*\[([ xX]?)\]\s*(.*)$/.exec(line) ?? [];
  return {done: mark.toLowerCase() === 'x', words};
}

// "Iced latte 6.25": what it is, and the price at its end, with its currency when it has one.
export function readPrice(line: string): {words: string; price: string; total: boolean} {
  const [, words = line.trim(), price = ''] = /^\s*(.*\S)\s+([$€£¥₱₩]?\s?\d[\d.,]*\s?[$€£¥₱₩]?)\s*$/.exec(line) ?? [];
  return {words, price, total: /^total\b/i.test(words)};
}

export const readStars = (text: string): number => Math.min(5, Math.max(0, Number(/\d+(?:[.,]\d+)?/.exec(text)?.[0].replace(',', '.') ?? 0)));

// ---------- pictures ----------
export type PictureFile = {src: string; ratio?: number; credit?: string; whole?: {src: string; ratio?: number}}; // one of the project's

export type FoundPicture = {id: number; name: string; by: string; license: string; thumb: string; ratio: number}; // one of a search
export const SHAPES = {square: 'Square', tall: 'Upright', wide: 'Wide'} as const; // of a picture made with AI
export type Shape = keyof typeof SHAPES;

// The pictures the video shows, hidden ones too.
export const picturesOf = (texts: TextItem[]): (TextItem & {src: string})[] => texts.filter((text): text is TextItem & {src: string} => text.kind === 'picture' && !!text.src);
