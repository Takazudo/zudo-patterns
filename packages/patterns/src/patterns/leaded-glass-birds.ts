import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, nearestHue, withoutColor, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender, wrapIndex } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'birdSize', label: 'Bird Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'leadWidth', label: 'Lead Width', min: 0.6, max: 1.8, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'glassGrain', label: 'Glass Grain (clear to streaky)', min: 0, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
/** One window strip from bar to bar, and the row of small panes along each bar. */
const STRIP = 1;
const EDGE = 0.05;
/** Distance between two large birds. */
const PITCH = 1;
const HORIZON = 0.19;

type Vec = readonly [number, number];
type Limb = readonly (readonly [number, number, number])[];

// ── Shapes in their own units, y down ───────────────────────────────────────

function spline(from: readonly (readonly number[])[], closed: boolean, per = 7): number[][] {
  const count = from.length;
  const at = (i: number) => (closed ? from[wrapIndex(i, count)] : from[Math.max(0, Math.min(count - 1, i))]);
  const out: number[][] = [];
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    for (let s = 0; s < per; s++) {
      const t = s / per;
      out.push(b.map((_, k) => 0.5 * (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t ** 3)));
    }
  }
  if (!closed) out.push([...from[count - 1]]);
  return out;
}

const blob = (points: readonly Vec[]): Point[] => spline(points, true).map(([x, y]) => ({ x, y }));
const oval = (x: number, y: number, rx: number, ry: number, turn = 0): Point[] =>
  Array.from({ length: 22 }, (_, i) => {
    const [u, v] = [Math.cos((i * TAU) / 22) * rx, Math.sin((i * TAU) / 22) * ry];
    return { x: x + u * Math.cos(turn) - v * Math.sin(turn), y: y + u * Math.sin(turn) + v * Math.cos(turn) };
  });

/** Both edges of a limb, so it can be cut into panes along its length. */
function limbEdges(path: Limb): { left: Point[]; right: Point[] } {
  const spine = spline(path, false, 9);
  const [left, right]: [Point[], Point[]] = [[], []];
  spine.forEach(([x, y, half], i) => {
    const [ax, ay] = spine[Math.max(0, i - 1)];
    const [bx, by] = spine[Math.min(spine.length - 1, i + 1)];
    const length = Math.hypot(bx - ax, by - ay) || 1;
    const [nx, ny] = [-(by - ay) / length, (bx - ax) / length];
    left.push({ x: x + nx * half, y: y + ny * half });
    right.push({ x: x - nx * half, y: y - ny * half });
  });
  return { left, right };
}

/** Panes of a limb, cut across at the given shares of its length. */
function limbPanes(path: Limb, cuts: readonly number[] = []): Point[][] {
  const { left, right } = limbEdges(path);
  const last = left.length - 1;
  const stops = [0, ...cuts.map((cut) => Math.round(cut * last)), last];
  return stops.slice(1).map((to, i) => [...left.slice(stops[i], to + 1), ...right.slice(stops[i], to + 1).reverse()]);
}

/** A leaf from one point to another. `bow` bends it sideways, `wide` is its half width. */
function leaf(from: Vec, to: Vec, wide: number, bow = 0): Point[] {
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const length = Math.hypot(dx, dy) || 1;
  const [nx, ny] = [-dy / length, dx / length];
  const out: Point[] = [];
  for (const side of [1, -1]) {
    for (let i = 0; i < 9; i++) {
      const t = side > 0 ? i / 9 : 1 - i / 9;
      const across = bow * 4 * t * (1 - t) + side * wide * Math.sin(Math.PI * Math.min(1, t * 1.02)) ** 0.8;
      out.push({ x: from[0] + dx * t + nx * across, y: from[1] + dy * t + ny * across });
    }
  }
  return out;
}

interface Paints {
  sky: [string, string, string];
  sun: string;
  halo: string;
  water: string;
  deep: string;
  leaves: string[];
  petals: string[];
  heart: string;
  pale: string;
  wing: string[];
  neck: string;
  breast: string;
  beak: string;
  train: string[];
  wood: string;
  lead: string;
  shine: string;
}

interface Glazier {
  /** One piece of glass with the lead around it. */
  pane: (points: readonly Point[], color: string, along?: number) => void;
  /** A lead line of its own. It has to start and end at other lead. */
  line: (points: readonly Vec[], width?: number) => void;
  dot: (x: number, y: number, r: number, color: string) => void;
}

