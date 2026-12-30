import {movies, shots} from './project.ts';

type Point = {x: number; y: number};
type Drag = {
  pointer: number;
  piece: HTMLElement;
  target: HTMLElement;
  offset: Point;
  start: Point;
  fromBin: boolean;
  shot?: number;
};

const origin = {x: 0, y: 0};
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const arrows: Record<string, Point> = {
  ArrowUp: {x: 0, y: -1}, ArrowDown: {x: 0, y: 1},
  ArrowLeft: {x: -1, y: 0}, ArrowRight: {x: 1, y: 0},
};

export function enableDesktop(showShot: (index: number) => void): void {
  const desktop = document.querySelector<HTMLElement>('.desktop')!;
  const workspace = desktop.parentElement!;
  const pieces = desktop.querySelectorAll<HTMLElement>('[data-piece]');
  const editor = document.querySelector<HTMLElement>('.editor')!;
  const header = document.querySelector('header')!;
  const tidy = header.querySelector<HTMLButtonElement>('.tidy')!;
  const bin = document.querySelector<HTMLElement>('#shot-bin')!;
  const offsets = new Map<HTMLElement, Point>();
  let drag: Drag | null = null;
  let suppressClick = false;
  let top = 0;

  function move(piece: HTMLElement, offset: Point): void {
    piece.style.setProperty('--x', offset.x + 'px');
    piece.style.setProperty('--y', offset.y + 'px');
    if (offset.x || offset.y) offsets.set(piece, offset);
    else offsets.delete(piece);
  }

  function updateTidy(): void {
    tidy.hidden = !offsets.size && !desktop.querySelector('[data-piece][hidden]');
  }

  function reset(): void {
    cancelDrag();
    for (const piece of pieces) {
      piece.hidden = false;
      piece.style.removeProperty('z-index');
      move(piece, origin);
    }
    top = 0;
    updateTidy();
  }

  // Clamp against the actual layout, including rotated window edges. Preserve the
  // grab point until release so a shot can travel all the way into the editor.
  function settle(piece: HTMLElement): void {
    const offset = offsets.get(piece) ?? origin;
    const box = piece.getBoundingClientRect();
    const left = clamp(box.left, 8, document.documentElement.clientWidth - box.width - 8);
    let y = clamp(box.top, header.getBoundingClientRect().bottom, editor.getBoundingClientRect().bottom - box.height);
    let x = left;
    const copy = document.querySelectorAll<HTMLElement>('.intro > *');
    for (const element of copy) {
      const target = element.getBoundingClientRect();
      if (y >= target.bottom + 6 || y + box.height <= target.top - 6 ||
          x >= target.right + 6 || x + box.width <= target.left - 6) continue;
      const beside = x + box.width / 2 < innerWidth / 2 ? target.left - box.width - 12 : target.right + 12;
      if (beside >= 6 && beside + box.width < innerWidth - 6) x = beside;
      else y = document.querySelector('h1')!.getBoundingClientRect().top - box.height - 12;
    }
    move(piece, {x: offset.x + x - box.left, y: offset.y + y - box.top});
  }

  function overEditor(event: PointerEvent): boolean {
    if (drag?.fromBin) {
      const bounds = bin.getBoundingClientRect();
      if (event.clientX >= bounds.left && event.clientX <= bounds.right &&
          event.clientY >= bounds.top && event.clientY <= bounds.bottom) return false;
    }
    const {left, right, top, bottom} = editor.getBoundingClientRect();
    return event.clientX >= left && event.clientX <= right && event.clientY >= top && event.clientY <= bottom;
  }

  function endDrag(): void {
    if (!drag) return;
    const {piece, target, pointer} = drag;
    drag = null;
    delete piece.dataset.moving;
    delete editor.dataset.drop;
    if (target.hasPointerCapture(pointer)) target.releasePointerCapture(pointer);
    updateTidy();
  }

  function cancelDrag(): void {
    if (!drag) return;
    if (drag.piece.hasAttribute('data-moving')) move(drag.piece, drag.offset);
    endDrag();
  }

  workspace.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    suppressClick = false;
    const hit = event.target as HTMLElement;
    const target = hit.closest<HTMLElement>('button, a');
    if (!target || target.matches('.put-away')) return;
    const fromBin = bin.contains(target);
    const piece = fromBin ? target.querySelector('img') : target.closest<HTMLElement>('[data-piece]');
    if (!piece) return;
    const index = Number(target.dataset.shot ?? target.dataset.selectShot);
    drag = {
      piece, pointer: event.pointerId, target, fromBin,
      shot: shots[index] ? index : undefined,
      start: {x: event.pageX, y: event.pageY},
      offset: offsets.get(piece) ?? origin,
    };
    target.setPointerCapture(event.pointerId);
  });

  workspace.addEventListener('pointermove', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const {piece, start, offset, shot} = drag;
    const dx = event.pageX - start.x;
    const dy = event.pageY - start.y;
    if (!piece.hasAttribute('data-moving')) {
      if (Math.hypot(dx, dy) < (event.pointerType === 'touch' ? 9 : 5)) return;
      suppressClick = true;
      piece.dataset.moving = '';
      piece.style.zIndex = String(++top);
      if (!drag.fromBin && bin.matches(':popover-open')) bin.hidePopover();
    }
    move(piece, {x: offset.x + dx, y: offset.y + dy});
    if (shot !== undefined) editor.dataset.drop = overEditor(event) ? 'ready' : 'available';
  });

  workspace.addEventListener('pointerup', event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    const {piece, offset, shot, fromBin} = drag;
    const moved = piece.hasAttribute('data-moving');
    const dropped = moved && shot !== undefined && overEditor(event);
    if (moved) {
      if (fromBin || dropped) move(piece, offset);
      else settle(piece);
    }
    endDrag();
    if (dropped) {
      if (fromBin) bin.hidePopover();
      showShot(shot);
    }
  });

  workspace.addEventListener('lostpointercapture', event => {
    if (event.pointerId === drag?.pointer) cancelDrag();
  });
  window.addEventListener('blur', cancelDrag);
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape') cancelDrag();
  });
  // Pointer capture keeps a release outside the window targeted at its button.
  // Suppress only that synthetic click, never a keyboard activation.
  workspace.addEventListener('click', event => {
    if (suppressClick && event.detail) {
      event.preventDefault();
      event.stopPropagation();
    }
    suppressClick = false;
  }, true);

  desktop.addEventListener('keydown', event => {
    if (event.altKey || event.metaKey || event.ctrlKey || drag) return;
    const piece = (event.target as HTMLElement).closest<HTMLElement>('[data-piece]');
    if (!piece) return;
    if (event.key === 'Home') {
      event.preventDefault();
      reset();
      return;
    }
    const direction = arrows[event.key];
    if (!direction) return;
    event.preventDefault();
    const step = event.shiftKey ? 60 : 20;
    const offset = offsets.get(piece) ?? origin;
    piece.dataset.moving = '';
    piece.style.zIndex = String(++top);
    move(piece, {x: offset.x + step * direction.x, y: offset.y + step * direction.y});
    settle(piece);
    delete piece.dataset.moving;
    updateTidy();
  });

  for (const piece of pieces) {
    piece.querySelector('.put-away')?.addEventListener('click', () => {
      const wasFocused = piece.matches(':focus-within');
      piece.hidden = true;
      updateTidy();
      if (wasFocused) tidy.focus({preventScroll: true});
    });
  }
  tidy.addEventListener('click', () => {
    reset();
    desktop.querySelector<HTMLElement>('.small-window')!.focus({preventScroll: true});
  });
  let width = innerWidth;
  window.addEventListener('resize', () => {
    if (width === innerWidth) return;
    width = innerWidth;
    if (bin.matches(':popover-open')) bin.hidePopover();
    cancelDrag();
    for (const piece of offsets.keys()) move(piece, origin);
    updateTidy();
  });

  setupFootage(desktop, bin);
  setupReel(desktop.querySelector<HTMLElement>('.reel')!);
  desktop.inert = false;
}

