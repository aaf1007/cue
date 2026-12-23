// One cold Remotion build on its own thread. Started by bundle.ts, and the only server file that loads
// the bundler. A failed build is thrown, which reaches bundle.ts as the worker's error.
import {workerData} from 'node:worker_threads';
import {bundle} from '@remotion/bundler';

const {entryPoint, outDir}: {entryPoint: string; outDir: string} = workerData;
// We reuse the finished bundle. A second webpack cache costs hundreds
// of MB even when the user renders only one short video.
await bundle({entryPoint, outDir, enableCaching: false});
process.exit(); // ends this thread only, along with anything the bundler left open
