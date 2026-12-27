import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {MODELS, type EditPolicy} from '../../shared/assistant.ts';
import {readableSize} from '../../shared/exports.ts';
import {validFormat, type VideoFormat, type VideoSize} from '../../shared/videoFormat.ts';
import {FormatSelect, PixelFields} from '../components/VideoFormat.tsx';
import type {Provider, ProviderAvailability, ProviderStatus} from '../../shared/providers.ts';
import {req} from '../api.ts';
import {IconCheck, IconClose, IconExport, IconKeyboard, IconSearch} from '../components/icons.tsx';
import {shortcutGroups} from '../keyboard.ts';
import type {Theme} from '../theme.ts';
import {Brand, SidebarResizer} from './Navigation.tsx';
import {desktopApi} from './api.ts';
import type {VideoStyle} from './newVideo.ts';
import {ACCENTS, PLAYBACK_RATES, type Preferences} from './preferences.ts';
import './settings.css';

type SettingsProps = {
  prefs: Preferences;
  onChange: (change: Partial<Preferences>) => void;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  styles: VideoStyle[];
  onBack: () => void;
  collapsed: boolean;
  onToggle: () => void;
  onImport: () => void;
};

const appPages = ['General', 'Agent', 'Notifications', 'Shortcuts'] as const;
const videoPages = ['New videos', 'Playback', 'Export', 'Storage'] as const;
const pages = [...appPages, ...videoPages, 'About Cue'] as const;
type Page = typeof pages[number];

function LineIcon({path}: {path: string}): React.ReactElement {
  return <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7"><path d={path} /></svg>;
}

const icons: Record<Page, React.ReactElement> = {
  General: <LineIcon path="M9.6 4.6 10.3 2h3.4l.7 2.6 2.6 1.5 2.6-.7 1.7 3-1.9 1.9v3.4l1.9 1.9-1.7 3-2.6-.7-2.6 1.5-.7 2.6h-3.4l-.7-2.6L7 17.9l-2.6.7-1.7-3 1.9-1.9v-3.4L2.7 8.4l1.7-3 2.6.7ZM16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z" />,
  Agent: <LineIcon path="m9 4 2.2 7L18 13l-6.8 2.1L9 22l-2.1-6.9L1 13l5.9-2ZM18 1v8m-4-4h8M3 3v3M1.5 4.5h3" />,
  Notifications: <LineIcon path="M3 18q3-3 3-8a6 6 0 1 1 12 0q0 5 3 8H3Zm7 3q2 2 4 0M12 2v2" />,
  Shortcuts: <IconKeyboard size={18} />,
  'New videos': <LineIcon path="M3 10h18v9q0 2-2 2H5q-2 0-2-2ZM3 10 2 6l17-4 1 4ZM7 5l3 3m3-4 3 3" />,
  Playback: <LineIcon path="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM10 8l6 4-6 4Z" />,
  Export: <IconExport size={18} />,
  Storage: <LineIcon path="M3 12 6 5h12l3 7M5 12h14q3 0 3 3v2q0 3-3 3H5q-3 0-3-3v-2q0-3 3-3ZM6 16h.2M10 16h.2" />,
  'About Cue': <LineIcon path="M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 11v5m0-9v.5" />,
};

function matches(query: string, styles: VideoStyle[]): Page[] {
  const keywords: Record<Page, string> = {
    General: 'appearance light dark system theme accent color graphite reduce motion animations workspace startup on launch last video library open videos in full editor timeline agent show recent videos sidebar ' + ACCENTS.join(' '),
    Agent: 'default model provider claude code codex sign in login permissions ask first apply small edits advice only privacy sharing frames stills transcript ' + MODELS.map(m => m.label).join(' '),
    Notifications: 'notify alerts export finishes completion',
    Shortcuts: 'keyboard keys find setting ' + shortcutGroups(true).flatMap(g => g.shortcuts.map(s => s.action)).join(' '),
    'New videos': 'format portrait canvas size resolution starting default style project ' + styles.map(style => style.title).join(' '),
    Playback: 'preview speed rate start muted mute volume audio',
    Export: 'video quality standard high format mp4 mov quicktime include music sound audio',
    Storage: 'library location folder files disk space clear previews cache cached media legacy browser project import a copy',
    'About Cue': 'version desktop',
  };
  const term = query.trim().toLowerCase();
  const words = term.split(/\s+/);
  const results = pages.filter(page => words.every(word => (page + ' ' + keywords[page]).toLowerCase().includes(word)));
  // Enter opens the first result. Prefer an explicit page name over a mention on another page.
  return results.sort((a, b) => Number(b.toLowerCase().startsWith(term)) - Number(a.toLowerCase().startsWith(term)));
}

