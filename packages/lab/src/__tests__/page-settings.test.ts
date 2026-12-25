import { describe, expect, it } from 'vitest';
import { SIDEBAR_KEY, SIZE_KEY, THEME_KEY, remember, sidebarHidden, storedSize, storedTheme } from '../../workbench/page-settings.ts';

function storage() {
  const items = new Map<string, string>();
  const store = { getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => void items.set(key, value) };
  return () => store;
}
const blocked = () => {
  throw new Error('blocked');
};

describe('page settings', () => {
  it('are a dark page with a sidebar for a first visit', () => {
    for (const store of [storage(), blocked]) {
      expect(storedTheme(store)).toBe('dark');
      expect(sidebarHidden(store)).toBe(false);
      expect(storedSize(store)).toBeNull();
    }
  });
  it('keep an earlier choice', () => {
    const store = storage();
    for (const theme of ['system', 'light', 'dark']) {
      remember(THEME_KEY, theme, store);
      expect(storedTheme(store)).toBe(theme);
    }
    remember(SIDEBAR_KEY, 'hidden', store);
    remember(SIZE_KEY, '617', store);
    expect(sidebarHidden(store)).toBe(true);
    expect(storedSize(store)).toBe(617);
    remember(SIDEBAR_KEY, 'shown', store);
    expect(sidebarHidden(store)).toBe(false);
  });
  it('ignore damaged values and blocked storage', () => {
    const store = storage();
    remember(THEME_KEY, 'blue', store);
    expect(storedTheme(store)).toBe('dark');
    for (const size of ['', 'wide', '-3', 'Infinity']) {
      remember(SIZE_KEY, size, store);
      expect(storedSize(store)).toBeNull();
    }
    expect(() => remember(THEME_KEY, 'light', blocked)).not.toThrow();
  });
});
