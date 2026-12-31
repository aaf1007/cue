import React from 'react';
import {AppleLogoIcon} from '@phosphor-icons/react/dist/ssr/AppleLogo';
import {ArrowBendUpLeftIcon} from '@phosphor-icons/react/dist/ssr/ArrowBendUpLeft';
import {ArrowLeftIcon} from '@phosphor-icons/react/dist/ssr/ArrowLeft';
import {ArrowRightIcon} from '@phosphor-icons/react/dist/ssr/ArrowRight';
import {ArrowUpIcon} from '@phosphor-icons/react/dist/ssr/ArrowUp';
import {ArrowUpRightIcon} from '@phosphor-icons/react/dist/ssr/ArrowUpRight';
import {ArrowsClockwiseIcon} from '@phosphor-icons/react/dist/ssr/ArrowsClockwise';
import {ColumnsIcon} from '@phosphor-icons/react/dist/ssr/Columns';
import {DownloadSimpleIcon} from '@phosphor-icons/react/dist/ssr/DownloadSimple';
import {ListIcon} from '@phosphor-icons/react/dist/ssr/List';
import {MoonIcon} from '@phosphor-icons/react/dist/ssr/Moon';
import {PauseIcon} from '@phosphor-icons/react/dist/ssr/Pause';
import {PlayIcon} from '@phosphor-icons/react/dist/ssr/Play';
import {PlusIcon} from '@phosphor-icons/react/dist/ssr/Plus';
import {RowsIcon} from '@phosphor-icons/react/dist/ssr/Rows';
import {SquaresFourIcon} from '@phosphor-icons/react/dist/ssr/SquaresFour';
import {StopIcon} from '@phosphor-icons/react/dist/ssr/Stop';
import {SunIcon} from '@phosphor-icons/react/dist/ssr/Sun';
import {XIcon} from '@phosphor-icons/react/dist/ssr/X';

const icons = {
  apple: AppleLogoIcon, play: PlayIcon, pause: PauseIcon, stop: StopIcon,
  external: ArrowUpRightIcon, download: DownloadSimpleIcon, left: ArrowLeftIcon, right: ArrowRightIcon, up: ArrowUpIcon,
  close: XIcon, plus: PlusIcon, menu: ListIcon, panels: ColumnsIcon, tracks: RowsIcon, tidy: SquaresFourIcon,
  undo: ArrowBendUpLeftIcon, shuffle: ArrowsClockwiseIcon, sun: SunIcon, moon: MoonIcon,
};

export type IconName = keyof typeof icons;

// Render the selected weights once at build time. The interactive demo only needs SVG references.
export function ControlIcons(): React.ReactElement {
  return <svg width="0" height="0" aria-hidden="true" className="absolute">
    <defs>
      {Object.entries(icons).map(([name, Shape]) => {
        const filled = name === 'play' || name === 'pause' || name === 'stop' || name === 'apple';
        return <Shape key={name} id={'control-' + name} size={20} weight={filled ? 'fill' : 'bold'} />;
      })}
    </defs>
  </svg>;
}
