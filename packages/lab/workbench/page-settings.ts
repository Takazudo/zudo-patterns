/** Choices about the page itself, kept in this browser. `theme.ts` reads them before the first paint. */

export const THEME_KEY = 'pattern-lab-theme';
export const SIDEBAR_KEY = 'pattern-lab-sidebar';
export const SIZE_KEY = 'pattern-lab-thumbnail-size';

const THEMES = ['system', 'light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

/** `localStorage` itself throws when the browser blocks storage, so it is passed as a function. */
type GetStorage = () => Pick<Storage, 'getItem' | 'setItem'>;
const browserStorage: GetStorage = () => localStorage;

function read(key: string, getStorage: GetStorage): string | null {
  try {
    return getStorage().getItem(key);
  } catch {
    return null;
  }
}

/** When storage is blocked, a choice lasts until the page closes. */
export function remember(key: string, value: string, getStorage = browserStorage): void {
  try {
    getStorage().setItem(key, value);
  } catch {
    // Nothing to do, see above.
  }
}

export function storedTheme(getStorage = browserStorage): Theme {
  const value = read(THEME_KEY, getStorage);
  return THEMES.find((theme) => theme === value) ?? 'dark';
}

export const sidebarHidden = (getStorage = browserStorage): boolean => read(SIDEBAR_KEY, getStorage) === 'hidden';

/** The wanted width of a thumbnail, or null when nobody chose one. */
export function storedSize(getStorage = browserStorage): number | null {
  const value = Number(read(SIZE_KEY, getStorage));
  return Number.isFinite(value) && value > 0 ? value : null;
}
