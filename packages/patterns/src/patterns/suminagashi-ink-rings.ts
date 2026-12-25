import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point, type Rand, tossLayout, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'drops', label: 'Drop Centres', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'drift', label: 'Drift', min: 0.25, max: 1.5, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'ringCount', label: 'Ring Count', min: 8, max: 30, step: 1, defaultValue: 18 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;

/**
 * The drift of the water: a chain of shears, each pushing the surface along one
 * direction by an amount that changes only across it. Every step keeps areas and
 * can be undone, so rings never cross.
 */
function createDrift(rand: Rand, amount: number): (p: Point) => Point {
  const wind = rand() * TAU;
  const shears = [
    { turn: 0, scale: 1.3, push: 0.3 },
    { turn: 1.45, scale: 1.7, push: 0.16 },
    { turn: 0.35, scale: 3.4, push: 0.1 },
    { turn: 1.9, scale: 4.6, push: 0.055 },
    { turn: -0.4, scale: 7.5, push: 0.036 },
    { turn: 0.9, scale: 11, push: 0.016 },
    { turn: 2.5, scale: 17, push: 0.007 },
  ].map(({ turn, scale, push }) => {
    const angle = wind + turn + (rand() - 0.5) * 0.4;
    const table = Array.from({ length: 256 }, () => rand() * 2 - 1);
    // Strong drift bends whole groups; the fine ripples stay fine, or the rings would crumble.
    const strength = scale > 3 ? Math.min(amount, 0.8) : amount;
    return { dx: Math.cos(angle), dy: Math.sin(angle), scale, push: push * strength, table };
  });
  return (p) => {
    let { x, y } = p;
    for (const { dx, dy, scale, push, table } of shears) {
      const across = (x * -dy + y * dx) * scale + 128;
      const i = Math.floor(across);
      const t = across - i;
      // Quintic easing keeps the lines free of kinks.
      const s = t * t * t * (t * (t * 6 - 15) + 10);
      const shift = (table[i & 255] * (1 - s) + table[(i + 1) & 255] * s) * push;
      x += dx * shift;
      y += dy * shift;
    }
    return { x, y };
  };
}

interface Visit {
  x: number;
  y: number;
  /** Squared radius of everything dropped here during this visit. */
  area: number;
  /** Rings from the outside in: squared radius, and whether it is ink or clear water. */
  rings: { area: number; ink: boolean; age: number }[];
}

/** How often the brush goes round the centres at most. It bounds the work per point. */
const MAX_ROUNDS = 14;

/**
 * Touch the water with ink and clear drops in turn, going round a few centres.
 * All drops together cover a circle of radius 0.9.
 */
function dropInk(rand: Rand, centres: number, count: number): Visit[] {
  const turn = rand() * TAU;
  const spots = Array.from({ length: 5 }, (_, i) => {
    const angle = turn + i * 2.4 + rand() * 0.6;
    const reach = i === 0 ? rand() * 0.12 : 0.2 + rand() * 0.34;
    return { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach, weight: 0.4 + rand() * 1.1 };
  }).slice(0, centres);
  const wobble = Array.from({ length: 211 }, rand);
  const rounds = Math.min(MAX_ROUNDS, count);
  const visits: Visit[] = [];
  let age = 0;
  let total = 0;
  for (let round = 0; round < rounds; round++) {
    const share = Math.floor(((round + 1) * count) / rounds) - Math.floor((round * count) / rounds);
    spots.forEach(({ x, y, weight }, k) => {
      const areas: { area: number; ink: boolean; age: number }[] = [];
      for (let i = 0; i < share; i++) {
        const roll = wobble[((age + i) * 7 + k * 31) % wobble.length];
        const pause = wobble[((age + i) * 11 + k * 17 + 5) % wobble.length];
        // Clear drops are bigger, so ink stays a fine line; now and then one runs broad.
        areas.push({ area: weight * (0.42 + roll * 0.65 + (roll > 0.86 ? 1 : 0)), ink: true, age: age + i });
        areas.push({ area: weight * (0.7 + pause * pause * 2.6), ink: false, age: age + i });
      }
      const sum = areas.reduce((all, ring) => all + ring.area, 0);
      let inside = sum;
      const rings = areas.map((ring) => {
        const area = inside;
        inside -= ring.area;
        return { ...ring, area };
      });
      visits.push({ x, y, area: sum, rings });
      total += sum;
    });
    age += share;
  }
  const scale = 0.81 / total;
  return visits.map((visit) => ({
    ...visit,
    area: visit.area * scale,
    rings: visit.rings.map((ring) => ({ ...ring, area: ring.area * scale })),
  }));
}

