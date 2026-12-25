import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { enterVisibleFrame, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'quietArea',
    label: 'Quiet Area',
    type: 'select',
    options: [
      { value: 0, label: 'Left' },
      { value: 1, label: 'Right' },
      { value: 2, label: 'Top' },
      { value: 3, label: 'Bottom' },
    ],
    defaultValue: 0,
  },
  { key: 'orbSize', label: 'Orb Size', type: 'slider', min: 0.7, max: 1.3, step: 0.05, defaultValue: 1 },
  { key: 'grain', label: 'Grain', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.6 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

const brightness = (hex: string) => {
  const [r, g, b] = hexToRgb(hex);
  return r * 0.3 + g * 0.59 + b * 0.11;
};

interface Orb {
  x: number;
  y: number;
  r: number;
  color: number;
}

/** An orb that joins a group: its size next to the group's main orb, and whether it sits in front of it or stands clear. */
interface Follower {
  size: number;
  overlaps: boolean;
}
const GROUPINGS: { main: number; followers: Follower[]; answer: boolean }[] = [
  // A big planet with a moon in front and a small one beyond.
  { main: 1, followers: [{ size: 0.38, overlaps: true }, { size: 0.13, overlaps: false }], answer: false },
  // A big orb on one side, answered by a small group on the other.
  { main: 0.88, followers: [{ size: 0.12, overlaps: false }], answer: true },
  // Three of nearly equal weight, leaning on each other.
  { main: 0.72, followers: [{ size: 0.76, overlaps: true }, { size: 0.5, overlaps: true }, { size: 0.16, overlaps: false }], answer: false },
  // A main orb trailing smaller and smaller ones.
  { main: 0.8, followers: [{ size: 0.5, overlaps: false }, { size: 0.26, overlaps: false }, { size: 0.13, overlaps: false }], answer: false },
];
const ANSWER: Follower[] = [{ size: 0.62, overlaps: true }, { size: 0.3, overlaps: false }];

// scheme-mode: semantic — each sphere runs from a light to a dark foreground, or to the background
export const grainyGradientOrbs: PatternGenerator = {
  name: 'grainy-gradient-orbs',
  displayName: 'Grainy Gradient Orbs',
  description:
    'Large soft spheres lit from one side and shaded with visible airbrush grain, gathered like risograph planets and moons beside plenty of empty space for a title',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = enterVisibleFrame(ctx, options);
    const quietArea = getParam(options, paramDefs, 'quietArea');
    const orbSize = getParam(options, paramDefs, 'orbSize');
    const grain = getParam(options, paramDefs, 'grain');
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = forkRand(rand);
    const minSide = Math.min(width, height);
    const sideways = quietArea < 2;
    const depth = sideways ? width : height;
    const span = sideways ? height : width;
    const place = (d: number, s: number) => {
      if (quietArea === 0) return { x: width - d, y: s };
      if (quietArea === 1) return { x: d, y: s };
      if (quietArea === 2) return { x: s, y: height - d };
      return { x: s, y: d };
    };

    const light = -Math.PI * (0.2 + random() * 0.6);
    const lx = Math.cos(light);
    const ly = Math.sin(light);
    // Everything stays within this depth, which keeps the quiet side empty.
    const limit = depth * 0.5;
    const orbs: { d: number; s: number; r: number; color: number }[] = [];
    const fits = (d: number, s: number, r: number, front: boolean) =>
      d + r <= limit &&
      d > -r * 0.4 &&
      s > -r * 0.4 &&
      s < span + r * 0.4 &&
      orbs.every((o) => {
        const distance = Math.hypot(o.d - d, o.s - s);
        // Well apart, or a smaller one clearly in front. Orbs that only just touch look like a mistake.
        if (distance > (o.r + r) * 1.07) return true;
        return front && r < o.r * 0.85 && distance > o.r * 0.75 && distance < o.r + r * 0.45;
      });
    /** Places one group around a main orb. */
    const addGroup = (own: Rand, at: number, mainR: number, followers: Follower[]) => {
      const firstColor = Math.floor(own() * fgColors.length);
      let main: { d: number; s: number; r: number } | undefined;
      for (let attempt = 0; attempt < 24 && !main; attempt++) {
        const r = mainR * (1 - attempt * 0.02);
        // Anywhere from half off the edge to fully inside, as far as the quiet side allows.
        const inner = Math.max(-r * 0.2, limit - r);
        const d = -r * 0.2 + own() * (inner + r * 0.2);
        const s = at + (own() - 0.5) * r * (0.3 + attempt * 0.12);
        if (fits(d, s, r, false)) main = { d, s, r };
      }
      if (!main) return;
      orbs.push({ ...main, color: firstColor });
      let heading = own() * TAU;
      followers.forEach(({ size, overlaps }, i) => {
        const r = main.r * size * (0.88 + own() * 0.24);
        for (let attempt = 0; attempt < 24; attempt++) {
          const angle = heading + (own() - 0.5) * (0.6 + attempt * 0.3);
          const away = overlaps ? main.r * (0.86 + own() * 0.16) + r * 0.12 : (main.r + r) * 1.1 + main.r * own() * (0.2 + i * 0.35);
          const d = main.d + Math.cos(angle) * away;
          const s = main.s + Math.sin(angle) * away;
          if (!fits(d, s, r, overlaps)) continue;
          orbs.push({ d, s, r, color: firstColor + i + 1 });
          break;
        }
        // Mostly carry on around the main orb, so followers gather instead of circling it evenly.
        heading += 0.7 + own() * 1.1;
      });
    };

    // Higher granularity adds groups along the edge. The main group shrinks least, so the picture keeps a hero.
    const groups = Math.max(1, Math.min(10, Math.round(Math.pow(granularity, 1.25))));
    const shrink = Math.pow(granularity, 0.4);
    const mainShrink = Math.pow(granularity, granularity > 1 ? 0.2 : 0.4);
    const star = random();
    const slots = Array.from({ length: groups }, (_, i) => i);
    // The main group takes a seeded place, and its neighbours follow outwards from there.
    const starAt = star * groups;
    slots.sort((p, q) => Math.abs(p + 0.5 - starAt) - Math.abs(q + 0.5 - starAt));
    slots.forEach((slot, i) => {
      const own = createRandom(Math.floor(random() * 4294967296));
      const grouping = GROUPINGS[Math.floor(own() * GROUPINGS.length)];
      const jitter = own();
      const rank = i === 0 ? 1 : 0.5 + own() * 0.4;
      const mainR = ((minSide * 0.38) / (i === 0 ? mainShrink : shrink)) * orbSize * grouping.main * rank;
      const at = (groups === 1 ? 0.12 + jitter * 0.76 : (slot + 0.25 + jitter * 0.5) / groups) * span;
      addGroup(own, at, mainR, grouping.followers);
      if (grouping.answer) {
        const step = span / groups;
        const across = at + (at > (slot + 0.5) * step ? -1 : 1) * step * 0.55;
        addGroup(own, across, mainR * 0.45, ANSWER);
      }
    });
    // Small filler gathers near the orbs that are already there.
    const filler = Math.min(40, Math.round((granularity - 1) * 5));
    for (let i = 0; i < filler; i++) {
      const own = createRandom(Math.floor(random() * 4294967296));
      const near = orbs[Math.floor(own() * orbs.length)];
      const r = ((minSide * (0.022 + own() * 0.026)) / shrink) * orbSize;
      for (let attempt = 0; attempt < 12 && near; attempt++) {
        const angle = own() * TAU;
        const away = (near.r + r) * 1.12 + own() * near.r * 0.6;
        const d = near.d + Math.cos(angle) * away;
        const s = near.s + Math.sin(angle) * away;
        if (!fits(d, s, r, false)) continue;
        orbs.push({ d, s, r, color: Math.floor(own() * fgColors.length) });
        break;
      }
    }

    const cell = Math.max(1, (minSide * 0.0034) / Math.sqrt(Math.max(1, granularity)));
    // Large orbs first, so the small ones pass in front.
    const placed: Orb[] = orbs.sort((p, q) => q.r - p.r).map(({ d, s, r, color }) => ({ ...place(d, s), r, color }));
    for (const orb of placed) {
      const own = createRandom(Math.floor(random() * 4294967296));
      const { x, y, r } = orb;
      const index = orb.color % fgColors.length;
      const main = fgColors[index];
      const partner = [...fgColors.slice(index + 1), ...fgColors, bg].find(
        (color) => color !== main && contrastRatio(color, main) >= 2,
      ) ?? bg;
      const [lit, shade] = brightness(main) >= brightness(partner) ? [main, partner] : [partner, main];
      const middle = lerpColor(lit, shade, 0.45);

      const gradient = ctx.createRadialGradient(x + lx * r * 0.5, y + ly * r * 0.5, 0, x + lx * r * 0.12, y + ly * r * 0.12, r * 1.12);
      gradient.addColorStop(0, lit);
      gradient.addColorStop(0.3, lerpColor(lit, middle, 0.45));
      gradient.addColorStop(0.62, middle);
      gradient.addColorStop(1, shade);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();

      // Airbrush grain: dark specks gather away from the light, pale ones towards it, and a few miss the edge.
      const steps = Math.min(420, Math.ceil((r * 1.1) / cell));
      const step = (r * 1.1) / steps;
      const dark: number[] = [];
      const pale: number[] = [];
      const spray: number[] = [];
      for (let gy = -steps; gy <= steps; gy++) {
        for (let gx = -steps; gx <= steps; gx++) {
          const u = (gx * step) / r;
          const v = (gy * step) / r;
          const d2 = u * u + v * v;
          if (d2 > 1.21) continue;
          const chance = own();
          const px = x + (gx + own() - 0.5) * step;
          const py = y + (gy + own() - 0.5) * step;
          if (px < -2 || py < -2 || px > width + 2 || py > height + 2) continue;
          if (d2 > 0.985) {
            if (chance < grain * 0.16 * (1 - (Math.sqrt(d2) - 0.99) / 0.11)) spray.push(px, py);
            continue;
          }
          const facing = (u * lx + v * ly) * 0.72 + Math.sqrt(1 - d2) * 0.7;
          const shadow = Math.max(0, Math.min(1, 0.78 - facing));
          const glow = Math.max(0, facing - 0.45);
          if (chance < shadow * shadow * grain * 1.1) dark.push(px, py);
          else if (chance > 1 - glow * grain * 0.75) pale.push(px, py);
        }
      }
      const speck = step * 1.05;
      const dab = (color: string, spots: number[]) => {
        ctx.fillStyle = color;
        for (let i = 0; i < spots.length; i += 2) ctx.fillRect(spots[i] - speck / 2, spots[i + 1] - speck / 2, speck, speck);
      };
      dab(shade, dark);
      dab(lit, pale);
      dab(middle, spray);
    }
    ctx.restore();
  },
};
