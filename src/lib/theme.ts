export type ThemeMode = 'light' | 'sepia' | 'dark';

const THEME_STORAGE_KEY = 'kaoyan_ui_theme';

export function getStoredTheme(): ThemeMode {
  try {
    const val = localStorage.getItem(THEME_STORAGE_KEY);
    if (val === 'light' || val === 'sepia' || val === 'dark') {
      return val;
    }
  } catch {
    // Ignore storage access errors
  }
  return 'light';
}

export function applyThemeMode(theme: ThemeMode): void {
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage access errors
  }
}