function setupFootage(desktop: HTMLElement, bin: HTMLElement): void {
  const folder = desktop.querySelector<HTMLElement>('.footage')!;
  for (const trigger of desktop.querySelectorAll<HTMLElement>('[popovertarget]')) {
    trigger.addEventListener('click', () => {
      // Native popovers open after click. Measure the rendered picker before paint.
      requestAnimationFrame(() => {
        if (!bin.matches(':popover-open')) return;
        const box = trigger.getBoundingClientRect();
        const {offsetWidth: width, offsetHeight: height} = bin;
        const left = clamp(box.left + (box.width - width) / 2, 8, innerWidth - width - 8);
        const top = box.top > height + 18 ? box.top - height - 10 : Math.min(box.bottom + 10, innerHeight - height - 8);
        bin.style.left = scrollX + left + 'px';
        bin.style.top = scrollY + Math.max(8, top) + 'px';
      });
    });
  }
  bin.addEventListener('toggle', () => {
    const open = bin.matches(':popover-open');
    folder.toggleAttribute('data-open', open);
    if (!open) bin.style.removeProperty('top');
  });
}

function setupReel(reel: HTMLElement): void {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const preview = reel.querySelector<HTMLElement>('.reel-picture')!;
  let timer: number | undefined;
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.loop = true;
  video.preload = 'none';
  video.setAttribute('aria-hidden', 'true');
  video.addEventListener('playing', () => {if (video.isConnected) preview.dataset.playing = '';});

  function stop(): void {
    clearTimeout(timer);
    video.pause();
    video.remove();
    delete preview.dataset.playing;
  }

  reel.addEventListener('pointerenter', event => {
    if (event.pointerType !== 'mouse' || event.buttons || reduced.matches) return;
    timer = window.setTimeout(() => {
      if (!video.src) video.src = movies.film.src;
      preview.prepend(video);
      void video.play().catch(stop);
    }, 180);
  });
  reel.addEventListener('pointerleave', stop);
  reel.addEventListener('pointerdown', stop);
  reduced.addEventListener('change', stop);
  document.addEventListener('visibilitychange', stop);
}