/** Trace a closed curve with more points where it is stretched. `step` is the longest side in pixels. */
function traceAdaptive(ctx: CanvasRenderingContext2D, place: (angle: number) => Point, step: number): void {
  const start = 24;
  const add = (a: number, from: Point, b: number, to: Point, depth: number) => {
    if (depth < 9 && Math.hypot(to.x - from.x, to.y - from.y) > step) {
      const middle = (a + b) / 2;
      const point = place(middle);
      add(a, from, middle, point, depth + 1);
      add(middle, point, b, to, depth + 1);
    } else {
      ctx.lineTo(to.x, to.y);
    }
  };
  const first = place(0);
  ctx.moveTo(first.x, first.y);
  let previous = first;
  for (let i = 1; i <= start; i++) {
    const point = i === start ? first : place((i / start) * TAU);
    add(((i - 1) / start) * TAU, previous, (i / start) * TAU, point, 0);
    previous = point;
  }
  ctx.closePath();
}

// scheme-mode: semantic — bg water, foreground inks
export const suminagashiInkRings: PatternGenerator = {
  name: 'suminagashi-ink-rings',
  displayName: 'Suminagashi Ink Rings',
  description:
    'Japanese floating-ink marbling: fine nested rings of sumi ink drift, stretch and pinch on calm water like wood grain, with wide open space between the groups.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const drops = Math.round(getParam(options, paramDefs, 'drops'));
    const drift = getParam(options, paramDefs, 'drift');
    const ringCount = Math.round(getParam(options, paramDefs, 'ringCount'));
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    // The whole surface is pulled along the wind and squeezed across it.
    const wind = setting() * Math.PI;
    const stretch = 1 + 0.42 * drift;
    const sweep = createDrift(setting, drift);
    const [wx, wy] = [Math.cos(wind), Math.sin(wind)];
    const flow = (x: number, y: number): Point => {
      const along = (x * wx + y * wy) * stretch;
      const across = (y * wx - x * wy) / stretch;
      const p = sweep({ x: along * wx - across * wy, y: along * wy + across * wx });
      return { x: width / 2 + p.x * unit, y: height / 2 + p.y * unit };
    };
    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.5);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const accents = withoutColor(pool, ink);

    // Pull and drift bring rings in from far outside, so groups are placed on a larger frame.
    const frame = Math.hypot(width, height) * stretch + unit * 1.4;
    const items = tossLayout(rand, {
      width: frame,
      height: frame,
      granularity: frame / unit,
      gap: 0.012,
      tiers: [
        { radius: 0.43, jitter: 0.16, fill: 0.95 },
        { radius: 0.17, jitter: 0.25, fill: 0.6 },
        { radius: 0.045, jitter: 0.4, fill: 0.13 },
      ],
    });
    for (const { x, y, r, tier, rand: random } of items) {
      const [hue, second, share, inkRand] = [random(), random(), random(), forkRand(random)];
      const reach = r / unit;
      const [cx, cy] = [(x - frame / 2) / unit, (y - frame / 2) / unit];
      const middle = flow(cx, cy);
      const bounds = r * stretch * 1.5 + unit * 0.12;
      if (middle.x < -bounds || middle.x > width + bounds || middle.y < -bounds || middle.y > height + bounds) continue;

      const main = hue < 0.45 ? ink : accents[Math.floor(((hue - 0.45) / 0.55) * accents.length) % accents.length];
      const partner = accents.length > 1 ? accents[Math.floor(second * accents.length)] : lerpColor(ink, bg, 0.35);
      // A small group with many centres would crumble into flecks.
      const centres = Math.max(1, Math.round([drops, Math.ceil(drops / 2), 1][tier] * Math.min(1, r / 70)));
      // Rings finer than this would only blur into a tint. More rings are still packed closer.
      const room = (r / 6) * (0.6 + (0.4 * ringCount) / 30);
      const count = Math.max(3, Math.round(Math.min(ringCount * [1, 0.6, 0.2][tier], room)));
      const visits = dropInk(inkRand, centres, count);
      const from = Math.floor(share * count * 0.7);
      visits.forEach((visit, v) => {
        const later = visits.slice(v + 1);
        for (const ring of visit.rings) {
          const radius = Math.sqrt(ring.area);
          const place = (angle: number): Point => {
            let px = visit.x + Math.cos(angle) * radius;
            let py = visit.y + Math.sin(angle) * radius;
            // A later drop moves every point away from it and keeps all areas the same.
            for (const drop of later) {
              const [dx, dy] = [px - drop.x, py - drop.y];
              const push = Math.sqrt(1 + drop.area / Math.max(1e-9, dx * dx + dy * dy));
              px = drop.x + dx * push;
              py = drop.y + dy * push;
            }
            return flow(cx + px * reach, cy + py * reach);
          };
          ctx.beginPath();
          traceAdaptive(ctx, place, Math.max(2.5, Math.min(5, r * 0.02)));
          ctx.fillStyle = !ring.ink ? bg : ring.age >= from && ring.age < from + 4 ? partner : main;
          ctx.fill();
        }
      });
    }
  },
};
