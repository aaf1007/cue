import type {Icon, IconWeight} from '@phosphor-icons/react';
import React from 'react';

type Props = {size?: number; className?: string; weight?: IconWeight};

// Keep accessible names on the controls. Only the requested glyphs enter the desktop bundle.
export function glyph(Shape: Icon, defaultWeight?: IconWeight): React.FC<Props> {
  return function EditorIcon({size = 16, className, weight = defaultWeight ?? (size < 17 ? 'bold' : 'regular')}) {
    return <Shape size={size} weight={weight} className={className ? 'icon ' + className : 'icon'} aria-hidden="true"/>;
  };
}
