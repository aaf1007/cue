import React, {useEffect, useState} from 'react';
import {SETUP_GUIDES, type Provider, type ProviderStatus} from '../../shared/providers.ts';
import {CameraGuide, WelcomeTitle} from './WelcomeGuide.tsx';
import {useProviderStatus} from './useProviderStatus.ts';
import './welcomeConnection.css';

const names = {Codex: 'Codex', Claude: 'Claude Code'};
const labels: Record<ProviderStatus, string> = {
  ready: 'Signed in', missing: 'Install first', 'signed-out': 'Sign in', unknown: 'Couldn’t check',
};

function ProviderIcon({provider}: {provider: Provider}): React.ReactElement {
  return provider === 'Codex' ?
    <svg viewBox="0 0 32 32" fill="none" stroke="white" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 25C0 24 1 12 7 11C10 1 24 2 25 11C32 13 31 26 22 25Z"/><path d="M11 12l4 4-4 4m7-1h4"/>
    </svg> :
    <svg viewBox="-16 -16 32 32" fill="white" aria-hidden="true">
      {Array.from({length:15}, (_, i) => <path key={i} transform={'rotate(' + i * 24 + ')'}
        d={'M-1.8 0L-1 -' + (i % 3 === 0 ? 15 : 13) + 'H1L1.8 0Z'}/>)}
    </svg>;
}

function CopyCommand({command}: {command: string}): React.ReactElement {
  const [result, setResult] = useState('');
  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(command);
      setResult('Copied');
    } catch {
      setResult('Select the command and press ⌘C.');
    }
  };
  return <>
    <div className="welcome-command"><code>{command}</code>
      <button onClick={copy} aria-label={'Copy ' + command}>Copy</button>
    </div>
    {result && <p role="status">{result}</p>}
  </>;
}

function SetupSteps({provider, status}: {provider: Provider; status: ProviderStatus}): React.ReactElement {
  const name = names[provider];
  const login = provider === 'Codex' ? 'codex login' : 'claude auth login';
  return <section className="welcome-steps" aria-label={name + ' setup'}>
    {status === 'missing' && <>
      <b>1. Install {name} for Terminal</b>
      <p><a href={SETUP_GUIDES[provider]} target="_blank" rel="noreferrer">Open the official Mac instructions ↗</a></p>
      <details><summary>Already use Homebrew?</summary>
        <CopyCommand command={'brew install --cask ' + (provider === 'Codex' ? 'codex' : 'claude-code')}/>
      </details>
    </>}
    <b>{status === 'missing' && '2. '}Sign in from Terminal</b>
    <p>Press ⌘ Space, type “Terminal” and press Return. Paste this command, press Return and finish in your browser.</p>
    <CopyCommand command={login}/>
    <p>Come back here to check your connection.</p>
    {status === 'unknown' && <a href={SETUP_GUIDES[provider]} target="_blank" rel="noreferrer">Check your installation ↗</a>}
  </section>;
}

type ConnectionProps = {
  provider?: Provider;
  onPick: (provider: Provider) => void;
  onContinue: (provider: Provider) => void;
  onPrivacy: () => void;
  children?: React.ReactNode;
};

export function WelcomeConnection({provider, onPick, onContinue, onPrivacy, children}: ConnectionProps): React.ReactElement {
  const {agents, checkAgain} = useProviderStatus();
  useEffect(() => {
    if (!provider) return;
    window.addEventListener('focus', checkAgain);
    return () => window.removeEventListener('focus', checkAgain);
  }, [provider, checkAgain]);

  if (!provider) return <>
    <WelcomeTitle mark="co-editor.">Meet your</WelcomeTitle>
    <CameraGuide hint="Already use ChatGPT? Choose Codex. You can also edit by hand without an AI account.">
      Pick the AI you use. I’ll help you connect it to Cue.
    </CameraGuide>
    <div className="welcome-providers">
      {(['Codex', 'Claude'] as const).map(id => {
        const status = agents?.[id];
        return <button type="button" key={id} className="welcome-provider" data-provider={id} onClick={() => onPick(id)}>
          <ProviderIcon provider={id}/>
          <span>{names[id]}<small>{id === 'Codex' ? 'ChatGPT account' : 'Claude account'}</small></span>
          <span role="status" data-status={status}>{agents ? labels[status ?? 'unknown'] : 'Checking…'}</span>
          <span aria-hidden="true">›</span>
        </button>;
      })}
    </div>
    <button type="button" className="welcome-link" onClick={onPrivacy}>What can my AI see?</button>
    <div className="welcome-actions">{children}</div>
  </>;

  const name = names[provider];
  const status = agents ? agents[provider] ?? 'unknown' : undefined;
  if (status === 'ready') return <>
    <WelcomeTitle mark="signed in!">You’re</WelcomeTitle>
    <CameraGuide celebrate hint="Your provider’s plan and usage limits still apply. You can switch in Settings → Agent.">
      I found {name} on this Mac. Let’s see what goes into a message.
    </CameraGuide>
    <div className="welcome-actions">
      <button type="button" className="welcome-primary" onClick={() => onContinue(provider)}>Continue with {name} →</button>
      {children}
    </div>
    <p className="welcome-disclaimer">No footage has been shared. Your provider’s usage limits apply.</p>
  </>;

  return <>
    <WelcomeTitle mark={name + '.'}>{status === 'signed-out' ? 'Sign in to' : 'Set up'}</WelcomeTitle>
    <CameraGuide key={status} hint="No passwords or keys go into Cue. You can come back to setup from Settings.">
      {!status ? 'Checking this Mac…' : status === 'missing' ? 'I can’t find ' + name + ' on this Mac yet.' :
        status === 'signed-out' ? name + ' is installed. Let’s sign in.' : 'I couldn’t verify your sign-in. Try these steps, then check again.'}
    </CameraGuide>
    {status && <SetupSteps provider={provider} status={status}/>}
    <div className="welcome-actions">
      <button type="button" className="welcome-primary" disabled={!agents} onClick={checkAgain}>
        {agents ? 'Check connection' : 'Checking…'}
      </button>
      {children}
    </div>
  </>;
}
