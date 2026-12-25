import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'partSize', label: 'Part Size', min: 0.8, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'spread', label: 'Spread (gap between parts)', min: 0.5, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'shading', label: 'Shading', min: 0.25, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

// ── Outlines in the plane across the axis: u to the right, v down ───────────

const ROUND = 44;
const circle = (r: number, u = 0, v = 0, points = ROUND): Point[] =>
  Array.from({ length: points }, (_, i) => ({ x: u + Math.cos((i / points) * TAU) * r, y: v + Math.sin((i / points) * TAU) * r }));
const gear = (r: number, teeth: number): Point[] =>
  Array.from({ length: teeth * 4 }, (_, i) => {
    const angle = ((i + 0.5) / (teeth * 4)) * TAU;
    const reach = i % 4 < 2 ? r : r * 0.84;
    return { x: Math.cos(angle) * reach, y: Math.sin(angle) * reach };
  });
const hexagon = (r: number): Point[] => circle(r, 0, 0, 6);
function plate(w: number, h: number, r: number, u = 0, v = 0): Point[] {
  const corners = [[1, 1], [-1, 1], [-1, -1], [1, -1]];
  return corners.flatMap(([sx, sy], c) =>
    Array.from({ length: 6 }, (_, i) => {
      const angle = ((c + i / 5) * Math.PI) / 2;
      return { x: u + sx * (w / 2 - r) + Math.cos(angle) * r, y: v + sy * (h / 2 - r) + Math.sin(angle) * r };
    }),
  );
}
/** A round housing with a handle that hangs down. */
const pistol = (): Point[] => {
  const round = Array.from({ length: 31 }, (_, i) => {
    const angle = Math.PI * 0.68 + (i / 30) * Math.PI * 1.64;
    return { x: Math.cos(angle) * 0.62, y: Math.sin(angle) * 0.62 };
  });
  return [...round, { x: 0.25, y: 0.72 }, { x: 0.25, y: 1.12 }, { x: 0.36, y: 1.2 }, { x: 0.36, y: 1.5 }, { x: -0.36, y: 1.5 }, { x: -0.36, y: 1.2 }, { x: -0.25, y: 1.12 }, { x: -0.25, y: 0.72 }];
};

// ── Parts ───────────────────────────────────────────────────────────────────

type Role = 'main' | 'second' | 'accent' | 'metal' | 'dark' | 'pale' | 'glass';
interface Decor {
  ctx: Ctx;
  tone: Record<Role, string>;
  line: string;
}
interface Part {
  outline: readonly Point[];
  holes?: readonly (readonly Point[])[];
  depth: number;
  /** Size of the far end against the near end, for cones. */
  taper?: number;
  role: Role;
  /** Empty room before this part, between it and the one behind. */
  gap?: number;
  /** Rings around the side, as shares of the depth. */
  rings?: readonly number[];
  /** Ribs along the side for a better grip. */
  ribs?: boolean;
  /** Draws on the near face, in u and v. */
  face?: (decor: Decor) => void;
  /** Coil instead of a solid part: radius and turns. */
  coil?: { r: number; turns: number };
  /** Open cone that shows its inside, such as a reflector. */
  bowl?: number;
  /** A dot with a pointer line. */
  marked?: boolean;
}
interface Machine {
  parts: readonly Part[];
  /** Places of thin guide lines beside the axis. */
  rails?: readonly (readonly [number, number])[];
}

const disc = (ctx: Ctx, x: number, y: number, r: number, color: string) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
};
const stroke = (ctx: Ctx, color: string, width: number, trace: () => void) => {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.beginPath();
  trace();
  ctx.stroke();
};
const box = (ctx: Ctx, x: number, y: number, w: number, h: number, r: number, color: string) => {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
};

const SCREW: Part = {
  outline: circle(0.13, 0, 0, 20),
  depth: 0.07,
  role: 'metal',
  face: ({ ctx, line }) => stroke(ctx, line, 0.035, () => { ctx.moveTo(-0.07, -0.04); ctx.lineTo(0.07, 0.04); }),
};

