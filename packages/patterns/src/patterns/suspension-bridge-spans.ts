import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, forkRand, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'spanWidth', label: 'Span Width', min: 0.7, max: 1.35, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layersDeep', label: 'Layers Deep', min: 2, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'traffic', label: 'Traffic', min: 0.3, max: 1.8, step: 0.1, defaultValue: 1 },
  granularityParam({ min: 0.75 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];

const pick = <T,>(items: readonly T[], roll: number): T => items[Math.min(items.length - 1, Math.floor(roll * items.length))];
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  points.forEach(([x, y]) => ctx.lineTo(x, y));
  ctx.stroke();
}

function rect(ctx: Ctx, color: string, x: number, y: number, w: number, h: number, r = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();
}

function disc(ctx: Ctx, color: string, x: number, y: number, r: number) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fill();
}

/** Many separate strokes in one path. */
function strokes(ctx: Ctx, color: string, width: number, segments: readonly (readonly [Dot, Dot])[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (const [from, to] of segments) {
    ctx.moveTo(from[0], from[1]);
    ctx.lineTo(to[0], to[1]);
  }
  ctx.stroke();
}

// ── Bridges: the waterline is y = 0 and `u` is the size of the layer in pixels

interface Steel {
  main: string;
  shade: string;
  light: string;
  road: string;
  stone: string;
  stoneShade: string;
  /** Drawn around the cables, so they stay clear in front of other bridges. */
  halo: string;
  lamp: string | null;
}

interface Run {
  from: number;
  to: number;
  /** A tower stands here. */
  anchor: number;
  span: number;
}

const DECK = 0.2;

function deck(ctx: Ctx, { from, to }: Run, u: number, { main, shade, road, light }: Steel, truss: boolean) {
  const [y, w] = [-DECK * u, to - from];
  if (truss && u > 90) {
    rect(ctx, main, from, y + u * 0.044, w, u * 0.007);
    const step = u * 0.036;
    const web: Dot[] = [];
    for (let i = Math.floor(from / step); i * step <= to + step; i++) web.push([i * step, y + u * (i % 2 === 0 ? 0.048 : 0.018)]);
    line(ctx, main, Math.max(1, u * 0.005), web);
  }
  rect(ctx, shade, from, y, w, Math.max(2, u * 0.022));
  rect(ctx, road, from, y - u * 0.006, w, Math.max(1, u * 0.012));
  rect(ctx, light, from, y + u * 0.008, w, Math.max(0.8, u * 0.004));
}

function pier(ctx: Ctx, x: number, u: number, w: number, { stone, stoneShade }: Steel) {
  rect(ctx, stone, x - w / 2, -u * 0.075, w, u * 0.085, u * 0.01);
  rect(ctx, stoneShade, x + w * 0.1, -u * 0.075, w * 0.4, u * 0.085, u * 0.01);
  rect(ctx, stone, x - w * 0.66, -u * 0.025, w * 1.32, u * 0.035, u * 0.012);
  rect(ctx, stoneShade, x + w * 0.1, -u * 0.025, w * 0.56, u * 0.035, u * 0.012);
}

/** Towers in pairs, a parabola between them and a shorter one down to an anchor block on each side. */
function drawSuspension(ctx: Ctx, run: Run, u: number, steel: Steel, tall: number, style: number) {
  const { from, to, anchor, span } = run;
  const { main, shade, light, halo, stone, stoneShade, lamp } = steel;
  const flank = span * 0.44;
  const period = span + flank * 2;
  const [top, road] = [-tall * u, -DECK * u];
  const lowest = road - u * 0.035;
  const back = u * 0.062;
  const first = Math.floor((from - anchor - span - flank) / period);
  const last = Math.ceil((to - anchor + flank) / period);
  const bays = Array.from({ length: last - first + 1 }, (_, i) => anchor + (first + i) * period);
  const cable = (x: number, base: number): number => {
    const t = (x - base) / span;
    if (t < 0 || t > 1) {
      const q = t < 0 ? (base - x) / flank : (x - base - span) / flank;
      return mix(top, road, q) + 4 * 0.05 * u * q * (1 - q);
    }
    return top + (lowest - top) * 4 * t * (1 - t);
  };
  const rope = (base: number, shift: number) => {
    const points: Dot[] = [];
    for (const [a, b] of [[base - flank, base], [base, base + span], [base + span, base + span + flank]]) {
      for (let q = 0; q <= 24; q++) points.push([mix(a, b, q / 24) + shift, cable(mix(a, b, q / 24), base)]);
    }
    return points;
  };
  const wire = Math.max(1.2, u * 0.0095);

  for (const base of bays) {
    for (const end of [base - flank, base + span + flank]) {
      rect(ctx, stone, end - u * 0.075, road - u * 0.045, u * 0.15, u * 0.255, u * 0.012);
      rect(ctx, stoneShade, end + u * 0.01, road - u * 0.045, u * 0.065, u * 0.255, u * 0.012);
    }
    for (const x of [base, base + span]) pier(ctx, x + back / 2, u, u * 0.17, steel);
    ctx.lineJoin = 'round';
    line(ctx, shade, wire * 0.6, rope(base, back));
  }
  // The far legs stand behind the road, the near legs in front of it.
  for (const base of bays) for (const x of [base, base + span]) rect(ctx, shade, x + back - u * 0.013, top, u * 0.026, -top - u * 0.07);
  deck(ctx, run, u, steel, true);
  for (const base of bays) {
    for (const x of [base, base + span]) {
      const levels = style < 0.5 ? [0.04, 0.3, 0.56] : [0.06, 0.4];
      for (const level of levels) {
        const y = mix(top, road, level);
        rect(ctx, shade, x, y, back, u * 0.026);
        if (style >= 0.5) strokes(ctx, shade, Math.max(1, u * 0.008), [[[x, y + u * 0.03], [x + back, y + u * 0.12]], [[x + back, y + u * 0.03], [x, y + u * 0.12]]]);
      }
      poly(ctx, main, [[x - u * 0.013, top], [x + u * 0.013, top], [x + u * 0.023, -u * 0.07], [x - u * 0.023, -u * 0.07]]);
      rect(ctx, light, x - u * 0.011, top + u * 0.02, u * 0.007, -top - u * 0.1);
      rect(ctx, main, x - u * 0.024, top - u * 0.012, u * 0.048, u * 0.03, u * 0.006);
      rect(ctx, shade, x + back - u * 0.02, top - u * 0.012, u * 0.04, u * 0.03, u * 0.006);
    }
    // The hangers are evenly spaced, whatever the size.
    const spacing = span / Math.round(span / Math.max(u * 0.046, 5));
    const hangers: [Dot, Dot][] = [];
    for (let x = base + spacing; x < base + span - spacing / 2; x += spacing) hangers.push([[x, cable(x, base)], [x, road]]);
    for (let x = base - spacing; x > base - flank + spacing; x -= spacing) hangers.push([[x, cable(x, base)], [x, road]]);
    for (let x = base + span + spacing; x < base + span + flank - spacing; x += spacing) hangers.push([[x, cable(x, base)], [x, road]]);
    strokes(ctx, main, Math.max(0.7, u * 0.0036), hangers);
    const front = rope(base, 0);
    line(ctx, halo, wire * 2, front);
    line(ctx, main, wire, front);
    if (lamp && u > 60) {
      const beads = Math.round(span / (u * 0.092));
      for (let i = 1; i < beads; i++) disc(ctx, lamp, base + (i / beads) * span, cable(base + (i / beads) * span, base), Math.max(1.2, u * 0.0085));
    }
  }
}

/** Masts with fans of straight stays, each fan on a pale sail. */
function drawStayed(ctx: Ctx, run: Run, u: number, steel: Steel, tall: number, style: number) {
  const { from, to, anchor, span } = run;
  const { main, shade, light } = steel;
  const [top, road] = [-tall * u, -DECK * u];
  const reach = span * 0.47;
  const first = Math.floor((from - anchor - reach) / span);
  const last = Math.ceil((to - anchor + reach) / span);
  for (let i = first; i <= last; i++) {
    const x = anchor + i * span;
    pier(ctx, x, u, u * 0.15, steel);
    ctx.fillStyle = withAlpha(light, 0.3);
    for (const way of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x, top + u * 0.05);
      ctx.lineTo(x + way * reach, road);
      ctx.lineTo(x + way * reach * 0.16, road);
      ctx.lineTo(x, top + u * 0.21);
      ctx.fill();
    }
  }
  deck(ctx, run, u, steel, false);
  for (let i = first; i <= last; i++) {
    const x = anchor + i * span;
    const stays = Math.max(4, Math.min(9, Math.round(reach / Math.max(u * 0.062, 7))));
    const fan: [Dot, Dot][] = [];
    for (let n = 1; n <= stays; n++) for (const way of [-1, 1]) fan.push([[x, top + u * mix(0.21, 0.05, n / stays)], [x + way * reach * mix(0.16, 1, (n - 1) / (stays - 1)), road]]);
    strokes(ctx, main, Math.max(0.8, u * 0.0048), fan);
    if (style < 0.5) {
      // A slim mast that parts into two legs above the road.
      poly(ctx, main, [[x - u * 0.012, top], [x + u * 0.012, top], [x + u * 0.022, top + u * 0.24], [x + u * 0.06, road], [x + u * 0.035, -u * 0.07], [x + u * 0.008, -u * 0.07], [x + u * 0.03, road], [x, top + u * 0.3], [x - u * 0.03, road], [x - u * 0.008, -u * 0.07], [x - u * 0.035, -u * 0.07], [x - u * 0.06, road], [x - u * 0.022, top + u * 0.24]]);
    } else {
      poly(ctx, main, [[x - u * 0.01, top - u * 0.03], [x + u * 0.012, top], [x + u * 0.034, -u * 0.07], [x - u * 0.03, -u * 0.07]]);
      poly(ctx, shade, [[x + u * 0.003, top - u * 0.015], [x + u * 0.012, top], [x + u * 0.034, -u * 0.07], [x + u * 0.006, -u * 0.07]]);
    }
  }
}

