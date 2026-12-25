import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getOversampleScale,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  enterVisibleFrame,
  forkPlaces,
  forkRand,
  hasWarmth,
  nearestHue,
  withoutColor,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'burstSize', label: 'Firework Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'bursts', label: 'Fireworks at Once', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'crowd', label: 'Visitors', min: 0.35, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
type Shape = (ctx: Ctx) => void;
const TAU = Math.PI * 2;

const fill = (ctx: Ctx, color: string, shape: Shape) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  shape(ctx);
  ctx.fill();
};
const oval = (x: number, y: number, rx: number, ry = rx, turn = 0): Shape => (c) => {
  c.moveTo(x + rx * Math.cos(turn), y + rx * Math.sin(turn));
  c.ellipse(x, y, rx, ry, turn, 0, TAU);
};
const path = (...coords: number[]): Shape => (c) => {
  for (let i = 0; i < coords.length; i += 2) {
    if (i === 0) c.moveTo(coords[0], coords[1]);
    else c.lineTo(coords[i], coords[i + 1]);
  }
  c.closePath();
};
const pick = <T>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

// ── Fireworks ───────────────────────────────────────────────────────────────

interface Fire {
  ctx: Ctx;
  /** Radius when fully open, in pixels */
  R: number;
  /** 0 has just burst, 1 is about to go out */
  age: number;
  first: string;
  second: string;
  spark: string;
  sky: string;
  own: Rand;
}

interface Flight {
  angle: number;
  reach: number;
  /** Part of the flight that still glows */
  from: number;
  to?: number;
  /** How much the weight pulls the trail down */
  drop: number;
  wide: number;
  color: string;
  tip?: string;
  tipSize?: number;
  /** Where the stroke is widest, 0 to 1; 1 is at its head */
  belly?: number;
}

/** One glowing trail: a tapered stroke that slows down, bends under its weight and ends in a bright head. */
const trail = ({ ctx, R }: Fire, flight: Flight) => {
  const { angle, reach, from, to = 1, drop, wide, color, tip, tipSize = 1.3, belly = 1 } = flight;
  const at = (s: number): [number, number] => {
    const out = (1 - (1 - s) ** 1.7) * reach * R;
    return [Math.cos(angle) * out, Math.sin(angle) * out + drop * s * s * R];
  };
  const [x1, y1] = at(to);
  const head = Math.max(wide * R, 0.5);
  if (R < 34) {
    const [x0, y0] = at(from);
    const [mx, my] = at((from + to) / 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(head * 1.3, 0.8);
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(2 * mx - (x0 + x1) / 2, 2 * my - (y0 + y1) / 2, x1, y1);
    ctx.stroke();
  } else {
    const steps = 6;
    const spots = Array.from({ length: steps + 1 }, (_, i) => at(from + ((to - from) * i) / steps));
    const edge = spots.map(([x, y], i) => {
      const [ax, ay] = spots[Math.max(0, i - 1)];
      const [bx, by] = spots[Math.min(steps, i + 1)];
      const long = Math.hypot(bx - ax, by - ay) || 1;
      const t = i / steps;
      const half = head * (t <= belly ? 0.12 + (0.88 * t) / belly : Math.max(0.1, (1 - t) / (1 - belly)));
      return [x - ((by - ay) / long) * half, y + ((bx - ax) / long) * half, x + ((by - ay) / long) * half, y - ((bx - ax) / long) * half];
    });
    fill(ctx, color, (c) => {
      edge.forEach(([x, y], i) => (i === 0 ? c.moveTo(x, y) : c.lineTo(x, y)));
      for (let i = steps; i >= 0; i--) c.lineTo(edge[i][2], edge[i][3]);
      c.closePath();
    });
  }
  if (tip) fill(ctx, tip, oval(x1, y1, Math.max(head * tipSize, 0.7)));
};

/** Even fan of directions with a little scatter */
const fan = (count: number, own: Rand, scatter = 0.35) => {
  const turn = own() * TAU;
  return Array.from({ length: count }, (_, i) => turn + ((i + (own() - 0.5) * scatter) / count) * TAU);
};
const fewer = (R: number, count: number) => (R > 70 ? count : R > 34 ? Math.round(count * 0.72) : Math.round(count * 0.5));

const chrysanthemum = (fire: Fire) => {
  const { R, age, first, second, spark, own } = fire;
  const start = 0.06 + age * 0.5;
  const drop = 0.02 + age * 0.16;
  for (const angle of fan(fewer(R, 34), own)) trail(fire, { angle, reach: 0.94 + own() * 0.1, from: start, drop, wide: 0.02, color: first, tip: spark });
  for (const angle of fan(fewer(R, 22), own)) trail(fire, { angle, reach: 0.62 + own() * 0.08, from: start * 0.9, drop, wide: 0.02, color: second, tip: second });
  if (age < 0.7) for (const angle of fan(fewer(R, 12), own)) trail(fire, { angle, reach: 0.3 + own() * 0.05, from: 0.1, drop: drop * 0.5, wide: 0.02, color: spark });
};

const willow = (fire: Fire) => {
  const { R, age, first, spark, own, sky, ctx } = fire;
  const weight = 0.45 + age * 0.5;
  for (const [i, angle] of fan(fewer(R, 30), own).entries()) {
    const reach = 0.72 + own() * 0.22;
    trail(fire, { angle, reach, from: 0.12 + age * 0.2, drop: weight, wide: 0.0165, color: i % 3 ? first : lerpColor(first, spark, 0.5), belly: 0.55 });
    if (R > 34) {
      for (let k = 0; k < 3; k++) {
        const out = reach * R * (1 + own() * 0.03);
        const fall = weight * R + (0.05 + k * 0.07 + own() * 0.04) * R;
        fill(ctx, k === 2 ? lerpColor(first, sky, 0.45) : spark, oval(Math.cos(angle) * out, Math.sin(angle) * out + fall, Math.max(0.0085 * R * (1.2 - k * 0.25), 0.6)));
      }
    }
  }
};

const ring = (fire: Fire) => {
  const { R, age, first, second, spark, own } = fire;
  for (const angle of fan(fewer(R, 16), own)) trail(fire, { angle, reach: 0.5 + own() * 0.06, from: 0.1 + age * 0.3, drop: 0.05 + age * 0.05, wide: 0.024, color: second, tip: spark });
  const [tilt, flat] = [(own() - 0.5) * 1.1, 0.34 + own() * 0.16];
  const count = fewer(R, 30);
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * TAU;
    const [x, y] = [Math.cos(angle) * R, Math.sin(angle) * R * flat];
    const [px, py] = [x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)];
    const far = Math.hypot(px, py);
    trail(fire, { angle: Math.atan2(py, px), reach: far / R, from: 0.56, drop: 0.03, wide: 0.026, color: first, tip: i % 2 ? first : spark, tipSize: 1.5 });
  }
};