const camera: Machine = {
  rails: [[-0.88, -0.52], [0.88, -0.52], [-0.88, 0.52], [0.88, 0.52]],
  parts: [
    {
      outline: plate(2.1, 1.36, 0.2),
      depth: 0.1,
      role: 'main',
      marked: true,
      face: ({ ctx, tone, line }) => {
        box(ctx, -0.62, -0.42, 1.24, 0.84, 0.05, tone.dark);
        box(ctx, -0.5, -0.31, 1, 0.62, 0.03, tone.metal);
        stroke(ctx, line, 0.025, () => ctx.rect(-0.5, -0.31, 1, 0.62));
      },
    },
    {
      outline: circle(0.2, -0.76, 0, 24),
      depth: 0.05,
      role: 'accent',
      gap: 0.55,
      face: ({ ctx, tone }) => {
        disc(ctx, -0.76, 0, 0.09, tone.dark);
      },
    },
    {
      outline: plate(2.1, 1.36, 0.2),
      holes: [circle(0.5, 0, 0.06)],
      depth: 0.62,
      role: 'second',
      gap: 0.35,
      rings: [0.2, 0.8],
      marked: true,
      face: ({ ctx, tone, line }) => {
        ctx.save();
        ctx.beginPath();
        for (const [i, { x, y }] of plate(2.1, 1.36, 0.2).entries()) if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
        ctx.clip();
        ctx.fillStyle = tone.metal;
        ctx.fillRect(-1.1, -0.7, 2.2, 0.24);
        ctx.restore();
        stroke(ctx, line, 0.02, () => { ctx.moveTo(-1.04, -0.46); ctx.lineTo(1.04, -0.46); });
        box(ctx, 0.34, -0.63, 0.34, 0.13, 0.03, tone.dark);
        box(ctx, 0.4, -0.6, 0.12, 0.06, 0.02, tone.glass);
        box(ctx, -0.3, -0.62, 0.42, 0.11, 0.03, tone.dark);
        disc(ctx, -0.72, -0.56, 0.055, tone.accent);
        disc(ctx, -0.78, 0.44, 0.07, tone.metal);
      },
    },
    {
      outline: circle(0.46, 0, 0.06),
      holes: [circle(0.17, 0, 0.06, 7)],
      depth: 0.06,
      role: 'dark',
      gap: 0.5,
      face: ({ ctx, tone }) =>
        stroke(ctx, tone.metal, 0.022, () => {
          for (let i = 0; i < 7; i++) {
            const angle = (i / 7) * TAU;
            ctx.moveTo(Math.cos(angle) * 0.17, 0.06 + Math.sin(angle) * 0.17);
            ctx.lineTo(Math.cos(angle + 0.95) * 0.45, 0.06 + Math.sin(angle + 0.95) * 0.45);
          }
        }),
    },
    { outline: circle(0.5, 0, 0.06), holes: [circle(0.4, 0, 0.06)], depth: 0.34, role: 'metal', gap: 0.42, rings: [0.35, 0.65] },
    {
      outline: circle(0.38, 0, 0.06),
      depth: 0.07,
      role: 'glass',
      gap: 0.42,
      marked: true,
      face: ({ ctx, tone }) => {
        stroke(ctx, tone.pale, 0.05, () => ctx.arc(0, 0.06, 0.26, Math.PI * 1.05, Math.PI * 1.5));
        disc(ctx, 0.12, 0.2, 0.045, tone.pale);
      },
    },
    { outline: circle(0.56, 0, 0.06), holes: [circle(0.42, 0, 0.06)], depth: 0.22, role: 'accent', gap: 0.4, ribs: true },
    {
      outline: circle(0.52, 0, 0.06),
      holes: [circle(0.36, 0, 0.06)],
      depth: 0.12,
      role: 'dark',
      gap: 0.42,
      marked: true,
      face: ({ ctx, tone }) => {
        for (let i = 0; i < 12; i++) disc(ctx, Math.cos((i / 12) * TAU) * 0.44, 0.06 + Math.sin((i / 12) * TAU) * 0.44, i % 3 === 0 ? 0.032 : 0.016, tone.pale);
      },
    },
  ],
};