/** Steel bows over the road with braces between two chords. */
function drawBow(ctx: Ctx, run: Run, u: number, steel: Steel, tall: number) {
  const { from, to, anchor, span } = run;
  const { main, shade, stone, stoneShade } = steel;
  const road = -DECK * u;
  const rise = (tall - DECK) * u * 0.78;
  const first = Math.floor((from - anchor) / span) - 1;
  const last = Math.ceil((to - anchor) / span);
  const post = u * 0.075;
  for (let i = first; i <= last; i++) {
    const base = anchor + i * span;
    const inner = (t: number) => road + u * 0.05 - (rise + u * 0.05) * 4 * t * (1 - t);
    const outer = (t: number) => inner(t) - u * mix(0.085, 0.045, 4 * t * (1 - t));
    const cells = Math.max(8, Math.min(18, 2 * Math.round(span / Math.max(u * 0.11, 14))));
    const [web, hangers]: [Dot[], [Dot, Dot][]] = [[], []];
    for (let n = 0; n <= cells; n++) {
      const t = mix(0.04, 0.96, n / cells);
      const x = base + t * span;
      web.push([x, n % 2 === 0 ? inner(t) : outer(t)]);
      if (inner(t) < road - u * 0.03) hangers.push([[x, inner(t)], [x, road]]);
    }
    strokes(ctx, shade, Math.max(0.8, u * 0.005), hangers);
    ctx.lineJoin = 'round';
    line(ctx, main, Math.max(0.8, u * 0.006), web);
    for (const chord of [inner, outer]) {
      const points = Array.from({ length: 31 }, (_, n): Dot => [base + mix(0.02, 0.98, n / 30) * span, chord(mix(0.02, 0.98, n / 30))]);
      line(ctx, main, Math.max(1.2, u * 0.013), points);
    }
  }
  deck(ctx, run, u, steel, false);
  for (let i = first; i <= last + 1; i++) {
    const x = anchor + i * span;
    rect(ctx, stone, x - post / 2, road - u * 0.13, post, u * 0.34, u * 0.008);
    rect(ctx, stoneShade, x + post * 0.06, road - u * 0.13, post * 0.44, u * 0.34, u * 0.008);
    rect(ctx, stone, x - post * 0.68, road - u * 0.15, post * 1.36, u * 0.03, u * 0.006);
    pier(ctx, x, u, u * 0.13, steel);
  }
}

