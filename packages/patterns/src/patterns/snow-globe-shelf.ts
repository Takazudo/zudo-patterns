import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'globeSize', label: 'Globe Size', min: 0.8, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'worlds', label: 'Different Worlds', min: 4, max: 12, step: 1, defaultValue: 12 },
  { type: 'slider', key: 'flurry', label: 'Snow Flurry', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** Distance between shelves and width of one group of things, as shares of the canvas's short side. */
const SHELF = 0.5;
const SLOT = 0.37;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const modulo = (value: number, by: number) => ((value % by) + by) % by;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  for (const [x, y] of points) ctx.lineTo(x, y);
  ctx.closePath();
  ctx.fill();
}

function box(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

function shape(ctx: Ctx, color: string, trace: () => void) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace();
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, trace: () => void) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
}

/** Colours of one little world. */
interface World {
  sky: string;
  far: string;
  mid: string;
  snow: string;
  shade: string;
  ink: string;
  pale: string;
  lamp: string;
  red: string;
  wood: string;
  leaf: string;
  /** Any colour of the palette that shows on the sky. */
  accent: string;
  accent2: string;
}

// ── Parts that several worlds share. The glass is a circle of radius 1. ─────

function fir(ctx: Ctx, x: number, y: number, h: number, color: string, snow: string | undefined, trunk: string) {
  box(ctx, trunk, x - h * 0.045, y - h * 0.12, h * 0.09, h * 0.14);
  for (const [base, top, half] of [[0.1, 0.52, 0.3], [0.34, 0.76, 0.24], [0.58, 1, 0.17]]) {
    shape(ctx, color, () => {
      ctx.moveTo(x, y - top * h);
      ctx.quadraticCurveTo(x + half * h * 0.35, y - mix(base, top, 0.4) * h, x + half * h, y - base * h);
      ctx.quadraticCurveTo(x, y - (base - 0.05) * h, x - half * h, y - base * h);
      ctx.quadraticCurveTo(x - half * h * 0.35, y - mix(base, top, 0.4) * h, x, y - top * h);
    });
    if (!snow) continue;
    shape(ctx, snow, () => {
      ctx.moveTo(x, y - top * h);
      ctx.quadraticCurveTo(x - half * h * 0.35, y - mix(base, top, 0.4) * h, x - half * h, y - base * h);
      ctx.quadraticCurveTo(x - half * h * 0.45, y - (base + 0.05) * h, x - half * h * 0.3, y - (base + 0.07) * h);
      ctx.quadraticCurveTo(x - half * h * 0.12, y - mix(base, top, 0.55) * h, x, y - top * h);
    });
  }
}

function hills(ctx: Ctx, color: string, y: number, a: number, b: number) {
  shape(ctx, color, () => {
    ctx.moveTo(-1.1, 1);
    ctx.lineTo(-1.1, y + 0.05);
    ctx.bezierCurveTo(-0.7, y - a, -0.45, y - a, -0.1, y + 0.02);
    ctx.bezierCurveTo(0.2, y - b, 0.6, y - b, 1.1, y + 0.08);
    ctx.lineTo(1.1, 1);
  });
}

function snowGround(ctx: Ctx, w: World, y = 0.42) {
  shape(ctx, w.snow, () => {
    ctx.moveTo(-1.1, 1.1);
    ctx.lineTo(-1.1, y + 0.06);
    ctx.bezierCurveTo(-0.6, y - 0.07, -0.3, y + 0.05, 0.1, y);
    ctx.bezierCurveTo(0.5, y - 0.06, 0.8, y + 0.02, 1.1, y + 0.05);
    ctx.lineTo(1.1, 1.1);
  });
  shape(ctx, w.shade, () => {
    ctx.moveTo(-1.1, 1.1);
    ctx.lineTo(-1.1, y + 0.3);
    ctx.bezierCurveTo(-0.5, y + 0.12, -0.1, y + 0.34, 0.3, y + 0.24);
    ctx.bezierCurveTo(0.7, y + 0.16, 0.9, y + 0.2, 1.1, y + 0.22);
    ctx.lineTo(1.1, 1.1);
  });
}

function seaBand(ctx: Ctx, color: string, y: number, wave: number, shift: number) {
  shape(ctx, color, () => {
    ctx.moveTo(-1.2, 1.1);
    ctx.lineTo(-1.2 + shift, y);
    for (let x = -1.2 + shift; x < 1.2; x += 0.24) ctx.bezierCurveTo(x + 0.06, y + wave, x + 0.18, y + wave, x + 0.24, y);
    ctx.lineTo(1.3, 1.1);
  });
}

function house(ctx: Ctx, w: World, x: number, y: number, wide: number, high: number, wall: string, roof: string) {
  box(ctx, wall, x - wide / 2, y - high, wide, high + 0.03);
  const peak = y - high - wide * 0.52;
  poly(ctx, wall, [[x - wide / 2, y - high], [x, peak], [x + wide / 2, y - high]]);
  line(ctx, roof, wide * 0.13, () => {
    ctx.moveTo(x - wide * 0.6, y - high + wide * 0.08);
    ctx.lineTo(x, peak);
    ctx.lineTo(x + wide * 0.6, y - high + wide * 0.08);
  });
  line(ctx, w.snow, wide * 0.1, () => {
    ctx.moveTo(x - wide * 0.57, y - high);
    ctx.lineTo(x, peak - wide * 0.07);
    ctx.lineTo(x + wide * 0.57, y - high);
  });
}

type Scene = (ctx: Ctx, w: World) => void;

const cabin: Scene = (ctx, w) => {
  disc(ctx, w.pale, 0.5, -0.56, 0.13);
  disc(ctx, w.sky, 0.56, -0.6, 0.11);
  hills(ctx, w.far, 0.2, 0.3, 0.42);
  for (const [x, h] of [[-0.82, 0.5], [-0.42, 0.42], [0.42, 0.46], [0.86, 0.52]]) fir(ctx, x, 0.34, h, w.mid, undefined, w.mid);
  snowGround(ctx, w, 0.36);
  // Smoke, chimney, log walls, roof with a thick cover of snow.
  for (const [x, y, r] of [[0.26, -0.47, 0.055], [0.33, -0.58, 0.07], [0.27, -0.71, 0.085]]) disc(ctx, w.shade, x, y, r);
  box(ctx, w.red, 0.16, -0.38, 0.13, 0.26);
  box(ctx, w.wood, -0.36, -0.06, 0.72, 0.5);
  poly(ctx, w.wood, [[-0.36, -0.04], [0, -0.38], [0.36, -0.04]]);
  line(ctx, lerpColor(w.wood, w.ink, 0.4), 0.02, () => {
    for (let i = 0; i < 5; i++) {
      ctx.moveTo(-0.35, 0.02 + i * 0.09);
      ctx.lineTo(0.35, 0.02 + i * 0.09);
    }
  });
  line(ctx, w.snow, 0.15, () => {
    ctx.moveTo(-0.47, 0.0);
    ctx.lineTo(0, -0.42);
    ctx.lineTo(0.47, 0.0);
  });
  line(ctx, w.shade, 0.03, () => {
    ctx.moveTo(-0.47, 0.07);
    ctx.lineTo(0, -0.345);
    ctx.lineTo(0.47, 0.07);
  });
  box(ctx, w.ink, -0.085, 0.13, 0.17, 0.32, 0.02);
  box(ctx, w.red, -0.062, 0.155, 0.124, 0.3, 0.02);
  for (const x of [-0.29, 0.14]) {
    box(ctx, w.ink, x, 0.1, 0.15, 0.16);
    box(ctx, w.lamp, x + 0.018, 0.118, 0.05, 0.124);
    box(ctx, w.lamp, x + 0.082, 0.118, 0.05, 0.124);
  }
  disc(ctx, w.lamp, 0, -0.14, 0.055);
  shape(ctx, w.shade, () => {
    ctx.moveTo(-0.08, 0.44);
    ctx.quadraticCurveTo(0.02, 0.6, -0.2, 0.9);
    ctx.lineTo(0.22, 0.9);
    ctx.quadraticCurveTo(0.24, 0.6, 0.08, 0.44);
  });
  fir(ctx, -0.6, 0.56, 0.82, w.leaf, w.snow, w.wood);
  fir(ctx, 0.66, 0.54, 0.64, w.leaf, w.snow, w.wood);
};