const alarmClock: Machine = {
  parts: [
    {
      outline: plate(0.62, 0.2, 0.1),
      holes: [circle(0.05, -0.2, 0, 12), circle(0.05, 0.2, 0, 12)],
      depth: 0.07,
      role: 'accent',
      marked: true,
    },
    {
      outline: circle(1),
      depth: 0.12,
      role: 'main',
      gap: 0.45,
      face: ({ ctx, tone, line }) => {
        disc(ctx, 0, 0, 0.86, tone.dark);
        stroke(ctx, tone.metal, 0.035, () => {
          for (let i = 0; i <= 90; i++) {
            const angle = (i / 18) * TAU;
            const r = 0.12 + (i / 90) * 0.56;
            ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
          }
        });
        disc(ctx, 0, 0, 0.1, line);
      },
    },
    { outline: gear(0.78, 26), holes: [circle(0.2, 0, -0.42), circle(0.2, 0.36, 0.22), circle(0.2, -0.36, 0.22)], depth: 0.08, role: 'metal', gap: 0.5, marked: true, face: ({ ctx, line }) => disc(ctx, 0, 0, 0.09, line) },
    { outline: gear(0.42, 14), depth: 0.12, role: 'accent', gap: 0.3, face: ({ ctx, line }) => disc(ctx, 0, 0, 0.1, line) },
    {
      outline: circle(1),
      holes: [circle(0.88)],
      depth: 0.5,
      role: 'main',
      gap: 0.45,
      rings: [0.12, 0.88],
      marked: true,
    },
    {
      outline: circle(0.86),
      depth: 0.05,
      role: 'pale',
      gap: 0.5,
      face: ({ ctx, tone, line }) => {
        stroke(ctx, line, 0.03, () => {
          for (let i = 0; i < 60; i += 1) {
            if (i % 5 !== 0) continue;
            const angle = (i / 60) * TAU;
            const inner = i % 15 === 0 ? 0.6 : 0.68;
            ctx.moveTo(Math.cos(angle) * inner, Math.sin(angle) * inner);
            ctx.lineTo(Math.cos(angle) * 0.77, Math.sin(angle) * 0.77);
          }
        });
        stroke(ctx, tone.accent, 0.03, () => ctx.arc(0, 0, 0.46, 0, TAU));
      },
    },
    {
      outline: [{ x: -0.09, y: 0.1 }, { x: -0.065, y: -0.52 }, { x: 0, y: -0.72 }, { x: 0.065, y: -0.52 }, { x: 0.07, y: -0.06 }, { x: 0.4, y: 0.1 }, { x: 0.52, y: 0.26 }, { x: 0.32, y: 0.24 }, { x: 0.03, y: 0.13 }],
      depth: 0.04,
      role: 'accent',
      gap: 0.36,
      face: ({ ctx, tone }) => disc(ctx, 0, 0.03, 0.045, tone.pale),
    },
    { outline: circle(1.04), holes: [circle(0.86)], depth: 0.14, role: 'second', gap: 0.42, marked: true },
  ],
};
/** Two bells and a hammer on top of the clock's case, and its feet. */
const BELLS: readonly { outline: Point[]; depth: number; role: Role }[] = [
  { outline: circle(0.36, -0.55, -1.05, 26), depth: 0.3, role: 'second' },
  { outline: circle(0.36, 0.55, -1.05, 26), depth: 0.3, role: 'second' },
  { outline: circle(0.11, -0.6, 0.98, 16), depth: 0.2, role: 'dark' },
  { outline: circle(0.11, 0.6, 0.98, 16), depth: 0.2, role: 'dark' },
];

const torch: Machine = {
  parts: [
    { outline: circle(0.56), depth: 0.3, role: 'accent', ribs: true, marked: true },
    { outline: circle(0.3), depth: 0.55, role: 'metal', gap: 0.2, coil: { r: 0.3, turns: 5 } },
    ...[0, 1].flatMap((): Part[] => [
      { outline: circle(0.42), depth: 1.05, role: 'second', gap: 0.35, rings: [0.24, 0.9], face: ({ ctx, tone }) => disc(ctx, 0, 0, 0.33, tone.metal) },
      { outline: circle(0.13, 0, 0, 18), depth: 0.1, role: 'metal', gap: 0 },
    ]),
    { outline: circle(0.56), holes: [circle(0.46)], depth: 1.7, role: 'main', gap: 0.4, rings: [0.08, 0.13, 0.86, 0.91], marked: true },
    { outline: circle(0.4), depth: 0.08, role: 'dark', gap: 0.42 },
    { outline: circle(0.1, 0, 0, 18), depth: 0.2, role: 'metal', gap: 0 },
    { outline: circle(0.17, 0, 0, 22), depth: 0.2, taper: 0.7, role: 'glass', gap: 0, face: ({ ctx, tone }) => stroke(ctx, tone.accent, 0.04, () => { ctx.moveTo(-0.08, 0.05); ctx.lineTo(-0.03, -0.06); ctx.lineTo(0.03, 0.05); ctx.lineTo(0.08, -0.05); }) },
    { outline: circle(0.86), depth: 0.5, taper: 0.35, role: 'pale', gap: 0.42, bowl: 0.3, marked: true },
    { outline: circle(0.82), depth: 0.05, role: 'glass', gap: 0.46, face: ({ ctx, tone }) => stroke(ctx, tone.pale, 0.07, () => { ctx.moveTo(-0.46, 0.12); ctx.lineTo(0.1, -0.48); ctx.moveTo(-0.24, 0.24); ctx.lineTo(0.2, -0.22); }) },
    { outline: circle(0.94), holes: [circle(0.76)], depth: 0.32, role: 'main', gap: 0.42, ribs: true },
  ],
};

