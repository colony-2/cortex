import { useSyncExternalStore } from 'react';

const PHONE_GRAPH = '(max-width: 767px), (orientation: landscape) and (max-width: 1024px) and (max-height: 480px) and (pointer: coarse) and (hover: none)';
const media = () => window.matchMedia?.(PHONE_GRAPH);
const matches = () => media()?.matches ?? false;
function subscribe(listener: () => void) {
  const query = media();
  query?.addEventListener('change', listener);
  return () => query?.removeEventListener('change', listener);
}
export const usePhoneGraph = () => useSyncExternalStore(subscribe, matches);
