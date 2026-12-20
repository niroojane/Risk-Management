import { useEffect } from 'react';
import { useAssetNamesStore } from '@/store/assetNamesStore';

/** Full name of each ticker among `labels` (looked up once, then cached in the browser) */
export const useAssetNames = (labels: string[]): Record<string, string | null> => {
  const names = useAssetNamesStore((s) => s.names);
  const request = useAssetNamesStore((s) => s.request);
  const key = labels.join('\u0000');
  useEffect(() => {
    if (key) request(key.split('\u0000'));
  }, [key, request]);
  return names;
};