const drill: Machine = {
  rails: [[0, 1.28]],
  parts: [
    {
      outline: circle(0.62),
      depth: 0.22,
      role: 'dark',
      marked: true,
      face: ({ ctx, tone }) => disc(ctx, 0, 0, 0.2, tone.metal),
    },
    { outline: gear(0.5, 9), holes: [circle(0.12, 0, 0, 14)], depth: 0.12, role: 'accent', gap: 0.4 },
    { outline: circle(0.08, 0, 0, 14), depth: 0.3, role: 'metal', gap: 0.3 },
    { outline: circle(0.4), depth: 0.62, role: 'second', gap: 0, ribs: true, marked: true, face: ({ ctx, tone, line }) => { stroke(ctx, line, 0.03, () => ctx.arc(0, 0, 0.26, 0, TAU)); disc(ctx, 0, 0, 0.13, tone.metal); } },
    { outline: circle(0.08, 0, 0, 14), depth: 0.22, role: 'metal', gap: 0 },
    {
      outline: pistol(),
      holes: [circle(0.5)],
      depth: 0.95,
      role: 'main',
      gap: 0.4,
      marked: true,
      face: ({ ctx, tone, line }) => {
        box(ctx, -0.32, 1.22, 0.64, 0.26, 0.04, tone.dark);
        box(ctx, -0.12, 0.7, 0.24, 0.26, 0.05, tone.accent);
        stroke(ctx, line, 0.02, () => ctx.roundRect(-0.12, 0.7, 0.24, 0.26, 0.05));
      },
    },
    { outline: gear(0.44, 16), holes: [circle(0.12, 0, 0, 14)], depth: 0.16, role: 'metal', gap: 0.42 },
    { outline: circle(0.56), holes: [circle(0.4)], depth: 0.34, role: 'accent', gap: 0.36, ribs: true, marked: true },
    { outline: circle(0.28), depth: 0.55, taper: 1.75, role: 'dark', gap: 0.38, rings: [0.2, 0.7], face: ({ ctx, tone }) => { for (let i = 0; i < 3; i++) stroke(ctx, tone.metal, 0.06, () => { ctx.moveTo(0, 0); ctx.lineTo(Math.cos((i / 3) * TAU) * 0.2, Math.sin((i / 3) * TAU) * 0.2); }); } },
    { outline: circle(0.1, 0, 0, 18), depth: 1.15, role: 'metal', gap: 0.3, rings: [0.12, 0.24, 0.36, 0.48, 0.6, 0.72, 0.84], marked: true },
    { outline: circle(0.015, 0, 0, 10), depth: 0.22, taper: 6.6, role: 'metal', gap: 0 },
  ],
};

const boltSet: Machine = {
  parts: [
    { outline: hexagon(0.72), depth: 0.34, role: 'metal', marked: true },
    { outline: circle(0.34), depth: 1.5, role: 'metal', gap: 0, rings: [0.45, 0.52, 0.59, 0.66, 0.73, 0.8, 0.87, 0.94] },
    { outline: circle(0.78), holes: [circle(0.38)], depth: 0.08, role: 'accent', gap: 0.5 },
    { outline: plate(1.7, 1.3, 0.24), holes: [circle(0.36)], depth: 0.2, role: 'main', gap: 0.4, marked: true, face: ({ ctx, line }) => { for (const u of [-0.62, 0.62]) disc(ctx, u, 0, 0.09, line); } },
    { outline: circle(0.42), depth: 0.7, role: 'second', gap: 0.35, coil: { r: 0.46, turns: 4 } },
    { outline: circle(0.78), holes: [circle(0.38)], depth: 0.08, role: 'accent', gap: 0.4 },
    { outline: hexagon(0.7), holes: [circle(0.36)], depth: 0.36, role: 'second', gap: 0.4, marked: true },
  ],
};

