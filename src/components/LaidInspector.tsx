// What a card or a picture shows, and how it looks: the first tab of its properties. The others are every text's.
import React, {useRef, useState} from 'react';
import {CARDS, EDGE_NAMES, cardOf, pictureName} from '../../shared/cards.ts';
import {patchText} from '../../shared/texts.ts';
import {CARD_NAMES, FONT_NAMES, PICTURE_EDGES, type CardName, type EditDoc, type FontName, type PictureEdge, type TextItem} from '../../shared/types.ts';
import {cardColors} from '../../remotion/cards.tsx';
import {ANCHOR, lookFor, placementOf} from '../../remotion/styles.ts';
import {mediaUrl} from '../api.ts';
import {cutOut, importPicture, pictureFields, useTask} from '../pictures.ts';
import type {Update} from './EditView.tsx';
import {Check, OptNum, Section} from './InspectorParts.tsx';
import '../pictures.css';

type Props = {project: string; edit: EditDoc; text: TextItem; update: Update; endGroup: () => void};
const round4 = (v: number): number => Math.round(v * 10000) / 10000;

const Swatch: React.FC<Props & {field: 'color' | 'highlight' | 'fill'; label: string; rest: string; none?: boolean}> = ({text, update, endGroup, field, label, rest, none}) => (
  <div className="field">
    <span>{label}</span>
    <span className="insp-swatch">
      <input type="color" aria-label={label} value={text[field] ?? rest} onChange={(e) => update((doc) => patchText(doc, text.id, {[field]: e.target.value.toUpperCase()}), {group: `${text.id}:${field}`})} onBlur={endGroup} />
      <span>{text[field] ?? (none ? 'None' : 'Auto')}</span>
      {text[field] ? <button type="button" className="link" onClick={() => update((doc) => patchText(doc, text.id, {[field]: undefined}))}>Reset</button> : null}
    </span>
  </div>
);

const Fonts: React.FC<Props> = ({text, update}) => (
  <label className="field">
    <span>Font</span>
    <select value={text.font ?? ''} onChange={(e) => update((doc) => patchText(doc, text.id, {font: (e.target.value || undefined) as FontName | undefined}))}>
      <option value="">Auto</option>
      {FONT_NAMES.map((font) => <option key={font} value={font}>{font}</option>)}
    </select>
  </label>
);

const CardContent: React.FC<Props> = (props) => {
  const {text, update, endGroup} = props;
  const card = cardOf(text);
  const colors = cardColors(text);
  const set = (key: 'text' | 'sub', value: string) => update((doc) => patchText(doc, text.id, {[key]: key === 'text' ? value : value || undefined}), {group: `${text.id}:${key}`});
  const design = (name: CardName) => update((doc) => patchText(doc, text.id, {card: name, w: undefined, ...(CARDS[name].parts.includes('sub') ? {} : {sub: undefined})}));
  return (
    <>
      <Section panel="card" title="Content">
        {card.parts.map((part) => (
          <label key={part} className="field tall">
            <span>{card.asks[part]}</span>
            {part === 'text' ? <textarea data-field="text" rows={card.list ? 5 : 2} value={text.text} onChange={(e) => set('text', e.target.value)} onBlur={endGroup} />
              : <input data-field="sub" value={text.sub ?? ''} onChange={(e) => set('sub', e.target.value)} onBlur={endGroup} />}
          </label>
        ))}
        {card.list ? <p className="muted small">{card.list}</p> : null}
        {card.parts.length ? null : <p className="muted small">It has no words. Drag it on the video to go around something.</p>}
      </Section>
      <Section panel="card" title="Look">
        <label className="field">
          <span>Design</span>
          <select data-field="card" value={text.card ?? 'note'} onChange={(e) => design(e.target.value as CardName)}>
            {CARD_NAMES.map((name) => <option key={name} value={name}>{CARDS[name].name}</option>)}
          </select>
        </label>
        <OptNum label="Size" unit="%" field="scale" value={text.scale == null ? undefined : text.scale * 100} placeholder="100" step={5} min={20} max={500} slider={{min: 20, max: 300, step: 5, rest: 100}}
          onChange={(v) => update((doc) => patchText(doc, text.id, {scale: v == null ? undefined : Math.min(5, Math.max(0.2, v / 100))}), {group: `${text.id}:scale`})} onBlur={endGroup} />
        {card.parts.length ? <Fonts {...props} /> : null}
        {card.parts.length ? <Swatch {...props} field="color" label="Words" rest={colors.ink} /> : null}
        <Swatch {...props} field="highlight" label={card.parts.length ? 'Accent' : 'Color'} rest={colors.accent} />
        {text.card === 'circle' ? null : <Swatch {...props} field="fill" label="Background" rest={colors.fill ?? '#FFFFFF'} none={!colors.fill} />}
      </Section>
    </>
  );
};