/** Moves a drawing to its place. Everything below draws through it. */
function placed(g: Glazier, x: number, y: number, scale: number, flip = 1, turn = 0): Glazier {
  const [c, s] = [Math.cos(turn) * scale, Math.sin(turn) * scale];
  const move = (px: number, py: number): Vec => [x + (px * c - py * s) * flip, y + px * s + py * c];
  return {
    pane: (points, color, along = 0) =>
      g.pane(points.map((p) => { const [mx, my] = move(p.x, p.y); return { x: mx, y: my }; }), color, flip > 0 ? along + turn : Math.PI - along - turn),
    line: (points, width) => g.line(points.map(([px, py]) => move(px, py)), width),
    dot: (px, py, r, color) => { const [mx, my] = move(px, py); g.dot(mx, my, r * scale, color); },
  };
}

// ── Birds ───────────────────────────────────────────────────────────────────

/** Stands in the water at the origin and looks to the right. */
function heron(g: Glazier, p: Paints) {
  g.line([[-0.035, -0.2], [-0.02, -0.11], [-0.03, -0.1], [-0.015, 0.0]], 1.7);
  g.line([[-0.075, -0.19], [-0.062, -0.1], [-0.074, -0.09], [-0.062, 0.0]], 1.7);
  // Tail and back
  g.pane(leaf([-0.1, -0.22], [-0.29, -0.09], 0.024, -0.01), p.wing[1], 2.5);
  g.pane(blob([[0.05, -0.375], [0.105, -0.32], [0.095, -0.245], [0.03, -0.185], [-0.07, -0.165], [-0.19, -0.14], [-0.16, -0.21], [-0.09, -0.3], [-0.02, -0.365]]), p.pale, 2.6);
  // Long wing feathers, the lowest first
  const tips: Vec[] = [[-0.12, -0.155], [-0.18, -0.135], [-0.235, -0.12], [-0.275, -0.125], [-0.27, -0.165]];
  tips.forEach((tip, i) => g.pane(leaf([0.02 - i * 0.012, -0.265 - i * 0.02], tip, 0.021, 0.012 - i * 0.004), p.wing[i % p.wing.length], Math.atan2(tip[1] + 0.3, tip[0])));
  g.pane(blob([[0.045, -0.34], [0.05, -0.285], [0.0, -0.25], [-0.08, -0.235], [-0.14, -0.225], [-0.08, -0.315], [-0.02, -0.36]]), p.wing[0], 2.7);
  // Breast plumes
  g.pane(leaf([0.085, -0.31], [0.055, -0.185], 0.014, -0.008), p.pale, 1.7);
  // Neck and head
  g.pane(leaf([0.05, -0.602], [-0.1, -0.56], 0.008, 0.014), p.wing[1], 3.0);
  g.pane(leaf([0.05, -0.596], [-0.07, -0.53], 0.007, 0.01), p.wing[0], 2.8);
  g.pane(leaf([0.085, -0.598], [0.26, -0.578], 0.0125, 0), p.beak, 0.1);
  limbPanes([[0.03, -0.262, 0.004], [0.045, -0.295, 0.034], [0.095, -0.355, 0.037], [0.103, -0.425, 0.026], [0.05, -0.475, 0.022], [0.027, -0.53, 0.021], [0.062, -0.585, 0.02]], [0.42, 0.64, 0.84]).forEach((points, i) =>
    g.pane(points, i % 2 ? p.pale : lerpColor(p.pale, p.wing[0], 0.16), -1.2),
  );
  g.pane(blob([[0.03, -0.592], [0.06, -0.62], [0.1, -0.61], [0.118, -0.592], [0.1, -0.575], [0.055, -0.568]]), p.pale, 0);
  g.dot(0.083, -0.597, 0.0075, p.lead);
}

