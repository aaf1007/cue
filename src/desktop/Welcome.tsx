import React, {useLayoutEffect, useState} from 'react';
import {cueMark} from '../../shared/cueMark.ts';
import type {Provider} from '../../shared/providers.ts';
import {IconBack} from '../components/icons.tsx';
import {IconArrow} from '../components/homeIcons.tsx';
import {useDesktopDialog} from './useDesktopDialog.ts';
import {WelcomeArtwork} from './WelcomeArtwork.tsx';
import {WelcomeConnection} from './WelcomeConnection.tsx';
import {SharingExample} from './WelcomeGuide.tsx';
import {PickEnding, PracticePlayback, type Ending} from './WelcomePractice.tsx';
import './welcome.css';

type Step = {screen: 'practice' | 'connect'} | {screen: 'play'; ending: Ending} | {screen: 'setup'; provider: Provider}
  | {screen: 'privacy'; provider?: Provider};

export type WelcomeResult = 'skip' | 'manual' | Provider;
type Props = {
  opening: 'practice' | 'connect';
  reduced: boolean;
  onFinish: (result: WelcomeResult) => void;
};

export function Welcome({opening, reduced, onFinish}: Props): React.ReactElement {
  const skip = (): void => onFinish('skip');
  const dialog = useDesktopDialog({onClose: skip});
  const [path, setPath] = useState<Step[]>([{screen: opening}]);
  const step = path.at(-1)!;
  const ending = path.findLast(item => item.screen === 'play')?.ending;
  const practice = step.screen === 'practice' || step.screen === 'play';
  const show = (next: Step): void => setPath([...path, next]);
  const back = (): void => setPath(path.slice(0, -1));
  const connect = (): void => show({screen:'connect'});
  const manual = <button className="welcome-manual" onClick={() => onFinish('manual')}>Edit without AI</button>;

  useLayoutEffect(() => {
    const modal = dialog.ref.current!;
    modal.scrollTop = 0;
    modal.querySelector<HTMLElement>('h1')?.focus({preventScroll:true});
  }, [dialog.ref, step]);

  return <dialog {...dialog} className="cue-welcome" aria-label="Welcome to Cue" data-step={step.screen}
    onDragOver={event => event.preventDefault()} onDrop={event => event.preventDefault()}>
    <WelcomeArtwork practice={practice}/>
    <header className="welcome-bar">
      <strong><svg viewBox="0 0 28 28" fill="currentColor" aria-hidden="true"><path d={cueMark}/></svg>Cue</strong>
      <span>Beta</span>
      {path.length > 1 && <button className="welcome-back" onClick={back}><IconBack size={16}/> Back</button>}
      <button className="welcome-skip" onClick={skip}>Skip tour</button>
    </header>
    <div className="welcome-content">
      {step.screen === 'practice' && <>
        <PickEnding onChoose={ending => show({screen:'play', ending})}/>
        <button className="welcome-link" onClick={connect}>Go straight to AI setup <IconArrow size={18} weight="bold"/></button>
      </>}
      {step.screen === 'play' && <>
        <PracticePlayback ending={step.ending} reduced={reduced}/>
        <div className="welcome-actions">
          <button className="welcome-primary" onClick={connect}>Connect my AI <IconArrow size={18} weight="bold"/></button>
          {manual}
        </div>
      </>}
      {(step.screen === 'connect' || step.screen === 'setup') &&
        <WelcomeConnection provider={step.screen === 'setup' ? step.provider : undefined}
          onPick={provider => show({screen:'setup', provider})}
          onContinue={provider => show({screen:'privacy', provider})} onPrivacy={() => show({screen:'privacy'})}>
          {manual}
          {step.screen === 'connect' && path.length === 1 &&
            <button className="welcome-link" onClick={() => show({screen:'practice'})}>Try a practice edit</button>}
        </WelcomeConnection>}
      {step.screen === 'privacy' && <>
        <SharingExample ending={ending}/>
        {step.provider ? <button className="welcome-primary" onClick={() => onFinish(step.provider!)}>Start editing <IconArrow size={18} weight="bold"/></button> :
          <div className="welcome-actions">
            <button className="welcome-primary" onClick={back}>Choose an account <IconArrow size={18} weight="bold"/></button>
            {manual}
          </div>}
      </>}
    </div>
  </dialog>;
}
