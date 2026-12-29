import {useEffect, useId} from 'react';
import './helpTips.css';

// A manual popover can sit above a native dialog or an open picker without
// dismissing it. One listener set covers the timeline and lazy-loaded panels.
export function HelpTips():null {
  const id = useId();
  useEffect(()=>{
    const hint = document.createElement('span');
    hint.id = id;
    hint.setAttribute('role','tooltip');
    hint.className = 'cue-help-tip';
    hint.popover = 'manual';
    let owner:HTMLElement | undefined;
    let timer:number | undefined;
    let title:string | null = null;
    const hide = () => {
      clearTimeout(timer);
      if (owner && title && owner.title==='') owner.title = title;
      if (owner?.getAttribute('aria-describedby')===id) owner.removeAttribute('aria-describedby');
      hint.remove();
      owner = undefined;
      title = null;
    };
    function enter(event:PointerEvent|FocusEvent) {
      if (!(event.target instanceof Element) || !event.target.closest('.cue-desktop')) return;
      const anchor = event.target.closest<HTMLElement>('[title],button,[role="button"],[aria-description]');
      if (owner===anchor) return;
      hide();
      if (!anchor || !anchor.closest('.cue-desktop') || anchor.closest('[role="tooltip"]')) return;
      const keyboard = event.type==='focusin';
      if (keyboard && !event.target.matches(':focus-visible') || 'buttons' in event && event.buttons) return;
      title = anchor.getAttribute('title');
      const text = title || anchor.getAttribute('aria-description') ||
        (!anchor.innerText.trim() && anchor.getAttribute('aria-label'));
      if (!text) return;
      owner = anchor;
      if (title) anchor.title = ''; // Suppress the second, much slower OS tooltip.
      timer = window.setTimeout(()=>{
        if (owner!==anchor || !anchor.isConnected || !anchor.checkVisibility()) return hide();
        hint.textContent = text;
        const host = anchor.closest('dialog[open],:popover-open,.cue-desktop')!;
        host.appendChild(hint);
        if (!anchor.hasAttribute('aria-describedby')) anchor.setAttribute('aria-describedby',id);
        hint.showPopover();
        const rect = anchor.getBoundingClientRect();
        const {width,height} = hint.getBoundingClientRect();
        const center = rect.left+(rect.width-width)/2;
        hint.style.left = Math.max(8,Math.min(center,window.innerWidth-width-8))+'px';
        const below = rect.bottom+8;
        hint.style.top = Math.max(8,below+height+8<=window.innerHeight ? below : rect.top-height-8)+'px';
      },keyboard ? 0 : 350);
    }
    const leave = (event:PointerEvent|FocusEvent) => {
      if (!(event.relatedTarget instanceof Node && owner?.contains(event.relatedTarget))) hide();
    };
    const controller = new AbortController();
    const options = {capture:true,signal:controller.signal};
    document.addEventListener('pointerover',enter,options);
    document.addEventListener('pointerout',leave,options);
    document.addEventListener('focusin',enter,options);
    document.addEventListener('focusout',leave,options);
    for (const event of ['pointerdown','keydown','scroll','resize','blur']) window.addEventListener(event,hide,options);
    return ()=>{controller.abort();hide();};
  },[id]);
  return null;
}