const lighthouse: Scene = (ctx, w) => {
  poly(ctx, lerpColor(w.sky, w.lamp, 0.55), [[0.02, -0.5], [-1.2, -0.86], [-1.2, -0.36]]);
  poly(ctx, lerpColor(w.sky, w.lamp, 0.55), [[0.02, -0.5], [1.2, -0.78], [1.2, -0.42]]);
  seaBand(ctx, w.far, 0.16, 0.05, 0);
  shape(ctx, w.ink, () => {
    ctx.moveTo(-0.62, 0.6);
    ctx.lineTo(-0.46, 0.26);
    ctx.lineTo(-0.3, 0.2);
    ctx.lineTo(-0.2, 0.08);
    ctx.lineTo(0.24, 0.06);
    ctx.lineTo(0.36, 0.22);
    ctx.lineTo(0.52, 0.27);
    ctx.lineTo(0.7, 0.6);
  });
  poly(ctx, lerpColor(w.ink, w.pale, 0.28), [[-0.3, 0.2], [-0.2, 0.08], [0.0, 0.08], [-0.06, 0.34], [-0.26, 0.5]]);
  poly(ctx, lerpColor(w.ink, w.pale, 0.28), [[0.24, 0.06], [0.36, 0.22], [0.3, 0.5], [0.16, 0.3]]);
  house(ctx, w, 0.34, 0.2, 0.22, 0.14, w.pale, w.accent);
  // Tower with stripes that follow its taper.
  const half = (y: number) => mix(0.17, 0.095, (0.1 - y) / 0.52);
  for (let i = 0; i < 5; i++) {
    const [a, b] = [0.1 - i * 0.104, 0.1 - (i + 1) * 0.104];
    poly(ctx, i % 2 ? w.pale : w.red, [[-half(a), a], [half(a), a], [half(b), b], [-half(b), b]]);
  }
  poly(ctx, withAlpha(w.ink, 0.18), [[0.05, 0.1], [0.17, 0.1], [0.095, -0.42], [0.03, -0.42]]);
  box(ctx, w.ink, -0.14, -0.45, 0.28, 0.045);
  box(ctx, w.lamp, -0.08, -0.57, 0.16, 0.12);
  line(ctx, w.ink, 0.018, () => {
    for (const x of [-0.08, 0, 0.08]) {
      ctx.moveTo(x, -0.57);
      ctx.lineTo(x, -0.45);
    }
  });
  shape(ctx, w.red, () => {
    ctx.moveTo(-0.12, -0.565);
    ctx.quadraticCurveTo(-0.08, -0.69, 0, -0.7);
    ctx.quadraticCurveTo(0.08, -0.69, 0.12, -0.565);
  });
  line(ctx, w.red, 0.02, () => {
    ctx.moveTo(0, -0.7);
    ctx.lineTo(0, -0.77);
  });
  box(ctx, w.ink, -0.035, 0.0, 0.07, 0.1, 0.03);
  seaBand(ctx, w.snow, 0.41, 0.06, 0.09);
  seaBand(ctx, w.mid, 0.45, 0.06, 0.09);
  seaBand(ctx, w.snow, 0.58, 0.06, -0.04);
  seaBand(ctx, w.accent2, 0.62, 0.06, -0.04);
  line(ctx, w.pale, 0.028, () => {
    for (const [x, y, s] of [[-0.55, -0.14, 0.1], [0.55, -0.12, 0.08]]) {
      ctx.moveTo(x - s, y - s * 0.3);
      ctx.quadraticCurveTo(x - s * 0.4, y - s * 0.7, x, y);
      ctx.quadraticCurveTo(x + s * 0.4, y - s * 0.7, x + s, y - s * 0.3);
    }
  });
};

const whale: Scene = (ctx, w) => {
  disc(ctx, w.lamp, 0.42, -0.5, 0.2);
  seaBand(ctx, w.far, 0.16, 0.06, 0.05);
  const skin = w.accent;
  // Spout
  line(ctx, w.pale, 0.05, () => {
    ctx.moveTo(-0.3, -0.24);
    ctx.bezierCurveTo(-0.3, -0.5, -0.36, -0.62, -0.52, -0.52);
    ctx.moveTo(-0.29, -0.24);
    ctx.bezierCurveTo(-0.29, -0.52, -0.2, -0.66, -0.07, -0.53);
    ctx.moveTo(-0.295, -0.26);
    ctx.lineTo(-0.295, -0.6);
  });
  shape(ctx, skin, () => {
    ctx.moveTo(-0.78, 0.34);
    ctx.bezierCurveTo(-0.8, -0.06, -0.52, -0.24, -0.22, -0.22);
    ctx.bezierCurveTo(0.16, -0.2, 0.32, 0.14, 0.5, 0.02);
    ctx.bezierCurveTo(0.58, -0.04, 0.56, -0.16, 0.52, -0.24);
    ctx.bezierCurveTo(0.42, -0.25, 0.32, -0.32, 0.29, -0.44);
    ctx.bezierCurveTo(0.42, -0.45, 0.52, -0.4, 0.58, -0.32);
    ctx.bezierCurveTo(0.62, -0.42, 0.74, -0.49, 0.87, -0.46);
    ctx.bezierCurveTo(0.84, -0.32, 0.76, -0.25, 0.66, -0.22);
    ctx.bezierCurveTo(0.76, 0.1, 0.56, 0.62, -0.1, 0.66);
    ctx.bezierCurveTo(-0.6, 0.68, -0.78, 0.6, -0.78, 0.34);
  });
  shape(ctx, w.pale, () => {
    ctx.moveTo(-0.775, 0.28);
    ctx.bezierCurveTo(-0.5, 0.36, -0.3, 0.32, -0.12, 0.22);
    ctx.bezierCurveTo(-0.02, 0.4, 0.1, 0.5, 0.2, 0.7);
    ctx.lineTo(-0.7, 0.7);
  });
  line(ctx, lerpColor(w.pale, skin, 0.6), 0.02, () => {
    for (let i = 0; i < 5; i++) {
      ctx.moveTo(-0.7 + i * 0.12, 0.345 + (i < 3 ? i * 0.006 : -0.02));
      ctx.quadraticCurveTo(-0.62 + i * 0.12, 0.48, -0.5 + i * 0.13, 0.62);
    }
  });
  const dark = contrastingColor(skin, [w.ink, w.pale], 1.8);
  disc(ctx, dark, -0.45, 0.13, 0.036);
  line(ctx, dark, 0.022, () => {
    ctx.moveTo(-0.52, 0.04);
    ctx.quadraticCurveTo(-0.45, 0.01, -0.39, 0.05);
  });
  shape(ctx, lerpColor(skin, w.ink, 0.25), () => {
    ctx.moveTo(-0.16, 0.24);
    ctx.quadraticCurveTo(0.1, 0.3, 0.2, 0.56);
    ctx.quadraticCurveTo(-0.08, 0.56, -0.16, 0.24);
  });
  seaBand(ctx, w.snow, 0.4, 0.07, 0.0);
  seaBand(ctx, w.mid, 0.45, 0.07, 0.0);
  seaBand(ctx, w.snow, 0.6, 0.07, 0.12);
  seaBand(ctx, w.accent2, 0.64, 0.07, 0.12);
};