/** Perches at the origin, looks to the left, its train hangs down to the right. */
function peacock(g: Glazier, p: Paints) {
  const feathers: [Vec, number][] = [
    [[0.5, 0.22], -0.09], [[0.18, 0.43], -0.05], [[0.45, 0.31], -0.08], [[0.255, 0.425], -0.055], [[0.385, 0.375], -0.07], [[0.32, 0.41], -0.06],
  ];
  feathers.forEach(([tip, bow], i) => {
    const base: Vec = [0.035, -0.07];
    g.pane(leaf(base, tip, 0.036, bow), p.train[i % p.train.length], Math.atan2(tip[1], tip[0]));
    const [dx, dy] = [tip[0] - base[0], tip[1] - base[1]];
    const length = Math.hypot(dx, dy);
    const eye = (t: number, r: number) => {
      const across = bow * 4 * t * (1 - t);
      const [x, y] = [base[0] + dx * t - (dy / length) * across, base[1] + dy * t + (dx / length) * across];
      const turn = Math.atan2(dy, dx) + (bow * 4 * (1 - 2 * t)) / length;
      g.pane(oval(x, y, r * 1.3, r, turn), p.beak, turn);
      g.pane(oval(x + Math.cos(turn) * r * 0.15, y + Math.sin(turn) * r * 0.15, r * 0.72, r * 0.56, turn), p.neck, turn);
    };
    eye(0.6, 0.018);
    eye(0.83, 0.026);
  });
  // Short feathers cover the roots of the train
  for (const [tip, k] of [[[0.24, 0.05], 0], [[0.1, 0.2], 1], [[0.2, 0.13], 2], [[0.16, 0.17], 3]] as const) {
    g.pane(leaf([0.0, -0.09], tip, 0.034, -0.03), p.train[(k + 1) % p.train.length], Math.atan2(tip[1] + 0.09, tip[0]));
  }
  g.line([[-0.035, -0.04], [-0.04, 0.005]], 1.6);
  g.line([[0.0, -0.04], [0.0, 0.005]], 1.6);
  // Body, wing, neck
  g.pane(blob([[-0.075, -0.17], [-0.105, -0.1], [-0.07, -0.035], [0.0, -0.02], [0.075, -0.045], [0.09, -0.09], [0.03, -0.15], [-0.03, -0.185]]), p.neck, 0.4);
  g.pane(leaf([-0.045, -0.115], [0.135, -0.01], 0.034, -0.012), p.wing[1], 0.5);
  g.pane(leaf([-0.045, -0.13], [0.115, -0.05], 0.024, -0.012), p.breast, 0.4);
  // Crown
  for (const a of [-2.05, -1.8, -1.55, -1.3]) {
    const [x, y] = [-0.092 + Math.cos(a) * 0.075, -0.335 + Math.sin(a) * 0.075];
    g.line([[-0.092, -0.34], [x, y]], 0.7);
    g.pane(oval(x, y, 0.0105, 0.0105), p.beak, 0);
  }
  g.pane(leaf([-0.108, -0.338], [-0.165, -0.322], 0.0095, 0.002), p.beak, 3);
  limbPanes([[-0.012, -0.07, 0.004], [-0.03, -0.11, 0.036], [-0.074, -0.165, 0.038], [-0.082, -0.235, 0.025], [-0.062, -0.29, 0.02], [-0.085, -0.335, 0.021]], [0.45, 0.72]).forEach((points, i) =>
    g.pane(points, i === 1 ? lerpColor(p.neck, p.pale, 0.22) : p.neck, -1.4),
  );
  g.pane(blob([[-0.062, -0.325], [-0.075, -0.355], [-0.105, -0.355], [-0.118, -0.335], [-0.1, -0.317], [-0.075, -0.312]]), p.neck, 0);
  g.dot(-0.096, -0.338, 0.009, p.pale);
  g.dot(-0.097, -0.338, 0.005, p.lead);
}

/** Perches at the origin and looks to the right. */
function kingfisher(g: Glazier, p: Paints) {
  g.pane(leaf([-0.03, -0.045], [-0.085, 0.05], 0.013, 0), p.wing[1], 2);
  g.pane(blob([[0.035, -0.125], [0.052, -0.08], [0.04, -0.025], [0.005, 0.005], [-0.03, -0.01], [-0.048, -0.06], [-0.035, -0.12]]), p.breast, 1.3);
  g.pane(leaf([-0.012, -0.13], [-0.075, 0.012], 0.028, 0.012), p.wing[0], 2);
  g.pane(leaf([-0.02, -0.12], [-0.052, -0.028], 0.013, 0.006), p.neck, 2);
  g.pane(leaf([0.045, -0.155], [0.175, -0.138], 0.0125, 0.0), p.lead === p.beak ? p.pale : p.beak, 0.1);
  g.pane(blob([[0.06, -0.15], [0.045, -0.188], [0.0, -0.202], [-0.045, -0.19], [-0.068, -0.17], [-0.045, -0.135], [-0.005, -0.115], [0.04, -0.12]]), p.neck, 0);
  g.pane(blob([[0.056, -0.148], [0.02, -0.158], [-0.02, -0.142], [0.0, -0.117], [0.04, -0.12]]), p.pale, 0);
  g.dot(0.024, -0.163, 0.0075, p.lead);
}

