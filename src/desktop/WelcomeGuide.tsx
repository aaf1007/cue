import React, {useEffect, useRef, useState} from 'react';
import {PixelCamera} from './PixelArt.tsx';
import './welcomeGuide.css';

export function WelcomeTitle({children, mark}: {children: React.ReactNode; mark: string}): React.ReactElement {
  return <h1 className="welcome-title" tabIndex={-1}>{children} <span>{mark}
    <svg aria-hidden="true" viewBox="0 0 258 33" preserveAspectRatio="none" fill="currentColor">
      <path d="M2 23C44 10 142-2 212 4c16 1 38 3 43 7 4 4 0 6-4 6C174 9 81 14 8 29c-8 2-10-3-6-6Z"/>
      <path d="M27 30C94 13 164 6 233 13c7 1 13 5 3 5-67-4-146 2-207 15-4 0-5-2-2-3Z"/>
    </svg>
  </span></h1>;
}

export function CameraGuide({children, hint, celebrate = false}: {
  children: React.ReactNode; hint: string; celebrate?: boolean;
}): React.ReactElement {
  const camera = useRef<HTMLButtonElement>(null);
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const button = camera.current!;
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const follow = (event: PointerEvent): void => {
      if (event.pointerType !== 'mouse' || motion.matches || button.closest('[data-reduce-motion=true]')) return;
      const box = button.getBoundingClientRect();
      const gaze = (delta: number): number => Math.max(-1, Math.min(1, delta / 130));
      button.style.setProperty('--eye-x', gaze(event.clientX - box.x - box.width / 2) * .8 + 'px');
      button.style.setProperty('--eye-y', gaze(event.clientY - box.y - box.height / 2) * .45 + 'px');
    };
    window.addEventListener('pointermove', follow);
    return () => window.removeEventListener('pointermove', follow);
  }, []);
  return <div className="welcome-guide">
    <button type="button" ref={camera} className="welcome-camera" aria-label="Camera hint" aria-pressed={help}
      onClick={() => setHelp(value => !value)}>
      <span key={String(help)} data-hop={celebrate || help}><PixelCamera /></span>
    </button>
    <p className="welcome-hint" role="status">{help ? hint : children}</p>
  </div>;
}

// This is a sample request. It must work offline, without reading clips or granting real sharing permissions.
export function SharingExample(): React.ReactElement {
  const [stills, setStills] = useState(false);
  const [words, setWords] = useState(false);
  return <>
    <WelcomeTitle mark="sees.">What Cue</WelcomeTitle>
    <CameraGuide hint="Open What Cue sees beside a real message to check its details before sending.">
      Try a switch to see what your AI would get with this message.
    </CameraGuide>
    <section className="welcome-example" aria-label="Sample message">
      <strong>“Hold the last wave a little longer.”</strong>
      <div className="welcome-switches">
        <button type="button" role="switch" aria-label="Add stills" aria-checked={stills}
          onClick={() => setStills(value => !value)}>Add stills</button>
        <button type="button" role="switch" aria-label="Add transcript" aria-checked={words}
          onClick={() => setWords(value => !value)}>Add transcript</button>
      </div>
      <div className="welcome-receipt" role="status" aria-atomic="true">
        <b>Included</b> · Your prompt, clip numbers, timing and style
        <div>
          {stills ? <><svg aria-hidden="true" viewBox="0 0 58 32">
            <path fill="#ffcb97" d="M0 0h58v32H0z"/><circle fill="#fff88e" cx="39" cy="13" r="7"/>
            <path fill="#094e66" d="M0 24Q21 25 33 15T58 10V32H0Z"/>
            <path fill="#58cfcc" d="M0 29Q27 28 35 19T58 13V32H0Z"/>
            <path fill="none" stroke="white" strokeWidth="2" d="M0 23Q24 24 34 14T58 9"/>
          </svg>1 still</> : 'No stills'}
          <span>·</span>{words ? '“That’s the one!”' : 'No transcript'}
        </div>
      </div>
      <p>Full recordings and audio stay on your Mac. Stills and transcripts start off for each message.</p>
    </section>
    <p className="welcome-disclaimer">Practice only. Nothing is sent or saved.</p>
  </>;
}
