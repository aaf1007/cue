import type {StudioModel} from './assistant.ts';

export type Provider = StudioModel['provider'];
// "ready" means the CLI reports a login. A turn can still fail if that login has expired.
export type ProviderStatus = 'ready' | 'signed-out' | 'missing' | 'unknown';
export type ProviderAvailability = Record<Provider, ProviderStatus>;
