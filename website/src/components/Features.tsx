import React, {useEffect, useRef, useState} from 'react';
import {inView} from 'motion';
import {select, selection} from '../navigation.ts';
import {PixelCamera, PixelIcon} from './PixelArt.tsx';
import {Icon} from './art.tsx';
import {Drawing} from './Drawing.tsx';
import {Postcard} from './Postcard.tsx';
import {shots, type Feature} from '../project.ts';

const features = [
  {id: 'direct', title: 'Direct in your own words', icon: 'captions', description: 'Describe the story you want. Cue can make a rough cut or work through the choices with you, one shot at a time.'},
  {id: 'trim', title: 'Trim on the timeline', icon: 'video', description: 'Switch from storyboard to tracks without losing your place. Trim a shot by a frame, move a cut or adjust the sound.'},
  {id: 'draw', title: 'Draw on a frame', icon: 'looks', description: 'Pause anywhere to circle a detail or sketch a title. Replay the strokes as animation and adjust their timing on the timeline.'},
  {id: 'skills', title: 'Try a Skill', icon: 'skills', description: 'One Skill, three handwritten titles. Pick a shot, then switch Postcard off to see the original.'},
] as const;

const directions = [
  {ask: 'Hold the wave a little longer.', answer: 'I’ll keep the full ride in.', order: [0, 1, 2]},
  {ask: 'End on the sunset.', answer: 'I’ll close on the beach.', order: [1, 2, 0]},
  {ask: 'Cut back to the paddle.', answer: 'Back overhead after the ride.', order: [0, 2, 1]},
];

function Conversation(): React.ReactElement {
  const [example, setExample] = useState(0);
  const {ask, answer, order} = directions[example];
  return <div className="note h-full" aria-live="polite">
    <div key={example}>
      <div className="contact-sheet flex justify-center" aria-hidden="true">
        {order.map(index => <img key={index} src={shots[index].src} alt="" width="344" height="608" loading="lazy" />)}
      </div>
      <p className="bubble">{ask}</p>
      <div className="reply flex items-center bg-white"><PixelCamera /> <span>{answer}</span></div>
    </div>
    <button type="button" className="shuffle absolute right-[6%] bottom-[7%] grid place-items-center rounded-full bg-white/80 shadow-sm hover:bg-white"
      aria-label="Try another direction" title="Try another direction" onClick={() => setExample((example + 1) % directions.length)}>
      <Icon name="shuffle" />
    </button>
  </div>;
}

const fps = 30;
const totalFrames = shots.reduce((sum, shot) => sum + shot.frames, 0);

function shotAt(frame: number): {index: number; progress: number} {
  let start = 0;
  for (const [index, shot] of shots.entries()) {
    if (frame < start + shot.frames) return {index, progress: (frame - start) / shot.frames};
    start += shot.frames;
  }
  throw new RangeError('Frame outside the sample timeline');
}

