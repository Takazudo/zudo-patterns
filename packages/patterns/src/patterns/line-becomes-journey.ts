import { type ParamDef, type PatternGenerator, type PatternOptions, contrastRatio, getOversampleScale, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'lineWeight', label: 'Line Weight', min: 0.6, max: 1.6, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'detours', label: 'Detours', min: 0.5, max: 1, step: 0.05, defaultValue: 0.95 },
  { type: 'slider', key: 'calm', label: 'Calm Between Things', min: 0, max: 1, step: 0.05, defaultValue: 0.4 },
  granularityParam({ min: 0.8 }),
];
const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const wrap = (value: number, count: number) => ((value % count) + count) % count;
const polar = (r: number, angle: number, x = 0, y = 0): Dot => [x + Math.cos(angle) * r, y + Math.sin(angle) * r];
const lightness = (color: string) => contrastRatio(color, '#000000');

/**
 * Pixels per drawing unit, when a unit is `share` of the picture's short side.
 * Motifs shrink more slowly than the granularity grows and hardly below `smallest`
 * pixels, so they stay readable. The backing scale is taken out here, so the
 * oversample law is `none`.
 */
function unitOf(options: PatternOptions, granularity: number, share: number, smallest: number): number {
  const full = (Math.min(options.width, options.height) / getOversampleScale(options)) * share;
  // At least seven tenths of the full size, so that the granularity still works on small pictures
  return Math.max(full / (granularity > 1 ? granularity ** 0.68 : granularity), Math.min(full * 0.7, smallest));
}

// ── Colours ─────────

interface Look {
  bg: string;
  ink: string;
  pale: string;
  /** Strong colours, never empty */
  brights: string[];
  /** Only one foreground colour */
  single: boolean;
  night: boolean;
  skins: string[];
  hairs: string[];
}

function lookOf(bg: string, fgColors: readonly string[]): Look {
  const all = [bg, ...fgColors];
  // A palette without any contrast gets black or white as its second tone
  const flat = all.every((color) => contrastRatio(color, bg) < 1.4);
  const byLight = (flat ? [...all, contrastingColor(bg, ['#ffffff', '#111111'])] : all).sort((a, b) => lightness(b) - lightness(a));
  const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
  const strong = withoutColor(withoutColor(fgColors, ink), pale).filter((color) => contrastRatio(color, bg) >= 1.3);
  const single = strong.every((color) => color === ink || color === pale);
  const warm = hasWarmth(fgColors) && !single;
  const tones = (steps: readonly number[]) => steps.map((by) => lerpColor(ink, pale, by));
  return {
    bg,
    ink,
    pale,
    brights: single ? tones([0.62, 0.34, 0.8]) : strong,
    single,
    night: lightness(bg) < contrastRatio(bg, '#ffffff'),
    skins: warm ? ['#f2c6a4', '#c98c61', '#8f5c40', '#e5ae86', '#7d513a'] : tones([0.96, 0.76, 0.6, 0.86, 0.68]),
    hairs: warm ? ['#3a2a24', '#6b4027', '#1f1d1f', '#b06a35', '#d9a24e', '#cfc6bd'] : tones([0.08, 0.3, 0.02, 0.4, 0.18, 0.5]),
  };
}

/** Any colour with a brightness between ink (0) and pale (1) */
function toned({ ink, pale }: Look, color: string, level: number): string {
  const span = Math.log(lightness(pale) / lightness(ink));
  if (span < 0.05) return color;
  const now = Math.max(0, Math.min(1, Math.log(lightness(color) / lightness(ink)) / span));
  return now < level ? lerpColor(color, pale, ((level - now) / Math.max(0.01, 1 - now)) ** 1.15) : lerpColor(color, ink, ((now - level) / Math.max(0.01, now)) ** 0.8);
}

/** The palette's colour closest to a hue, at a given brightness */
const near = (look: Look, hue: number, level: number) => toned(look, look.single ? look.brights[0] : nearestHue(look.brights, hue), level);

