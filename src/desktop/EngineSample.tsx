import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {cueMark} from '../../shared/cueMark.ts';
import {sampleArtwork, type EngineInput} from '../../shared/engineReview.ts';
import type {TimingInput,TimingNote} from '../../shared/timingAnalysis.ts';
import {TimingNotes} from './TimingNotes.tsx';
import {cameraPaths} from '../../shared/pixelCamera.ts';
import {validateScene, type MotionScene} from '../../shared/scene.ts';
import {SceneFrame} from '../../remotion/Scene.tsx';
import {HttpError, req} from '../api.ts';
import {IconPlay, IconPause, IconStop} from '../components/icons.tsx';
import {PixelGarden} from './PixelArt.tsx';

function drawing(viewBox:string, paths:string[][]): string {
  const content = paths.map(([fill,d]) => '<path fill="'+fill+'" d="'+d+'"/>').join('');
  return 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+viewBox+'">'+content+'</svg>');
}

// Only Cue resolves these two handles, with no lookup in the project or on disk.
const pictures = {
  [sampleArtwork.logo]: drawing('0 0 28 28',[['#286df8',cueMark]]),
  [sampleArtwork.image1]: drawing('0 0 25 22',[
    ['#162f91',cameraPaths.shadow],['#286df8',cameraPaths.body],['#a5e3ff',cameraPaths.glass],
    ['white',cameraPaths.eyes],['#183eb1',cameraPaths.base],
  ]),
};

function Player({scene,fps}: {scene:MotionScene;fps:number}): React.ReactElement {
  const [frame,setFrame] = useState(0);
  const [start,setStart] = useState<number>();
  const play = useRef<HTMLButtonElement>(null);
  const last = scene.frames-1;
  const playing = start !== undefined;
  useLayoutEffect(() => {
    const button = play.current!;
    if (document.activeElement !== document.body && document.activeElement !== button.closest('dialog')) return;
    button.focus({preventScroll:true});
    button.closest('.cue-engine-sample')?.scrollIntoView({block:'nearest'});
  }, []);
  useEffect(() => {
    if (start === undefined) return;
    const now = performance.now();
    const advance = (time:number) => {
      const next = start + Math.floor(Math.max(0,time-now)*fps/1000);
      setFrame(Math.min(last,next));
      if (next >= last) setStart(undefined);
      else tick = requestAnimationFrame(advance);
    };
    let tick = requestAnimationFrame(advance);
    return () => cancelAnimationFrame(tick);
  }, [start,fps,last]);
  return <>
    <div className="starter-frame"><PixelGarden/><SceneFrame scene={scene} frame={frame} urls={pictures}/></div>
    <div className="cue-sample-controls">
      <button type="button" ref={play} className="cue-icon" aria-label={playing ? 'Pause sample' : 'Play sample'}
        onClick={() => setStart(playing ? undefined : frame === last ? 0 : frame)}>
        {playing ? <IconPause/> : <IconPlay/>}
      </button>
      <input type="range" aria-label="Sample frame" aria-valuetext={'Frame '+(frame+1)+' of '+scene.frames}
        min={0} max={last} value={frame} onChange={event => {setStart(undefined); setFrame(event.target.valueAsNumber);}}/>
      <span>{frame+1} / {scene.frames}</span>
    </div>
  </>;
}

type Props = {token:string; engineDigest:string; input:EngineInput|TimingInput; saving:boolean; running:boolean; onBusy:(busy:boolean)=>void};
type SampleResult = {ms:number} & ({scene:MotionScene}|{notes:TimingNote[];input:TimingInput});
export function EngineSample({token,engineDigest,input,saving,running,onBusy}: Props): React.ReactElement {
  const [result,setResult] = useState<SampleResult>();
  const [problem,setProblem] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => {
    if (!request.current) return;
    request.current.abort();
    request.current = null;
    onBusy(false);
  }, [onBusy]);

  async function run(): Promise<void> {
    if (request.current) return;
    const controller = request.current = new AbortController();
    onBusy(true);
    const started=performance.now();
    try {
      const response = await req<MotionScene|TimingNote[]>('POST','/api/desktop/skills/sample',
        {token,engineDigest,approve:true},{},{signal:controller.signal});
      controller.signal.throwIfAborted();
      const ms=Math.round(performance.now()-started);
      if ('width' in input) setResult({scene:validateScene(response),ms});
      else if (Array.isArray(response)) setResult({notes:response,input,ms});
      else throw new Error('Invalid timing response');
    } catch (error) {
      setProblem(controller.signal.aborted ? 'Sample stopped.' :
        error instanceof HttpError ? error.message : 'Cue couldn’t show this sample.');
    } finally {
      if (request.current === controller) {
        request.current = null;
        onBusy(false);
      }
    }
  }

  return <div className="starter-exercise cue-engine-sample">
    <p>{'width' in input ? 'Try a two-second shot' : 'Check five sample shots'} on this Mac. This uses only sample data, makes no model requests and leaves your library unchanged.</p>
    <details><summary>Exact sample inputs</summary><pre tabIndex={0}>{JSON.stringify(input,null,2)}</pre></details>
    {result ? <>
      {'scene' in result ? <Player scene={result.scene} fps={input.fps}/> : <TimingNotes input={result.input} notes={result.notes}/>}
      <small>Sample took {result.ms} ms on this Mac</small>
    </> :
      problem ? <p role="alert">{problem} Reopen the review to try again.</p>
      : <button type="button" className="cue-pill" disabled={saving}
        onClick={() => running ? request.current?.abort() : void run()}>
        {running ? <><IconStop/> Stop sample</> : <><IconPlay/> Run on sample</>}
      </button>}
  </div>;
}
