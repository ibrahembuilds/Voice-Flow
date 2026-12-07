import type { VoiceFlowApi } from '../../electron/preload';

declare global {
  interface Window {
    vf: VoiceFlowApi;
  }
}
export {};