const heart = (fire: Fire) => {
  const { R, age, first, second, spark, own } = fire;
  const tilt = (own() - 0.5) * 0.5;
  const count = fewer(R, 40);
  for (const [scale, color, size] of [[1, first, 1], [0.6, second, 0.8]] as const) {
    const n = Math.round(count * (scale === 1 ? 1 : 0.62));
    for (let i = 0; i < n; i++) {
      const t = (i / n) * TAU;
      const x = (16 * Math.sin(t) ** 3) / 17;
      const y = -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)) / 17 - 0.08;
      const [px, py] = [(x * Math.cos(tilt) - y * Math.sin(tilt)) * scale, (x * Math.sin(tilt) + y * Math.cos(tilt)) * scale];
      const far = Math.hypot(px, py);
      if (far > 0.1) trail(fire, { angle: Math.atan2(py, px), reach: far, from: scale === 1 ? 0.52 : 0.62, drop: 0.02 + age * 0.03, wide: 0.026 * size, color, tip: scale === 1 && i % 2 ? spark : color, tipSize: 1.45 });
    }
  }
};

const palm = (fire: Fire) => {
  const { ctx, R, age, first, second, spark, own } = fire;
  for (const angle of fan(R > 34 ? 11 : 8, own, 0.5)) {
    const [reach, drop] = [0.84 + own() * 0.18, 0.3 + age * 0.2];
    trail(fire, { angle, reach, from: 0.02 + age * 0.14, drop, wide: 0.05, color: first, belly: 0.72 });
    trail(fire, { angle, reach: reach * 0.97, from: 0.3, to: 0.94, drop, wide: 0.02, color: spark, belly: 0.6 });
    if (R <= 34) continue;
    // Sparks thrown off each frond
    for (let k = 0; k < 7; k++) {
      const s = 0.45 + own() * 0.6;
      const out = (1 - (1 - Math.min(1, s)) ** 1.7) * reach * R;
      const [x, y] = [Math.cos(angle) * out + (own() - 0.5) * 0.18 * R, Math.sin(angle) * out + drop * s * s * R + (own() - 0.4) * 0.16 * R];
      fill(ctx, k % 2 ? second : spark, oval(x, y, 0.011 * R * (0.7 + own() * 0.7)));
    }
  }
};

const peony = (fire: Fire) => {
  const { ctx, R, age, first, second, spark, own } = fire;
  const shells: readonly (readonly [number, number, string])[] = [
    [1, 26, first],
    [0.78, 20, first],
    [0.56, 14, second],
    [0.32, 8, spark],
  ];
  for (const [reach, count, color] of shells) {
    for (const angle of fan(fewer(R, count), own, 0.2)) {
      const far = reach * R * (0.97 + own() * 0.06);
      const [x, y] = [Math.cos(angle) * far, Math.sin(angle) * far + age * reach * reach * 0.13 * R];
      fill(ctx, color, oval(x, y, Math.max(0.7, R * (0.022 + reach * 0.026) * (1.1 - age * 0.35))));
    }
  }
};

const thousandFlowers = (fire: Fire) => {
  const { ctx, R, first, second, spark, own } = fire;
  const places = [[0, 0], ...fan(6, own, 0.3).map((a) => [Math.cos(a) * 0.46, Math.sin(a) * 0.46]), ...fan(10, own, 0.3).map((a) => [Math.cos(a) * 0.88, Math.sin(a) * 0.88])];
  places.forEach(([x, y], i) => {
    const color = [first, spark, second][i % 3];
    const r = R * (0.17 + own() * 0.07);
    ctx.save();
    ctx.translate(x * R, y * R);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.018 * R, 0.8);
    ctx.beginPath();
    const petals = R > 34 ? 9 : 6;
    for (const angle of fan(petals, own, 0.2)) {
      ctx.moveTo(Math.cos(angle) * r * 0.34, Math.sin(angle) * r * 0.34);
      ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
    }
    ctx.stroke();
    fill(ctx, color, oval(0, 0, r * 0.14));
    ctx.restore();
  });
};

const FIREWORKS: readonly ((fire: Fire) => void)[] = [chrysanthemum, willow, ring, heart, palm, peony, thousandFlowers];
const HEART = 3;
const WILLOW = 1;

// ── Visitors seen from behind. One unit is the radius of a head; 0,0 is the nape. ──

interface Look {
  ctx: Ctx;
  robe: string;
  print: string;
  sash: string;
  skin: string;
  hair: string;
  trim: string;
  light: string;
  shade: string;
  /** Smallest detail that still shows, in units */
  pixel: number;
  own: Rand;
}