const skater: Scene = (ctx, w) => {
  hills(ctx, w.far, 0.14, 0.2, 0.32);
  for (const [x, h] of [[-0.86, 0.62], [-0.58, 0.5], [0.56, 0.44], [0.8, 0.66]]) fir(ctx, x, 0.3, h, w.leaf, w.snow, w.wood);
  snowGround(ctx, w, 0.26);
  disc(ctx, lerpColor(w.mid, w.pale, 0.35), 0, 0.52, 0.78, 0.2);
  line(ctx, w.pale, 0.02, () => {
    ctx.ellipse(-0.04, 0.53, 0.5, 0.1, 0, 0.3, 2.6);
    ctx.moveTo(0.5, 0.45);
    ctx.quadraticCurveTo(0.2, 0.4, 0.02, 0.5);
  });
  // Skater on one leg, leaning forward.
  const skin = lerpColor(w.wood, w.pale, 0.55);
  const coat = w.red;
  line(ctx, w.ink, 0.085, () => {
    ctx.moveTo(-0.02, 0.1);
    ctx.quadraticCurveTo(-0.14, 0.04, -0.48, -0.08);
  });
  line(ctx, w.ink, 0.085, () => {
    ctx.moveTo(0.02, 0.1);
    ctx.quadraticCurveTo(0.09, 0.26, 0.03, 0.44);
  });
  line(ctx, w.pale, 0.09, () => {
    ctx.moveTo(-0.44, -0.07);
    ctx.lineTo(-0.52, -0.095);
    ctx.moveTo(0.035, 0.4);
    ctx.lineTo(0.07, 0.445);
  });
  line(ctx, w.ink, 0.024, () => {
    ctx.moveTo(-0.61, -0.21);
    ctx.lineTo(-0.57, -0.03);
    ctx.moveTo(-0.06, 0.51);
    ctx.lineTo(0.17, 0.51);
  });
  line(ctx, coat, 0.075, () => {
    ctx.moveTo(0.14, -0.2);
    ctx.quadraticCurveTo(0.34, -0.16, 0.52, -0.3);
    ctx.moveTo(0.12, -0.2);
    ctx.quadraticCurveTo(-0.04, -0.3, -0.24, -0.34);
  });
  disc(ctx, skin, 0.55, -0.32, 0.045);
  disc(ctx, skin, -0.28, -0.35, 0.045);
  shape(ctx, coat, () => {
    ctx.moveTo(0.05, -0.24);
    ctx.quadraticCurveTo(0.16, -0.3, 0.23, -0.2);
    ctx.quadraticCurveTo(0.19, -0.06, 0.12, 0.05);
    ctx.quadraticCurveTo(0.17, 0.14, 0.13, 0.23);
    ctx.quadraticCurveTo(-0.08, 0.26, -0.26, 0.06);
    ctx.quadraticCurveTo(-0.08, 0.02, 0.0, -0.04);
  });
  line(ctx, w.snow, 0.045, () => {
    ctx.moveTo(-0.25, 0.08);
    ctx.quadraticCurveTo(-0.08, 0.25, 0.12, 0.235);
  });
  line(ctx, w.lamp, 0.07, () => {
    ctx.moveTo(0.2, -0.25);
    ctx.lineTo(0.1, -0.27);
    ctx.bezierCurveTo(-0.02, -0.38, -0.12, -0.28, -0.24, -0.46);
  });
  disc(ctx, skin, 0.2, -0.38, 0.105);
  shape(ctx, w.ink, () => {
    ctx.moveTo(0.29, -0.44);
    ctx.quadraticCurveTo(0.24, -0.53, 0.12, -0.48);
    ctx.quadraticCurveTo(0.06, -0.4, 0.1, -0.29);
    ctx.quadraticCurveTo(0.17, -0.34, 0.16, -0.42);
  });
  shape(ctx, w.accent2, () => {
    ctx.moveTo(0.09, -0.42);
    ctx.bezierCurveTo(0.04, -0.6, 0.3, -0.62, 0.31, -0.45);
  });
  disc(ctx, w.pale, 0.15, -0.6, 0.045);
};

const rocket: Scene = (ctx, w) => {
  for (const [x, y, r] of [[-0.62, -0.42, 0.03], [-0.36, -0.7, 0.022], [0.32, -0.76, 0.03], [0.68, -0.1, 0.025], [-0.75, 0.0, 0.022], [0.42, -0.02, 0.016], [-0.4, -0.12, 0.018]]) {
    shape(ctx, w.pale, () => {
      for (let i = 0; i < 8; i++) ctx.lineTo(x + Math.cos((i / 8) * TAU) * r * (i % 2 ? 0.6 : 1.9), y + Math.sin((i / 8) * TAU) * r * (i % 2 ? 0.6 : 1.9));
    });
  }
  disc(ctx, w.accent2, 0.56, -0.46, 0.17);
  disc(ctx, lerpColor(w.accent2, w.ink, 0.25), 0.6, -0.42, 0.12);
  disc(ctx, w.accent2, 0.55, -0.47, 0.12);
  line(ctx, w.lamp, 0.035, () => ctx.ellipse(0.56, -0.46, 0.29, 0.07, -0.35, -0.42, Math.PI + 0.42));
  const ground = w.snow;
  shape(ctx, ground, () => {
    ctx.moveTo(-1.1, 1.1);
    ctx.lineTo(-1.1, 0.5);
    ctx.quadraticCurveTo(0, 0.3, 1.1, 0.5);
    ctx.lineTo(1.1, 1.1);
  });
  for (const [x, y, r] of [[-0.55, 0.58, 0.12], [0.6, 0.56, 0.14], [0.22, 0.78, 0.1], [-0.2, 0.74, 0.07]]) {
    disc(ctx, w.shade, x, y, r, r * 0.42);
    disc(ctx, lerpColor(w.shade, w.ink, 0.25), x, y + r * 0.07, r * 0.76, r * 0.28);
  }
  // Fire and smoke
  for (const [x, y, r] of [[-0.3, 0.45, 0.13], [0.3, 0.45, 0.13], [-0.14, 0.48, 0.15], [0.14, 0.48, 0.15], [0.44, 0.49, 0.08], [-0.44, 0.49, 0.08]]) disc(ctx, w.shade, x, y, r);
  for (const [x, y, r] of [[-0.3, 0.42, 0.1], [0.3, 0.42, 0.1], [-0.12, 0.44, 0.12], [0.13, 0.44, 0.12]]) disc(ctx, w.pale, x, y, r);
  for (const [color, s] of [[w.red, 1], [w.lamp, 0.62]] as const) {
    shape(ctx, color, () => {
      ctx.moveTo(-0.11 * s, 0.16);
      ctx.quadraticCurveTo(-0.16 * s, 0.34, 0, 0.16 + 0.34 * s);
      ctx.quadraticCurveTo(0.16 * s, 0.34, 0.11 * s, 0.16);
    });
  }
  for (const side of [-1, 1]) {
    shape(ctx, w.red, () => {
      ctx.moveTo(side * 0.15, -0.12);
      ctx.quadraticCurveTo(side * 0.36, 0.0, side * 0.34, 0.26);
      ctx.quadraticCurveTo(side * 0.24, 0.14, side * 0.13, 0.14);
    });
  }
  box(ctx, w.ink, -0.1, 0.12, 0.2, 0.06, 0.02);
  const hull = () => {
    ctx.moveTo(0, -0.74);
    ctx.bezierCurveTo(0.24, -0.5, 0.24, -0.1, 0.14, 0.14);
    ctx.lineTo(-0.14, 0.14);
    ctx.bezierCurveTo(-0.24, -0.1, -0.24, -0.5, 0, -0.74);
  };
  shape(ctx, w.pale, hull);
  ctx.save();
  ctx.beginPath();
  hull();
  ctx.clip();
  box(ctx, w.red, -0.4, -0.8, 0.8, 0.32);
  box(ctx, w.accent, -0.4, 0.0, 0.8, 0.07);
  box(ctx, withAlpha(w.ink, 0.16), 0.07, -0.8, 0.3, 1);
  ctx.restore();
  disc(ctx, w.ink, 0, -0.27, 0.105);
  disc(ctx, w.mid, 0, -0.27, 0.075);
  disc(ctx, w.pale, -0.025, -0.295, 0.024);
  line(ctx, w.ink, 0.035, () => {
    ctx.moveTo(0, -0.02);
    ctx.lineTo(0, 0.2);
  });
};

