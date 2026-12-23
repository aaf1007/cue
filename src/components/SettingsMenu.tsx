// The settings button of the editor's top bar and of Home: the theme, and the keyboard guide.
import React from 'react';
import {THEMES, useTheme} from '../theme.ts';
import {IconKeyboard, IconMoon, IconSettings, IconSun, IconSystem} from './icons.tsx';
import {Menu} from './Menu.tsx';

const ICONS = {system: IconSystem, light: IconSun, dark: IconMoon};

export const SettingsMenu: React.FC<{onKeys: () => void}> = ({onKeys}) => {
  const [theme, setTheme] = useTheme();
  return (
    <Menu label="Settings" className="tb-settings" align="end" button={<IconSettings size={18}/>}>
      {(close) => (
        <>
          <div className="card-field">
            <span id="theme">Theme</span>
            <div className="seg theme-picker" role="group" aria-labelledby="theme">
              {THEMES.map(([id, name]) => {
                const Icon = ICONS[id];
                return <button key={id} type="button" className={id === theme ? 'on' : ''} aria-pressed={id === theme} onClick={() => setTheme(id)}><Icon/>{name}</button>;
              })}
            </div>
          </div>
          <button type="button" className="card-row" aria-haspopup="dialog" onClick={() => {close(); onKeys();}}><IconKeyboard/><span>Keyboard shortcuts</span><kbd>?</kbd></button>
        </>
      )}
    </Menu>
  );
};
