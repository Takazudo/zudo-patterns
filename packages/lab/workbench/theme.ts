// Loaded in <head> before the styles, so the page never flashes in the wrong theme.
const KEY = 'pattern-lab-theme';
const THEMES = ['system', 'light', 'dark'];

function stored(): string {
  try {
    const value = localStorage.getItem(KEY) ?? 'system';
    return THEMES.includes(value) ? value : 'system';
  } catch {
    return 'system';
  }
}

function apply(theme: string): void {
  if (theme === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  for (const input of document.querySelectorAll<HTMLInputElement>('input[name="interface-theme"]'))
    input.checked = input.value === theme;
}

apply(stored());
document.addEventListener('DOMContentLoaded', () => {
  apply(stored());
  document.getElementById('theme-switch')?.addEventListener('change', (event) => {
    const theme = (event.target as HTMLInputElement).value;
    apply(theme);
    try {
      localStorage.setItem(KEY, theme);
    } catch {
      // Storage can be blocked. The choice then lasts until the page closes.
    }
  });
});
addEventListener('storage', (event) => {
  if (event.key === KEY) apply(stored());
});