const deer: Scene = (ctx, w) => {
  disc(ctx, w.lamp, -0.36, -0.4, 0.26);
  hills(ctx, w.far, 0.24, 0.24, 0.2);
  for (const [x, h] of [[-0.9, 0.8], [-0.62, 0.6], [0.52, 0.6], [0.84, 0.86]]) fir(ctx, x, 0.4, h, w.mid, undefined, w.mid);
  snowGround(ctx, w, 0.38);
  const coat = w.wood;
  const dark = lerpColor(coat, w.ink, 0.45);
  // Far legs, body, near legs, neck and head.
  for (const [x, lean, color] of [[-0.2, -0.03, dark], [0.2, 0.05, dark], [-0.3, 0.02, coat], [0.12, -0.02, coat]] as const) {
    shape(ctx, color, () => {
      ctx.moveTo(x - 0.06, 0.05);
      ctx.quadraticCurveTo(x - 0.015 + lean, 0.24, x - 0.03 + lean, 0.5);
      ctx.lineTo(x + 0.03 + lean, 0.5);
      ctx.quadraticCurveTo(x + 0.045 + lean, 0.24, x + 0.08, 0.05);
    });
    box(ctx, w.ink, x - 0.036 + lean, 0.47, 0.075, 0.045, 0.01);
  }
  shape(ctx, coat, () => {
    ctx.moveTo(-0.37, -0.04);
    ctx.bezierCurveTo(-0.32, -0.15, -0.1, -0.1, 0.04, -0.13);
    ctx.bezierCurveTo(0.13, -0.22, 0.15, -0.36, 0.19, -0.46);
    ctx.lineTo(0.31, -0.38);
    ctx.bezierCurveTo(0.3, -0.24, 0.31, -0.08, 0.24, 0.05);
    ctx.bezierCurveTo(0.16, 0.16, -0.06, 0.13, -0.18, 0.14);
    ctx.bezierCurveTo(-0.32, 0.17, -0.42, 0.1, -0.37, -0.04);
  });
  shape(ctx, w.pale, () => {
    ctx.moveTo(0.3, -0.33);
    ctx.quadraticCurveTo(0.3, -0.12, 0.24, 0.04);
    ctx.quadraticCurveTo(0.18, -0.06, 0.24, -0.32);
  });
  disc(ctx, w.pale, -0.38, 0.0, 0.045, 0.07, 0.4);
  for (const [x, y] of [[-0.24, -0.04], [-0.15, 0.0], [-0.2, 0.05], [-0.07, -0.04], [-0.1, 0.06]]) disc(ctx, w.pale, x, y, 0.017);
  // Antlers
  line(ctx, dark, 0.032, () => {
    for (const [dx, k] of [[0.2, -1], [0.26, 0.75]]) {
      ctx.moveTo(dx, -0.5);
      ctx.bezierCurveTo(dx + k * 0.08, -0.6, dx + k * 0.26, -0.6, dx + k * 0.24, -0.82);
      ctx.moveTo(dx + k * 0.1, -0.605);
      ctx.lineTo(dx + k * 0.07, -0.74);
      ctx.moveTo(dx + k * 0.19, -0.655);
      ctx.lineTo(dx + k * 0.32, -0.73);
    }
  });
  shape(ctx, coat, () => {
    ctx.moveTo(0.15, -0.44);
    ctx.quadraticCurveTo(0.06, -0.52, 0.02, -0.5);
    ctx.quadraticCurveTo(0.06, -0.42, 0.16, -0.42);
  });
  shape(ctx, coat, () => {
    ctx.moveTo(0.15, -0.46);
    ctx.bezierCurveTo(0.18, -0.55, 0.3, -0.54, 0.34, -0.47);
    ctx.quadraticCurveTo(0.42, -0.42, 0.47, -0.37);
    ctx.quadraticCurveTo(0.46, -0.31, 0.38, -0.32);
    ctx.quadraticCurveTo(0.22, -0.3, 0.15, -0.46);
  });
  disc(ctx, w.ink, 0.465, -0.36, 0.026);
  disc(ctx, w.ink, 0.3, -0.45, 0.02);
  fir(ctx, -0.66, 0.66, 0.44, w.leaf, w.snow, w.wood);
  fir(ctx, 0.62, 0.64, 0.36, w.leaf, w.snow, w.wood);
};

const snowman: Scene = (ctx, w) => {
  hills(ctx, w.far, 0.22, 0.34, 0.2);
  house(ctx, w, 0.6, 0.36, 0.34, 0.26, w.accent2, w.ink);
  box(ctx, w.lamp, 0.55, 0.16, 0.1, 0.1);
  fir(ctx, -0.72, 0.38, 0.66, w.leaf, w.snow, w.wood);
  snowGround(ctx, w, 0.36);
  line(ctx, w.wood, 0.034, () => {
    ctx.moveTo(-0.2, 0.02);
    ctx.lineTo(-0.52, -0.2);
    ctx.moveTo(-0.42, -0.13);
    ctx.lineTo(-0.45, -0.28);
    ctx.moveTo(0.2, 0.02);
    ctx.lineTo(0.5, -0.12);
    ctx.moveTo(0.42, -0.08);
    ctx.lineTo(0.5, 0.02);
  });
  // Balls with a shadow on one side
  for (const [y, r] of [[0.4, 0.33], [0.0, 0.245], [-0.33, 0.18]]) {
    disc(ctx, lerpColor(w.shade, w.mid, 0.3), 0, y, r);
    ctx.save();
    ctx.beginPath();
    ctx.arc(0, y, r, 0, TAU);
    ctx.clip();
    disc(ctx, w.pale, -r * 0.16, y - r * 0.14, r * 0.95);
    ctx.restore();
  }
  for (const y of [-0.06, 0.05, 0.28]) disc(ctx, w.ink, 0.01, y, 0.028);
  line(ctx, w.red, 0.09, () => {
    ctx.moveTo(-0.15, -0.19);
    ctx.quadraticCurveTo(0, -0.12, 0.15, -0.19);
  });
  poly(ctx, w.red, [[0.06, -0.17], [0.17, -0.18], [0.23, 0.14], [0.11, 0.16]]);
  line(ctx, w.lamp, 0.022, () => {
    ctx.moveTo(0.1, 0.06);
    ctx.lineTo(0.205, 0.045);
    ctx.moveTo(0.11, 0.11);
    ctx.lineTo(0.215, 0.095);
  });
  for (const x of [-0.07, 0.06]) disc(ctx, w.ink, x, -0.38, 0.023);
  poly(ctx, contrastingColor(w.pale, [w.lamp, w.red], 1.3), [[-0.01, -0.35], [0.0, -0.29], [0.24, -0.29]]);
  line(ctx, w.ink, 0.016, () => ctx.arc(0, -0.31, 0.09, 0.25 * Math.PI, 0.8 * Math.PI));
  box(ctx, w.ink, -0.24, -0.505, 0.48, 0.055, 0.02);
  box(ctx, w.ink, -0.15, -0.79, 0.3, 0.3, 0.02);
  box(ctx, w.red, -0.15, -0.58, 0.3, 0.075);
  // Robin on the arm
  disc(ctx, w.accent, -0.52, -0.27, 0.062, 0.05, -0.3);
  disc(ctx, w.red, -0.5, -0.26, 0.036);
};

const village: Scene = (ctx, w) => {
  for (const [x, y, r] of [[-0.6, -0.4, 0.02], [0.55, -0.5, 0.022], [-0.3, -0.72, 0.018], [0.34, -0.7, 0.016], [0.75, -0.2, 0.018]]) disc(ctx, w.pale, x, y, r);
  hills(ctx, w.far, 0.02, 0.24, 0.34);
  snowGround(ctx, w, 0.12);
  house(ctx, w, -0.62, 0.24, 0.32, 0.2, w.accent2, w.ink);
  house(ctx, w, 0.6, 0.24, 0.32, 0.22, w.red, w.ink);
  // Church
  box(ctx, w.pale, -0.02, -0.02, 0.4, 0.34);
  poly(ctx, w.accent, [[-0.06, 0.0], [0.04, -0.24], [0.34, -0.24], [0.42, 0.0]]);
  poly(ctx, w.snow, [[0.0, -0.13], [0.04, -0.25], [0.34, -0.25], [0.38, -0.13]]);
  box(ctx, w.pale, -0.2, -0.36, 0.22, 0.68);
  box(ctx, withAlpha(w.ink, 0.14), -0.06, -0.36, 0.08, 0.68);
  poly(ctx, w.accent, [[-0.25, -0.34], [-0.09, -0.78], [0.07, -0.34]]);
  poly(ctx, w.snow, [[-0.25, -0.34], [-0.09, -0.78], [-0.13, -0.42]]);
  line(ctx, w.lamp, 0.022, () => {
    ctx.moveTo(-0.09, -0.78);
    ctx.lineTo(-0.09, -0.92);
    ctx.moveTo(-0.13, -0.87);
    ctx.lineTo(-0.05, -0.87);
  });
  disc(ctx, w.ink, -0.09, -0.24, 0.06);
  disc(ctx, w.lamp, -0.09, -0.24, 0.043);
  for (const x of [0.08, 0.19, 0.3]) box(ctx, w.lamp, x - 0.03, 0.06, 0.06, 0.14, 0.03);
  box(ctx, w.wood, -0.14, 0.12, 0.1, 0.2, 0.05);
  for (const [x, y] of [[-0.68, 0.1], [-0.58, 0.1], [0.54, 0.08], [0.65, 0.08]]) box(ctx, w.lamp, x - 0.03, y, 0.06, 0.08);
  shape(ctx, w.snow, () => {
    ctx.moveTo(-1.1, 0.34);
    ctx.quadraticCurveTo(0, 0.22, 1.1, 0.34);
    ctx.lineTo(1.1, 1.1);
    ctx.lineTo(-1.1, 1.1);
  });
  shape(ctx, w.shade, () => {
    ctx.moveTo(-0.1, 0.29);
    ctx.quadraticCurveTo(0.12, 0.48, -0.1, 0.96);
    ctx.lineTo(0.26, 0.96);
    ctx.quadraticCurveTo(0.28, 0.5, -0.02, 0.29);
  });
  house(ctx, w, -0.42, 0.58, 0.4, 0.22, w.red, w.ink);
  house(ctx, w, 0.52, 0.6, 0.36, 0.2, w.accent2, w.ink);
  for (const [x, y] of [[-0.51, 0.44], [-0.38, 0.44], [0.44, 0.47], [0.56, 0.47]]) box(ctx, w.lamp, x - 0.03, y, 0.075, 0.085);
  fir(ctx, -0.76, 0.66, 0.4, w.leaf, w.snow, w.wood);
  fir(ctx, 0.2, 0.62, 0.32, w.leaf, w.snow, w.wood);
};