/** Round stone arches below the road. */
function drawViaduct(ctx: Ctx, run: Run, u: number, steel: Steel) {
  const { from, to, anchor } = run;
  const { stone, stoneShade, light } = steel;
  const road = -DECK * u;
  const pitch = u * 0.21;
  const half = pitch * 0.37;
  const first = Math.floor((from - anchor) / pitch) - 1;
  const last = Math.ceil((to - anchor) / pitch) + 1;
  for (const [color, shift] of [[stoneShade, u * 0.014], [stone, 0]] as const) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.rect(from, road, to - from, -road);
    for (let i = first; i <= last; i++) {
      const x = anchor + (i + 0.5) * pitch + shift;
      ctx.moveTo(x - half, 0);
      ctx.lineTo(x - half, road + u * 0.035 + half);
      ctx.arc(x, road + u * 0.035 + half, half, Math.PI, TAU);
      ctx.lineTo(x + half, 0);
      ctx.closePath();
    }
    ctx.fill('evenodd');
  }
  rect(ctx, light, from, road - u * 0.012, to - from, u * 0.02);
}

// ── Traffic: vehicles stand on the origin, one unit high ─────────────────────

function drawVehicle(ctx: Ctx, kind: number, body: string, second: string, glass: string, tyre: string) {
  if (kind < 0.55) {
    poly(ctx, body, [[-1.15, -0.16], [-1.15, -0.55], [-0.72, -0.62], [-0.45, -1], [0.35, -1], [0.72, -0.6], [1.12, -0.5], [1.15, -0.16]]);
    poly(ctx, glass, [[-0.52, -0.6], [-0.36, -0.88], [-0.06, -0.88], [-0.06, -0.6]]);
    poly(ctx, glass, [[0.06, -0.6], [0.06, -0.88], [0.29, -0.88], [0.52, -0.6]]);
    for (const x of [-0.65, 0.65]) disc(ctx, tyre, x, -0.16, 0.23);
  } else if (kind < 0.78) {
    rect(ctx, second, -1.9, -1.5, 2.5, 1.3, 0.08);
    poly(ctx, body, [[0.7, -0.2], [0.7, -1.2], [1.25, -1.2], [1.55, -0.68], [1.6, -0.2]]);
    poly(ctx, glass, [[0.95, -0.68], [0.95, -1.04], [1.18, -1.04], [1.38, -0.68]]);
    for (const x of [-1.35, -0.75, 1.1]) disc(ctx, tyre, x, -0.18, 0.25);
  } else {
    rect(ctx, body, -1.8, -1.5, 3.6, 1.35, 0.16);
    for (let i = 0; i < 5; i++) rect(ctx, glass, -1.62 + i * 0.67, -1.28, 0.54, 0.46, 0.05);
    rect(ctx, second, -1.8, -0.68, 3.6, 0.16);
    for (const x of [-1.15, 1.15]) disc(ctx, tyre, x, -0.18, 0.26);
  }
}