function SettingsNav({current, choose, styles, search}: {
  current: Page;
  choose: (page: Page) => void;
  styles: VideoStyle[];
  search: React.RefObject<HTMLInputElement | null>;
}): React.ReactElement {
  const [query, setQuery] = useState('');
  const results = query.trim() ? matches(query, styles) : null;
  function open(page: Page): void {
    setQuery('');
    choose(page);
  }
  function item(page: Page): React.ReactElement {
    return <button className="cue-nav-link" key={page} onClick={() => open(page)}
      aria-current={current === page ? 'page' : undefined}>
      <span className="pref-glyph" data-icon={page}>{icons[page]}</span>{page}
    </button>;
  }
  return <nav className="cue-sidebar cue-nav cue-settings-nav" aria-label="Settings">
    <div className="pref-search">
      <IconSearch size={18} />
      <input ref={search} type="search" spellCheck={false} aria-label="Search settings" placeholder="Search settings"
        aria-keyshortcuts="Meta+F Control+F" value={query} onChange={event => setQuery(event.target.value)}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' && results?.length) open(results[0]);
          if (event.key === 'Escape' && query) {
            event.preventDefault();
            event.stopPropagation();
            setQuery('');
          }
        }} />
      {query && <button aria-label="Clear search" className="cue-icon" onClick={() => { setQuery(''); search.current?.focus(); }}>
        <IconClose />
      </button>}
    </div>
    <div className="cue-nav-list">
      {results ? <>
        <h2 role="status">{results.length ? 'Search results' : 'No matching settings'}</h2>
        {results.map(item)}
      </> : <>
        <h2>App</h2>{appPages.map(item)}
        <h2>Video</h2>{videoPages.map(item)}
      </>}
    </div>
    {!results && <div className="pref-foot">{item('About Cue')}</div>}
  </nav>;
}

function Group({title, children, above, action}: {
  title: string; children: React.ReactNode; above?: React.ReactNode; action?: React.ReactNode;
}): React.ReactElement {
  return <section className="pref-section">
    <div className="pref-heading"><h2>{title}</h2>{action}</div>
    {above}
    <div className="pref-group">{children}</div>
  </section>;
}

type CaptionProps = {label: string; note?: string};

function Caption({label, note}: CaptionProps): React.ReactElement {
  return <span className="pref-label">{label}{note && <small>{note}</small>}</span>;
}

function Row({label, note, children}: CaptionProps & {children: React.ReactNode}): React.ReactElement {
  return <div className="cue-setting"><Caption label={label} note={note} />{children}</div>;
}

function DefaultFormat({value, change}: {value?: VideoFormat; change: (format?: VideoFormat) => void}) {
  const [draft, setDraft] = useState<VideoSize>();
  const format = draft ?? value ?? 'portrait';
  const select = (next: VideoFormat) => {
    if (typeof next === 'object') return setDraft(next);
    setDraft(undefined);
    change(next);
  };
  // Save the pair when editing ends. A valid prefix like 128 can become an invalid 1281.
  const commit = () => {
    if (!draft || !validFormat(draft)) return;
    setDraft(undefined);
    change(draft);
  };
  return <Group title="Video format">
    <Row label="Default canvas" note="30 fps · You can change this per video.">
      <span className="pref-choice">
        <FormatSelect label="Default canvas" value={format} onChange={select}/>
        <LineIcon path="m7 9 5-5 5 5M7 15l5 5 5-5" />
      </span>
    </Row>
    {typeof format === 'object' && <div className="cue-setting"
      onBlur={event => {if (!event.currentTarget.contains(event.relatedTarget)) commit();}}
      onKeyDown={event => {
        if (event.key === 'Escape') setDraft(undefined);
        if (event.key === 'Enter' && event.target instanceof HTMLInputElement) commit();
      }}>
      <PixelFields size={format} onChange={setDraft}/>
    </div>}
    {(value || draft) && <Row label="Automatic sizing" note="Use portrait for footage and landscape for launches.">
      <button className="cue-pill" onClick={() => {setDraft(undefined);change();}}>Reset</button>
    </Row>}
  </Group>;
}