const ship: Scene = (ctx, w) => {
  disc(ctx, w.lamp, -0.46, -0.42, 0.17);
  seaBand(ctx, w.far, 0.18, 0.05, 0);
  ctx.save();
  ctx.translate(0, 0.02);
  ctx.rotate(-0.05);
  line(ctx, w.ink, 0.032, () => {
    for (const [x, y] of [[-0.32, -0.56], [0.04, -0.76], [0.36, -0.52]]) {
      ctx.moveTo(x, 0.2);
      ctx.lineTo(x, y);
    }
    ctx.moveTo(0.52, 0.12);
    ctx.lineTo(0.84, -0.08);
  });
  const sail = (x: number, y: number, wide: number, high: number, color: string) => {
    shape(ctx, color, () => {
      ctx.moveTo(x - wide / 2, y);
      ctx.lineTo(x + wide / 2, y);
      ctx.quadraticCurveTo(x + wide * 0.78, y + high * 0.5, x + wide * 0.56, y + high);
      ctx.quadraticCurveTo(x + wide * 0.1, y + high * 0.82, x - wide * 0.48, y + high);
      ctx.quadraticCurveTo(x - wide * 0.24, y + high * 0.5, x - wide / 2, y);
    });
    line(ctx, w.ink, 0.024, () => {
      ctx.moveTo(x - wide / 2, y);
      ctx.lineTo(x + wide / 2, y);
    });
  };
  sail(-0.34, -0.46, 0.2, 0.17, w.pale);
  sail(-0.34, -0.26, 0.28, 0.28, w.red);
  sail(0.02, -0.66, 0.24, 0.2, w.pale);
  sail(0.02, -0.42, 0.34, 0.42, w.red);
  sail(0.34, -0.42, 0.2, 0.16, w.pale);
  sail(0.34, -0.23, 0.26, 0.26, w.pale);
  poly(ctx, w.pale, [[0.56, 0.06], [0.82, -0.07], [0.5, -0.34]]);
  for (const [x, y] of [[-0.32, -0.56], [0.04, -0.76], [0.36, -0.52]]) {
    shape(ctx, w.accent, () => {
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + 0.08, y - 0.04, x + 0.17, y + 0.02);
      ctx.quadraticCurveTo(x + 0.08, y + 0.03, x, y + 0.07);
    });
  }
  shape(ctx, w.wood, () => {
    ctx.moveTo(-0.62, -0.04);
    ctx.lineTo(-0.42, 0.0);
    ctx.quadraticCurveTo(-0.38, 0.12, -0.2, 0.12);
    ctx.lineTo(0.34, 0.12);
    ctx.quadraticCurveTo(0.46, 0.1, 0.62, 0.06);
    ctx.quadraticCurveTo(0.54, 0.34, 0.4, 0.46);
    ctx.lineTo(-0.46, 0.46);
    ctx.quadraticCurveTo(-0.6, 0.24, -0.62, -0.04);
  });
  line(ctx, w.lamp, 0.03, () => {
    ctx.moveTo(-0.56, 0.16);
    ctx.quadraticCurveTo(-0.1, 0.24, 0.55, 0.18);
  });
  for (let i = 0; i < 6; i++) box(ctx, w.ink, -0.4 + i * 0.14, 0.255, 0.055, 0.055);
  ctx.restore();
  seaBand(ctx, w.snow, 0.36, 0.08, 0.06);
  seaBand(ctx, w.mid, 0.41, 0.08, 0.06);
  seaBand(ctx, w.snow, 0.57, 0.08, -0.06);
  seaBand(ctx, w.accent2, 0.62, 0.08, -0.06);
};

const bears: Scene = (ctx, w) => {
  // Northern lights
  for (const [y, color] of [[-0.62, w.leaf], [-0.44, w.accent2]] as const) {
    shape(ctx, lerpColor(w.sky, color, 0.62), () => {
      ctx.moveTo(-1.1, y + 0.18);
      ctx.bezierCurveTo(-0.5, y - 0.22, 0.0, y + 0.3, 1.1, y - 0.12);
      ctx.lineTo(1.1, y + 0.1);
      ctx.bezierCurveTo(0.1, y + 0.44, -0.4, y - 0.06, -1.1, y + 0.3);
    });
  }
  poly(ctx, w.far, [[-1.1, 0.4], [-0.72, -0.04], [-0.5, 0.14], [-0.3, 0.02], [-0.02, 0.4]]);
  poly(ctx, w.mid, [[0.1, 0.4], [0.42, 0.06], [0.6, 0.18], [0.84, -0.04], [1.1, 0.4]]);
  snowGround(ctx, w, 0.34);
  const bear = (x: number, y: number, s: number) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    const back = lerpColor(w.pale, w.mid, 0.4);
    for (const [px, lean] of [[-0.34, -0.05], [0.28, 0.06]]) {
      shape(ctx, back, () => {
        ctx.moveTo(px - 0.1, -0.24);
        ctx.lineTo(px - 0.08 + lean, 0);
        ctx.lineTo(px + 0.13 + lean, 0);
        ctx.lineTo(px + 0.12, -0.24);
      });
    }
    const outline = () => {
      ctx.moveTo(-0.6, -0.3);
      ctx.bezierCurveTo(-0.6, -0.62, -0.24, -0.66, 0.02, -0.6);
      ctx.bezierCurveTo(0.2, -0.58, 0.32, -0.62, 0.42, -0.66);
      ctx.quadraticCurveTo(0.42, -0.76, 0.5, -0.73);
      ctx.bezierCurveTo(0.6, -0.72, 0.68, -0.64, 0.84, -0.55);
      ctx.quadraticCurveTo(0.86, -0.46, 0.76, -0.45);
      ctx.bezierCurveTo(0.62, -0.42, 0.52, -0.36, 0.42, -0.28);
      ctx.lineTo(0.4, 0);
      ctx.lineTo(0.18, 0);
      ctx.quadraticCurveTo(0.2, -0.12, 0.12, -0.2);
      ctx.quadraticCurveTo(-0.08, -0.15, -0.26, -0.2);
      ctx.lineTo(-0.28, 0);
      ctx.lineTo(-0.54, 0);
      ctx.quadraticCurveTo(-0.6, -0.14, -0.6, -0.3);
    };
    ctx.beginPath();
    outline();
    ctx.closePath();
    ctx.strokeStyle = lerpColor(w.mid, w.ink, 0.25);
    ctx.lineWidth = 0.05;
    ctx.stroke();
    ctx.fillStyle = w.pale;
    ctx.fill();
    disc(ctx, w.ink, 0.83, -0.53, 0.035);
    disc(ctx, w.ink, 0.62, -0.6, 0.02);
    line(ctx, lerpColor(w.pale, w.mid, 0.6), 0.022, () => {
      ctx.moveTo(0.16, -0.5);
      ctx.quadraticCurveTo(0.26, -0.36, 0.2, -0.22);
      ctx.moveTo(-0.3, -0.48);
      ctx.quadraticCurveTo(-0.18, -0.34, -0.26, -0.2);
    });
    ctx.restore();
  };
  bear(0.06, 0.56, 0.86);
  bear(-0.56, 0.66, 0.4);
};