const robePrint = (kind: number, { ctx, print, pixel, own }: Look) => {
  ctx.fillStyle = print;
  ctx.strokeStyle = print;
  ctx.beginPath();
  if (kind === 0) {
    // Upright stripes
    const pitch = Math.max(0.42, pixel * 4);
    for (let x = -3; x <= 3; x += pitch) ctx.rect(x, -1, pitch * 0.36, 12);
    ctx.fill();
  } else if (kind === 1) {
    // Scattered blossoms
    for (let row = 0; row < 9; row++) {
      for (let col = -2; col <= 2; col++) {
        const [x, y] = [(col + (row % 2) * 0.5) * 1.25 + (own() - 0.5) * 0.4, 0.5 + row * 0.95 + (own() - 0.5) * 0.3];
        const r = 0.17 + own() * 0.09;
        for (let i = 0; i < 5; i++) oval(x + Math.cos((i / 5) * TAU) * r, y + Math.sin((i / 5) * TAU) * r, r * 0.72)(ctx);
      }
    }
    ctx.fill();
  } else if (kind === 2) {
    // Overlapping waves
    ctx.lineWidth = Math.max(0.09, pixel);
    for (let row = 0; row < 14; row++) {
      for (let col = -4; col <= 4; col++) {
        const [x, y] = [(col + (row % 2) * 0.5) * 0.9, 0.6 + row * 0.42];
        for (const r of pixel > 0.1 ? [0.4] : [0.42, 0.22]) {
          ctx.moveTo(x - r, y);
          ctx.arc(x, y, r, Math.PI, TAU);
        }
      }
    }
    ctx.stroke();
  } else if (kind === 3) {
    // Checks
    for (let row = 0; row < 16; row++) for (let col = -5; col <= 5; col++) if ((row + col) & 1) ctx.rect(col * 0.55, row * 0.55, 0.55, 0.55);
    ctx.fill();
  } else if (kind === 4) {
    // Dots
    for (let row = 0; row < 16; row++) for (let col = -5; col <= 5; col++) oval((col + (row % 2) * 0.5) * 0.62, 0.3 + row * 0.5, 0.12)(ctx);
    ctx.fill();
  }
};

