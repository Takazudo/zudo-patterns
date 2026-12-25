import { formatHex, formatHex8, parse } from 'culori';

/** A color in any common CSS notation as `#rrggbb` or `#rrggbbaa`, or null when it is no color. */
export function cssColorToHex(text: string): string | null {
  const color = parse(text.trim());
  if (!color) return null;
  return (color.alpha ?? 1) < 1 ? formatHex8(color) : formatHex(color);
}