const train: Scene = (ctx, w) => {
  hills(ctx, w.far, 0.16, 0.42, 0.26);
  for (const [x, h] of [[-0.84, 0.46], [-0.6, 0.36], [0.62, 0.42], [0.86, 0.5]]) fir(ctx, x, 0.26, h, w.leaf, w.snow, w.wood);
  snowGround(ctx, w, 0.3);
  // Smoke drifts back over the wagons.
  for (const [x, y, r] of [[0.34, -0.42, 0.07], [0.2, -0.52, 0.1], [0.0, -0.58, 0.13], [-0.25, -0.6, 0.15], [-0.52, -0.56, 0.13]]) disc(ctx, w.shade, x, y, r);
  for (const [x, y, r] of [[0.19, -0.55, 0.07], [-0.02, -0.62, 0.09], [-0.27, -0.64, 0.1]]) disc(ctx, w.pale, x, y, r);
  // Wagon
  box(ctx, w.accent2, -1.1, -0.12, 0.66, 0.44, 0.03);
  box(ctx, w.ink, -1.12, -0.18, 0.72, 0.08, 0.03);
  for (const x of [-0.96, -0.74]) box(ctx, w.lamp, x, -0.02, 0.14, 0.14, 0.02);
  // Cab, boiler, funnel and dome
  box(ctx, w.red, -0.38, -0.24, 0.32, 0.56, 0.02);
  box(ctx, w.ink, -0.44, -0.31, 0.44, 0.08, 0.03);
  box(ctx, w.lamp, -0.31, -0.16, 0.18, 0.18, 0.02);
  box(ctx, w.accent, -0.1, -0.06, 0.6, 0.32, 0.06);
  box(ctx, withAlpha(w.ink, 0.2), -0.1, 0.14, 0.6, 0.12, 0.04);
  for (const x of [0.06, 0.24]) box(ctx, w.lamp, x, -0.06, 0.03, 0.32);
  poly(ctx, w.ink, [[0.34, -0.05], [0.36, -0.22], [0.3, -0.33], [0.5, -0.33], [0.44, -0.22], [0.46, -0.05]]);
  shape(ctx, w.lamp, () => {
    ctx.moveTo(0.08, -0.05);
    ctx.quadraticCurveTo(0.09, -0.16, 0.16, -0.16);
    ctx.quadraticCurveTo(0.23, -0.16, 0.24, -0.05);
  });
  disc(ctx, w.ink, 0.5, 0.1, 0.05, 0.15);
  disc(ctx, w.lamp, 0.54, 0.04, 0.045);
  box(ctx, w.ink, -0.42, 0.27, 1.0, 0.08);
  poly(ctx, w.red, [[0.54, 0.26], [0.78, 0.47], [0.5, 0.47]]);
  line(ctx, w.ink, 0.03, () => {
    ctx.moveTo(-1.1, 0.52);
    ctx.lineTo(1.1, 0.52);
  });
  for (const [x, r] of [[-0.96, 0.09], [-0.62, 0.09], [-0.24, 0.13], [0.05, 0.13], [0.34, 0.1]]) {
    disc(ctx, w.ink, x, 0.505 - r, r);
    disc(ctx, w.lamp, x, 0.505 - r, r * 0.62);
    disc(ctx, w.ink, x, 0.505 - r, r * 0.26);
  }
  line(ctx, w.pale, 0.035, () => {
    ctx.moveTo(-0.24, 0.38);
    ctx.lineTo(0.05, 0.4);
  });
};

const castle: Scene = (ctx, w) => {
  disc(ctx, w.pale, 0.5, -0.5, 0.15);
  disc(ctx, w.sky, 0.57, -0.54, 0.13);
  hills(ctx, w.far, 0.24, 0.3, 0.26);
  shape(ctx, w.snow, () => {
    ctx.moveTo(-1.1, 0.7);
    ctx.bezierCurveTo(-0.6, 0.6, -0.56, 0.18, -0.3, 0.16);
    ctx.lineTo(0.34, 0.16);
    ctx.bezierCurveTo(0.6, 0.18, 0.6, 0.6, 1.1, 0.66);
    ctx.lineTo(1.1, 1.1);
    ctx.lineTo(-1.1, 1.1);
  });
  const wall = lerpColor(w.pale, w.accent2, 0.35);
  const tower = (x: number, top: number, half: number, color: string, roof: string) => {
    box(ctx, color, x - half, top, half * 2, 0.24 - top);
    box(ctx, withAlpha(w.ink, 0.16), x + half * 0.25, top, half * 0.75, 0.24 - top);
    box(ctx, color, x - half * 1.22, top - 0.02, half * 2.44, 0.06);
    poly(ctx, roof, [[x - half * 1.4, top], [x, top - half * 3.4], [x + half * 1.4, top]]);
    poly(ctx, w.snow, [[x - half * 1.4, top], [x, top - half * 3.4], [x - half * 0.35, top - 0.02]]);
    line(ctx, w.ink, 0.016, () => {
      ctx.moveTo(x, top - half * 3.4);
      ctx.lineTo(x, top - half * 3.4 - 0.11);
    });
    poly(ctx, w.lamp, [[x, top - half * 3.4 - 0.11], [x + 0.11, top - half * 3.4 - 0.075], [x, top - half * 3.4 - 0.04]]);
    box(ctx, w.ink, x - 0.026, top + 0.1, 0.052, 0.09, 0.026);
  };
  tower(0.02, -0.38, 0.1, lerpColor(wall, w.ink, 0.12), w.accent);
  box(ctx, wall, -0.32, -0.08, 0.66, 0.34);
  for (let i = 0; i < 6; i++) box(ctx, wall, -0.32 + i * 0.12, -0.14, 0.07, 0.08);
  tower(-0.36, -0.2, 0.11, wall, w.red);
  tower(0.38, -0.12, 0.115, wall, w.red);
  shape(ctx, w.wood, () => {
    ctx.moveTo(-0.08, 0.28);
    ctx.lineTo(-0.08, 0.12);
    ctx.arc(0.01, 0.12, 0.09, Math.PI, 0);
    ctx.lineTo(0.1, 0.28);
  });
  line(ctx, w.ink, 0.014, () => {
    for (const x of [-0.035, 0.01, 0.055]) {
      ctx.moveTo(x, 0.05);
      ctx.lineTo(x, 0.27);
    }
  });
  for (const x of [-0.2, 0.2]) box(ctx, w.lamp, x - 0.02, 0.02, 0.05, 0.09, 0.025);
  shape(ctx, w.shade, () => {
    ctx.moveTo(-0.07, 0.26);
    ctx.bezierCurveTo(0.02, 0.42, 0.4, 0.42, 0.12, 0.96);
    ctx.lineTo(0.46, 0.96);
    ctx.bezierCurveTo(0.56, 0.44, 0.16, 0.4, 0.09, 0.26);
  });
  fir(ctx, -0.62, 0.68, 0.42, w.leaf, w.snow, w.wood);
  fir(ctx, -0.36, 0.74, 0.3, w.leaf, w.snow, w.wood);
  fir(ctx, 0.66, 0.7, 0.36, w.leaf, w.snow, w.wood);
};

const SCENES: readonly Scene[] = [cabin, whale, deer, rocket, skater, lighthouse, snowman, train, bears, castle, ship, village];
/** Worlds with an open sky at night look best on a dark one. */
const NIGHT: ReadonlySet<Scene> = new Set([rocket, bears, lighthouse, village, castle]);

interface Base {
  main: string;
  trim: string;
  dark: string;
  design: number;
}

/** Turned foot under the glass: from y = 0.72 down to y = 1.5. */
function drawBase(ctx: Ctx, { main, trim, dark, design }: Base, gap: string) {
  const outline = () => {
    ctx.beginPath();
    ctx.moveTo(-0.66, 0.7);
    ctx.lineTo(-0.7, 0.9);
    ctx.bezierCurveTo(-0.6, 0.98, -0.62, 1.06, -0.76, 1.14);
    ctx.quadraticCurveTo(-0.9, 1.2, -0.92, 1.34);
    ctx.lineTo(-0.92, 1.5);
    ctx.lineTo(0.92, 1.5);
    ctx.lineTo(0.92, 1.34);
    ctx.quadraticCurveTo(0.9, 1.2, 0.76, 1.14);
    ctx.bezierCurveTo(0.62, 1.06, 0.6, 0.98, 0.7, 0.9);
    ctx.lineTo(0.66, 0.7);
    ctx.closePath();
  };
  outline();
  ctx.strokeStyle = gap;
  ctx.lineWidth = 0.09;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fillStyle = main;
  ctx.fill();
  ctx.save();
  outline();
  ctx.clip();
  box(ctx, dark, -1, 1.38, 2, 0.14);
  box(ctx, dark, -1, 0.98, 2, 0.055);
  if (design === 0) {
    for (let i = -3; i <= 3; i++) disc(ctx, trim, i * 0.235, 1.265, 0.05);
  } else if (design === 1) {
    box(ctx, trim, -0.34, 1.13, 0.68, 0.2, 0.05);
    line(ctx, dark, 0.03, () => {
      ctx.moveTo(-0.2, 1.23);
      ctx.quadraticCurveTo(-0.1, 1.17, 0, 1.23);
      ctx.quadraticCurveTo(0.1, 1.29, 0.2, 1.23);
    });
  } else {
    for (let i = -4; i <= 4; i++) {
      poly(ctx, trim, [[i * 0.22 - 0.1, 1.36], [i * 0.22, 1.18], [i * 0.22 + 0.1, 1.36]]);
    }
  }
  box(ctx, withAlpha(dark, 0.32), 0.42, 0.6, 0.6, 1);
  box(ctx, trim, -1, 0.86, 2, 0.05);
  ctx.restore();
}

