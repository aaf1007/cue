import React, {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {EFFORTS, MODELS, type Effort, type ModelId} from '../../shared/assistant.ts';
import type {ProviderAvailability, ProviderStatus} from '../../shared/providers.ts';
import {IconCheck, IconChevron} from '../components/icons.tsx';
import {read, write} from '../workspace.ts';
import {desktopApi} from './api.ts';
import './modelPicker.css';

type Props = {
  value: ModelId;
  onChange: (id: ModelId) => void;
  disabled?: boolean;
  label?: string;
  agents?: ProviderAvailability;
  compact?: boolean;
  effortChoice?: {value?:Effort; change:(value?:Effort)=>void};
  onEffortChange?: () => void;
};

const providers = [...new Set(MODELS.map(model => model.provider))];
const statusNames: Record<ProviderStatus, string> = {
  ready: 'Signed in', 'signed-out': 'Signed out', missing: 'Not installed', unknown: 'Couldn’t check',
};
const efforts = [{id: undefined, label: 'Default'}, ...EFFORTS];

export function modelEffort(id: ModelId): Effort | undefined {
  const saved = read('studio.effort.' + id);
  return EFFORTS.find(option => option.id === saved)?.id;
}

export function ModelPicker({value, onChange, disabled, label = 'Model', agents, compact, onEffortChange, effortChoice}: Props): React.ReactElement {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<'models' | 'effort' | 'back'>('models');
  const [availability, setAvailability] = useState<ProviderAvailability | null>();
  const model = MODELS.find(option => option.id === value)!;
  const effort = effortChoice ? effortChoice.value : modelEffort(value);
  const effortLabel = efforts.find(option => option.id === effort)!.label;
  const showEffort = page === 'effort';
  const title = model.provider + ' ' + model.label + (effort ? ' · ' + effortLabel : '');

  useEffect(() => {
    if (!open || agents) return;
    const controller = new AbortController();
    const {signal} = controller;
    void desktopApi.agents(signal).then(result => {
      if (!signal.aborted) setAvailability(result);
    }).catch(() => {
      if (!signal.aborted) setAvailability(null);
    });
    return () => controller.abort();
  }, [open, agents]);

  useLayoutEffect(() => {
    if (!open) return;
    if (disabled) return menu.current?.hidePopover();
    const focus = page === 'back' ? '[aria-haspopup]' : '[aria-checked="true"]';
    menu.current?.querySelector<HTMLButtonElement>(focus)?.focus();
  }, [open, disabled, page, model]);

  function close(): void {
    menu.current?.hidePopover();
    trigger.current?.focus();
  }

  function navigate(event: React.KeyboardEvent<HTMLDivElement>): void {
    event.stopPropagation();
    const {key, currentTarget} = event;
    if (key === 'Tab') return close();
    if (key === 'Escape' || (showEffort && key === 'ArrowLeft')) {
      event.preventDefault();
      if (showEffort) setPage('back');
      else close();
      return;
    }
    if (key === 'ArrowRight' && document.activeElement?.hasAttribute('aria-haspopup')) {
      event.preventDefault();
      return setPage('effort');
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return;
    event.preventDefault();
    const items = [...currentTarget.querySelectorAll('button')];
    const index = items.findIndex(item => item === document.activeElement);
    const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 : index + (key === 'ArrowDown' ? 1 : -1);
    items[(next + items.length) % items.length].focus();
  }

  return <>
    <button type="button" ref={trigger} value={model.id} className="cue-model-trigger" data-compact={compact} disabled={disabled}
      popoverTarget={id} aria-label={label} aria-description={title} title={'Choose a model and check its sign-in status · ' + title} aria-haspopup="menu" aria-expanded={open}
      onKeyDown={event => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.click();
      }}>
      <span>{compact ? model.label : title}</span><IconChevron size={13}/>
    </button>
    <div ref={menu} id={id} popover="auto" role="menu" className="card cue-model-menu"
      aria-label={showEffort ? 'Effort' : label} onKeyDown={navigate} onBeforeToggle={event => {
        setOpen(event.newState === 'open');
        setPage('models');
        setAvailability(undefined);
      }}>
      {showEffort ? <>
        <button type="button" role="menuitem" tabIndex={-1} onClick={() => setPage('back')}>
          <IconChevron className="cue-model-back"/> Effort · {model.label}
        </button>
        {efforts.map(option => <button key={option.label} type="button" role="menuitemradio" tabIndex={-1}
          aria-checked={option.id === effort} onClick={() => {
            if (effortChoice) effortChoice.change(option.id);
            else write('studio.effort.' + value, option.id ?? null);
            onEffortChange?.();
            close();
          }}>
          {option.label}{option.id === effort && <IconCheck/>}
        </button>)}
      </> : <>
        {providers.map(provider => {
          const status = agents?.[provider] ?? (availability === null ? 'unknown' : availability?.[provider]);
          const name = provider === 'Claude' ? 'Claude Code' : provider;
          return <div key={provider} role="group" aria-label={name}>
            <div className="cue-model-heading">{name}
              <span role="status" data-status={status}>{status ? statusNames[status] : 'Checking…'}</span>
            </div>
            {MODELS.filter(item => item.provider === provider).map(item =>
              <button key={item.id} value={item.id} type="button" role="menuitemradio" tabIndex={-1} aria-checked={item.id === value}
                onClick={() => {close(); onChange(item.id);}}>
                {item.label}{item.id === value && <IconCheck/>}
              </button>)}
          </div>;
        })}
        <button type="button" role="menuitem" tabIndex={-1} aria-haspopup="menu"
          onClick={() => setPage('effort')}>
          Effort <span>{effortLabel}</span><IconChevron size={14} className="cue-model-forward"/>
        </button>
      </>}
    </div>
  </>;
}