interface BoatTones {
  hull: string;
  deck: string;
  accent: string;
  window: string;
  boxes: readonly string[];
}

/** Boats float on the origin and are one unit long. */
function drawBoat(ctx: Ctx, kind: number, { hull, deck: house, accent, window, boxes }: BoatTones, own: readonly number[]) {
  if (kind < 0.36) {
    // A freighter with boxes on deck.
    for (let i = 0; i < 6; i++) {
      const stack = 1 + Math.floor(own[i % 5] * 2.6);
      for (let j = 0; j < stack; j++) rect(ctx, boxes[(i * 2 + j + Math.floor(own[1] * 5)) % boxes.length], -0.2 + i * 0.1, -0.135 - j * 0.043, 0.092, 0.038);
    }
    rect(ctx, house, -0.4, -0.29, 0.13, 0.22, 0.008);
    rect(ctx, window, -0.385, -0.26, 0.1, 0.025);
    rect(ctx, accent, -0.36, -0.35, 0.05, 0.07);
    poly(ctx, hull, [[-0.48, -0.1], [0.42, -0.1], [0.52, -0.15], [0.45, 0.01], [-0.45, 0.01]]);
    poly(ctx, accent, [[-0.462, -0.03], [0.463, -0.03], [0.45, 0.01], [-0.45, 0.01]]);
  } else if (kind < 0.66) {
    // A ferry with rows of windows.
    rect(ctx, house, -0.34, -0.2, 0.62, 0.12, 0.015);
    rect(ctx, house, -0.24, -0.29, 0.38, 0.1, 0.015);
    for (let i = 0; i < 7; i++) rect(ctx, window, -0.31 + i * 0.082, -0.165, 0.055, 0.04, 0.006);
    for (let i = 0; i < 4; i++) rect(ctx, window, -0.21 + i * 0.085, -0.262, 0.055, 0.035, 0.006);
    poly(ctx, accent, [[-0.13, -0.28], [-0.1, -0.4], [0, -0.4], [-0.01, -0.28]]);
    poly(ctx, hull, [[-0.46, -0.09], [0.5, -0.09], [0.4, 0.01], [-0.4, 0.01]]);
  } else {
    // A sailing boat.
    poly(ctx, house, [[0.015, -0.62], [0.33, -0.12], [0.015, -0.12]]);
    poly(ctx, accent, [[-0.025, -0.56], [-0.025, -0.12], [-0.25, -0.12]]);
    rect(ctx, hull, -0.012, -0.64, 0.024, 0.57);
    poly(ctx, hull, [[-0.36, -0.09], [0.42, -0.09], [0.27, 0.01], [-0.26, 0.01]]);
  }
}