interface Globe {
  scene: Scene;
  world: World;
  base: Base;
  tip: number;
  flakes: readonly number[];
  flurry: number;
  /** Radius in pixels. */
  r: number;
}

/** A globe whose glass is centred on the origin with radius 1. */
function drawGlobe(ctx: Ctx, { scene, world, base, tip, flakes, flurry, r }: Globe, gap: string) {
  ctx.save();
  ctx.rotate(tip);
  drawBase(ctx, base, gap);
  disc(ctx, gap, 0, 0, 1.06);
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, 0.985, 0, TAU);
  ctx.clip();
  ctx.fillStyle = world.sky;
  ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
  disc(ctx, lerpColor(world.sky, world.pale, 0.12), 0, 0.5, 0.95);
  scene(ctx, world);
  ctx.rotate(-tip);
  if (tip !== 0) {
    // The loose snow slides to whatever side is down.
    shape(ctx, world.snow, () => {
      ctx.moveTo(-1.1, 0.72);
      ctx.bezierCurveTo(-0.5, 0.58, -0.2, 0.8, 0.2, 0.7);
      ctx.bezierCurveTo(0.6, 0.6, 0.8, 0.7, 1.1, 0.74);
      ctx.lineTo(1.1, 1.1);
      ctx.lineTo(-1.1, 1.1);
    });
  }
  const count = Math.min(flakes.length / 3, Math.round((4 + 58 * flurry) * (tip === 0 ? 1 : 1.5) * Math.min(1, r / 34)));
  const smallest = 1.1 / r;
  ctx.beginPath();
  for (let i = 0; i < count; i++) {
    const [x, y, size] = [flakes[i * 3] * 2 - 1, flakes[i * 3 + 1] * 1.7 - 1, Math.max(smallest, (0.014 + flakes[i * 3 + 2] ** 2 * 0.03) * (0.65 + flurry * 0.95))];
    ctx.moveTo(x + size, y);
    ctx.arc(x, y, size, 0, TAU);
  }
  ctx.fillStyle = world.pale;
  ctx.fill();

  // Glass: darker towards the rim, a window in the upper left, a soft light below right.
  const rim = ctx.createRadialGradient(-0.08, -0.1, 0.62, 0, 0, 1);
  rim.addColorStop(0, withAlpha(world.ink, 0));
  rim.addColorStop(0.7, withAlpha(world.ink, 0.1));
  rim.addColorStop(1, withAlpha(world.ink, 0.5));
  ctx.fillStyle = rim;
  ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
  ctx.strokeStyle = withAlpha(world.pale, 0.55);
  ctx.lineWidth = 0.05;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, 0.86, 0.06 * Math.PI, 0.36 * Math.PI);
  ctx.stroke();
  for (const [from, to, inner, outer] of [[1.09, 1.21, 0.72, 0.87], [1.23, 1.38, 0.72, 0.87], [1.09, 1.21, 0.54, 0.69], [1.23, 1.38, 0.54, 0.69]]) {
    ctx.fillStyle = withAlpha(world.pale, 0.62);
    ctx.beginPath();
    ctx.arc(0, 0, outer, from * Math.PI, to * Math.PI);
    ctx.arc(0, 0, inner, to * Math.PI, from * Math.PI, true);
    ctx.fill();
  }
  ctx.restore();
  ctx.strokeStyle = lerpColor(world.pale, world.sky, 0.3);
  ctx.lineWidth = 0.035;
  ctx.beginPath();
  ctx.arc(0, 0, 0.985, 0, TAU);
  ctx.stroke();
  ctx.restore();
}

// ── Other things on the shelf. They stand on y = 0 and are about 1 high. ────

type Thing = (ctx: Ctx, a: string, b: string, dark: string, pale: string, lamp: string) => void;

const THINGS: readonly Thing[] = [
  // Candle in a holder
  (ctx, a, b, dark, pale, lamp) => {
    disc(ctx, withAlpha(lamp, 0.22), 0, -0.86, 0.32);
    box(ctx, pale, -0.13, -0.62, 0.26, 0.52, 0.02);
    shape(ctx, b, () => {
      ctx.moveTo(-0.13, -0.62);
      ctx.lineTo(0.13, -0.62);
      ctx.lineTo(0.13, -0.46);
      ctx.quadraticCurveTo(0.09, -0.36, 0.05, -0.48);
      ctx.quadraticCurveTo(-0.02, -0.3, -0.06, -0.5);
      ctx.quadraticCurveTo(-0.1, -0.44, -0.13, -0.5);
    });
    line(ctx, dark, 0.03, () => {
      ctx.moveTo(0, -0.62);
      ctx.lineTo(0, -0.7);
    });
    shape(ctx, lamp, () => {
      ctx.moveTo(0, -1.02);
      ctx.bezierCurveTo(0.14, -0.84, 0.09, -0.68, 0, -0.68);
      ctx.bezierCurveTo(-0.09, -0.68, -0.14, -0.84, 0, -1.02);
    });
    line(ctx, a, 0.06, () => ctx.arc(0.32, -0.12, 0.09, -Math.PI / 2, Math.PI));
    poly(ctx, a, [[-0.36, -0.16], [0.36, -0.16], [0.24, 0], [-0.24, 0]]);
  },
  // Present
  (ctx, a, b) => {
    box(ctx, a, -0.36, -0.56, 0.72, 0.56);
    box(ctx, lerpColor(a, b, 0.18), -0.41, -0.66, 0.82, 0.16);
    box(ctx, b, -0.07, -0.66, 0.14, 0.66);
    line(ctx, b, 0.075, () => {
      for (const side of [-1, 1]) {
        ctx.moveTo(0, -0.66);
        ctx.bezierCurveTo(side * 0.1, -0.95, side * 0.4, -0.9, side * 0.28, -0.72);
        ctx.quadraticCurveTo(side * 0.16, -0.64, 0, -0.66);
      }
    });
  },
  // Small fir in a pot
  (ctx, a, b, dark, pale, lamp) => {
    fir(ctx, 0, -0.16, 0.86, a, undefined, dark);
    for (const [x, y] of [[-0.12, -0.36], [0.1, -0.44], [-0.03, -0.58], [0.06, -0.72], [0.17, -0.3]]) disc(ctx, lamp === a ? pale : lamp, x, y, 0.036);
    poly(ctx, b, [[-0.2, -0.24], [0.2, -0.24], [0.15, 0], [-0.15, 0]]);
    box(ctx, dark, -0.22, -0.27, 0.44, 0.06, 0.02);
  },
  // Books with a bauble on top
  (ctx, a, b, dark, pale, lamp) => {
    for (const [i, [x, w, color]] of ([[-0.42, 0.84, a], [-0.36, 0.76, b], [-0.4, 0.72, dark]] as const).entries()) {
      box(ctx, color, x, -0.17 * (i + 1), w, 0.155, 0.03);
      box(ctx, pale, x + w - 0.1, -0.17 * (i + 1) + 0.03, 0.09, 0.095);
      box(ctx, lerpColor(color, pale, 0.55), x + 0.1, -0.17 * (i + 1), 0.05, 0.155);
    }
    disc(ctx, lamp === a ? b : lamp, -0.02, -0.71, 0.2);
    disc(ctx, pale, -0.09, -0.78, 0.05);
    box(ctx, dark, -0.06, -0.95, 0.08, 0.07, 0.02);
  },
];

