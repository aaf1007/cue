import {shots, type EditorView, type Feature, type ShotName} from './project.ts';

export function selection(): {view: EditorView; feature: Feature; shot: ShotName} {
  const url = new URL(location.href);
  const view = url.searchParams.get('view');
  const feature = url.searchParams.get('feature');
  const example = feature === 'trim' || feature === 'draw' || feature === 'skills' ? feature : 'direct';
  const name = url.searchParams.get('shot');
  const shot = shots.find(item => item.name.toLowerCase() === name);
  if (name !== null && !shot) url.searchParams.delete('shot');
  if (view !== null && view !== 'timeline') url.searchParams.delete('view');
  if (feature !== null && example === 'direct') url.searchParams.delete('feature');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  return {
    view: view === 'timeline' ? view : 'storyboard',
    feature: example,
    shot: shot?.name ?? 'Swell',
  };
}

// Keep unrelated choices and campaign tags when sharing a shot or editing example.
export function select(change: {view: EditorView} | {feature: Feature} | {shot: ShotName}): void {
  const url = new URL(location.href);
  if ('shot' in change) {
    url.searchParams.delete('view');
    url.searchParams.set('shot', change.shot.toLowerCase());
    url.hash = 'editor';
  } else if ('view' in change) {
    if (change.view === 'storyboard') url.searchParams.delete('view');
    else url.searchParams.set('view', change.view);
    url.hash = 'editor';
  } else {
    if (change.feature === 'direct') url.searchParams.delete('feature');
    else url.searchParams.set('feature', change.feature);
    url.hash = 'features';
  }
  if (url.href !== location.href) history.pushState(null, '', url);
}
