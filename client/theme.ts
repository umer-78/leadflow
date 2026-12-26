import { useEffect, useState } from 'react';

/** Light, dark, or whatever the computer is set to. Kept in this browser only. */
export type Theme = 'system' | 'light' | 'dark';
const KEY = 'leadflow-theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');

function read(): Theme {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

const apply = (theme: Theme) => {
  document.documentElement.dataset.theme = theme === 'system' ? (media.matches ? 'dark' : 'light') : theme;
};
// Before the first paint, so a dark screen never flashes white.
apply(read());

export function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState(read);
  useEffect(() => {
    apply(theme);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      /* private window: the choice lasts until the page closes */
    }
    const on = () => apply(theme);
    media.addEventListener('change', on);
    return () => media.removeEventListener('change', on);
  }, [theme]);
  return [theme, setTheme];
}
