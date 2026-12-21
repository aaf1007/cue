// Test fixture for scripts/scan-overlay.mjs, never bundled by Studio: the editor's canvas (the Vlog
// composition plus the text overlay, with one text selected) registered as a composition, so the
// real outline and resize handles can be rendered to h264 and the scan shown to find them. Studio's
// own remotion/Root.tsx registers Vlog alone, and nothing under remotion/ imports this or src/.
import {registerRoot} from 'remotion';
import {ProbeRoot} from './Root.tsx';

registerRoot(ProbeRoot);
