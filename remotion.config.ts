import {Config} from '@remotion/cli/config';
// The bundled headless shell hangs on "Waiting for root component" on this Mac; system Chrome works.
Config.setBrowserExecutable('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
Config.setChromeMode('chrome-for-testing');
