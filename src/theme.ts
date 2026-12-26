// Light, dark, or as the system is. The resolved one is on <html data-theme>, which theme.css reads; index.html
// sets it before the first paint, by the same rule.
import {useEffect, useLayoutEffect, useState} from 'react';
import {read, write} from './workspace.ts';

export const THEMES = [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']] as const;
export type Theme = (typeof THEMES)[number][0];
export const asTheme = (v: string | null): Theme => THEMES.find(([id]) => id === v)?.[0] ?? 'system';

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() => asTheme(read('studio.theme')));
  useEffect(() => write('studio.theme', theme), [theme]);
  useLayoutEffect(() => {
    const dark = matchMedia('(prefers-color-scheme: dark)');
    const show = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme;
    };
    show();
    if (theme !== 'system') return;
    dark.addEventListener('change', show);
    return () => dark.removeEventListener('change', show);
  }, [theme]);
  return [theme, setTheme] as const;
}