/** The one line. It only ever goes on from where it is, so a row can never break. */
class Thread {
  private last: Dot = [0, 0];
  constructor(private readonly ctx: Ctx, private readonly x: number, private readonly y: number, private readonly size: number) {}
  private to([x, y]: Dot): Dot {
    return [this.x + x * this.size, this.y + y * this.size];
  }
  straight(...points: Dot[]) {
    for (const point of points) this.ctx.lineTo(...this.to(point));
    this.last = points[points.length - 1];
  }
  smooth(...points: Dot[]) {
    const all = [this.last, ...points];
    const at = (i: number) => all[Math.max(0, Math.min(all.length - 1, i))];
    for (let i = 0; i < all.length - 1; i++) {
      const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
      this.ctx.bezierCurveTo(...this.to([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6]), ...this.to([c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6]), ...this.to(c));
    }
    this.last = points[points.length - 1];
  }
  /** Once around, from where the line is now; the middle lies at `angle` from here */
  round(r: number, angle: number, turns = 1) {
    const [x, y] = polar(r, angle, ...this.last);
    const [px, py] = this.to([x, y]);
    this.ctx.arc(px, py, r * this.size, angle + Math.PI, angle + Math.PI + TAU * 0.999 * turns);
  }
}

interface Detour {
  wide: number;
  /** Walks from (0, 0) to (wide, 0), up is negative */
  walk: (t: Thread) => void;
}
const UP = -Math.PI / 2;