function Toggle({label, note, checked, change, describedBy}: CaptionProps & {
  checked: boolean; change: (value: boolean) => void; describedBy?: string;
}): React.ReactElement {
  return <label className="cue-setting">
    <Caption label={label} note={note} />
    <input className="switch" type="checkbox" role="switch" aria-label={label} aria-description={note} aria-describedby={describedBy}
      checked={checked} onChange={event => change(event.target.checked)} />
  </label>;
}

function Choice<T extends string>({label, value, options, change, note}: CaptionProps & {
  value: T; options: readonly {id: T; label: string}[]; change: (value: T) => void;
}): React.ReactElement {
  return <Row label={label} note={note}>
    <span className="pref-choice">
      <select aria-label={label} aria-description={note} value={value} onChange={event => {
        const choice = options.find(option => option.id === event.target.value);
        if (choice) change(choice.id);
      }}>
        {options.map(option => <option value={option.id} key={option.id}>{option.label}</option>)}
      </select>
      <LineIcon path="m7 9 5-5 5 5M7 15l5 5 5-5" />
    </span>
  </Row>;
}

// The little workspace uses an illustration so it never needs access to a video or its poster.
function ThemeArt({dark}: {dark: boolean}): React.ReactElement {
  const sky = React.useId();
  const paper = dark ? '#292b38' : '#fff';
  const tint = dark ? '#636778' : '#a8b4c8';
  const fill = dark ? '#3d4153' : '#dae2f2';
  return <svg className="pref-art" viewBox="0 0 300 180" aria-hidden="true" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id={sky} x2="0" y2="1">
      <stop stopColor={dark ? '#152665' : '#66bfff'} />
      <stop offset=".35" stopColor={dark ? '#5764ce' : '#a5dbff'} />
      <stop offset=".65" stopColor={dark ? '#b68fea' : '#ffdbcd'} />
    </linearGradient></defs>
    <path fill={'url(#' + sky + ')'} d="M0 0h300v180H0Z" />
    {dark && Array.from({length: 38}, (_, i) => <circle key={i} cx={i*67%300} cy={(i*i*11+5)%65} r={i%3 ? .7 : 1} fill="#fff" opacity=".75" />)}
    <circle cx="262" cy="35" r="18" fill={dark ? '#c6c6ff' : '#fff8d9'} opacity=".94" />
    <path fill={dark ? '#5148a0' : '#a7a9e0'} d="M0 99 45 68 62 78 94 59 176 84 207 71 231 75 263 51 300 75V180H0Z" />
    <path fill={dark ? '#35368a' : '#878cdd'} d="M0 75 6 71 18 84 36 92 80 86 195 112 250 72 264 80 291 58 300 54V180H0Z" />
    <path fill={dark ? '#272462' : '#647dd7'} d="M0 92Q23 92 53 122L218 112Q244 113 300 79V180H0Z" />
    <path fill={dark ? '#162050' : '#424cb4'} d="M0 120Q25 124 57 144L210 161Q244 131 300 116V180H0Z" />
    <rect x="33" y="31" width="234" height="164" rx="13" fill={dark ? '#191c25' : '#eef2fa'} stroke="#fff" strokeOpacity=".35" strokeWidth="2" />
    {['#ff6057','#ffbd34','#27c83e'].map((color,i) => <circle key={color} cx={49+i*11} cy="45" r="3.6" fill={color} />)}
    <path stroke={tint} strokeWidth="4" strokeLinecap="round" d="M100 45h18m9 0h26" />
    <rect x="226" y="39" width="31" height="12" rx="6" fill="var(--accent)" />
    <rect x="42" y="58" width="43" height="13" fill={fill} rx="4" />
    {[0,1,2,3,4].map(i => <g key={i} transform={'translate(46 ' + (62+i*15) + ')'}>
      <rect width="5" height="5" rx="1.4" fill={i < 3 ? 'var(--accent)' : tint} />
      <path stroke={tint} strokeWidth="4" strokeLinecap="round" d={i%2 ? 'M11 2h15' : 'M11 2h21'} />
    </g>)}
    <rect x="91" y="55" width="91" height="145" rx="7" fill={paper} />
    <rect x="186" y="55" width="74" height="145" rx="7" fill={paper} />
    <svg x="107" y="63" width="59" height="93">
      <rect width="59" height="93" rx="5" fill="#a9d7ef" />
      <path fill="#778795" d="M0 7 10 0 17 6 20 3 40 18 52 17 59 12V54H0Z" />
      <path fill="#fff9ec" d="M4 9 10 0 17 6 20 3 37 21 19 9 16 12 12 6Z" />
      <path fill="#415867" d="M0 11 7 13 15 25 26 32 33 26 38 30 59 21V59H0Z" />
      <path fill="#1c3833" d="M0 8 13 28 18 30 24 40 45 46 59 39V65H0Z" />
      <path fill="#18b6ba" d="M0 63 21 52 45 45 59 46V60L16 80H0Z" />
      <path fill="#62e2cf" d="M18 59 45 48 59 46V49Z" />
      <path fill="#d19849" d="M0 84 19 74 36 74 59 56V88Q59 93 54 93H5Q0 93 0 88Z" />
      <path fill="#233626" d="M0 85 6 52 12 81 16 62 20 90 42 75 47 58 50 73 55 51 59 88Q59 93 54 93H5Q0 93 0 88Z" />
    </svg>
    <path stroke={fill} strokeWidth="3" d="M98 165h76" />
    <path stroke="var(--accent)" strokeWidth="3" d="M98 165h29" />
    <circle cx="127" cy="165" r="3.5" fill="var(--accent)" />
    <rect x="207" y="66" width="45" height="21" rx="6" fill="var(--accent)" />
    <path stroke="var(--on-accent)" strokeWidth="3" strokeLinecap="round" d="M214 73h30M214 80h21" />
    <circle fill="#f18a52" cx="197" cy="100" r="3.3" />
    <path stroke={tint} strokeWidth="3.7" strokeLinecap="round" d="M206 100h18M196 112h52M196 120h41M196 128h29" />
    <rect x="193" y="140" width="60" height="35" fill={fill} rx="6" opacity=".5" />
    <circle cx="243" cy="165" r="5.5" fill="var(--accent)" />
  </svg>;
}