// scheme-mode: semantic — bg is the wall, every globe mixes its little sky from the foreground colours
export const snowGlobeShelf: PatternGenerator = {
  name: 'snow-globe-shelf',
  displayName: 'Snow Globe Shelf',
  description:
    'Snow globes on wooden shelves, each with its own tiny world: a cabin, a whale, a deer, a rocket, a skater, a lighthouse, a train, polar bears and more, under drifting flakes and shining glass. Winter, Christmas, souvenir.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const globeSize = getParam(options, paramDefs, 'globeSize');
    const worlds = Math.round(getParam(options, paramDefs, 'worlds'));
    const flurry = getParam(options, paramDefs, 'flurry');
    // Softened, so that the finest setting still shows the little worlds and not specks.
    const granularity = getParam(options, paramDefs, 'granularity') ** 0.65;
    const { width, height } = enterVisibleFrame(ctx, options);
    const unit = Math.min(width, height) / granularity;
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const inPicture = pictureTest({ width, height }, { unit });

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    // With a single foreground colour the little worlds are painted in its tints.
    const colors = found.some((color) => color !== pale) ? found : [0.22, 0.4, 0.58].map((t) => lerpColor(ink, pale, t));
    const dark = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const woodHue = nearestHue(colors, 26);
    const plank = contrastingColor(bg, [lerpColor(woodHue, ink, dark ? 0.35 : 0.42), lerpColor(ink, woodHue, 0.4), pale], 1.6);
    const plankDark = lerpColor(plank, ink, 0.45);
    const plankLight = lerpColor(plank, pale, 0.28);
    const lamp = lerpColor(nearestHue(colors, 46), pale, 0.25);
    const skies = colors.filter((color) => contrastRatio(color, pale) >= 1.25);
    const skyPool = skies.length > 0 ? skies : [lerpColor(ink, pale, 0.35)];

    const worldFor = (own: readonly number[], night: boolean): World => {
      const hue = pick(skyPool, own[0]);
      let sky = night ? lerpColor(hue, ink, 0.58) : lerpColor(hue, pale, 0.3);
      for (let i = 0; i < 6 && contrastRatio(sky, pale) < 1.75; i++) sky = lerpColor(sky, ink, 0.14);
      const far = lerpColor(sky, night ? pale : ink, night ? 0.16 : 0.13);
      const on = (candidates: readonly string[], ratio = 1.35) => contrastingColor(sky, [...candidates, lerpColor(ink, pale, 0.15), pale], ratio);
      const others = withoutColor(colors, hue);
      const rest = others.length > 0 ? others : colors;
      return {
        sky,
        far,
        mid: lerpColor(sky, night ? pale : ink, 0.3),
        snow: lerpColor(pale, sky, 0.05),
        shade: lerpColor(pale, sky, 0.27),
        ink: lerpColor(ink, sky, 0.06),
        pale,
        lamp,
        red: on([nearestHue(rest, 8), nearestHue(colors, 8)]),
        wood: on([lerpColor(nearestHue(colors, 26), ink, 0.32), lerpColor(ink, pale, 0.3)]),
        leaf: on([lerpColor(nearestHue(colors, 140), ink, 0.18), lerpColor(ink, sky, 0.25)]),
        accent: on([pick(rest, own[1]), pick(colors, own[2])]),
        accent2: on([pick(rest, own[3]), pick(colors, own[4])], 1.2),
      };
    };

    // ── Wall: quiet panels ──
    const seam = lerpColor(bg, dark ? pale : ink, 0.07);
    const panel = 0.145;
    ctx.strokeStyle = seam;
    ctx.lineWidth = Math.max(1, unit * 0.004);
    ctx.beginPath();
    for (let i = Math.floor(-width / 2 / unit / panel) - 1; i * panel * unit < width / 2 + unit; i++) {
      const x = width / 2 + (i + 0.5) * panel * unit;
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();

    const order = SCENES.map((scene) => ({ scene, at: whole() })).sort((a, b) => a.at - b.at).map(({ scene }) => scene).slice(0, worlds);
    const [shift, turn] = [Math.floor(whole() * 12), Math.floor(whole() * 7)];
    const rowReach = Math.ceil(height / 2 / unit / SHELF) + 1;
    const slotReach = Math.ceil(width / 2 / unit / SLOT) + 1;

    for (let row = -rowReach; row <= rowReach; row++) {
      const y = row * SHELF - 0.045;
      const [slide] = rolls(place(0, row), 1);
      const floor = height / 2 + y * unit;
      if (floor < -unit * 0.1 || floor - SHELF * unit > height) continue;

      // Board with its shadow on the wall
      ctx.fillStyle = withAlpha(ink, dark ? 0.35 : 0.13);
      ctx.fillRect(0, floor, width, unit * 0.085);
      ctx.fillStyle = plank;
      ctx.fillRect(0, floor, width, unit * 0.042);
      ctx.fillStyle = plankLight;
      ctx.fillRect(0, floor, width, Math.max(1, unit * 0.009));
      ctx.fillStyle = plankDark;
      ctx.fillRect(0, floor + unit * 0.034, width, Math.max(1, unit * 0.008));
      line(ctx, lerpColor(plank, plankDark, 0.5), Math.max(0.7, unit * 0.0022), () => {
        for (let i = -slotReach * 2; i <= slotReach * 2; i++) {
          const [a, b, c] = rolls(place(1, row, i), 3);
          const x = width / 2 + (i + a) * SLOT * 0.5 * unit;
          const at = floor + unit * mix(0.014, 0.029, c);
          ctx.moveTo(x, at);
          ctx.quadraticCurveTo(x + unit * 0.05, at + unit * 0.004, x + unit * mix(0.06, 0.15, b), at);
        }
      });

      for (let i = -slotReach - 1; i <= slotReach + 1; i++) {
        const own = rolls(place(2, row, i), 16);
        const cx = (i + slide - 0.5) * SLOT;
        const number = i + row * 5;
        const kind = modulo(number + shift, 4);
        const tipped = modulo(number * 2 + turn, 7) === 0;
        const flip = own[5] < 0.5 ? -1 : 1;

        const putGlobe = (x: number, r: number, index: number, tip: number) => {
          const radius = r * globeSize;
          if (!inPicture(x, y - radius * 1.2, radius * 2.6)) return;
          const random = rolls(place(3, row, i, index), 200);
          // Large globes stand in every second slot; they and the small ones each go through all worlds.
          const pair = Math.floor((number + shift) / 2);
          const scene = order[modulo(kind % 2 === 0 ? pair : pair + Math.ceil(order.length / 2) + index, order.length)];
          const world = worldFor(random, NIGHT.has(scene));
          const main = contrastingColor(bg, [lerpColor(pick(colors, random[5]), ink, 0.12), plankDark, pale], 1.35);
          const base: Base = {
            main,
            trim: contrastingColor(main, [lamp, pale, ink], 1.6),
            dark: lerpColor(main, ink, 0.5),
            design: Math.floor(random[6] * 3),
          };
          ctx.save();
          ctx.translate(width / 2 + x * unit, floor);
          ctx.scale(radius * unit, radius * unit);
          disc(ctx, withAlpha(ink, 0.28), tip === 0 ? 0 : Math.sign(tip) * -0.6, 0, tip === 0 ? 1.08 : 1.5, 0.05);
          ctx.translate(0, tip === 0 ? -1.5 : -1);
          drawGlobe(ctx, { scene, world, base, tip, flakes: random.slice(20), flurry, r: radius * unit }, bg);
          ctx.restore();
        };
        const putThing = (x: number, size: number, index: number) => {
          const random = rolls(place(4, row, i, index), 4);
          if (!inPicture(x, y - size / 2, size)) return;
          const a = contrastingColor(bg, [pick(colors, random[0]), pick(colors, random[1]), ink, pale], 1.35);
          const b = contrastingColor(a, [...[pick(colors, random[2]), ...colors, ink].filter((color) => contrastRatio(color, bg) >= 1.35), ink], 1.3);
          const light = contrastingColor(bg, [pale, lerpColor(pale, woodHue, 0.35), lerpColor(pale, ink, 0.3)], 1.3);
          ctx.save();
          ctx.translate(width / 2 + x * unit, floor);
          ctx.scale(size * unit, size * unit);
          disc(ctx, withAlpha(ink, 0.25), 0, 0, 0.42, 0.035);
          pick(THINGS, random[3])(ctx, a, b, contrastingColor(bg, [lerpColor(ink, a, 0.12), pale], 1.5), light, contrastingColor(bg, [lamp, lerpColor(lamp, ink, 0.3)], 1.3));
          ctx.restore();
        };

        // Each group fills its slot: one big globe, or smaller ones and other things.
        if (tipped) {
          putGlobe(cx - flip * 0.055, 0.1, 0, flip * -1.517);
        } else if (kind === 0 || kind === 2) {
          putGlobe(cx, 0.143 + own[6] * 0.012, 0, 0);
        } else if (kind === 1) {
          putGlobe(cx - flip * 0.075, 0.093, 0, 0);
          if (own[7] < 0.55) putThing(cx + flip * 0.105, 0.125 + own[8] * 0.03, 0);
          else putGlobe(cx + flip * 0.105, 0.06, 1, 0);
        } else {
          putThing(cx - flip * 0.12, 0.13 + own[8] * 0.03, 0);
          putGlobe(cx + flip * 0.045, 0.1, 0, 0);
        }
      }
    }
    ctx.restore();
  },
};