const DETOURS: readonly Detour[] = [
  { wide: 1.6, walk: (t) => { t.straight([0.46, -0.72], [0.6, -0.5], [0.94, -1.12], [1.12, -0.8], [1.2, -0.9], [1.6, 0]); } }, // Mountains
  { // A dog
    wide: 1.25,
    walk: (t) => {
      t.straight([0.16, 0], [0.14, -0.42]);
      t.smooth([0.02, -0.62], [-0.02, -0.84], [0.08, -0.72], [0.2, -0.58], [0.44, -0.6], [0.62, -0.68], [0.68, -0.96]);
      t.smooth([0.56, -0.98], [0.5, -0.74], [0.62, -0.7], [0.7, -0.98], [0.82, -1.02], [0.92, -0.9], [1.08, -0.86]);
      t.round(0.05, 1.2);
      t.smooth([1.06, -0.72], [0.9, -0.68], [0.84, -0.5], [0.84, 0]);
      t.straight([0.72, 0], [0.7, -0.32]);
      t.smooth([0.52, -0.26], [0.34, -0.32], [0.3, 0]);
      t.straight([1.25, 0]);
    },
  },
  { // A chair with somebody in it
    wide: 1.2,
    walk: (t) => {
      t.straight([0.2, 0], [0.12, -0.96], [0.2, -0.96], [0.26, -0.44]);
      t.smooth([0.27, -0.7], [0.34, -0.88], [0.42, -0.92]);
      t.round(0.15, UP - 0.1);
      t.smooth([0.48, -0.82], [0.56, -0.7], [0.8, -0.78]);
      t.straight([0.86, -0.9], [0.8, -0.72]);
      t.smooth([0.62, -0.62], [0.52, -0.62], [0.52, -0.55], [0.76, -0.55], [0.84, -0.44], [0.84, -0.08], [0.98, -0.05], [0.94, 0]);
      t.straight([0.76, 0], [0.7, -0.42], [0.26, -0.42], [0.6, -0.42], [0.6, 0], [1.2, 0]);
    },
  },
  { wide: 1.7, walk: (t) => { t.smooth([0.3, -0.1], [0.62, -0.62], [1.0, -0.98], [1.34, -0.86], [1.42, -0.56]); t.smooth([1.2, -0.72], [1.02, -0.56], [1.08, -0.24], [1.36, -0.03], [1.7, 0]); } }, // A wave
  { wide: 1.7, walk: (t) => t.smooth(...Array.from({ length: 41 }, (_, i): Dot => { const s = i / 40; return [0.12 + s * 1.3 - Math.sin(s * TAU * 3) * 0.24 * Math.sin(s * Math.PI) ** 0.4, (Math.cos(s * TAU * 3) - 1) * 0.42 * Math.sin(s * Math.PI) ** 0.5]; }), [1.7, 0]) }, // Loops, for joy
  { // A kettle
    wide: 1.5,
    walk: (t) => {
      t.straight([1.02, 0], [0.4, 0]);
      t.smooth([0.24, -0.24]);
      t.smooth([0.0, -0.22], [-0.02, -0.62], [0.28, -0.56]);
      t.smooth([0.22, -0.4], [0.24, -0.24]);
      t.smooth([0.26, -0.54], [0.42, -0.72]);
      t.straight([0.9, -0.72], [0.42, -0.72]);
      t.smooth([0.5, -0.88], [0.66, -0.92]);
      t.round(0.07, UP);
      t.smooth([0.82, -0.88], [0.9, -0.72]);
      t.smooth([1.02, -0.54], [1.14, -0.6], [1.22, -0.88]);
      t.straight([1.38, -0.86]);
      t.smooth([1.3, -0.5], [1.12, -0.26], [1.02, 0]);
      t.straight([1.5, 0]);
    },
  },
  { // Somebody asleep
    wide: 1.9,
    walk: (t) => {
      t.straight([0.6, 0]);
      t.round(0.54, UP);
      t.smooth([0.74, -0.1], [0.8, -0.24], [0.6, -0.18], [0.42, -0.27]);
      t.smooth([0.54, -0.3], [0.64, -0.38], [0.54, -0.58]);
      t.smooth([0.41, -0.49], [0.27, -0.58]); t.smooth([0.41, -0.49], [0.54, -0.58]); t.straight([0.68, -0.58]);
      t.smooth([0.8, -0.49], [0.94, -0.58]);
      t.smooth([1.18, -0.6], [1.22, -0.36], [1.34, -0.3], [1.62, -0.38], [1.8, -0.24], [1.84, 0]);
      t.straight([1.9, 0]);
    },
  },
  { // A bicycle
    wide: 1.6,
    walk: (t) => {
      t.straight([0.34, 0]); t.round(0.31, UP);
      t.straight([0.34, -0.31], [0.54, -0.78], [0.42, -0.82], [0.66, -0.82], [0.54, -0.78], [0.7, -0.31], [0.34, -0.31], [0.7, -0.31], [1.04, -0.7], [0.56, -0.7], [1.04, -0.7], [1.0, -0.88]);
      t.smooth([1.12, -0.96], [1.2, -0.86], [1.06, -0.8]);
      t.straight([1.04, -0.7], [1.24, -0.31], [1.24, 0]); t.round(0.31, UP);
      t.straight([1.6, 0]);
    },
  },
  { wide: 1.2, walk: (t) => t.straight([0.12, 0], [0.12, -0.56], [0, -0.56], [0.56, -1.1], [0.76, -0.9], [0.76, -1.1], [0.9, -1.1], [0.9, -0.76], [1.12, -0.56], [1.0, -0.56], [1.0, 0], [0.68, 0], [0.68, -0.38], [0.44, -0.38], [0.44, 0], [1.2, 0]) }, // Home
  { // A cat
    wide: 1.2,
    walk: (t) => {
      t.straight([0.36, 0]);
      t.smooth([0.12, -0.04], [0.06, -0.24], [-0.04, -0.4], [0.06, -0.54], [0.14, -0.42], [0.2, -0.2], [0.3, -0.12]);
      t.smooth([0.28, -0.42], [0.4, -0.66], [0.44, -0.86], [0.44, -1.12]);
      t.straight([0.56, -0.98], [0.7, -0.98], [0.84, -1.12]);
      t.smooth([0.88, -0.84], [0.78, -0.68], [0.7, -0.62]);
      t.smooth([0.82, -0.4], [0.84, -0.12], [0.94, 0]);
      t.straight([0.7, 0], [0.68, -0.26], [0.7, 0], [1.2, 0]);
    },
  },
  { // A swan
    wide: 1.4,
    walk: (t) => {
      t.smooth([0.12, -0.14], [0.02, -0.42]);
      t.smooth([0.24, -0.38], [0.36, -0.52], [0.62, -0.5], [0.78, -0.42]);
      t.smooth([0.92, -0.5], [0.78, -0.74], [0.8, -1.0], [0.98, -1.06], [1.08, -0.96]);
      t.straight([1.26, -0.86], [1.04, -0.84]);
      t.smooth([0.94, -0.84], [1.0, -0.62], [1.1, -0.36], [0.96, -0.06], [0.7, 0]);
      t.smooth([0.4, -0.06], [0.36, -0.26], [0.6, -0.32], [0.66, -0.16], [0.7, 0]);
      t.straight([1.4, 0]);
    },
  },
  { // A whale
    wide: 1.8,
    walk: (t) => {
      t.smooth([-0.02, -0.3], [0.2, -0.56], [0.44, -0.62]);
      t.smooth([0.44, -0.82], [0.3, -1.02], [0.18, -0.9]); t.smooth([0.34, -1.02], [0.46, -0.86], [0.6, -1.04], [0.74, -0.9]); t.smooth([0.6, -1.0], [0.48, -0.84], [0.46, -0.62]);
      t.smooth([0.86, -0.56], [1.16, -0.28], [1.4, -0.36], [1.46, -0.6]);
      t.smooth([1.26, -0.72], [1.24, -0.86], [1.42, -0.86], [1.52, -0.72]); t.smooth([1.62, -0.88], [1.8, -0.84], [1.76, -0.7], [1.58, -0.58]);
      t.smooth([1.56, -0.2], [1.3, 0]);
      t.straight([1.8, 0]);
    },
  },
  { wide: 1.2, walk: (t) => { t.straight([0.5, 0], [0.52, -0.42]); t.smooth([0.26, -0.36], [0.12, -0.52], [0.22, -0.7], [0.18, -0.92], [0.4, -1.0], [0.58, -1.2], [0.8, -1.06], [1.0, -0.98], [0.98, -0.76], [1.08, -0.56], [0.88, -0.38], [0.68, -0.42]); t.straight([0.7, 0], [1.2, 0]); } }, // A tree
  { wide: 1.3, walk: (t) => { t.straight([0.65, 0]); t.smooth([0.3, -0.34], [0.12, -0.72], [0.3, -1.0], [0.56, -0.96], [0.65, -0.72]); t.smooth([0.74, -0.96], [1.0, -1.0], [1.18, -0.72], [1.0, -0.34], [0.65, 0]); t.straight([1.3, 0]); } }, // A heart
  { wide: 1.4, walk: (t) => { t.straight([0.36, 0], [0.12, -0.3], [0.62, -0.3], [0.62, -1.2]); t.smooth([0.96, -0.92], [1.12, -0.44]); t.straight([0.62, -0.44], [0.2, -0.44]); t.smooth([0.46, -0.74], [0.62, -1.1]); t.straight([0.62, -0.3], [1.28, -0.3], [1.04, 0], [0.36, 0], [1.4, 0]); } }, // A boat
  { // A snail
    wide: 1.6,
    walk: (t) => {
      t.straight([0.6, 0]);
      t.round(0.42, UP); t.straight([0.6, 0]); t.round(0.28, UP); t.straight([0.6, 0]); t.round(0.14, UP);
      t.smooth([1.0, -0.04], [1.14, -0.18], [1.18, -0.5]);
      t.straight([1.08, -0.76], [1.22, -0.56], [1.38, -0.76], [1.34, -0.48]);
      t.smooth([1.38, -0.2], [1.42, -0.04], [1.6, 0]);
    },
  },
  { // An elephant
    wide: 1.6,
    walk: (t) => {
      t.straight([0.18, 0], [0.14, -0.48], [0.02, -0.3], [0.13, -0.56]);
      t.smooth([0.24, -0.84], [0.5, -0.92], [0.74, -0.84]);
      t.smooth([0.56, -0.66], [0.62, -0.44], [0.84, -0.44], [0.96, -0.66], [0.82, -0.86]);
      t.smooth([1.02, -1.0], [1.24, -0.84], [1.28, -0.5], [1.34, -0.24], [1.5, -0.32]);
      t.smooth([1.4, -0.08], [1.2, -0.14], [1.12, -0.42]);
      t.straight([1.0, -0.38], [1.0, 0], [0.78, 0], [0.78, -0.3]);
      t.smooth([0.6, -0.26], [0.42, -0.3]);
      t.straight([0.42, 0], [1.6, 0]);
    },
  },
  { // A rabbit
    wide: 1.2,
    walk: (t) => {
      t.straight([0.2, 0]); t.smooth([0.02, -0.06], [0.0, -0.22], [0.12, -0.26]);
      t.smooth([0.18, -0.54], [0.44, -0.64], [0.62, -0.62]);
      t.smooth([0.5, -0.96], [0.56, -1.2], [0.68, -1.02], [0.72, -0.7]); t.smooth([0.78, -1.04], [0.92, -1.18], [0.94, -0.96], [0.82, -0.68]);
      t.smooth([1.02, -0.6], [1.06, -0.44], [0.92, -0.34], [0.86, -0.3], [0.86, -0.12], [0.98, 0]);
      t.straight([0.62, 0]); t.smooth([0.66, -0.2], [0.48, -0.34], [0.34, -0.22]); t.smooth([0.5, -0.3], [0.64, -0.18], [0.62, 0]);
      t.straight([1.2, 0]);
    },
  },
  { wide: 1.8, walk: (t) => { t.straight([0.2, 0], [0.2, -0.2], [0.38, -0.2], [0.38, -0.4], [0.56, -0.4], [0.56, -0.6], [0.74, -0.6], [0.74, -0.8], [0.82, -0.8], [0.82, -1.24], [1.12, -1.12], [0.82, -1.0], [0.82, -0.8], [0.96, -0.8]); t.smooth([1.14, -0.62], [1.28, -0.24], [1.5, -0.04], [1.8, 0]); } }, // Steps and a slide
  { // Somebody who dances
    wide: 1.2,
    walk: (t) => {
      t.straight([0.16, 0]); t.smooth([0.34, -0.22], [0.5, -0.5]); t.smooth([0.46, -0.68], [0.52, -0.84]);
      t.smooth([0.32, -0.82], [0.2, -1.04]); t.smooth([0.36, -0.84], [0.56, -0.86], [0.6, -0.92]);
      t.round(0.14, UP + 0.3);
      t.smooth([0.64, -0.84], [0.82, -0.72], [1.02, -0.92]); t.smooth([0.84, -0.66], [0.68, -0.72], [0.62, -0.5]);
      t.smooth([0.86, -0.4], [0.76, -0.14], [0.86, -0.08]); t.straight([0.78, 0], [1.2, 0]);
    },
  },
  { // A small car in a hurry
    wide: 1.6,
    walk: (t) => {
      t.smooth([0.02, -0.12], [0.06, -0.38], [0.36, -0.46]); t.smooth([0.48, -0.8], [0.76, -0.84], [1.0, -0.76], [1.12, -0.46]);
      t.straight([0.36, -0.46], [0.74, -0.46], [0.74, -0.82], [0.74, -0.46], [1.12, -0.46]);
      t.smooth([1.42, -0.42], [1.5, -0.26], [1.48, 0]);
      t.straight([1.16, 0]); t.round(0.17, UP); t.straight([0.38, 0]); t.round(0.17, UP); t.straight([1.6, 0]);
    },
  },
  { // A cup, still warm
    wide: 1.3,
    walk: (t) => {
      t.straight([0.9, 0], [0.34, 0]); t.smooth([0.16, -0.2], [0.14, -0.54]); t.straight([0.6, -0.54]);
      t.smooth([0.48, -0.74], [0.68, -0.88], [0.54, -1.12]); t.smooth([0.76, -0.9], [0.58, -0.74], [0.68, -0.54]);
      t.straight([1.02, -0.54]); t.smooth([1.26, -0.56], [1.28, -0.3], [0.98, -0.22]); t.smooth([1.03, -0.36], [1.02, -0.54]); t.smooth([1.02, -0.2], [0.86, 0]);
      t.straight([1.3, 0]);
    },
  },
];