function capitalized(value: string): string {
  return value[0].toUpperCase() + value.slice(1);
}

type Controls = Pick<SettingsProps, 'prefs' | 'onChange'>;

function General({prefs, onChange, theme, onTheme}: Controls & Pick<SettingsProps, 'theme' | 'onTheme'>): React.ReactElement {
  const previews = <div className="pref-themes" role="group" aria-label="Theme">
    {(['light','dark','system'] as const).map(id => <button key={id} aria-pressed={id === theme} onClick={() => onTheme(id)}>
      <span className="pref-art-frame">
        {id !== 'dark' && <ThemeArt dark={false} />}
        {id !== 'light' && <ThemeArt dark />}
        {id === theme && <span className="pref-check"><IconCheck size={17} /></span>}
      </span>
      {capitalized(id)}
    </button>)}
  </div>;
  return <>
    <Group title="Appearance" above={previews}>
      <Row label="Accent color">
        <div className="pref-swatches" role="group" aria-label="Accent color">
          {ACCENTS.map(accent => {
            const name = accent === 'gray' ? 'Graphite' : capitalized(accent);
            return <button key={accent} data-swatch={accent} title={name} aria-label={name}
              aria-pressed={prefs.accent === accent} onClick={() => onChange({accent})}>
              {prefs.accent === accent && <IconCheck size={16} />}
            </button>;
          })}
        </div>
      </Row>
      <Toggle label="Reduce motion" note="Limit animations and transitions in Cue." checked={prefs.reduceMotion}
        change={reduceMotion => onChange({reduceMotion})} />
    </Group>
    <Group title="Workspace">
      <Choice label="On launch" value={prefs.startup} change={startup => onChange({startup})}
        options={[{id:'last', label:'Last video'}, {id:'new', label:'New video'}, {id:'library', label:'Library'}]} />
      <Row label="Open videos in">
        <div className="pref-segments" role="group" aria-label="Open videos in">
          <button aria-pressed={prefs.view === 'agent'} onClick={() => onChange({view:'agent'})}>
            <LineIcon path="M3 15V5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6l-3 3ZM8 17v1a2 2 0 0 0 2 2h8l3 2V10" />Agent
          </button>
          <button aria-pressed={prefs.view === 'timeline'} onClick={() => onChange({view:'timeline'})}>
            <LineIcon path="M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 15h18" />Full editor
          </button>
        </div>
      </Row>
      <Toggle label="Show recent videos" note="Keep your latest videos in the sidebar." checked={prefs.showRecents}
        change={showRecents => onChange({showRecents})} />
    </Group>
  </>;
}

