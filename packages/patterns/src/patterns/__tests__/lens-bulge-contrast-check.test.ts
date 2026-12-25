/**
 * Regression test for lens-bulge-dots rim-dot contrast (pgen#3128).
 *
 * Before the fix the rim used `darken(base, t * 0.3)`, which at the rim (t≈1)
 * meant 70% darker — bright fg colors collapsed to near-black against a dark bg
 * (measured luminance range ~8.3, dots barely separable). The fix dims the rim
 * by at most 25% so dots stay visible on dark schemes while the center bulge
 * highlight is preserved.
 *
 * This guards against a regression by asserting that rim/dot pixels keep a
 * meaningful luminance contrast against the background on representative dark
 * AND light schemes.
 */
import { describe, it, expect } from 'vitest';
import { createCanvas } from 'canvas';
import { createRandom, type ColorScheme } from '@takazudo/zudo-patterns-sdk';
import { lensBulgeDots } from '../lens-bulge-dots.js';

const CATPPUCCIN_MOCHA: ColorScheme = {
  id: 'catppuccin-mocha',
  name: 'Catppuccin Mocha',
  palette: [
    '#45475a', '#f38ba8', '#a6e3a1', '#f9e2af',
    '#89b4fa', '#f5c2e7', '#94e2d5', '#a6adc8',
  ],
};

const TOKYO_NIGHT: ColorScheme = {
  id: 'tokyonight',
  name: 'TokyoNight',
  palette: [
    '#15161e', '#f7768e', '#9ece6a', '#e0af68',
    '#7aa2f7', '#bb9af7', '#7dcfff', '#a9b1d6',
  ],
};

const CATPPUCCIN_LATTE: ColorScheme = {
  id: 'catppuccin-latte',
  name: 'Catppuccin Latte',
  palette: [
    '#5c5f77', '#d20f39', '#40a02b', '#df8e1d',
    '#1e66f5', '#ea76cb', '#179299', '#acb0be',
  ],
};

const GRUVBOX_LIGHT: ColorScheme = {
  id: 'gruvbox-light',
  name: 'Gruvbox Light',
  palette: [
    '#fbf1c7', '#cc241d', '#98971a', '#d79921',
    '#458588', '#b16286', '#689d6a', '#7c6f64',
  ],
};

function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [
    parseInt(h.slice(0, 2), 16),
    parseInt(h.slice(2, 4), 16),
    parseInt(h.slice(4, 6), 16),
  ];
}

function relativeLuminance(r: number, g: number, b: number): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastRatio(l1: number, l2: number): number {
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

/** Mean WCAG contrast ratio of every non-bg pixel vs the scheme background. */
function meanDotContrast(scheme: ColorScheme, width = 200, height = 200): number {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
  lensBulgeDots.generate(ctx, {
    width,
    height,
    rand: createRandom(12345),
    colorScheme: scheme,
  });

  const data = (ctx.getImageData(0, 0, width, height).data as unknown) as Uint8ClampedArray;
  const [bgR, bgG, bgB] = hexToRgb(scheme.palette[0]);
  const bgLum = relativeLuminance(bgR, bgG, bgB);

  let sumContrast = 0;
  let diffCount = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    if (r === bgR && g === bgG && b === bgB) continue;
    sumContrast += contrastRatio(bgLum, relativeLuminance(r, g, b));
    diffCount++;
  }
  return diffCount > 0 ? sumContrast / diffCount : 1;
}

describe('lens-bulge-dots rim-dot contrast (#3128)', () => {
  it('keeps dots visible on Catppuccin Mocha (dark)', () => {
    // Pre-fix this scheme was the reported failure case; dots are now clearly
    // separated from the dark bg.
    expect(meanDotContrast(CATPPUCCIN_MOCHA)).toBeGreaterThan(1.3);
  });

  it('keeps dots visible on TokyoNight (dark)', () => {
    expect(meanDotContrast(TOKYO_NIGHT)).toBeGreaterThan(1.3);
  });

  it('still renders with contrast on Catppuccin Latte (light)', () => {
    // Latte fg colors are naturally close in luminance to the bg, so the bar is
    // 1.2 here (not 1.3) — a property of the palette, not the fix.
    expect(meanDotContrast(CATPPUCCIN_LATTE)).toBeGreaterThan(1.2);
  });

  it('still renders with contrast on Gruvbox Light (light)', () => {
    expect(meanDotContrast(GRUVBOX_LIGHT)).toBeGreaterThan(1.3);
  });

  it('renders non-empty on a dark scheme', () => {
    const canvas = createCanvas(200, 200);
    const ctx = canvas.getContext('2d') as unknown as CanvasRenderingContext2D;
    lensBulgeDots.generate(ctx, {
      width: 200,
      height: 200,
      rand: createRandom(12345),
      colorScheme: CATPPUCCIN_MOCHA,
    });
    const data = (ctx.getImageData(0, 0, 200, 200).data as unknown) as Uint8ClampedArray;
    const r0 = data[0], g0 = data[1], b0 = data[2];
    let diffFound = false;
    for (let i = 4; i < data.length; i += 4) {
      if (data[i] !== r0 || data[i + 1] !== g0 || data[i + 2] !== b0) {
        diffFound = true;
        break;
      }
    }
    expect(diffFound).toBe(true);
  });
});
