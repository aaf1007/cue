// Hand-authored descriptions for review. Neither name is part of the drawing language.
import type {MotionDesign} from './motionDesign.ts';

// Start the pen under the first word, sweep around the phrase, then flick the
// loose end past the right edge. Let the ink fade after the final word.
export const yellowLoop: MotionDesign = {
  version: 1,
  timing: {relativeTo: 'words', offset: 0, tail: 0.85},
  layers: [{
    color: '#FFDA26', width: 5,
    path: [
      ['M', 0.19, 0.99],
      ['C', -0.06, 0.94, -0.13, 0.39, 0.06, 0.13],
      ['C', 0.29, -0.14, 0.84, -0.11, 0.99, 0.19],
      ['C', 1.19, 0.62, 0.95, 0.97, 0.67, 1.01],
      ['C', 0.51, 1.07, 0.18, 1.08, 0.08, 0.91],
      ['Q', 0.5, 1.18, 1.09, 0.91],
    ],
    keys: [
      {at: 0, draw: 0, ease: 'inOut'},
      {at: 0.48, draw: 0.84, ease: 'out'},
      {at: 0.69, draw: 1},
      {at: 0.78, draw: 1, ease: 'in'},
      {at: 1, draw: 1, opacity: 0, y: 0.08},
    ],
  }],
};

// A coral zigzag under the words rebounds into three separate, drifting rays.
export const coralBurst: MotionDesign = {
  version: 1,
  timing: {relativeTo: 'caption', offset: 0.1, duration: 1.4},
  layers: [
    {
      color: '#FF685B', width: 6,
      path: [['M', -0.03, 0.9], ['L', 0.29, 1.03], ['L', 0.55, 0.9], ['L', 0.81, 1], ['L', 1.02, 0.85]],
      keys: [
        {at: 0, draw: 0, y: 0.18, ease: 'out'},
        {at: 0.32, draw: 1, y: -0.05},
        {at: 0.44, draw: 1},
        {at: 0.76, draw: 1, ease: 'in'},
        {at: 1, draw: 0, opacity: 0},
      ],
    },
    {
      color: '#FFC8A3', width: 4,
      path: [['M', 1.03, 0.59], ['L', 1.09, 0.26]],
      keys: [{at: 0, draw: 0}, {at: 0.18, draw: 0}, {at: 0.37, draw: 1}, {at: 1, draw: 1, x: 0.06, y: -0.32, opacity: 0}],
    },
    {
      color: '#FF685B', width: 5,
      path: [['M', 1.06, 0.75], ['Q', 1.12, 0.61, 1.18, 0.65]],
      keys: [{at: 0, draw: 0}, {at: 0.24, draw: 0}, {at: 0.45, draw: 1}, {at: 1, draw: 1, x: 0.12, y: -0.12, opacity: 0}],
    },
    {
      color: '#FFC8A3', width: 4,
      path: [['M', 1.05, 0.94], ['L', 1.13, 1.11]],
      keys: [{at: 0, draw: 0}, {at: 0.3, draw: 0}, {at: 0.5, draw: 1}, {at: 1, draw: 1, x: 0.07, y: 0.23, opacity: 0}],
    },
  ],
};