const visitor = (look: Look, adult: boolean) => {
  const { ctx, robe, sash, skin, hair, trim, light, shade, pixel, own } = look;
  const [printRoll, styleRoll, armRoll, sideRoll, leanRoll, maskRoll, handRoll] = Array.from({ length: 7 }, own);
  const styles = ['bun', 'crop', 'bob', 'topknot', 'side'] as const;
  const style = adult ? pick(styles, styleRoll) : pick(['bob', 'tails', 'crop'] as const, styleRoll);
  const dressy = style === 'bun' || style === 'side' || style === 'tails' || style === 'bob';
  const side = sideRoll < 0.5 ? 1 : -1;
  const arm = armRoll < 0.34 ? 'fan' : armRoll < 0.46 ? 'point' : armRoll < 0.6 ? 'candy' : 'down';

  // Raised arm with a wide sleeve, behind the body
  if (arm !== 'down') {
    ctx.save();
    ctx.scale(side, 1);
    fill(ctx, skin, path(2.05, 0.35, 2.7, -1.35, 3.02, -1.25, 2.55, 0.6));
    fill(ctx, skin, oval(2.88, -1.45, 0.26, 0.3));
    fill(ctx, robe, (c) => {
      c.moveTo(1.0, 0.35);
      c.quadraticCurveTo(1.8, 0.45, 2.3, -0.5);
      c.lineTo(3.05, -0.25);
      c.quadraticCurveTo(3.25, 1.5, 2.95, 2.5);
      c.quadraticCurveTo(2.0, 2.3, 1.3, 2.2);
      c.closePath();
    });
    ctx.strokeStyle = shade;
    ctx.lineWidth = Math.max(0.09, pixel);
    ctx.beginPath();
    ctx.moveTo(1.45, 1.0);
    ctx.quadraticCurveTo(1.6, 1.6, 1.4, 2.3);
    ctx.stroke();
    if (arm === 'fan') {
      ctx.save();
      ctx.translate(2.95, -1.6);
      ctx.rotate(0.28);
      fill(ctx, lerpColor(trim, shade, 0.4), (c) => c.rect(-0.07, -0.6, 0.14, 1.2));
      fill(ctx, light, oval(0, -1.55, 1.12, 1.02));
      if (handRoll < 0.5) fill(ctx, sash === light ? trim : sash, (c) => c.arc(0, -1.55, 0.98, 0.15, Math.PI - 0.15));
      else fill(ctx, trim, oval(0, -1.6, 0.5));
      ctx.restore();
    } else if (arm === 'candy') {
      fill(ctx, light, path(2.86, -1.2, 2.98, -1.2, 3.02, -2.3, 2.9, -2.3));
      const puff = lerpColor(trim, light, 0.55);
      for (const [x, y, r] of [[2.95, -2.9, 0.75], [2.45, -2.65, 0.5], [3.45, -2.7, 0.52], [2.75, -3.4, 0.5], [3.25, -3.35, 0.48]]) fill(ctx, puff, oval(x, y, r));
    } else {
      fill(ctx, skin, path(2.78, -1.6, 2.95, -2.15, 3.08, -2.1, 3.02, -1.55));
    }
    ctx.restore();
  }

  // Robe with hanging sleeves
  const body: Shape = (c) => {
    c.moveTo(-0.62, -0.12);
    c.quadraticCurveTo(-1.1, 0.28, -1.72, 0.46);
    c.quadraticCurveTo(-2.12, 0.66, -2.2, 1.5);
    c.lineTo(-2.42, 4.1);
    c.quadraticCurveTo(-1.9, 4.5, -1.36, 4.35);
    c.lineTo(-1.42, 9);
    c.lineTo(1.42, 9);
    c.lineTo(1.36, 4.35);
    c.quadraticCurveTo(1.9, 4.5, 2.42, 4.1);
    c.lineTo(2.2, 1.5);
    c.quadraticCurveTo(2.12, 0.66, 1.72, 0.46);
    c.quadraticCurveTo(1.1, 0.28, 0.62, -0.12);
    c.closePath();
  };
  fill(ctx, robe, body);
  ctx.save();
  ctx.beginPath();
  body(ctx);
  ctx.clip();
  if (pixel < 0.25) robePrint(Math.floor(printRoll * 6), look);
  ctx.strokeStyle = shade;
  ctx.lineWidth = Math.max(0.1, pixel);
  ctx.beginPath();
  for (const s of [-1, 1]) {
    ctx.moveTo(s * 1.3, 1.3);
    ctx.quadraticCurveTo(s * 1.24, 2.6, s * 1.36, 4.5);
  }
  ctx.moveTo(0, 0.6);
  ctx.lineTo(0, 9);
  ctx.stroke();
  ctx.restore();

  // Sash: a wide one with a bow, or a narrow one with a knot
  if (dressy) {
    fill(ctx, sash, path(-1.3, 1.95, 1.3, 1.95, 1.34, 3.35, -1.34, 3.35));
    for (const s of [-1, 1]) {
      fill(ctx, lerpColor(sash, light, 0.16), (c) => {
        c.moveTo(0, 2.25);
        c.quadraticCurveTo(s * 0.9, 1.35, s * 1.6, 1.75);
        c.quadraticCurveTo(s * 1.85, 2.4, s * 1.55, 3.0);
        c.quadraticCurveTo(s * 0.8, 3.1, 0, 2.7);
        c.closePath();
      });
      fill(ctx, lerpColor(sash, shade, 0.22), path(s * 0.1, 2.7, s * 0.62, 2.8, s * 0.8, 4.3, s * 0.3, 4.4));
    }
    fill(ctx, trim, (c) => c.roundRect(-0.34, 2.08, 0.68, 0.8, 0.18));
  } else {
    fill(ctx, sash, path(-1.38, 2.95, 1.38, 2.95, 1.38, 3.55, -1.38, 3.55));
    fill(ctx, lerpColor(sash, light, 0.2), path(-0.5, 2.7, 0.2, 2.85, 0.55, 3.7, -0.1, 3.9, -0.5, 3.4));
  }

  // Nape and collar
  fill(ctx, skin, (c) => {
    c.moveTo(-0.42, -0.9);
    c.lineTo(-0.44, -0.1);
    c.quadraticCurveTo(0, 0.62, 0.44, -0.1);
    c.lineTo(0.42, -0.9);
    c.closePath();
  });
  ctx.strokeStyle = contrastingColor(robe, [light, trim, shade], 1.6);
  ctx.lineWidth = 0.24;
  ctx.beginPath();
  ctx.moveTo(-0.66, -0.2);
  ctx.quadraticCurveTo(0, 0.92, 0.66, -0.2);
  ctx.stroke();

  // Head, looking up a little
  ctx.save();
  ctx.translate(0, -0.7);
  ctx.rotate((leanRoll - 0.5) * 0.3);
  const gloss = lerpColor(hair, light, 0.22);
  const strands = (...lines: number[][]) => {
    if (pixel > 0.12) return;
    ctx.strokeStyle = gloss;
    ctx.lineWidth = Math.max(0.055, pixel);
    ctx.beginPath();
    for (const [x0, y0, cx, cy, x1, y1] of lines) {
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(cx, cy, x1, y1);
    }
    ctx.stroke();
  };
  for (const s of [-1, 1]) fill(ctx, skin, oval(s * 0.94, -0.5, 0.17, 0.27));
  if (style === 'crop' || style === 'topknot') {
    fill(ctx, skin, oval(0, -0.42, 0.88, 0.82));
    fill(ctx, hair, (c) => {
      c.moveTo(-0.95, -0.4);
      c.bezierCurveTo(-1.1, -1.9, 1.1, -1.9, 0.95, -0.4);
      c.quadraticCurveTo(0.66, 0.0, 0.4, 0.1);
      c.quadraticCurveTo(0, 0.2, -0.4, 0.1);
      c.quadraticCurveTo(-0.66, 0.0, -0.95, -0.4);
    });
    strands([-0.5, -1.15, -0.3, -0.7, -0.45, -0.25], [0, -1.3, 0.1, -0.7, 0, -0.15], [0.5, -1.15, 0.4, -0.7, 0.46, -0.25]);
    if (style === 'topknot') {
      // Festival headband, tied on one side of the back
      const s = side * 0.34;
      ctx.strokeStyle = trim;
      ctx.lineWidth = 0.2;
      ctx.beginPath();
      ctx.moveTo(-0.97, -0.78);
      ctx.quadraticCurveTo(0, -0.98, 0.97, -0.78);
      ctx.stroke();
      fill(ctx, trim, path(s, -0.9, s - 0.34, -1.3, s - 0.06, -1.36, s + 0.03, -0.96, s + 0.34, -1.32, s + 0.52, -1.14, s + 0.08, -0.82));
      fill(ctx, light, oval(s + 0.02, -0.9, 0.13));
    }
  } else if (style === 'bob' || style === 'tails') {
    fill(ctx, hair, (c) => {
      c.moveTo(-1.02, 0.02);
      c.bezierCurveTo(-1.35, -2.0, 1.35, -2.0, 1.02, 0.02);
      c.quadraticCurveTo(0, style === 'bob' ? 0.42 : 0.1, -1.02, 0.02);
    });
    if (style === 'tails') {
      for (const s of [-1, 1]) {
        fill(ctx, hair, (c) => {
          c.moveTo(s * 0.85, -0.75);
          c.quadraticCurveTo(s * 1.95, -0.9, s * 1.7, 0.6);
          c.quadraticCurveTo(s * 1.25, 0.2, s * 0.85, -0.4);
          c.closePath();
        });
        fill(ctx, trim, oval(s * 1.02, -0.68, 0.24));
      }
    }
    strands([-0.6, -1.2, -0.75, -0.6, -0.62, 0.0], [0, -1.35, 0.04, -0.6, 0, 0.1], [0.6, -1.2, 0.75, -0.6, 0.62, 0.0]);
  } else {
    fill(ctx, hair, (c) => {
      c.moveTo(-0.82, -0.05);
      c.bezierCurveTo(-1.4, -1.85, 1.4, -1.85, 0.82, -0.05);
      c.quadraticCurveTo(0, 0.42, -0.82, -0.05);
    });
    strands([-0.75, -0.3, -0.4, -0.8, -0.1, -1.2], [0.75, -0.3, 0.4, -0.8, 0.1, -1.2], [0, 0.1, 0.02, -0.5, 0, -1.1]);
    const [bx, by] = style === 'bun' ? [0, -1.5] : [side * 0.45, -0.25];
    fill(ctx, hair, oval(bx, by, 0.68, 0.58));
    strands([bx - 0.4, by, bx, by - 0.5, bx + 0.38, by], [bx - 0.25, by + 0.2, bx, by - 0.1, bx + 0.3, by + 0.2]);
    // Flower and pin
    const [fx, fy] = [bx + side * 0.55, by + 0.25];
    fill(ctx, light, path(bx - side * 0.8, by - 0.42, bx - side * 0.72, by - 0.55, fx, fy - 0.05, fx, fy + 0.1));
    for (let i = 0; i < 5; i++) fill(ctx, trim, oval(fx + Math.cos((i / 5) * TAU) * 0.23, fy + Math.sin((i / 5) * TAU) * 0.23, 0.2));
    fill(ctx, light, oval(fx, fy, 0.12));
    if (pixel < 0.15) for (let i = 0; i < 3; i++) fill(ctx, light, oval(fx + side * 0.12, fy + 0.45 + i * 0.22, 0.075));
  }
  if (maskRoll < 0.16 && style !== 'side') {
    // Fox mask pushed to the side of the head
    ctx.translate(side * 0.72, -0.85);
    ctx.rotate(side * 0.35);
    fill(ctx, light, (c) => {
      c.moveTo(-0.62, -0.95);
      c.lineTo(-0.2, -0.55);
      c.lineTo(0.2, -0.55);
      c.lineTo(0.62, -0.95);
      c.quadraticCurveTo(0.75, 0.1, 0, 0.72);
      c.quadraticCurveTo(-0.75, 0.1, -0.62, -0.95);
    });
    if (pixel < 0.2) {
      ctx.strokeStyle = trim;
      ctx.lineWidth = 0.1;
      ctx.beginPath();
      for (const s of [-1, 1]) {
        ctx.moveTo(s * 0.44, -0.24);
        ctx.quadraticCurveTo(s * 0.28, 0.02, s * 0.14, -0.06);
        ctx.moveTo(s * 0.46, 0.14);
        ctx.lineTo(s * 0.24, 0.16);
      }
      ctx.stroke();
      fill(ctx, trim, oval(0, 0.42, 0.09));
    }
  }
  ctx.restore();
};

