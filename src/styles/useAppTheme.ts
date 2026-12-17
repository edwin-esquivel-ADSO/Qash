import { useMemo } from 'react';
import { useQash } from '../context/QashProvider';
import { getThemeColors, type ThemeColors } from './theme';

export function useAppTheme(): {
  colors: ThemeColors;
  isDark: boolean;
  toggleTheme: () => void;
} {
  const { profile, setThemeMode } = useQash();
  const mode = profile.tema ?? 'claro';

  return useMemo(
    () => ({
      colors: getThemeColors(mode),
      isDark: mode === 'oscuro',
      toggleTheme: () => setThemeMode(mode === 'oscuro' ? 'claro' : 'oscuro'),
    }),
    [mode, setThemeMode],
  );
}