// scheme-mode: semantic — bridges and traffic in foreground colours, mist, water and far layers as tints on bg
export const suspensionBridgeSpans: PatternGenerator = {
  name: 'suspension-bridge-spans',
  displayName: 'Suspension Bridge Spans',
  description:
    'Long bridges one behind another in the mist: suspension towers with curved cables and even hangers, cable-stayed masts, steel arches and stone viaducts, with tiny cars, ships and reflections on the water.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const spanWidth = getParam(options, paramDefs, 'spanWidth');
    const layersDeep = getParam(options, paramDefs, 'layersDeep');
    const traffic = getParam(options, paramDefs, 'traffic');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);

    const short = Math.min(width, height);
    const unit = short / granularity ** 0.85;
    const place = forkPlaces(rand);
    const scene = rolls(forkRand(rand), 16);
    const side = scene[0] < 0.5 ? -1 : 1;

    // ── Colours ──
    const all = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [all[0], all[all.length - 1]];
    const pool = fgColors.filter((color) => contrastRatio(color, pale) >= 1.25 && contrastRatio(color, ink) >= 1.25);
    const colors = pool.length > 0 ? pool : [lerpColor(ink, pale, 0.42)];
    const night = contrastRatio(bg, '#000000') < contrastRatio(bg, '#ffffff');
    const several = colors.length > 1;
    const blue = nearestHue(colors, 215);
    const evening = several && !night && scene[1] < 0.55;
    const glow = nearestHue(colors, scene[2] < 0.55 ? 12 : 42);
    const sky = night ? lerpColor(bg, blue, several ? 0.2 : 0.1) : evening ? lerpColor(bg, glow, 0.4) : lerpColor(bg, lerpColor(blue, '#ffffff', 0.66), 0.75);
    const water = night ? lerpColor(bg, blue, several ? 0.5 : 0.24) : lerpColor(sky, blue, several ? 0.5 : 0.34);
    const clear = colors.filter((color) => contrastRatio(color, sky) >= 1.8 && contrastRatio(color, water) >= 1.12);
    const paints = several && clear.length > 0 ? clear : [night ? pale : ink];
    // The nearest bridge has to win against everything behind it.
    const loud = paints.filter((color) => contrastRatio(color, sky) >= (night ? 4 : 2.6) && contrastRatio(color, water) >= (night ? 2.4 : 1.35));
    const lead = pick(loud.length > 0 ? loud : [contrastingColor(water, paints, 3)], scene[3]);
    const mist = night ? lerpColor(sky, pale, 0.2) : lerpColor(sky, pale, 0.62);
    const lamp = lerpColor(nearestHue(colors, 45), pale, 0.4);

    // ── Sky and water ──
    const horizon = Math.min(height * 0.44, unit * 0.66);
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    const sunX = width / 2 + side * Math.min(width * 0.3, unit * mix(0.12, 0.5, scene[4]));
    const sunR = unit * mix(0.13, 0.17, scene[5]);
    const sunY = horizon - sunR * mix(0.7, 1.9, scene[6]);
    const sun = night ? lerpColor(lamp, pale, 0.3) : several ? nearestHue(colors, evening && glow === nearestHue(colors, 42) ? 12 : 42) : lerpColor(sky, ink, 0.4);
    disc(ctx, lerpColor(sky, sun, 0.16), sunX, sunY, sunR * 1.75);
    disc(ctx, lerpColor(sky, sun, 0.3), sunX, sunY, sunR * 1.36);
    disc(ctx, sun, sunX, sunY, sunR);

    const strip = (y: number, h: number, pitch: number, color: string, key: number) => {
      const reach = Math.ceil(width / 2 / pitch) + 2;
      ctx.fillStyle = color;
      ctx.beginPath();
      for (let i = -reach; i <= reach; i++) {
        const own = rolls(place(1, key, i), 4);
        const x = width / 2 + (i + own[0] * 0.6) * pitch;
        const w = pitch * mix(0.55, 1.15, own[1]);
        const thick = h * mix(0.6, 1, own[2]);
        if (x - w > width || x + w < 0) continue;
        ctx.roundRect(x - w / 2, y + (own[3] - 0.5) * h * 1.3 - thick / 2, w, thick, thick / 2);
      }
      ctx.fill();
    };

    // A far coast with hills and a town.
    const coast = Math.max(3, unit * 0.03);
    ctx.fillStyle = lerpColor(sky, blue, night ? 0.22 : 0.18);
    ctx.beginPath();
    ctx.moveTo(-coast, horizon + 1);
    for (let x = -coast; x <= width + coast; x += coast) {
      const t = (x - width / 2) / unit;
      ctx.lineTo(x, horizon - unit * (0.085 + 0.055 * Math.sin(t * 2.1 + scene[7] * TAU) + 0.03 * Math.sin(t * 5.3 + scene[8] * TAU)));
    }
    ctx.lineTo(width + coast, horizon + 1);
    ctx.fill();
    const blocks = Math.ceil(width / 2 / (unit * 0.045)) + 1;
    ctx.fillStyle = lerpColor(sky, blue, night ? 0.36 : 0.32);
    for (let i = -blocks; i <= blocks; i++) {
      const own = rolls(place(2, i), 3);
      const crowd = 0.5 + 0.5 * Math.sin(i * 0.17 + scene[9] * TAU);
      if (own[0] > crowd * 0.95) continue;
      const h = unit * mix(0.03, 0.15, own[1] * crowd);
      ctx.fillRect(width / 2 + i * unit * 0.045, horizon - h, unit * mix(0.026, 0.045, own[2]), h);
    }
    ctx.fillStyle = lerpColor(water, sky, 0.5);
    ctx.fillRect(0, horizon, width, height - horizon);

    // ── Layers from far to near ──
    const lowest = height * 0.87;
    const gap = mix(0.21, 0.3, Math.min(1, Math.max(0, granularity - 1) / 2)) * (3 / layersDeep);
    const first = horizon + unit * 0.05;
    const count = Math.max(layersDeep, Math.round((lowest - first) / (unit * gap)) + 1);
    const layers = Array.from({ length: count }, (_, k) => {
      const depth = count === 1 ? 1 : k / (count - 1);
      return { depth, y: mix(first, lowest, depth ** 1.2), u: unit * mix(0.46, 1, depth ** 0.9), own: rolls(place(3, k), 10) };
    });

    // One tower of the nearest bridge always stands well inside the picture.
    const heroAnchor = (span: number) => width / 2 - side * Math.min(width * 0.3, unit * mix(0.32, 0.6, scene[12])) - (side < 0 ? span : 0);

    layers.forEach(({ depth, y, u, own }, k) => {
      const nearest = k === count - 1;
      const haze = 0.68 * (1 - depth) ** 1.15;
      const far = (color: string) => lerpColor(color, sky, haze);
      const next = nearest ? height : layers[k + 1].y;
      const sea = lerpColor(lerpColor(water, sky, 0.5), water, depth);

      ctx.fillStyle = sea;
      ctx.fillRect(0, y - u * 0.03, width, height - y + u * 0.03);

      // Ripples, and the path of light below the sun.
      const rippleRows = Math.max(1, Math.round((next - y) / (u * 0.05)));
      const thin = Math.max(1, u * 0.006);
      for (let row = 0; row < rippleRows; row++) {
        const ry = y + ((row + 0.6) / rippleRows) * (next - y);
        const pitch = u * 0.42;
        const reach = Math.ceil(width / 2 / pitch) + 1;
        ctx.fillStyle = lerpColor(sea, night ? pale : lerpColor(pale, sky, 0.3), 0.32);
        for (let i = -reach; i <= reach; i++) {
          const mine = rolls(place(4, k, row, i), 3);
          if (mine[0] < 0.42) continue;
          ctx.fillRect(width / 2 + (i + mine[1]) * pitch, ry, u * mix(0.05, 0.16, mine[2]), thin);
        }
        const [spark] = rolls(place(5, k, row), 1);
        const w = sunR * mix(0.5, 1.7, spark) * mix(0.7, 1.1, depth);
        rect(ctx, lerpColor(sea, sun, 0.62), sunX - w + (spark - 0.5) * sunR * 0.5, ry + thin, w * 2, thin * 2.2, thin);
      }

      // The bridge of this layer.
      const kinds = ['stayed', 'bow', 'suspension', 'viaduct'] as const;
      const behind = pick(['stayed', 'bow'] as const, scene[10]);
      const kind = nearest ? 'suspension' : k === count - 2 ? behind : (count - 1 - k) % 3 === 0 ? 'suspension' : kinds[(Math.floor(scene[11] * 4) + k) % 4 === 2 ? 3 : (Math.floor(scene[11] * 4) + k) % 4];
      const paint = nearest ? lead : paints[(paints.indexOf(lead) + (count - 1 - k)) % paints.length];
      const stone = night ? lerpColor(pale, ink, 0.38) : lerpColor(pale, ink, 0.12);
      const steel: Steel = {
        main: far(paint),
        shade: far(lerpColor(paint, ink, night ? 0.45 : 0.3)),
        light: far(lerpColor(paint, pale, 0.45)),
        road: far(night ? lerpColor(ink, pale, 0.3) : ink),
        stone: far(stone),
        stoneShade: far(lerpColor(stone, ink, 0.2)),
        halo: withAlpha(sky, 0.75),
        lamp: night ? far(lamp) : null,
      };
      const span = u * (kind === 'suspension' ? mix(1.06, 1.24, own[5]) : kind === 'stayed' ? 0.98 : 0.86) * spanWidth;
      const anchor = nearest ? heroAnchor(span) : width / 2 + (own[0] - 0.5) * span;
      const run: Run = { from: -u * 0.2, to: width + u * 0.2, anchor, span };
      const tall = nearest ? Math.min(0.74, (y - height * 0.07) / u) : mix(0.56, 0.68, own[1]);

      // Reflections first: broken bars below every pier, and the road as a pale band.
      const gleam = lerpColor(sea, far(paint), 0.42);
      const shine = (x: number, w: number, reach: number) => {
        const bars = Math.max(2, Math.min(7, Math.round((reach * u) / Math.max(4, u * 0.026))));
        for (let i = 0; i < bars; i++) {
          const wide = w * mix(1.25, 0.45, i / bars) * (i % 2 ? 0.8 : 1);
          rect(ctx, gleam, x - wide / 2 + (i % 2 ? 1 : -1) * w * 0.08, y + (i + 0.35) * u * 0.026, wide, Math.max(1, u * 0.012), u * 0.006);
        }
      };
      const period = kind === 'suspension' ? span * 1.88 : kind === 'viaduct' ? u * 0.21 : span;
      const feet = kind === 'suspension' ? [0, span] : [0];
      const deepest = Math.min(0.2, (next - y) / u);
      for (let i = Math.floor((run.from - anchor - span) / period); i <= Math.ceil((run.to - anchor) / period); i++) {
        for (const foot of feet) shine(anchor + i * period + foot, u * (kind === 'viaduct' ? 0.07 : 0.16), deepest);
      }

      ctx.save();
      ctx.translate(0, y);
      if (kind === 'suspension') drawSuspension(ctx, run, u, steel, tall, own[2]);
      else if (kind === 'stayed') drawStayed(ctx, run, u, steel, tall, own[2]);
      else if (kind === 'bow') drawBow(ctx, run, u, steel, tall);
      else drawViaduct(ctx, run, u, steel);
      ctx.restore();

      // Cars on the road.
      const size = u * 0.021;
      if (size > 1.6) {
        const pitch = u * 0.098;
        const reach = Math.ceil(width / 2 / pitch) + 1;
        const way = own[4] < 0.5 ? -1 : 1;
        for (let i = -reach; i <= reach; i++) {
          const mine = rolls(place(6, k, i), 5);
          if (mine[0] > 0.5 * traffic) continue;
          const body = pick(withoutColor([...colors, pale], paint), mine[1]);
          ctx.save();
          ctx.translate(width / 2 + (i + (mine[2] - 0.5) * 0.24) * pitch, y - DECK * u - u * 0.005);
          ctx.scale(size * way, size);
          drawVehicle(ctx, mine[3], far(body), far(pick(withoutColor([...colors, pale], body), mine[4])), far(contrastingColor(body, [night ? lamp : pale, ink], 1.7)), far(ink));
          ctx.restore();
        }
      }

      // Ships between this layer and the next.
      const pitch = u * 0.78;
      const reach = Math.ceil(width / 2 / pitch) + 1;
      for (let i = -reach; i <= reach; i++) {
        const mine = rolls(place(7, k, i), 12);
        const chosen = i === 0 && k === count - 2;
        if (!chosen && mine[0] > 0.52 * traffic) continue;
        const x = chosen ? heroAnchor(unit * 1.15 * spanWidth) + unit * 1.15 * spanWidth * mix(0.32, 0.68, mine[1]) : width / 2 + (i + (mine[1] - 0.5) * 0.5) * pitch;
        const s = u * mix(0.17, 0.33, chosen ? 1 : mine[2]) * (nearest ? 0.72 : 1);
        if (x < -s || x > width + s) continue;
        const sy = chosen ? next - unit * 0.028 : y + (nearest ? (height - y) * 0.5 : Math.min(u * 0.16, (next - y) * mix(0.35, 0.75, mine[3])));
        const hull = contrastingColor(sea, [pick(colors, mine[4]), ink, pale], 1.7);
        const accent = contrastingColor(hull, [pick(withoutColor(colors, hull), mine[5]), pale, ink], 1.4);
        const type = chosen ? mine[6] * 0.66 : mine[6];
        for (let bar = 0; bar < 3; bar++) rect(ctx, lerpColor(sea, far(hull), 0.4), x - s * mix(0.42, 0.22, bar / 2), sy + s * (0.03 + bar * 0.045), s * mix(0.84, 0.44, bar / 2), Math.max(1, s * 0.02), s * 0.01);
        ctx.save();
        ctx.translate(x, sy);
        ctx.scale(s * (mine[7] < 0.5 ? -1 : 1), s);
        drawBoat(ctx, type, { hull: far(hull), deck: far(night ? lerpColor(pale, ink, 0.12) : pale), accent: far(accent), window: far(night ? lamp : contrastingColor(pale, [blue, ink], 2)), boxes: colors.map(far) }, mine.slice(7));
        ctx.restore();
      }

      // Mist lies on the water between the layers.
      if (!nearest) {
        const veil = withAlpha(mist, mix(0.72, 0.4, depth));
        strip(y - u * 0.015, u * 0.062, u * 0.62, veil, k * 2);
        strip(y - u * 0.09, u * 0.04, u * 0.95, withAlpha(mist, mix(0.6, 0.42, depth)), k * 2 + 1);
      }
    });

    // Gulls high above.
    const flock = Math.ceil(width / 2 / (unit * 0.34)) + 1;
    ctx.lineCap = 'round';
    for (let i = -flock; i <= flock; i++) {
      const mine = rolls(place(8, i), 4);
      if (mine[0] < 0.55) continue;
      const [x, y, s] = [width / 2 + (i + mine[1]) * unit * 0.34, Math.min(horizon * 0.62, unit * mix(0.05, 0.32, mine[2])), unit * mix(0.018, 0.032, mine[3])];
      ctx.strokeStyle = night ? pale : lerpColor(ink, sky, 0.12);
      ctx.lineWidth = Math.max(1, s * 0.2);
      ctx.beginPath();
      ctx.moveTo(x - s, y - s * 0.3);
      ctx.quadraticCurveTo(x - s * 0.45, y - s * 0.62, x, y);
      ctx.quadraticCurveTo(x + s * 0.45, y - s * 0.62, x + s, y - s * 0.3);
      ctx.stroke();
    }
    ctx.restore();
  },
};
