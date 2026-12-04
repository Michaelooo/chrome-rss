import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './storage/db';

export function useTheme() {
  const theme = useLiveQuery(async () => (await db.settings.toCollection().first())?.theme ?? 'auto', []);
  useEffect(() => {
    if (!theme) return;
    if (theme !== 'auto') {
      document.documentElement.classList.toggle('dark', theme === 'dark');
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => document.documentElement.classList.toggle('dark', media.matches);
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}