export const lineBecomesJourney: PatternGenerator = {
  name: 'line-becomes-journey',
  displayName: 'Line Becomes Journey',
  description:
    'One single line goes for a walk. It becomes a mountain, a dog, a chair with somebody in it, a wave, a loop for joy, a kettle, a sleeping face and a bicycle, and then it goes on as a line.',
  paramDefs,

  generate(ctx, options) {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const detours = getParam(options, paramDefs, 'detours');
    const calm = getParam(options, paramDefs, 'calm');

    const look = lookOf(bg, fgColors);
    const { ink, pale, night, single } = look;
    const unit = unitOf(options, getParam(options, paramDefs, 'granularity'), 0.17, 54);
    const weight = Math.max(0.062, 1.3 / unit) * getParam(options, paramDefs, 'lineWeight');
    const [slideX, slideY, first] = rolls(forkRand(rand), 3);
    const thingAt = forkPlaces(rand);
    const fieldAt = forkPlaces(rand);

    const tone = (level: number) => lerpColor(ink, pale, level);
    const paper = single ? tone(night ? 0.04 : 0.97) : night ? lerpColor(near(look, 214, 0.16), ink, 0.3) : lerpColor(near(look, 46, 0.92), pale, 0.72);
    const line = night ? pale : ink;
    const fields = single
      ? (night ? [0.36, 0.44, 0.28] : [0.52, 0.62, 0.42]).map(tone)
      : ([[46, 0.8], [6, 0.56], [205, 0.66], [150, 0.5], [26, 0.68], [330, 0.7]] as const).map(([hue, level]) => near(look, hue, night ? level - 0.14 : level));
    const washes = single ? (night ? [0.12, 0.16] : [0.88, 0.84]).map(tone) : fields.map((color) => lerpColor(color, paper, night ? 0.72 : 0.66));

    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const STEP = 1.86 + calm * 1.1;
    const ROW = 1.74;
    const rowsFrom = Math.floor(-halfY / ROW) - 2;
    const footOf = (row: number) => (row + (slideY - 0.5) * 0.5) * ROW + 0.42;
    const shiftOf = (row: number) => slideX + (wrap(row, 2) ? 0.5 : 0);
    const eachPlace = (row: number, margin: number, draw: (x: number, k: number) => void) => {
      for (let k = Math.floor((-halfX - margin) / STEP - shiftOf(row)); (k + shiftOf(row)) * STEP < halfX + margin; k++) draw((k + shiftOf(row)) * STEP, k);
    };
    const thingOf = (row: number, k: number) => {
      const own = rolls(thingAt(row, k), 4);
      const detour = DETOURS[wrap(k * 5 + row * 8 + Math.floor(first * DETOURS.length), DETOURS.length)];
      return { own, detour, size: 0.94 + own[1] * 0.1, here: own[0] < detours };
    };

    // Calm fields far behind
    for (let row = rowsFrom; footOf(row) < halfY + 3; row++) eachPlace(row, 3, (x, k) => {
      const own = rolls(fieldAt(row, k), 6);
      if (own[0] > 0.3) return;
      ctx.fillStyle = washes[Math.floor(own[1] * washes.length)];
      ctx.beginPath();
      const [cx, cy, r] = [x + own[2] * STEP * 0.5, footOf(row) - 0.6 + (own[3] - 0.5) * 0.5, 0.72 + own[4] * 0.4];
      if (own[5] < 0.45) ctx.arc(cx, cy, r, 0, TAU);
      else if (own[5] < 0.75) { ctx.arc(cx, footOf(row), r * 1.1, Math.PI, TAU); ctx.closePath(); }
      else ctx.roundRect(cx - r * 1.3, cy - r * 0.6, r * 2.6, r * 1.2, r * 0.6);
      ctx.fill();
    });

    for (let row = rowsFrom; footOf(row) < halfY + 1.6; row++) {
      const foot = footOf(row);
      // The flat colours were printed a little beside the line
      eachPlace(row, 1.6, (x, k) => {
        const { own, detour, size, here } = thingOf(row, k);
        if (!here || own[2] > 0.72) return;
        ctx.fillStyle = fields[wrap(k * 2 + row + Math.floor(own[3] * 2), fields.length)];
        ctx.beginPath();
        const [left, top] = [x - (detour.wide * size) / 2 + 0.07, foot + 0.05];
        ctx.moveTo(left, top);
        detour.walk(new Thread(ctx, left, top, size));
        ctx.fill();
      });
      // One path from edge to edge
      ctx.beginPath();
      ctx.moveTo(-halfX - 2.4, foot);
      eachPlace(row, 1.6, (x, k) => {
        const { detour, size, here } = thingOf(row, k);
        if (!here) return;
        const left = x - (detour.wide * size) / 2;
        ctx.lineTo(left, foot);
        detour.walk(new Thread(ctx, left, foot, size));
      });
      ctx.lineTo(halfX + 2.4, foot);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = weight;
      ctx.strokeStyle = line;
      ctx.stroke();
    }
    ctx.restore();
  },
};