function Timeline({active}: {active: boolean}): React.ReactElement {
  const [frame, setFrame] = useState(0);
  const [playing, setPlaying] = useState(false);
  const position = useRef(frame);
  const {index, progress} = shotAt(frame);
  const shot = shots[index];
  const zoom = 1 + .075 * (index === 1 ? 1 - progress : progress);

  function seek(next: number): void {
    position.current = next;
    setFrame(next);
  }

  useEffect(() => {
    if (!active) setPlaying(false);
    if (!active || !playing) return;
    const start = performance.now() - position.current * 1000 / fps;
    let request: number;
    function tick(time: number): void {
      const next = Math.max(position.current, Math.floor((time - start) * fps / 1000));
      if (next >= totalFrames) {
        seek(totalFrames - 1);
        setPlaying(false);
        return;
      }
      seek(next);
      request = requestAnimationFrame(tick);
    }
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [active, playing]);

  return <div className="trimming">
    <div className="shot-frame relative overflow-hidden">
      <img className="scrub-shot h-auto w-full" src={shot.src} alt={shot.description} width="344" height="608"
        loading="lazy" style={{scale: zoom}} />
      <span aria-hidden="true" className="timecode absolute right-[1.5cqw] bottom-[1.5cqw] rounded bg-black/65 px-[1.2cqw] py-[.55cqw] font-mono text-white">
        {'F' + String(frame + 1).padStart(3, '0')}
      </span>
    </div>
    <div className="ruler flex items-center gap-[1.5cqw]">
      <button type="button" className="grid aspect-square w-[10cqw] shrink-0 place-items-center rounded-full text-white hover:bg-white/15"
        aria-label={playing ? 'Pause sample' : 'Play sample'} onClick={() => {
          if (frame === totalFrames - 1) seek(0);
          setPlaying(!playing);
        }}>
        <Icon name={playing ? 'pause' : 'play'} />
      </button>
      <div className="relative h-full flex-1">
        <div className="cells flex h-full overflow-hidden">
          {shots.map(({name, frames, src}, i) => <div key={name} data-selected={index === i}
            style={{flex: frames, backgroundImage: 'url(' + src + ')'}} />)}
        </div>
        <input type="range" min="0" max={totalFrames - 1} value={frame} aria-label="Scrub the sample timeline"
          aria-valuetext={`Shot ${index + 1}, frame ${frame + 1} of ${totalFrames}`}
          onChange={event => {setPlaying(false); seek(event.currentTarget.valueAsNumber);}} />
      </div>
    </div>
    <p className="hint">{playing ? shot.name + ' · ' + (frame / fps).toFixed(1) + 's' : 'Drag the playhead'}</p>
  </div>;
}

export function Features(): React.ReactElement {
  const [feature, setFeature] = useState<Feature>('direct');
  const [interactive, setInteractive] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    setInteractive(true);
    const restore = () => {
      setFeature(selection().feature);
      setCollapsed(false);
    };
    restore();
    window.addEventListener('popstate', restore);
    return () => window.removeEventListener('popstate', restore);
  }, []);

  useEffect(() => inView(stage.current!, () => setVisible(true), {amount: .25}), []);

  function choose(id: Feature): void {
    if (feature === id) {
      setCollapsed(!collapsed);
      return;
    }
    setFeature(id);
    setCollapsed(false);
    select({feature: id});
  }

  return <section id="features" className="chapter items-center" aria-labelledby="feature-heading">
    <div>
      <h2 id="feature-heading">You call <br className="hidden split:block"/>the shots.</h2>
      <div className="choices border-b border-line">
        {features.map(({id, title, icon, description}) => {
          const expanded = id === feature && !collapsed;
          return <div className="choice border-t border-line" key={id}>
            <h3><button type="button" className="disclosure hover:text-cue aria-expanded:text-cue disabled:opacity-100"
              disabled={!interactive} aria-expanded={interactive ? expanded : undefined}
              aria-controls={'detail-' + id} onClick={() => choose(id)}>
              <PixelIcon name={icon} size={26} />{title}<Icon name="plus" />
            </button></h3>
            <div id={'detail-' + id} aria-hidden={interactive && !expanded} data-collapsed={!expanded}
              className="answer grid grid-rows-[1fr] data-[collapsed=true]:grid-rows-[0fr]">
              <div className="overflow-hidden"><p className="explanation">{description}</p></div>
            </div>
          </div>;
        })}
      </div>
    </div>
    <div ref={stage} className="stage relative isolate overflow-hidden rounded-[15px] tablet:rounded-[22px]" data-scene={feature} data-visible={visible}>
      <div data-example="direct" hidden={feature !== 'direct'}><Conversation /></div>
      <div data-example="trim" hidden={feature !== 'trim'}><Timeline active={feature === 'trim'} /></div>
      <div data-example="draw" className="drawing" hidden={feature !== 'draw'}><Drawing active={feature === 'draw'} /></div>
      <div data-example="skills" hidden={feature !== 'skills'}><Postcard /></div>
    </div>
  </section>;
}