const permissions: {id: EditPolicy; label: string; note: string}[] = [
  {id: 'Review', label: 'Ask first', note: 'Review every change before it goes on the timeline.'},
  {id: 'Hybrid', label: 'Apply small edits', note: 'Allow eligible edits to your selection. Review structural changes and new motion.'},
  {id: 'Ask', label: 'Advice only', note: 'Get feedback without changing the video.'},
];

function providerNote(provider: Provider, status: ProviderStatus): string {
  const login = provider === 'Claude' ? 'claude auth login' : 'codex login';
  switch (status) {
    case 'ready': return 'Signed in';
    case 'signed-out': return 'Sign in with “' + login + '” in Terminal.';
    case 'missing': return 'Install with Homebrew in Terminal using “brew install --cask ' +
      (provider === 'Claude' ? 'claude-code' : 'codex') + '”, then run “' + login + '”.';
    default: return 'Couldn’t verify sign-in. Check the CLI in Terminal.';
  }
}

function AgentOptions({prefs, onChange}: Controls): React.ReactElement {
  const [agents, setAgents] = useState<ProviderAvailability>();
  const [check, setCheck] = useState(0);
  const sharingNote = React.useId();
  const selected = MODELS.find(model => model.id === prefs.model)!;
  useEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    setAgents(undefined);
    void desktopApi.agents(signal).then(status => {
      if (!signal.aborted) setAgents(status ?? {Claude: 'unknown', Codex: 'unknown'});
    }).catch(() => {
      if (!signal.aborted) setAgents({Claude: 'unknown', Codex: 'unknown'});
    });
    return () => controller.abort();
  }, [check]);

  const providers = <div className="pref-providers" role="group" aria-label="Provider">
    {(['Claude','Codex'] as const).map(provider => {
      const name = provider === 'Claude' ? 'Claude Code' : 'Codex';
      const active = provider === selected.provider;
      const note = agents ? providerNote(provider, agents[provider]) : 'Checking…';
      return <button key={provider} aria-pressed={active} aria-label={name} aria-description={note} onClick={() => {
        if (!active) onChange({model: MODELS.find(model => model.provider === provider)!.id});
      }}>
        <span className="pref-radio" />
        <Caption label={name} note={note} />
      </button>;
    })}
  </div>;
  return <>
    <Group title="Default agent" above={providers} action={
      <button className="cue-pill" onClick={() => setCheck(n => n + 1)} disabled={!agents}>Check again</button>
    }>
      <Choice label="Model" value={prefs.model} options={MODELS.filter(model => model.provider === selected.provider)}
        change={model => onChange({model})} />
    </Group>
    <Group title="Edit permissions">
      {permissions.map(({id, label, note}) => <button key={id} className="cue-setting" aria-pressed={prefs.policy === id}
        aria-label={label} aria-description={note} onClick={() => onChange({policy: id})}>
        <span className="pref-radio" /><Caption label={label} note={note} />
      </button>)}
    </Group>
    <Group title="Footage sharing" above={
      <p id={sharingNote} className="pref-note">Every request starts with both off. These switches let you choose
        what to include in the composer before sending each message.</p>
    }>
      <Toggle label="Allow frame sharing" describedBy={sharingNote} checked={prefs.allowFrames} change={allowFrames => onChange({allowFrames})} />
      <Toggle label="Allow transcript sharing" describedBy={sharingNote} checked={prefs.allowTranscript} change={allowTranscript => onChange({allowTranscript})} />
    </Group>
  </>;
}

function Shortcuts(): React.ReactElement {
  const mac = navigator.userAgent.includes('Mac OS X');
  const modifier = mac ? 'Cmd' : 'Ctrl';
  const groups = [
    {title: 'Cue', shortcuts: [
      {action: 'Find a setting in Settings', keys: [modifier + ' F']},
      {action: 'New video from the sidebar', keys: [modifier + ' N']},
      {action: 'Search videos and projects', keys: [modifier + ' K']},
    ]},
    ...shortcutGroups(mac),
  ];
  return <>{groups.map(({title, shortcuts}) => <Group key={title} title={title}>
    {shortcuts.map(({action, keys}) => <Row key={action} label={action}>
      <span className="pref-keys">
        {keys.map((chord, index) => <React.Fragment key={chord}>
          {index > 0 && ' or '}{chord.split(' ').map(key => <kbd key={key}>{key}</kbd>)}
        </React.Fragment>)}
      </span>
    </Row>)}
  </Group>)}</>;
}

