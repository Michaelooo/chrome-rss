import { useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './storage/db';

function applyResolvedTheme(resolved: 'light' | 'sepia' | 'dark' | 'classic') {
  const root = document.documentElement;
  root.classList.toggle('dark', resolved === 'dark');
  root.dataset.theme = resolved;
}

export function useTheme() {
  const theme = useLiveQuery(async () => (await db.settings.toCollection().first())?.theme ?? 'auto', []);
  useEffect(() => {
    if (!theme) return;
    if (theme === 'dark' || theme === 'light' || theme === 'sepia' || theme === 'classic') {
      applyResolvedTheme(theme);
      return;
    }
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => applyResolvedTheme(media.matches ? 'dark' : 'light');
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}
