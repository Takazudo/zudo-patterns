import { describe, expect, it } from 'vitest';
import { cssColorToHex } from '../css-color.js';

describe('cssColorToHex', () => {
  it.each([
    ['#fff', '#ffffff'],
    ['#A1B2C380', '#a1b2c380'],
    [' tomato ', '#ff6347'],
    ['transparent', '#00000000'],
    ['rgb(10% 20% 30%)', '#1a334d'],
    ['rgba(1, 2, 3, 0.5)', '#01020380'],
    ['hsl(120deg 50% 50%)', '#40bf40'],
    ['hwb(120 20% 30%)', '#33b333'],
    ['oklch(0.7 0.15 150)', '#4cb86a'],
    ['oklch(0.7 0.4 30)', '#ff0000'],
    ['color(display-p3 0.2 0.5 0.7)', '#0082b7'],
  ])('writes %j as %s', (text, hex) => {
    expect(cssColorToHex(text)).toBe(hex);
  });

  it.each(['grenn', '', '#ggg', 'var(--main)', 'rgb(1,2)'])('finds no color in %j', (text) => {
    expect(cssColorToHex(text)).toBeNull();
  });
});