// scheme-mode: semantic — the darkest colour for sky and water, the lightest for lamps and sparks, the others for fireworks, stalls and robes
export const hanabiFestivalNight: PatternGenerator = {
  name: 'hanabi-festival-night',
  displayName: 'Hanabi Festival Night',
  description:
    'Japanese summer fireworks over a river: chrysanthemum, willow, ring, palm and heart bursts, with striped food stalls, paper lanterns and visitors in yukata seen from behind. Matsuri, summer night.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const burstSize = getParam(options, paramDefs, 'burstSize');
    const bursts = getParam(options, paramDefs, 'bursts');
    const crowd = getParam(options, paramDefs, 'crowd');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);
    const oversample = getOversampleScale(options);

    // ── Colours
    const all = [bg, ...fgColors];
    const depth = (color: string) => contrastRatio(color, '#000000');
    const dark = all.reduce((best, color) => (depth(color) < depth(best) ? color : best));
    const light = all.reduce((best, color) => (depth(color) > depth(best) ? color : best));
    const hues = withoutColor(withoutColor(all, dark), light);
    const single = hues.every((color) => color === dark || color === light);
    const cloth = single ? [0.34, 0.5, 0.66].map((t) => lerpColor(dark, light, t)) : hues;
    const blue = single ? lerpColor(dark, light, 0.2) : nearestHue(cloth, 225);
    const sky = lerpColor(dark, '#000000', depth(dark) > 1.6 ? 0.42 : 0.15);
    const glowing = (single ? [light, lerpColor(dark, light, 0.62), lerpColor(dark, light, 0.8)] : cloth).map((color) =>
      contrastRatio(color, sky) < 4 ? lerpColor(color, light, 0.42) : contrastRatio(color, sky) < 6.5 ? lerpColor(color, light, 0.16) : color,
    );
    const gold = single ? light : nearestHue(glowing, 44);
    const red = single ? light : nearestHue(glowing, 355);
    const lamp = single ? light : lerpColor(light, nearestHue(cloth, 42), 0.35);
    const warm = hasWarmth(all);
    const skins = warm ? ['#e2b48f', '#cf9a72', '#b07a56'] : [0.72, 0.62].map((t) => lerpColor(dark, light, t));
    const hairs = [lerpColor(sky, light, 0.05), lerpColor(sky, nearestHue(cloth, 22), warm ? 0.22 : 0.12), lerpColor(sky, light, 0.12)];
    const water = lerpColor(sky, blue, 0.3);

    const { width, height } = enterVisibleFrame(ctx, options);
    const margin = { x: ((oversample - 1) * width) / 2, y: ((oversample - 1) * height) / 2 };
    const short = Math.min(width, height);
    // Grows slower than the control, so faces of the festival stay readable.
    const unit = short / granularity ** 0.75;
    const base = Math.min(height, short * 1.35);
    // Small visitors and stalls need less water between them.
    const shoreY = height - base * Math.min(0.4, 0.2 + 0.2 / Math.sqrt(granularity));
    const bankY = height - base * 0.13;
    const [left, right] = [-margin.x, width + margin.x];

    // ── Sky, lighter towards the horizon, with hills and a few stars
    ctx.fillStyle = sky;
    ctx.fillRect(left, -margin.y, right - left, height + margin.y * 2);
    for (let i = 1; i <= 4; i++) {
      ctx.fillStyle = lerpColor(sky, blue, i * 0.055);
      const top = shoreY * (0.2 + i * 0.17);
      fill(ctx, lerpColor(sky, blue, i * 0.055), (c) => {
        c.moveTo(left, shoreY);
        c.lineTo(left, top);
        const swing = shoreY * 0.05;
        const phase = whole() * TAU;
        for (let x = left; x <= right + short * 0.05; x += short * 0.05) c.lineTo(x, top + Math.sin(phase + (x / short) * 2.6) * swing);
        c.lineTo(right, shoreY);
        c.closePath();
      });
    }
    const starArea = (width * shoreY) / (unit * unit);
    for (let i = 0; i < Math.min(400, starArea * 26); i++) {
      const own = place(1, i);
      fill(ctx, lerpColor(sky, light, 0.3 + own() * 0.4), oval(own() * width, own() * shoreY * 0.8, Math.max(unit * 0.0016 * (0.6 + own()), 0.45)));
    }
    const hill = (level: number, high: number, wave: number, color: string) => {
      const phase = whole() * TAU;
      fill(ctx, color, (c) => {
        c.moveTo(left, shoreY + 2);
        for (let x = left; x <= right + short * 0.03; x += short * 0.03) {
          const t = (x / short) * wave + phase;
          c.lineTo(x, shoreY - short * (level + high * (0.5 + 0.5 * Math.sin(t) * Math.cos(t * 0.53 + 1))));
        }
        c.lineTo(right, shoreY + 2);
        c.closePath();
      });
    };

    // ── Fireworks: large ones first, then smaller ones between them
    interface Burst {
      x: number;
      y: number;
      r: number;
      age: number;
      kind: number;
      big: boolean;
      own: Rand;
    }
    const shows: Burst[] = [];
    const deck = FIREWORKS.map((_, i) => i);
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(whole() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
    const apart = 1.32 - 0.62 * bursts;
    const scale = Math.min(unit, shoreY * 1.55);
    let dealt = 0;
    for (const [tier, share] of [0.225, 0.105, 0.05].entries()) {
      const radius = share * scale * burstSize;
      const tries = Math.min(2600, Math.ceil(((width * shoreY) / (radius * radius)) * [7, 5, 2.4][tier]));
      for (let i = 0; i < tries; i++) {
        const own = place(2 + tier, i);
        const [px, py, grown, age, kind] = Array.from({ length: 5 }, own);
        const r = radius * (0.82 + grown * 0.36);
        const [low, high] = [r * 0.72, Math.max(r * 0.8, shoreY - r * 1.12 - short * 0.05)];
        const [x, y] = [px * width, low + py * (high - low)];
        const free = shows.every((other) => Math.hypot(other.x - x, other.y - y) > (other.r + r) * (other.big && tier === 0 ? apart : apart * 0.98 + 0.06));
        if (!free) continue;
        const small = [chrysanthemum, peony, thousandFlowers, chrysanthemum][Math.floor(kind * 4)];
        shows.push({ x, y, r, age: tier === 0 ? 0.1 + age * 0.75 : age * 0.8, kind: tier === 0 ? deck[dealt++ % deck.length] : FIREWORKS.indexOf(small), big: tier === 0, own });
      }
    }

    // Trails of rockets that still climb
    const climbs = Math.min(60, Math.round((width / unit) * (1 + bursts * 1.6)));
    for (let i = 0; i < climbs; i++) {
      const own = place(6, i);
      const [x, top, sway] = [((i + 0.15 + own() * 0.7) / climbs) * width, shoreY * (0.25 + own() * 0.4), (own() - 0.5) * 0.07 * unit];
      const [w, foot] = [Math.max(unit * 0.0028, 0.7), shoreY - unit * 0.05];
      fill(ctx, lerpColor(sky, gold, 0.5), (c) => {
        c.moveTo(x + sway, foot);
        c.quadraticCurveTo(x + sway * 0.4, (foot + top) / 2, x - w, top);
        c.lineTo(x + w, top);
        c.quadraticCurveTo(x + sway * 0.4 + w, (foot + top) / 2, x + sway, foot);
      });
      fill(ctx, light, oval(x, top, w * 1.9));
    }

    ctx.lineCap = 'round';
    const palette = [...glowing, gold];
    const painted = shows.map((show, i) => {
      const [a, b] = [show.own(), show.own()];
      const first = show.kind === HEART ? red : show.kind === WILLOW ? gold : glowing[(i + Math.floor(a * 2)) % glowing.length];
      const others = withoutColor(palette, first);
      return { ...show, first, second: pick(others, b) };
    });
    const order = [...painted].sort((a, b) => Number(b.big) - Number(a.big) || b.age - a.age);
    for (const { x, y, r, age, kind, first, second, own, big } of order) {
      ctx.save();
      ctx.translate(x, y);
      if (big) {
        const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.5);
        glow.addColorStop(0, withAlpha(first, 0.3 * (1 - age * 0.5)));
        glow.addColorStop(0.55, withAlpha(first, 0.12 * (1 - age * 0.5)));
        glow.addColorStop(1, withAlpha(first, 0));
        ctx.fillStyle = glow;
        ctx.fillRect(-r * 1.5, -r * 1.5, r * 3, r * 3);
      }
      const fade = Math.max(0, age - 0.5) * 0.5;
      FIREWORKS[kind]({
        ctx,
        R: r * (0.86 + 0.14 * Math.min(1, age * 2.5)),
        age,
        first: lerpColor(first, sky, fade),
        second: lerpColor(second, sky, fade),
        spark: lerpColor(light, first, fade),
        sky,
        own,
      });
      ctx.restore();
    }

    hill(0.02, 0.075, 2.3, lerpColor(sky, blue, 0.13));
    hill(0.012, 0.04, 4.6, lerpColor(sky, blue, 0.06));

    // ── River with the light of the bursts and the stalls broken up on it
    fill(ctx, water, (c) => c.rect(left, shoreY, right - left, height + margin.y - shoreY));
    const riverH = bankY - shoreY;
    const dash = (x: number, y: number, half: number, thick: number, color: string) =>
      fill(ctx, color, (c) => {
        c.moveTo(x - half, y);
        c.quadraticCurveTo(x, y - thick, x + half, y);
        c.quadraticCurveTo(x, y + thick, x - half, y);
      });
    const rows = Math.max(7, Math.min(26, Math.round(riverH / (unit * 0.0175))));
    for (let i = 0; i < rows; i++) {
      const y = shoreY + ((i + 0.6) / rows) * riverH;
      const calm = Math.round((width / unit) * 3);
      for (let k = 0; k < calm; k++) {
        const own = place(7, i, k);
        dash(own() * width, y, unit * (0.03 + own() * 0.09), unit * 0.003, lerpColor(water, blue, 0.35));
      }
    }
    for (const { x, r, first, second, big, age } of painted) {
      if (!big && r * 4 > unit) continue;
      const own = place(8, Math.round(x), Math.round(r));
      const strong = (big ? 0.85 : 0.5) * (1 - age * 0.3);
      for (let i = 0; i < rows; i++) {
        const t = (i + 0.4) / rows;
        const half = r * (0.16 + own() * 0.5) * (1 - t * 0.35);
        dash(x + (own() - 0.5) * r * 0.55, shoreY + t * riverH + (own() - 0.5) * (riverH / rows) * 0.6, half, Math.max(unit * 0.0046 * (0.7 + t), 0.7), lerpColor(water, i % 3 === 1 ? second : first, strong * (1 - t * 0.45)));
      }
    }

    // ── Food stalls and lantern strings on the far bank
    const stallW = unit * 0.15;
    const ground = shoreY + unit * 0.006;
    const trees = lerpColor(sky, nearestHue(cloth, 130), 0.16);
    const slots = Math.ceil(width / 2 / (stallW * 1.36)) + 1;
    for (let k = -slots; k <= slots; k++) {
      const own = place(9, k);
      const cx = width / 2 + k * stallW * 1.36;
      for (let i = 0; i < 3; i++) fill(ctx, trees, oval(cx + (i - 1 + own() * 0.5) * stallW * 0.42, ground - stallW * (0.35 + own() * 0.35), stallW * (0.24 + own() * 0.16)));
    }
    const shine = ctx.createLinearGradient(0, ground - stallW * 1.7, 0, ground);
    shine.addColorStop(0, withAlpha(lamp, 0));
    shine.addColorStop(1, withAlpha(lamp, 0.34));
    ctx.fillStyle = shine;
    ctx.fillRect(left, ground - stallW * 1.7, right - left, stallW * 1.7);
    const lanternLine = (x0: number, x1: number, y: number, seed: number) => {
      const sag = unit * 0.03;
      const count = Math.max(3, Math.round((x1 - x0) / (unit * 0.045)));
      ctx.strokeStyle = lerpColor(sky, light, 0.35);
      ctx.lineWidth = Math.max(unit * 0.002, 0.6);
      ctx.beginPath();
      ctx.moveTo(x0, y);
      ctx.quadraticCurveTo((x0 + x1) / 2, y + sag * 2, x1, y);
      ctx.stroke();
      for (let i = 1; i < count; i++) {
        const t = i / count;
        const [x, ly] = [x0 + (x1 - x0) * t, y + sag * 4 * t * (1 - t)];
        const r = Math.max(unit * 0.0115, 1.3);
        const color = (i + seed) % 2 ? lamp : red;
        fill(ctx, withAlpha(color, 0.16), oval(x, ly + r, r * 2));
        fill(ctx, color, oval(x, ly + r, r * 0.86, r));
        if (r > 3) {
          fill(ctx, sky, (c) => {
            c.rect(x - r * 0.4, ly - r * 0.12, r * 0.8, r * 0.24);
            c.rect(x - r * 0.4, ly + r * 1.88, r * 0.8, r * 0.24);
          });
        }
      }
    };
    for (let k = -slots; k <= slots; k++) {
      const own = place(10, k);
      const [there, tone, sign, vendor, shift, roof] = Array.from({ length: 6 }, own);
      const x = width / 2 + (k + (shift - 0.5) * 0.12) * stallW * 1.36;
      const w = (stallW / 2) * (0.88 + 0.2 * roof);
      const poleY = ground - stallW * 1.16;
      if (k < slots) lanternLine(width / 2 + (k - 0.5) * stallW * 1.36, width / 2 + (k + 0.5) * stallW * 1.36, poleY, k & 1);
      fill(ctx, lerpColor(sky, light, 0.28), (c) => c.rect(width / 2 + (k - 0.5) * stallW * 1.36 - unit * 0.002, poleY, unit * 0.004, stallW * 1.16));
      if (there < 0.15) continue;
      ctx.save();
      ctx.translate(x, ground);
      const awning = pick(cloth, tone);
      const stripe = contrastingColor(awning, [light, dark], 1.6);
      fill(ctx, lerpColor(lamp, nearestHue(cloth, 30), 0.12), (c) => c.rect(-w * 0.88, -w * 1.5, w * 1.76, w * 1.5));
      // Someone at work, goods on the counter
      const figure = lerpColor(sky, awning, 0.28);
      const vx = (vendor - 0.5) * w * 0.8;
      fill(ctx, figure, oval(vx, -w * 1.0, w * 0.17, w * 0.19));
      fill(ctx, figure, (c) => c.roundRect(vx - w * 0.27, -w * 0.82, w * 0.54, w * 0.5, w * 0.16));
      fill(ctx, figure, (c) => {
        c.rect(-w * 0.94, -w * 1.55, w * 0.07, w * 1.55);
        c.rect(w * 0.87, -w * 1.55, w * 0.07, w * 1.55);
      });
      for (let i = 0; i < 6; i++) fill(ctx, glowing[(i + (k & 3)) % glowing.length], oval(-w * 0.7 + i * w * 0.28, -w * 0.58, w * 0.1));
      fill(ctx, awning, (c) => c.rect(-w * 0.94, -w * 0.5, w * 1.88, w * 0.5));
      if (w > 14) {
        // Cloth on the counter with a simple mark for what is on sale
        fill(ctx, stripe, (c) => c.rect(-w * 0.94, -w * 0.5, w * 1.88, w * 0.07));
        const mark = Math.floor(sign * 4);
        if (mark === 0) {
          fill(ctx, stripe, oval(-w * 0.08, -w * 0.21, w * 0.24, w * 0.13));
          fill(ctx, stripe, path(w * 0.1, -w * 0.21, w * 0.32, -w * 0.34, w * 0.32, -w * 0.08));
        } else if (mark === 1) for (const dx of [-0.3, 0, 0.3]) fill(ctx, stripe, oval(dx * w, -w * 0.21, w * 0.11));
        else if (mark === 2) {
          fill(ctx, stripe, path(-w * 0.17, -w * 0.2, w * 0.17, -w * 0.2, w * 0.08, -w * 0.04, -w * 0.08, -w * 0.04));
          fill(ctx, stripe, oval(0, -w * 0.25, w * 0.15, w * 0.13));
        } else for (const dx of [-0.25, 0, 0.25]) fill(ctx, stripe, path(dx * w - w * 0.1, -w * 0.21, dx * w, -w * 0.35, dx * w + w * 0.1, -w * 0.21, dx * w, -w * 0.07));
      }
      // Striped roof with a scalloped edge
      const [top, eave] = [-w * 2.02, -w * 1.42];
      const bands = 8;
      for (let i = 0; i < bands; i++) {
        const [a, b] = [-1 + (i * 2) / bands, -1 + ((i + 1) * 2) / bands];
        fill(ctx, i % 2 ? stripe : awning, (c) => {
          c.moveTo(a * w * 0.82, top);
          c.lineTo(b * w * 0.82, top);
          c.lineTo(b * w * 1.16, eave);
          c.arc(((a + b) / 2) * w * 1.16, eave, (w * 1.16) / bands, 0, Math.PI);
          c.closePath();
        });
      }
      ctx.restore();
      const mirrored = place(11, k);
      for (let i = 0; i < rows * 0.55; i++) {
        const t = (i + 0.3) / rows;
        dash(x + (mirrored() - 0.5) * w * 0.5, shoreY + t * riverH + unit * 0.008, w * (0.35 + mirrored() * 0.65) * (1 - t * 0.6), Math.max(unit * 0.0036, 0.6), lerpColor(water, i % 2 ? lamp : awning, 0.6 * (1 - t)));
      }
    }

    // ── Near bank and visitors
    const bank = lerpColor(sky, nearestHue(cloth, 130), 0.1);
    fill(ctx, bank, (c) => {
      c.moveTo(left, height + margin.y);
      c.lineTo(left, bankY);
      for (let x = left; x <= right + short * 0.04; x += short * 0.04) c.lineTo(x, bankY + Math.sin((x / short) * 4) * short * 0.006);
      c.lineTo(right, height + margin.y);
      c.closePath();
    });
    const blades = Math.min(500, Math.round((width / unit) * 46));
    ctx.strokeStyle = bank;
    ctx.lineWidth = Math.max(unit * 0.003, 0.8);
    ctx.beginPath();
    for (let i = 0; i < blades; i++) {
      const own = place(12, i);
      const x = ((i + own()) / blades) * width;
      ctx.moveTo(x, bankY + short * 0.008);
      ctx.lineTo(x + (own() - 0.5) * unit * 0.02, bankY - unit * (0.006 + own() * 0.016));
    }
    ctx.stroke();

    const head = unit * 0.047;
    const gapY = head * 3.4;
    const front = height - head * 5.2;
    const ranks = Math.max(1, Math.min(6, 1 + Math.floor((front - (bankY - head * 2.6)) / gapY)));
    for (let rank = ranks - 1; rank >= 0; rank--) {
      const pitch = head * 4.7;
      const seats = Math.ceil(width / 2 / pitch) + 1;
      for (let k = -seats; k <= seats; k++) {
        const own = place(13, rank, k);
        const [there, dx, dy, tone, sashTone, printTone, skinTone, hairTone, young, trimTone] = Array.from({ length: 10 }, own);
        // The two seats in the middle are always taken, so the smallest crowd still stands there.
        if (there > crowd && !(rank === 0 && (k === 0 || k === -1))) continue;
        const adult = young > 0.2;
        const size = head * (adult ? 0.95 + dy * 0.12 : 0.74);
        const x = width / 2 + (k + 0.5 + (dx - 0.5) * 0.5 + (rank % 2) * 0.5) * pitch;
        const y = front - rank * gapY + (adult ? (dy - 0.5) * head * 0.7 : head * 1.5);
        const back = 0.16 + rank * 0.1;
        const robe = lerpColor(pick([...cloth, light, dark === bg ? cloth[0] : lerpColor(dark, blue, 0.4)], tone), sky, back);
        const others = [...cloth, light].map((color) => lerpColor(color, sky, back * 0.6));
        const sash = contrastingColor(robe, [pick(others, sashTone), pick(others, (sashTone + 0.4) % 1), lerpColor(light, sky, back)], 1.45);
        const print = contrastingColor(robe, [pick(others, printTone), lerpColor(light, sky, back)], 1.35);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size, size);
        visitor(
          {
            ctx,
            robe,
            sash,
            print: lerpColor(print, robe, 0.25),
            skin: lerpColor(pick(skins, skinTone), sky, 0.14 + rank * 0.08),
            hair: pick(hairs, hairTone),
            trim: contrastingColor(hairs[0], [pick(others, trimTone), red], 2.4),
            light: lerpColor(light, sky, 0.08 + rank * 0.06),
            shade: lerpColor(robe, sky, 0.4),
            pixel: 0.8 / size,
            own,
          },
          adult,
        );
        ctx.restore();
      }
    }
    ctx.restore();
  },
};