const pulley: Machine = {
  parts: [
    { ...SCREW, outline: circle(0.3, 0, 0, 24), depth: 0.16, role: 'dark' },
    { outline: circle(0.14, 0, 0, 16), depth: 0.7, role: 'metal', gap: 0, rings: [0.3, 0.45, 0.6, 0.75, 0.9] },
    { outline: circle(0.9), holes: [circle(0.17, 0, 0, 16), ...[0, 1, 2, 3, 4].map((i) => circle(0.18, Math.cos((i / 5) * TAU) * 0.52, Math.sin((i / 5) * TAU) * 0.52, 18))], depth: 0.16, role: 'main', gap: 0.42, marked: true },
    { outline: circle(0.62), holes: [circle(0.17, 0, 0, 16)], depth: 0.22, role: 'dark', gap: 0.3 },
    { outline: circle(0.9), holes: [circle(0.17, 0, 0, 16), ...[0, 1, 2, 3, 4].map((i) => circle(0.18, Math.cos((i / 5) * TAU) * 0.52, Math.sin((i / 5) * TAU) * 0.52, 18))], depth: 0.16, role: 'main', gap: 0.3 },
    { outline: gear(0.6, 18), holes: [circle(0.17, 0, 0, 16)], depth: 0.16, role: 'accent', gap: 0.42, marked: true },
    { outline: hexagon(0.36), holes: [circle(0.15, 0, 0, 16)], depth: 0.2, role: 'metal', gap: 0.42 },
  ],
};

const BIG = [camera, alarmClock, drill];
const SLIM = [torch, boltSet, torch, pulley];
const TINY = [boltSet, pulley];

/** Kinds of lanes from top to bottom: machines, scale of one unit, room above and below the axis. */
const LANES = [
  { machines: BIG, scale: 0.158, up: 0.235, down: 0.225 },
  { machines: SLIM, scale: 0.094, up: 0.115, down: 0.112 },
  { machines: TINY, scale: 0.034, up: 0.05, down: 0.05 },
];

