// How loud a sound is along its length, for drawing it.
import {useEffect, useState} from 'react';

export const PEAKS = {rate: 1000, floorDb: -60}; // so many a second, each from this level (0) up to full scale (255)

export function peaksOf(channels: Float32Array[], rate: number): Uint8Array {
  const step = rate / PEAKS.rate;
  return Uint8Array.from({length: Math.ceil(channels[0].length / step)}, (_, i) => {
    let max = 0;
    for (const samples of channels) {
      for (let k = Math.round(i * step); k < (i + 1) * step && k < samples.length; k++) max = Math.max(max, Math.abs(samples[k]));
    }
    const db = 20 * Math.log10(max);
    return Math.min(255, Math.max(0, Math.round((1 - db / PEAKS.floorDb) * 255))); // silence is minus infinity: 0
  });
}

// Kept for the page's life: a sound's address never gets another sound.
const ready = new Map<string, Uint8Array>();
const coming = new Map<string, Promise<void>>();
function load(url: string): Promise<void> {
  const under = coming.get(url);
  if (under) return under;
  const loading = fetch(url)
    .then((answer) => (answer.ok ? answer.arrayBuffer() : Promise.reject(new Error(String(answer.status)))))
    .then((file) => new OfflineAudioContext(2, 1, 48_000).decodeAudioData(file))
    .then((audio) => void ready.set(url, peaksOf([0, 1].map((side) => audio.getChannelData(side)), audio.sampleRate)))
    .catch(() => {}) // drawn without it, and asked for again next time
    .finally(() => coming.delete(url));
  coming.set(url, loading);
  return loading;
}

export function usePeaks(url: string): Uint8Array | undefined {
  const [, drawAgain] = useState(0);
  useEffect(() => {
    if (ready.has(url)) return;
    let here = true;
    void load(url).then(() => here && drawAgain((n) => n + 1));
    return () => {
      here = false;
    };
  }, [url]);
  return ready.get(url);
}