const PictureContent: React.FC<Props> = (props) => {
  const {project, edit, text, update, endGroup} = props;
  const picker = useRef<HTMLInputElement>(null);
  const {busy, error, run} = useTask();
  const [copied, setCopied] = useState(false);
  const put = (patch: Partial<TextItem>) => update((doc) => (doc.texts.some(({id}) => id === text.id) ? patchText(doc, text.id, patch) : doc));
  // What was cut out stays where it was on the video: it was `box` of the whole picture.
  const cut = () => run(async (signal) => {
    const {box = [0, 0, 1, 1], ...picture} = await cutOut(project, text.src!, signal);
    const at = placementOf(text, lookFor(edit.style), edit.width, edit.height);
    const high = (at.w * edit.width) / (text.ratio ?? 1) / edit.height;
    const w = at.w * box[2];
    const x = at.x - ANCHOR[at.align] * at.w + box[0] * at.w + ANCHOR[at.align] * w;
    put({...pictureFields(picture), x: round4(x), y: round4(at.y + box[1] * high), w: round4(w), ...(text.edge ? {} : {edge: 'sticker'})});
  });
  return (
    <>
      <Section panel="picture" title="Picture">
        <input ref={picker} hidden type="file" accept="image/*,.heic,.heif" onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void run(async (signal) => put({...pictureFields(await importPicture(project, file, signal))}));
        }} />
        <div className="picture-card">
          <img src={mediaUrl(project, text.src!)} alt={pictureName(text.src)} />
          <span><b>{pictureName(text.src)}</b><button type="button" className="link" disabled={busy} onClick={() => picker.current?.click()}>Replace…</button></span>
        </div>
        <Check label={busy ? 'Remove background…' : 'Remove background'} checked={!!text.whole} onChange={(on) => (on ? void cut() : put({src: text.whole!.src, ratio: text.whole!.ratio, whole: undefined, edge: text.edge === 'sticker' ? undefined : text.edge}))} />
        {error ? <p role="alert" className="bin-error">{error}</p> : null}
        <label className="field">
          <span>Border</span>
          <select data-field="edge" value={text.edge ?? 'plain'} onChange={(e) => put({edge: e.target.value === 'plain' ? undefined : (e.target.value as PictureEdge)})}>
            {PICTURE_EDGES.map((edge) => <option key={edge} value={edge}>{EDGE_NAMES[edge]}</option>)}
          </select>
        </label>
        {text.edge === 'instant' ? (
          <>
            <label className="field tall">
              <span>Words on it</span>
              <textarea data-field="text" rows={2} value={text.text} onChange={(e) => update((doc) => patchText(doc, text.id, {text: e.target.value}), {group: `${text.id}:text`})} onBlur={endGroup} />
            </label>
            <Fonts {...props} />
            <Swatch {...props} field="color" label="Words" rest="#1D1C1A" />
          </>
        ) : null}
      </Section>
      {text.credit ? (
        <Section panel="picture" title="Credit">
          <p className="small picture-credit">{text.credit}</p>
          <button type="button" className="field-btn" onClick={() => void navigator.clipboard.writeText(text.credit!).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy for your post'}</button>
        </Section>
      ) : null}
    </>
  );
};

export const LaidContent: React.FC<Props> = (props) => (props.text.kind === 'picture' ? <PictureContent key={props.text.id} {...props} /> : <CardContent {...props} />);