// scheme-mode: semantic — bg paper, darkest colour for lines, every machine in three palette colours and neutral tints
export const explodedViewParts: PatternGenerator = {
  name: 'exploded-view-parts',
  displayName: 'Exploded View Parts',
  description:
    'Everyday machines taken apart along an axis: camera, alarm clock, torch, drill and bolts, with lenses, gears, springs and rings floating in order on thin guide lines with marker dots. Technical drawing, assembly manual.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const partSize = getParam(options, paramDefs, 'partSize');
    const spread = getParam(options, paramDefs, 'spread') * 1.55;
    const shading = getParam(options, paramDefs, 'shading');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const pool = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const seen = pool.length > 0 ? pool : fgColors;
    const ink = seen.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#000000') < contrastRatio(ink, '#000000');
    const [line, white] = night ? [bg, ink] : [ink, bg];
    const solids = withoutColor(seen, ink).map((color) => (contrastRatio(color, line) < 2.1 ? lerpColor(color, white, seen.length === 1 ? 0.36 : 0.3) : color));
    const guide = lerpColor(bg, ink, 0.55);

    // One view for the whole picture. `t` runs along the axis towards the viewer.
    const yaw = 0.62 + whole() * 0.16;
    const pitch = 0.44 + whole() * 0.12;
    const mirror = whole() < 0.5 ? -1 : 1;
    const shift = Math.floor(whole() * 12);
    const A = { x: Math.cos(yaw), y: Math.sin(pitch) * Math.sin(yaw) };
    const U = { x: Math.sin(yaw), y: -Math.sin(pitch) * Math.cos(yaw) };
    const V = { x: 0, y: Math.cos(pitch) };
    const toViewer = { t: Math.sin(yaw) * Math.cos(pitch), u: -Math.cos(yaw) * Math.cos(pitch), v: -Math.sin(pitch) };
    const light = { t: 0.32, u: -0.42, v: -0.85 };

    const unit = (Math.min(width, height) / granularity) * partSize;
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const pixel = 1 / unit;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit * mirror, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    type Tones = Record<Role, string>;
    const drawPart = (part: Pick<Part, 'outline' | 'depth' | 'role'> & Part, ox: number, oy: number, t: number, scale: number, tone: Tones) => {
      const at = (d: number, p: Point, grow = 1): Point => ({
        x: ox + (t + d) * scale * A.x + (p.x * U.x + p.y * V.x) * scale * grow,
        y: oy + (t + d) * scale * A.y + (p.x * U.y + p.y * V.y) * scale * grow,
      });
      const base = tone[part.role];
      const levels = [
        lerpColor(base, white, 0.45 * shading),
        base,
        lerpColor(base, line, 0.24 * shading),
        lerpColor(base, line, 0.46 * shading),
      ];
      const hair = Math.max(0.0021, pixel * 0.75) * (scale < 0.05 ? 0.7 : 1);
      const { depth, taper = 1 } = part;
      // Small parts need fewer corners and no view into their holes.
      const small = scale * unit < 24;
      const thin = (points: readonly Point[]) => (small && points.length === ROUND ? points.filter((_, i) => i % 2 === 0) : points);
      const outline = thin(part.outline);
      const holes = (part.holes ?? []).map(thin);
      const n = outline.length;
      const path = (points: readonly Point[]) => points.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.lineWidth = hair;
      ctx.strokeStyle = line;

      if (part.coil) {
        const { r, turns } = part.coil;
        const steps = turns * 26;
        const place3 = (i: number) => {
          const angle = (i / 26) * TAU;
          return { point: at((i / steps) * depth, { x: Math.cos(angle) * r, y: Math.sin(angle) * r }), front: Math.cos(angle) * toViewer.u + Math.sin(angle) * toViewer.v > 0 };
        };
        const wire = Math.max(0.075 * scale, pixel * 1.1);
        for (const side of [false, true]) {
          for (const [color, extra] of [[line, hair * 2], [side ? levels[1] : levels[3], 0]] as const) {
            ctx.strokeStyle = color;
            ctx.lineWidth = wire + extra;
            ctx.beginPath();
            for (let i = 0; i < steps; i++) {
              const [from, to] = [place3(i), place3(i + 1)];
              if (from.front !== side) continue;
              ctx.moveTo(from.point.x, from.point.y);
              ctx.lineTo(to.point.x, to.point.y);
            }
            ctx.stroke();
          }
        }
        return;
      }

      const front = outline.map((p) => at(depth, p));
      const back = outline.map((p) => at(0, p, taper));
      const holeAt = (d: number, grow = 1) => holes.map((hole) => hole.map((p) => at(d, p, grow)));
      // Inside of the holes, seen through the near face
      for (const hole of small ? [] : holes) {
        const near = hole.map((p) => at(depth, p));
        const far = hole.map((p) => at(0, p));
        ctx.save();
        ctx.beginPath();
        path(near);
        ctx.clip();
        for (let i = 0; i < near.length; i++) {
          const j = (i + 1) % near.length;
          const [nu, nv] = [hole[j].y - hole[i].y, -(hole[j].x - hole[i].x)];
          const size = Math.hypot(nu, nv) || 1;
          // Normals point into the opening.
          if ((-nu * toViewer.u - nv * toViewer.v) / size <= 0) continue;
          const lit = (-nu * light.u - nv * light.v) / size;
          ctx.fillStyle = ctx.strokeStyle = lit > 0.3 ? levels[2] : levels[3];
          ctx.lineWidth = pixel * 0.7;
          ctx.beginPath();
          path([near[i], near[j], far[j], far[i]]);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.strokeStyle = line;
        ctx.lineWidth = hair;
        ctx.beginPath();
        path(far);
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      // Side faces, in bands of equal light
      const slope = (taper - 1) / Math.max(depth, 0.01);
      const faces = outline.map((p, i) => {
        const q = outline[(i + 1) % n];
        let [nu, nv] = [q.y - p.y, -(q.x - p.x)];
        const size = Math.hypot(nu, nv) || 1;
        [nu, nv] = [nu / size, nv / size];
        const radius = Math.hypot((p.x + q.x) / 2, (p.y + q.y) / 2);
        const nt = slope * radius;
        const long = Math.hypot(1, nt);
        const seenSide = (nt * toViewer.t + nu * toViewer.u + nv * toViewer.v) / long > 0;
        const lit = (nt * light.t + nu * light.u + nv * light.v) / long;
        return seenSide ? (lit > 0.86 ? 0 : lit > 0.3 ? 1 : lit > -0.25 ? 2 : 3) : -1;
      });
      const startAt = Math.max(0, faces.findIndex((face, i) => face !== faces[(i - 1 + n) % n]));
      const runs: { level: number; points: number[] }[] = [];
      for (let k = 0; k < n; k++) {
        const i = (startAt + k) % n;
        const last = runs[runs.length - 1];
        if (last && last.level === faces[i]) last.points.push((i + 1) % n);
        else runs.push({ level: faces[i], points: [i, (i + 1) % n] });
      }
      if (depth > 0) {
        for (const { level, points } of runs) {
          if (level < 0) continue;
          ctx.fillStyle = ctx.strokeStyle = levels[level];
          ctx.lineWidth = pixel * 0.6;
          ctx.beginPath();
          path([...points.map((i) => front[i]), ...points.map((i) => back[i]).reverse()]);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.strokeStyle = line;
        ctx.lineWidth = hair;
        ctx.beginPath();
        for (const [k, { level, points }] of runs.entries()) {
          if (level < 0) continue;
          path(points.map((i) => back[i]));
          const [before, after] = [runs[(k - 1 + runs.length) % runs.length], runs[(k + 1) % runs.length]];
          for (const [other, i] of [[before, points[0]], [after, points[points.length - 1]]] as const) {
            if (other.level >= 0) continue;
            ctx.moveTo(front[i].x, front[i].y);
            ctx.lineTo(back[i].x, back[i].y);
          }
        }
        ctx.stroke();
        const seam = (share: number) => {
          const ring = outline.map((p) => at(depth * share, p, taper + (1 - taper) * share));
          for (const { level, points } of runs) if (level >= 0) path(points.map((i) => ring[i]));
        };
        if (part.rings) {
          ctx.beginPath();
          part.rings.forEach(seam);
          ctx.stroke();
        }
        if (part.ribs && scale * unit > 14) {
          ctx.strokeStyle = levels[3];
          ctx.beginPath();
          outline.forEach((p, i) => {
            if (faces[i] < 0) return;
            const [from, to] = [at(depth * 0.16, p), at(depth * 0.84, p)];
            ctx.moveTo(from.x, from.y);
            ctx.lineTo(to.x, to.y);
          });
          ctx.stroke();
          ctx.strokeStyle = line;
        }
      }

      // Near face
      ctx.fillStyle = part.bowl ? levels[3] : lerpColor(base, white, 0.2 * shading);
      ctx.beginPath();
      path(front);
      ctx.closePath();
      for (const hole of holeAt(depth)) {
        path(hole);
        ctx.closePath();
      }
      ctx.fill('evenodd');
      ctx.stroke();
      if (part.bowl) {
        // Rings of light down the inside of the cone
        const inside = [levels[2], levels[1], levels[0], tone.accent];
        inside.forEach((color, i) => {
          const share = (i + 1) / inside.length;
          ctx.fillStyle = color;
          ctx.beginPath();
          path(outline.map((p) => at(depth * (1 - share * 0.8), p, 0.94 + (part.bowl! - 0.94) * share)));
          ctx.closePath();
          ctx.fill();
        });
      }
      if (part.face && scale * unit > 9) {
        ctx.save();
        const o = at(depth, { x: 0, y: 0 });
        ctx.transform(U.x * scale, U.y * scale, V.x * scale, V.y * scale, o.x, o.y);
        part.face({ ctx, tone, line });
        ctx.restore();
      }
    };

    const inPicture = pictureTest({ width, height }, { unit });

    // ── Machines strung along parallel lanes
    interface Placed {
      machine: Machine;
      t: number;
      random: Rand;
    }
    const lengthOf = (machine: Machine) => machine.parts.reduce((sum, { depth, gap = 0 }) => sum + depth + gap * spread, 0);
    const drawMachine = ({ machine, t: from, random }: Placed, ox: number, oy: number, scale: number, room: { up: number; down: number }) => {
      const half = (lengthOf(machine) / 2) * scale;
      const centre = from * scale + half;
      if (!inPicture(ox + centre * A.x, oy + centre * A.y, half + scale * 2)) return;
      const [first, second, third, side] = Array.from({ length: 4 }, random);
      const colors: string[] = [];
      let left = solids;
      for (const roll of [first, second, third]) {
        const color = left[Math.floor(roll * left.length)];
        colors.push(color);
        left = withoutColor(left, color);
      }
      const metal = lerpColor(white, line, 0.24);
      const tone: Tones = {
        main: colors[0],
        second: colors[1] === colors[0] ? lerpColor(colors[0], white, 0.55) : colors[1],
        accent: colors[2] === colors[0] ? lerpColor(colors[0], white, 0.3) : colors[2],
        metal,
        pale: lerpColor(white, line, 0.06),
        dark: lerpColor(line, white, night ? 0.24 : 0.16),
        glass: lerpColor(nearestHue(solids, 200), white, 0.5),
      };
      let t = from;
      const rails = [[0, 0] as const, ...(machine.rails ?? [])];
      const spot = (d: number, u: number, v: number) => ({ x: ox + (d * A.x + u * U.x + v * V.x) * scale, y: oy + (d * A.y + u * U.y + v * V.y) * scale });
      const total = lengthOf(machine);
      const wire = (d0: number, d1: number, all = true) => {
        ctx.strokeStyle = guide;
        ctx.lineWidth = Math.max(0.0017, pixel * 0.7);
        ctx.setLineDash([0.016, 0.007, 0.004, 0.007]);
        ctx.beginPath();
        for (const [u, v] of all ? rails : rails.slice(0, 1)) {
          const [p, q] = [spot(d0, u, v), spot(d1, u, v)];
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(q.x, q.y);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      };
      wire(from - 0.5, from);
      let marks = Math.floor(side * 2);
      machine.parts.forEach((part, i) => {
        t += i === 0 ? 0 : (part.gap ?? 0) * spread;
        const extent = Math.max(...part.outline.map(({ x, y }) => Math.hypot(x, y))) + part.depth;
        const middle = spot(t + part.depth / 2, 0, 0);
        const next = machine.parts[i + 1];
        const ahead = t + part.depth + (next ? (next.gap ?? 0) * spread + next.depth : 0.5);
        const up = part.marked && marks++ % 2 === 0;
        if (inPicture(middle.x, middle.y, extent * scale * 1.2)) {
          if (part.marked && scale > 0.05) {
            const edge = part.outline.reduce((best, p) => ((up ? p.y < best.y : p.y > best.y) ? p : best));
            const p = spot(t + part.depth * 0.5, edge.x, edge.y * 0.92);
            const y = up ? oy + (t + part.depth * 0.5) * scale * A.y - room.up * 0.93 : oy + (t + part.depth * 0.5) * scale * A.y + room.down * 0.93;
            const gap = Math.abs(y - p.y);
            if (gap > 0.02 && gap < 0.16 && (up ? y < p.y : y > p.y)) {
              const x = p.x + gap * 0.35 * (up ? 1 : -1);
              ctx.strokeStyle = guide;
              ctx.lineWidth = Math.max(0.0019, pixel * 0.75);
              ctx.beginPath();
              ctx.moveTo(p.x, p.y);
              ctx.lineTo(x, y);
              ctx.stroke();
              disc(ctx, x, y, 0.0125, guide);
              disc(ctx, x, y, 0.0095, bg);
              disc(ctx, x, y, 0.0052, tone.main);
            }
          }
          drawPart(part, ox, oy, t, scale, tone);
          if (machine === alarmClock && i === 4) for (const bell of BELLS) drawPart({ ...bell }, ox, oy, t + part.depth * 0.5 - bell.depth / 2, scale, tone);
        }
        wire(t + (part.holes ? part.depth * 0.5 : part.depth), Math.min(ahead, from + total + 0.5), part.outline.length > 20);
        t += part.depth;
      });
    };

    const lanes: { lane: number; y: number }[] = [];
    const kind = (lane: number) => LANES[[0, 1, 0, 2][wrapIndex(lane, 4)]];
    const start = (whole() - 0.5) * 0.12;
    const tilt = Math.abs(A.y / A.x) * reachX;
    const far = reachY + tilt + 0.4;
    for (let lane = 0, y = start; y < far; lane++) {
      lanes.push({ lane, y });
      y += kind(lane).down + kind(lane + 1).up;
    }
    for (let lane = -1, y = start - kind(0).up - kind(-1).down; y > -far; lane--) {
      lanes.unshift({ lane, y });
      y -= kind(lane).up + kind(lane - 1).down;
    }
    for (const { lane, y } of lanes) {
      const { machines, scale, up, down } = kind(lane);
      const row: Placed[] = [];
      const limit = (reachX + 0.4) / A.x / scale;
      const pause = 1.1;
      const machineAt = (i: number) => machines[wrapIndex(i + lane * 2 + shift, machines.length)];
      const slide = (place(1, lane)() - 0.5) * 7;
      for (let i = 0, t = slide; t < limit; i++) {
        const machine = machineAt(i);
        row.push({ machine, t, random: place(2, lane, i) });
        t += lengthOf(machine) + pause;
      }
      for (let i = -1, t = slide - pause; t > -limit; i--) {
        const machine = machineAt(i);
        t -= lengthOf(machine);
        row.unshift({ machine, t, random: place(2, lane, i) });
        t -= pause;
      }
      if (scale * unit < 5 && machines === TINY) continue;
      for (const placed of row) drawMachine(placed, 0, y, scale, { up, down });
    }
    ctx.restore();
  },
};
