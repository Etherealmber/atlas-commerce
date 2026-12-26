import { useSyncExternalStore } from 'react';
import {
  getOfflineModeState,
  subscribeOfflineMode,
  type OfflineModeState,
} from './offlineMode';

/** Subscribe to the desktop/browser offline-mode state. */
export function useOfflineMode(): OfflineModeState {
  return useSyncExternalStore(subscribeOfflineMode, getOfflineModeState, getOfflineModeState);
}

/** True only on desktop when strict offline mode is active. */
export function useStrictOfflineMode(): boolean {
  return useOfflineMode().strictOffline;
}
