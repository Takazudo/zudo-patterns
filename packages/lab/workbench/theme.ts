// Loaded in <head> before the styles, so the page never flashes in the wrong theme or with a sidebar that was hidden.
import { THEME_KEY, remember, sidebarHidden, storedTheme, type Theme } from './page-settings.ts';

function apply(theme: Theme): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="interface-theme"]'))
    input.checked = input.value === theme;
}

if (sidebarHidden()) document.documentElement.dataset.sidebar = 'hidden';
apply(storedTheme());
document.addEventListener('DOMContentLoaded', () => {
  apply(storedTheme());
  document.getElementById('theme-switch')?.addEventListener('change', (event) => {
    const theme = (event.target as HTMLInputElement).value as Theme;
    apply(theme);
    remember(THEME_KEY, theme);
  });
});
addEventListener('storage', (event) => {
  if (event.key === THEME_KEY) apply(storedTheme());
});
