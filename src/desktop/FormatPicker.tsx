import React, {useId, useRef} from 'react';
import {aspect, videoPresetIds, videoPresets, videoSize, type VideoFormat, type VideoPreset} from '../../shared/videoFormat.ts';
import {IconCheck, IconChevron} from '../components/icons.tsx';

const uses: Record<VideoPreset,string> = {
  portrait:'Reels and Shorts', landscape:'YouTube and desktop', square:'Square posts', feed:'Tall feed posts',
  classic:'Classic TV and archives', wide:'Cinematic widescreen', landscape4k:'Large screens', portrait4k:'High-resolution vertical',
};

type Props = {value:VideoFormat; disabled?:boolean; onChange:(format:VideoFormat)=>void};

export function FormatPicker({value,disabled,onChange}:Props):React.ReactElement {
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  const size = videoSize(value);
  const selected = typeof value==='string' ? value : 'custom';
  const ratio = aspect(size)+(selected.endsWith('4k') ? ' 4K' : '');
  const close = ()=>{
    menu.current?.hidePopover();
    trigger.current?.focus();
  };
  const choose = (option:VideoPreset|'custom')=>{
    close();
    onChange(option==='custom' ? size : option);
  };
  function navigate(event:React.KeyboardEvent<HTMLDivElement>):void {
    event.stopPropagation();
    const {key,currentTarget} = event;
    if (key==='Tab') return close();
    if (key==='Escape') {
      event.preventDefault();
      return close();
    }
    if (!['ArrowUp','ArrowDown','Home','End'].includes(key)) return;
    event.preventDefault();
    const items = [...currentTarget.querySelectorAll('button')];
    const index = items.findIndex(item=>item===document.activeElement);
    const next = key==='Home' ? 0 : key==='End' ? items.length-1 : index+(key==='ArrowUp' ? -1 : 1);
    items[(next+items.length)%items.length].focus();
  }
  return <>
    <button className="direction-trigger" aria-label="Format" value={selected} type="button" ref={trigger}
      title={'Choose the shape and size of the video · '+size.width+' × '+size.height+' · 30 fps'}
      disabled={disabled} popoverTarget={id} aria-haspopup="menu" aria-description={ratio} onKeyDown={event=>{
        if (event.key!=='ArrowDown' && event.key!=='ArrowUp') return;
        event.preventDefault();
        event.currentTarget.click();
      }}>
      <i className="format-outline" style={{aspectRatio:size.width+' / '+size.height}}/>
      <span>{ratio}</span><IconChevron size={13}/>
    </button>
    <div role="menu" aria-label="Video format" id={id} ref={menu} popover="auto" className="card direction-menu nv-formats"
      onKeyDown={navigate} onToggle={event=>{
        if (event.newState==='open') menu.current?.querySelector<HTMLButtonElement>('[aria-checked=true]')?.focus();
      }}>
      {videoPresetIds.map(option=>{
        const preset = videoPresets[option];
        const ratio = preset.width/preset.height;
        return <button type="button" role="menuitemradio" key={option} value={option} aria-checked={option===selected}
          tabIndex={-1} onClick={()=>choose(option)}>
          <i aria-hidden="true" style={{width:22*Math.min(1,ratio),height:22*Math.min(1,1/ratio)}}/>
          <span><b>{preset.name} · {aspect(preset)}</b><small>{uses[option]}</small></span>
          <small>{preset.width} × {preset.height}</small>
          {option===selected && <IconCheck/>}
        </button>;
      })}
      <button type="button" role="menuitemradio" tabIndex={-1} value="custom" aria-checked={selected==='custom'}
        onClick={()=>choose('custom')}>
        <i aria-hidden="true"/><span>Custom size…</span>{selected==='custom' && <IconCheck/>}
      </button>
    </div>
  </>;
}