/** Flies to the right around the origin. */
function swallow(g: Glazier, p: Paints) {
  g.pane(leaf([-0.03, 0.0], [-0.165, -0.03], 0.008, 0.012), p.wing[1], 3.1);
  g.pane(leaf([-0.03, 0.006], [-0.155, 0.045], 0.008, -0.012), p.wing[1], 3);
  g.pane(leaf([0.03, -0.01], [-0.06, -0.15], 0.021, 0.034), p.wing[1], 4);
  g.pane(blob([[0.08, -0.012], [0.05, -0.028], [0.0, -0.022], [-0.05, 0.0], [0.0, 0.022], [0.05, 0.014]]), p.wing[0], 0);
  g.pane(blob([[0.07, 0.0], [0.03, 0.002], [-0.03, 0.005], [0.0, 0.024], [0.05, 0.016]]), p.pale, 0);
  g.pane(leaf([0.028, -0.004], [-0.045, 0.155], 0.021, -0.034), p.wing[0], 2);
  g.pane(blob([[0.095, -0.006], [0.075, -0.024], [0.048, -0.016], [0.05, 0.008], [0.075, 0.01]]), p.breast, 0);
  g.dot(0.074, -0.01, 0.0045, p.lead);
}

// ── Plants ──────────────────────────────────────────────────────────────────

/** A blade from the origin upwards with a rib from root to tip. */
function blade(g: Glazier, color: string, height: number, lean: number, wide: number) {
  const path: Limb = [[0, 0, wide], [lean * 0.12, -height * 0.4, wide], [lean * 0.45, -height * 0.78, wide * 0.7], [lean, -height, 0.0005]];
  limbPanes(path, [0.62]).forEach((points, i) => g.pane(points, i ? lerpColor(color, '#ffffff', 0.1) : color, -1.4));
}

function iris(g: Glazier, p: Paints, height: number, lean: number, kind: number) {
  const petal = p.petals[wrapIndex(kind, p.petals.length)];
  const inner = lerpColor(petal, p.pale, 0.35);
  g.pane(limbPanes([[0, 0, 0.007], [lean * 0.3, -height * 0.5, 0.006], [lean, -height, 0.005]])[0], p.leaves[0], -1.5);
  const at = placed(g, lean, -height, 1);
  at.pane(leaf([0, 0.01], [-0.035, -0.095], 0.022, 0.006), inner, -1.9);
  at.pane(leaf([0, 0.01], [0.04, -0.09], 0.022, -0.006), inner, -1.2);
  at.pane(leaf([0, 0.01], [0.002, -0.105], 0.025, 0), petal, -1.5);
  at.pane(leaf([0, 0], [-0.085, 0.045], 0.026, 0.022), petal, 2.7);
  at.pane(leaf([0, 0], [0.085, 0.045], 0.026, -0.022), petal, 0.5);
  at.pane(leaf([0, 0], [0.0, 0.085], 0.031, 0), lerpColor(petal, p.lead, 0.14), 1.5);
  at.pane(leaf([0, 0.002], [0, 0.04], 0.01, 0), p.heart, 1.5);
}

function cattail(g: Glazier, p: Paints, height: number, lean: number) {
  const path: Limb = [[0, 0, 0.006], [lean * 0.25, -height * 0.5, 0.0055], [lean, -height, 0.004]];
  g.pane(limbPanes(path)[0], p.leaves[0], -1.5);
  const [dx, dy] = [lean * 0.5, -height * 0.5];
  const length = Math.hypot(dx, dy);
  const [ux, uy] = [dx / length, dy / length];
  g.pane(leaf([lean, -height], [lean + ux * 0.05, -height + uy * 0.05], 0.004), p.wood, -1.5);
  g.pane(limbPanes([[lean - ux * 0.105, -height - uy * 0.105, 0.012], [lean - ux * 0.09, -height - uy * 0.09, 0.0175], [lean - ux * 0.015, -height - uy * 0.015, 0.0175], [lean, -height, 0.01]])[0], p.wood, -1.5);
}

/** An old tree that carries the peacock's branch. The branch passes the origin. */
function tree(g: Glazier, p: Paints, floor: number, top: number) {
  const twig = (from: Vec, to: Vec, n: number) => {
    g.line([from, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 - 0.012], to], 1.1);
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n;
      const root: Vec = [from[0] + dx * t, from[1] + dy * t - 0.012 * Math.sin(Math.PI * t)];
      const a = Math.atan2(dy, dx) + (i % 2 ? 0.95 : -0.95) * (i === n - 1 ? 0.15 : 1);
      g.pane(leaf(root, [root[0] + Math.cos(a) * 0.085, root[1] + Math.sin(a) * 0.085], 0.019, 0), p.leaves[(i + 1) % p.leaves.length], a);
    }
  };
  twig([0.24, 0.01], [0.42, -0.1], 5);
  twig([-0.26, -0.3], [-0.4, -0.38], 4);
  const bark = [p.wood, lerpColor(p.wood, p.pale, 0.2), lerpColor(p.wood, p.lead, 0.22)];
  limbPanes([[-0.27, 0.07, 0.03], [-0.14, 0.03, 0.022], [0.02, 0.014, 0.016], [0.16, 0.022, 0.012], [0.27, 0.0, 0.004]], [0.36, 0.7]).forEach((points, i) => g.pane(points, bark[i % 3], 0));
  limbPanes([[-0.36, floor, 0.075], [-0.31, floor * 0.55, 0.045], [-0.285, 0.06, 0.04], [-0.3, -0.16, 0.034], [-0.24, top * 0.72, 0.027], [-0.26, top - 0.03, 0.022]], [0.22, 0.42, 0.6, 0.8]).forEach((points, i) =>
    g.pane(points, bark[(i + 1) % 3], -1.5),
  );
}