type StorageInfo = {location: string; previewBytes: number; version: string};

async function storageInfo(method: 'GET' | 'DELETE', signal: AbortSignal): Promise<StorageInfo> {
  const url = '/api/desktop/storage' + (method === 'GET' ? '' : '/previews');
  const info = await req<StorageInfo>(method, url, undefined, {}, {signal});
  if (!info || typeof info.location !== 'string' || !info.location || typeof info.version !== 'string' ||
      !info.version || !Number.isSafeInteger(info.previewBytes) || info.previewBytes < 0) {
    throw new Error('Cue couldn’t verify library storage. Check again.');
  }
  return info;
}

function Storage({about, onImport}: {about: boolean; onImport: () => void}): React.ReactElement {
  const [info, setInfo] = useState<StorageInfo>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const confirm = useRef<HTMLDialogElement>(null);
  const cacheSize = useRef<HTMLSpanElement>(null);

  async function load(method: 'GET' | 'DELETE'): Promise<void> {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const status = await storageInfo(method, controller.signal);
      if (!controller.signal.aborted) setInfo(status);
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Couldn’t check storage. Try again.');
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    void load('GET');
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, []);

  function clearPreviews(): void {
    confirm.current?.close();
    // The Clear button disappears when there are no previews left.
    cacheSize.current?.focus();
    void load('DELETE');
  }

  const retry = <button className="cue-pill" onClick={() => void load('GET')} disabled={busy}>Check again</button>;
  const problem = error && <p role="alert" className="pref-note">{error}</p>;
  if (about) return <>
    <Group title="About Cue" action={error && retry}>
      <Row label="Cue Desktop" note="Video editor for Mac">
        <span role="status">{info ? 'Version ' + info.version : busy ? 'Checking version…' : 'Version unavailable'}</span>
      </Row>
    </Group>
    {problem}
  </>;
  return <>
    <Group title="Library storage" action={retry}>
      <Row label="Library folder"><span className="pref-path">{info?.location ?? (busy ? 'Checking…' : 'Unavailable')}</span></Row>
      <Row label="Cached previews" note="Clearing previews keeps your originals, edits and exports.">
        <span ref={cacheSize} tabIndex={-1} role="status" aria-label="Cached preview size">
          {info ? readableSize(info.previewBytes) : busy ? 'Checking…' : 'Unavailable'}
        </span>
        {info && info.previewBytes > 0 && <button className="cue-pill" disabled={busy}
          onClick={() => confirm.current?.showModal()}>Clear previews</button>}
      </Row>
    </Group>
    {problem}
    <Group title="Import">
      <Row label="Browser projects" note="Import a copy and keep the original folder intact. Browser chats, drafts and preferences stay in your browser.">
        <button className="cue-pill" onClick={onImport}>Import a copy</button>
      </Row>
    </Group>
    <dialog className="pref-confirm" ref={confirm} aria-labelledby="pref-confirm-title">
      <h2 id="pref-confirm-title">Clear cached previews?</h2>
      <p>Only preview files will be removed. Your footage, edits and exports will stay in the library.</p>
      <div>
        <button className="cue-pill" onClick={() => confirm.current?.close()}>Cancel</button>
        <button className="cue-pill cue-primary" onClick={clearPreviews}>Clear now</button>
      </div>
    </dialog>
  </>;
}

function Content({page, props}: {page: Page; props: SettingsProps}): React.ReactElement {
  const {prefs, onChange, styles} = props;
  switch (page) {
    case 'General': return <General {...props} />;
    case 'Agent': return <AgentOptions prefs={prefs} onChange={onChange} />;
    case 'Notifications': return <Group title="Notifications">
      <Toggle label="Notify when an export finishes" note="Show a completion notification on this Mac."
        checked={prefs.notifications} change={notifications => onChange({notifications})} />
    </Group>;
    case 'Shortcuts': return <Shortcuts />;
    case 'New videos': {
      const choices = [{id: '', label: 'No style'}, ...styles.map(({id, title}) => ({id, label: title}))];
      const missing = prefs.defaultStyleId && !styles.some(item => item.id === prefs.defaultStyleId);
      return <>
        <DefaultFormat value={prefs.defaultFormat} change={defaultFormat => onChange({defaultFormat})}/>
        <Group title="Starting style">
          <Choice label="Style" options={choices} value={missing ? '' : prefs.defaultStyleId ?? ''}
            note="Applies when neither you nor the project has chosen a style."
            change={id => onChange({defaultStyleId: id || null})} />
        </Group>
        {missing && <p className="pref-note">Your saved style is unavailable. New videos will use no style.
          <button className="cue-pill" onClick={() => onChange({defaultStyleId: null})}>Clear default</button></p>}
      </>;
    }
    case 'Playback': return <Group title="Preview">
      <Choice label="Playback speed" options={PLAYBACK_RATES.map(rate => ({id: String(rate), label: rate + '×'}))}
        value={String(prefs.playbackRate)} change={rate => onChange({playbackRate: Number(rate)})} />
      <Toggle label="Start muted" checked={prefs.muted} change={muted => onChange({muted})}
        note="Preview speed and mute settings have no effect on your export." />
    </Group>;
    case 'Export': return <Group title="Export defaults">
      <Choice label="File format" value={prefs.exportFormat ?? 'mp4'} change={exportFormat => onChange({exportFormat})}
        options={[{id: 'mp4', label: 'MP4'}, {id: 'mov', label: 'MOV (QuickTime)'}]} note="Both use H.264 video. You can change this for each export." />
      <Choice label="Video quality" value={prefs.quality} change={quality => onChange({quality})}
        options={[{id: 'standard', label: 'Standard'}, {id: 'high', label: 'High quality'}]} />
      <Toggle label="Include music in exports" note="Use the music track from the timeline."
        checked={prefs.music} change={music => onChange({music})} />
    </Group>;
    case 'About Cue':
    case 'Storage': return <Storage about={page === 'About Cue'} onImport={props.onImport} />;
  }
}

const compact = '(max-width: 1099px)';

export function Settings(props: SettingsProps): React.ReactElement {
  const {collapsed, onToggle, onBack} = props;
  const [page, setPage] = useState<Page>('General');
  const [narrow, setNarrow] = useState(() => matchMedia(compact).matches);
  const main = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const focusSearch = useRef(false);

  useEffect(() => {
    const media = matchMedia(compact);
    const resize = (): void => {
      drawer.current?.close();
      setNarrow(media.matches);
    };
    media.addEventListener('change', resize);
    return () => media.removeEventListener('change', resize);
  }, []);

  useEffect(() => {
    function find(event: KeyboardEvent): void {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey ||
          !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f') return;
      if (document.querySelector('dialog[open]:not(.cue-drawer), [role="dialog"]')) return;
      event.preventDefault();
      if (narrow) drawer.current?.showModal();
      if (search.current) search.current.select();
      else {
        focusSearch.current = true;
        onToggle();
      }
    }
    window.addEventListener('keydown', find);
    return () => window.removeEventListener('keydown', find);
  }, [narrow, onToggle]);

  useLayoutEffect(() => {
    if (focusSearch.current && search.current) {
      search.current.select();
      focusSearch.current = false;
    }
  }, [collapsed, narrow]);

  function choose(next: Page): void {
    drawer.current?.close();
    setPage(next);
    main.current?.scrollTo(0, 0);
    main.current?.focus();
  }
  const nav = <SettingsNav current={page} styles={props.styles} choose={choose} search={search} />;
  return <>
    <Brand collapsed={collapsed || narrow} onToggle={narrow ? () => drawer.current?.showModal() : onToggle} />
    {narrow ? <dialog className="cue-drawer" ref={drawer} closedby="any" aria-label="Settings sections">
      <Brand collapsed={false} onToggle={() => drawer.current?.close()} />
      {nav}
    </dialog> : !collapsed && <>{nav}<SidebarResizer /></>}
    <header className="cue-bar cue-settings-bar">
      <span>Settings</span><span aria-hidden="true">/</span><h1>{page}</h1>
      <button className="cue-pill cue-primary" onClick={onBack}>Done</button>
    </header>
    <main ref={main} className="cue-page cue-panel cue-settings-scroll" tabIndex={-1} aria-label={page}>
      <div className="pref-content"><Content key={page} page={page} props={props} /></div>
    </main>
  </>;
}