// scheme-mode: semantic — darkest colour as lead, hues picked for sky, water, plants and plumage, bg mixed into the glass behind
export const leadedGlassBirds: PatternGenerator = {
  name: 'leaded-glass-birds',
  displayName: 'Leaded Glass Birds',
  description:
    'Leaded glass windows with elegant birds: herons wading, a peacock with a long train, kingfishers on cattails and swallows in the sky, among reeds and irises before a low sun, in long streaky pieces of stained glass',
  paramDefs,
  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const birdSize = getParam(options, paramDefs, 'birdSize');
    const leadWidth = getParam(options, paramDefs, 'leadWidth');
    const glassGrain = getParam(options, paramDefs, 'glassGrain');
    const granularity = getParam(options, paramDefs, 'granularity');
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const [halfW, halfH] = [width / 2 / unit, height / 2 / unit];
    const lead = Math.max(0.0064 * leadWidth, 0.7 / unit);

    // ── Glass colours ──
    const onWhite = (color: string) => contrastRatio(color, '#ffffff');
    const tones = [...new Set([bg, ...fgColors])].sort((a, b) => onWhite(a) - onWhite(b));
    const [light, dark] = [tones[0], tones[tones.length - 1]];
    const night = onWhite(bg) > contrastRatio(bg, '#000000');
    const leadColor = lerpColor(dark, '#000000', onWhite(dark) < 9 ? 0.5 : 0.12);
    const clear = tones.filter((color) => color !== dark && color !== light);
    const paints = clear.length > 2 ? clear : [...clear, ...[0.28, 0.46, 0.64, 0.8].map((t) => lerpColor(dark, light, t))];
    const near = (hue: number, from: readonly string[] = paints) => nearestHue(from, hue);
    const gold = near(44);
    const blue = near(212, withoutColor(paints, gold));
    const green = near(150, withoutColor(paints, gold));
    const red = near(10, withoutColor(paints, gold));
    const violet = near(300, withoutColor(withoutColor(paints, gold), green));
    const pale = lerpColor(light, '#ffffff', onWhite(light) > 1.5 ? 0.35 : 0.3);
    /** Glass behind the birds: washed with paper by day, sunk into the dark by night. */
    const wash = (color: string, day: number, dusk: number) => (night ? lerpColor(bg, color, dusk) : lerpColor(bg, color, day));
    const p: Paints = {
      sky: [wash(blue, 0.6, 0.44), wash(lerpColor(violet, red, 0.4), 0.27, 0.3), wash(lerpColor(gold, red, 0.35), 0.38, 0.4)],
      sun: lerpColor(red, gold, contrastRatio(red, gold) < 1.1 ? 0 : 0.25),
      halo: gold,
      water: wash(lerpColor(blue, green, 0.35), 0.62, 0.46),
      deep: wash(lerpColor(blue, green, 0.6), 0.85, 0.62),
      leaves: [green, lerpColor(green, gold, 0.3), lerpColor(green, blue, 0.3)],
      petals: [violet, blue, lerpColor(violet, red, 0.35)],
      heart: gold,
      pale,
      wing: [lerpColor(blue, dark, night ? 0.12 : 0.18), lerpColor(blue, violet, 0.45), lerpColor(blue, light, 0.3)],
      neck: lerpColor(blue, green, 0.12),
      breast: contrastingColor(blue, [lerpColor(red, gold, 0.3), gold, pale], 1.15),
      beak: gold,
      train: [green, lerpColor(green, blue, 0.4), lerpColor(green, gold, 0.28)],
      wood: lerpColor(red, dark, night ? 0.35 : 0.42),
      lead: leadColor,
      shine: lerpColor(leadColor, light, 0.42),
    };

    // ── The glazier's hand ──
    const salt = Math.floor(place(0)() * 1e9);
    const hash = (a: number, b: number, c: number) => {
      let h = salt ^ Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca6b) ^ Math.imul(c | 0, 0xc2b2ae35);
      h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d);
      h = Math.imul(h ^ (h >>> 12), 0x297a2d39);
      return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
    };
    const trace = (points: readonly Point[]) => {
      ctx.beginPath();
      points.forEach(({ x, y }, i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
    };
    const solder = (strength = 1) => {
      ctx.strokeStyle = p.lead;
      ctx.lineWidth = lead * strength;
      ctx.stroke();
      if (lead * strength * unit < 3.4) return;
      ctx.strokeStyle = p.shine;
      ctx.lineWidth = lead * strength * 0.2;
      ctx.stroke();
    };
    const glazier: Glazier = {
      pane: (points, color, along = 0) => {
        let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
        for (const { x, y } of points) {
          x0 = Math.min(x0, x);
          y0 = Math.min(y0, y);
          x1 = Math.max(x1, x);
          y1 = Math.max(y1, y);
        }
        if (x1 < -halfW - lead || x0 > halfW + lead || y1 < -halfH - lead || y0 > halfH + lead) return;
        const [cx, cy, r] = [(x0 + x1) / 2, (y0 + y1) / 2, Math.hypot(x1 - x0, y1 - y0) / 2];
        const [ha, hb] = [Math.round(cx * 4096), Math.round(cy * 4096)];
        const tone = (n: number) => hash(ha, hb, n);
        const lit = (amount: number) => (amount > 0 ? lerpColor(color, '#ffffff', amount) : lerpColor(color, dark, -amount));
        const a = along + (tone(1) - 0.5) * 0.5;
        const [ux, uy] = [Math.cos(a), Math.sin(a)];
        trace(points);
        if (r * unit > 7) {
          const shade = ctx.createLinearGradient(cx - ux * r, cy - uy * r, cx + ux * r, cy + uy * r);
          shade.addColorStop(0, lit((tone(2) - 0.35) * 0.3));
          shade.addColorStop(0.35 + tone(3) * 0.3, lit((tone(4) - 0.5) * 0.12));
          shade.addColorStop(1, lit((tone(5) - 0.55) * 0.3));
          ctx.fillStyle = shade;
        } else ctx.fillStyle = color;
        ctx.fill();
        // Streaks run the length of the piece, as in rolled glass
        const count = glassGrain > 0 && r * unit > 16 ? Math.round(1 + glassGrain * 6) : 0;
        if (count > 0) {
          ctx.save();
          ctx.clip();
          ctx.lineCap = 'round';
          for (let i = 0; i < count; i++) {
            const across = ((i + tone(10 + i * 4)) / count - 0.5) * 2 * r;
            const bend = (tone(11 + i * 4) - 0.5) * r * 0.5;
            const [sx, sy] = [cx - uy * across, cy + ux * across];
            ctx.beginPath();
            ctx.moveTo(sx - ux * r, sy - uy * r);
            ctx.bezierCurveTo(sx - ux * r * 0.3 - uy * bend, sy - uy * r * 0.3 + ux * bend, sx + ux * r * 0.3 + uy * bend, sy + uy * r * 0.3 - ux * bend, sx + ux * r, sy + uy * r);
            ctx.strokeStyle = tone(12 + i * 4) < 0.62 ? lerpColor(color, '#ffffff', 0.55) : lerpColor(color, dark, 0.5);
            ctx.globalAlpha = 0.1 + glassGrain * 0.22;
            ctx.lineWidth = (0.012 + tone(13 + i * 4) * 0.05) * Math.min(0.5, r) * 2;
            ctx.stroke();
          }
          ctx.restore();
          trace(points);
        }
        solder();
      },
      line: (points, strength = 1) => {
        ctx.beginPath();
        points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.strokeStyle = p.lead;
        ctx.lineWidth = lead * strength;
        ctx.stroke();
      },
      dot: (x, y, r, color) => {
        ctx.beginPath();
        ctx.arc(x, y, Math.max(r, 0.6 / unit), 0, TAU);
        ctx.fillStyle = color;
        ctx.fill();
      },
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const [slide, lift, first] = [place(1, 0)(), place(1, 1)(), Math.floor(place(1, 2)() * 2)];
    const stripY = (j: number) => (j + (lift - 0.5) * 0.05) * STRIP;
    const [top, bottom] = [-STRIP / 2 + EDGE, STRIP / 2 - EDGE];
    const strips = Math.ceil(halfH / STRIP) + 1;

    /** Bands of long panes between two sets of waving lines, cut across from line to line. */
    const panes = (j: number, id: number, from: number, to: number, count: number, wave: number, long: number, colorAt: (share: number, x: number, n: number) => string) => {
      const phase = place(2, j, id)() * TAU;
      const y0 = stripY(j);
      const lineY = (k: number, x: number) => {
        const free = id === 0 && k === 0 ? 0 : k === count && id === 1 ? 0 : 1;
        const swell = Math.sin(x * 2.1 + phase) + 0.5 * Math.sin(x * 4.7 + phase * 3);
        return y0 + from + ((to - from) * k) / count + free * wave * (swell * 0.7 + 0.55 * Math.sin(x * 3.3 + k * 1.9 + phase));
      };
      for (let k = 0; k < count; k++) {
        const cutAt = (i: number) => {
          const random = place(3, j, id * 16 + k, i);
          return [(i + (random() - 0.5) * 0.5 + (k % 2) * 0.5) * long, (random() - 0.5) * long * 0.3] as const;
        };
        const [a, b] = [Math.floor(-halfW / long) - 2, Math.ceil(halfW / long) + 2];
        let [x, slant] = cutAt(a);
        for (let i = a; i < b; i++) {
          const [nx, nSlant] = cutAt(i + 1);
          const points: Point[] = [];
          const steps = 9;
          for (let s = 0; s <= steps; s++) {
            const px = x + slant + ((nx + nSlant - x - slant) * s) / steps;
            points.push({ x: px, y: lineY(k, px) });
          }
          for (let s = steps; s >= 0; s--) {
            const px = x - slant + ((nx - nSlant - x + slant) * s) / steps;
            points.push({ x: px, y: lineY(k + 1, px) });
          }
          glazier.pane(points, colorAt((k + 0.5) / count, (x + nx) / 2, hash(i, k + id * 16, j)), 0);
          [x, slant] = [nx, nSlant];
        }
      }
    };

    for (let j = -strips; j <= strips; j++) {
      const y0 = stripY(j);
      if (Math.abs(y0) > halfH + STRIP / 2) continue;
      const heroX = (i: number) => (i + (slide - 0.5) * 0.8 + (wrapIndex(j, 2) ? 0.5 : 0) + (place(4, j, i)() - 0.5) * 0.06) * PITCH;
      const isHeron = (i: number) => wrapIndex(i + j + first, 2) === 0;
      const reach = Math.ceil(halfW / PITCH) + 2;
      const heroes = Array.from({ length: reach * 2 + 1 }, (_, n) => n - reach).filter((i) => Math.abs(heroX(i)) < halfW + 0.85);

      panes(j, 0, top, HORIZON + 0.035, 7, 0.019, 0.42, (share, _x, n) => {
        // With one ink the sky needs panes of plain glass to stay a sky
        if (clear.length === 0 && !night && n > 0.45) return bg;
        const [high, middle, low] = p.sky;
        const base = share < 0.5 ? lerpColor(high, middle, share * 2) : lerpColor(middle, low, share * 2 - 1);
        return lerpColor(base, [high, low, bg][Math.floor(n * 3)], 0.24 * n);
      });

      // Everything keeps to its side: the train, the sun and the swallows on one, tree trunk and kingfisher on the other
      const facing = place(9, j)() < 0.5 ? 1 : -1;
      const sunX = (i: number) => heroX(i) - facing * 0.33;

      // A low sun behind every heron, with two rings of rays
      for (const i of heroes.filter(isHeron)) {
        const [sx, sy] = [sunX(i), y0 + 0.045];
        const ring = (inner: number, outer: number, count: number, turn: number, colors: string[]) => {
          for (let n = 0; n < count; n++) {
            const [a, b] = [turn + (n * TAU) / count, turn + ((n + 1) * TAU) / count];
            const arc = (r: number, from: number, to: number) => Array.from({ length: 5 }, (_, s) => ({ x: sx + Math.cos(from + ((to - from) * s) / 4) * r, y: sy + Math.sin(from + ((to - from) * s) / 4) * r }));
            glazier.pane([...arc(inner, a, b), ...arc(outer, b, a)], colors[n % colors.length], (a + b) / 2);
          }
        };
        ring(0.225, 0.32, 16, 0.1, [lerpColor(p.halo, p.sky[2], 0.72), lerpColor(p.halo, p.sky[2], 0.56)]);
        ring(0.15, 0.225, 12, 0, [lerpColor(p.halo, p.sky[2], 0.35), lerpColor(p.halo, p.sky[2], 0.18)]);
        glazier.pane(oval(sx, sy, 0.15, 0.15), p.sun, 0);
      }

      panes(j, 1, HORIZON, bottom, 5, 0.008, 0.34, (share, _x, n) => lerpColor(lerpColor(p.water, p.deep, share), n < 0.3 ? p.sky[2] : n < 0.6 ? p.sky[0] : p.deep, 0.3 * n));
      for (const i of heroes.filter(isHeron)) {
        const sx = sunX(i);
        [0.13, 0.1, 0.07].forEach((w, n) => glazier.pane(leaf([sx - w, y0 + HORIZON + 0.03 + n * 0.04], [sx + w, y0 + HORIZON + 0.03 + n * 0.04], 0.011, 0), lerpColor(p.halo, p.sun, n * 0.2), 0));
      }

      // Plants and birds
      const floor = y0 + bottom;
      for (const i of heroes) {
        const random = place(6, j, i);
        const x = heroX(i);
        const clump = (cx: number, count: number, tall: number, salted: number) => {
          for (let n = 0; n < count; n++) {
            const own = place(7, j, i, salted + n);
            const spread = (n / Math.max(1, count - 1) - 0.5) * 2;
            const h = tall * (0.72 + own() * 0.4) * (1 - Math.abs(spread) * 0.22);
            blade(placed(glazier, cx + spread * 0.075, floor + 0.01, 1), p.leaves[Math.floor(own() * p.leaves.length)], h, spread * 0.12 + (own() - 0.5) * 0.08, 0.0105 + own() * 0.004);
          }
        };
        const bloom = (dx: number, tall: number, kind: number) => iris(placed(glazier, x + facing * dx, floor, 1), p, tall + random() * 0.05, (random() - 0.5) * 0.07, i + j * 3 + kind);
        if (isHeron(i)) {
          const stand = y0 + 0.36 + Math.max(0, birdSize - 1) * 0.25;
          clump(x + facing * 0.19, 5, 0.4, 0);
          for (const [rx, k] of [[0.14, 0], [0.085, 1]] as const) glazier.pane(oval(x + 0.04 * facing, stand, rx, rx * 0.2), k ? p.water : lerpColor(p.water, p.pale, 0.35), 0);
          // Where the kingfisher sits
          const tall = 0.44 + random() * 0.05;
          const seat = x + facing * 0.45;
          clump(seat, 5, 0.34, 40);
          cattail(placed(glazier, seat - facing * 0.03, floor, 1), p, 0.27 + random() * 0.05, -facing * 0.05);
          cattail(placed(glazier, seat + facing * 0.05, floor, 1), p, tall, -facing * 0.05);
          kingfisher(placed(glazier, seat, floor - tall - 0.028, birdSize, random() < 0.5 ? 1 : -1), p);
          heron(placed(glazier, x, stand, 1.1 * birdSize, -facing), p);
          clump(x - facing * 0.3, 3, 0.17, 20);
          bloom(0.32, 0.15, 0);
          bloom(-0.4, 0.13, 1);
          const birds = [[-0.54, -0.31, 0.9], [-0.78, -0.19, 0.72]];
          birds.forEach(([dx, dy, size], n) => {
            const own = place(8, j, i, n);
            swallow(placed(glazier, x + facing * dx + (own() - 0.5) * 0.04, y0 + dy + (own() - 0.5) * 0.04, birdSize * size, own() < 0.5 ? 1 : -1, -0.45 + own() * 0.6), p);
          });
        } else {
          const perch = y0 - 0.02 + Math.max(0, birdSize - 1) * 0.42;
          tree(placed(glazier, x, perch, 1, facing), p, floor - perch + 0.02, y0 + top - perch);
          clump(x + facing * 0.05, 4, 0.24, 0);
          peacock(placed(glazier, x, perch, 0.98 * birdSize, facing), p);
          clump(x - facing * 0.2, 3, 0.2, 20);
          bloom(-0.12, 0.17, 0);
        }
      }

      // Bars with a row of small panes
      for (const [from, to, id] of [[-STRIP / 2, top, 0], [bottom, STRIP / 2, 1]] as const) {
        const w = 0.115;
        for (let i = Math.floor(-halfW / w) - 1; i * w < halfW; i++) {
          const [a, b] = [i * w, (i + 1) * w];
          const color = [p.neck, p.halo, p.leaves[0], p.halo][wrapIndex(i + id * 2, 4)];
          glazier.pane([{ x: a, y: y0 + from }, { x: b, y: y0 + from }, { x: b, y: y0 + to }, { x: a, y: y0 + to }], lerpColor(color, night ? bg : light, 0.15), 0);
        }
        glazier.line([[-halfW - 0.1, y0 + (id ? from : to)], [halfW + 0.1, y0 + (id ? from : to)]], 1.8);
        glazier.line([[-halfW - 0.1, y0 + (id ? to : from)], [halfW + 0.1, y0 + (id ? to : from)]], 2.6);
      }
    }
    ctx.restore();
  },
};
