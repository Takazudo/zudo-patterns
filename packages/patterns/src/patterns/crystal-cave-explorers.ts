import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkPlaces, hasWarmth, nearestHue, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'crystalSize', label: 'Crystal Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'lamps', label: 'Head Lamps', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'depth', label: 'Depth', min: 0.3, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.8 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];

function trace(ctx: Ctx, points: readonly Dot[]) {
  points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
}

function poly(ctx: Ctx, color: string, points: readonly Dot[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  trace(ctx, points);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, width: number, points: readonly Dot[], cap: CanvasLineCap = 'round') {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = cap;
  ctx.lineJoin = 'round';
  ctx.beginPath();
  trace(ctx, points);
  ctx.stroke();
}

// ── Crystals ────────────────────────────────────────────────────────────────

/** A long prism. It starts at (x, y), runs along `angle` and is `w` thick to each side. */
interface Beam {
  x: number;
  y: number;
  angle: number;
  length: number;
  w: number;
  tones: Tones;
  /** Where the edges between its faces lie across its breadth, from -1 to 1. */
  edges: readonly [number, number];
  flaws: readonly number[];
}

interface Tones {
  bright: string;
  body: string;
  clear: string;
  dark: string;
  glint: string;
}

const along = (beam: Beam, t: number, side: number): Dot => {
  const [cos, sin] = [Math.cos(beam.angle), Math.sin(beam.angle)];
  return [beam.x + cos * t - sin * side * beam.w, beam.y + sin * t + cos * side * beam.w];
};

/** `lit` is for the part of a beam inside a cone of light: its edges glow. */
function drawBeam(ctx: Ctx, beam: Beam, px: number, detail: boolean, lit?: Tones) {
  const { length, w, flaws } = beam;
  const tones = lit ?? beam.tones;
  const [a, b] = beam.edges;
  // The upper face catches the light.
  const flip = Math.cos(beam.angle) >= 0;
  const faces = flip ? [tones.bright, tones.body, tones.clear] : [tones.clear, tones.body, tones.bright];
  const cap = w * 0.75;
  const p = (t: number, side: number) => along(beam, t, side);
  poly(ctx, faces[0], [p(0, -1), p(length, -1), p(length - cap, a), p(0, a)]);
  poly(ctx, faces[1], [p(0, a), p(length - cap, a), p(length - cap * 0.9, b), p(0, b)]);
  poly(ctx, faces[2], [p(0, b), p(length - cap * 0.9, b), p(length, 1), p(0, 1)]);
  // The flat end.
  const end = [p(length, -1), p(length + cap * 0.62, a * 0.9), p(length + cap * 0.62, b * 0.9), p(length, 1), p(length - cap * 0.9, b), p(length - cap, a)];
  poly(ctx, lerpColor(tones.bright, tones.glint, 0.45), end);
  if (!detail) return;
  // Flaws and reflections inside the clear body.
  for (let i = 0; i < flaws.length; i++) {
    const roll = flaws[i];
    const at = ((i + 0.2 + roll * 0.6) / flaws.length) * length * 0.96;
    const long = w * mix(1.4, 4.2, (roll * 7.3) % 1);
    const s = mix(a, b, 0.12);
    const e = mix(a, b, 0.88);
    if (i % 3 === 0) poly(ctx, withAlpha(tones.glint, 0.34), [p(at, s), p(at + long * 0.42, s), p(at + long * 0.42 - w * 0.6, e), p(at - w * 0.6, e)]);
    else if (i % 3 === 1) poly(ctx, withAlpha(tones.dark, 0.3), [p(at, a), p(at + long, a), p(at + long * 0.45, mix(a, b, 0.65))]);
    else poly(ctx, withAlpha(tones.dark, 0.26), [p(at, 1), p(at + long * 0.8, 1), p(at + long * 0.35, mix(1, b, 0.8))]);
  }
  ctx.strokeStyle = tones.glint;
  ctx.lineCap = 'butt';
  ctx.lineWidth = Math.max(1.1 * px, w * 0.045);
  ctx.beginPath();
  ctx.moveTo(...p(0, flip ? a : b));
  ctx.lineTo(...p(length - cap, flip ? a : b));
  trace(ctx, [...end, end[0]]);
  ctx.stroke();
  ctx.strokeStyle = withAlpha(tones.dark, 0.75);
  ctx.lineWidth = Math.max(px, w * 0.03);
  if (lit) {
    ctx.strokeStyle = tones.glint;
    ctx.lineWidth = Math.max(1.5 * px, w * 0.075);
  }
  ctx.beginPath();
  ctx.moveTo(...p(0, flip ? b : a));
  ctx.lineTo(...p(length - cap * 0.9, flip ? b : a));
  if (lit) {
    ctx.moveTo(...p(0, flip ? a : b));
    ctx.lineTo(...p(length - cap, flip ? a : b));
    for (const side of [-1, 1]) {
      ctx.moveTo(...p(0, side));
      ctx.lineTo(...p(length, side));
    }
  }
  ctx.stroke();
}

/** A bush of short crystals that grows out of the rock. */
function drawBush(ctx: Ctx, x: number, y: number, size: number, up: number, tones: readonly Tones[], rand: Rand) {
  const count = 7;
  const list = Array.from({ length: count }, (_, i) => {
    const [a, b, c] = rolls(rand, 3);
    const lean = ((i / (count - 1)) * 2 - 1) * 1.05 + (a - 0.5) * 0.25;
    return { lean, long: size * mix(0.55, 1, b) * (1 - Math.abs(lean) * 0.32), w: size * mix(0.1, 0.17, c), tone: tones[i % tones.length] };
  }).sort((p, q) => Math.abs(q.lean) - Math.abs(p.lean));
  for (const { lean, long, w, tone } of list) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(up + lean);
    poly(ctx, tone.bright, [[-w, 0], [-w, -long * 0.78], [0, -long], [-w * 0.15, -long * 0.74], [-w * 0.15, 0]]);
    poly(ctx, tone.body, [[-w * 0.15, 0], [-w * 0.15, -long * 0.74], [0, -long], [w, -long * 0.72], [w, 0]]);
    poly(ctx, tone.clear, [[w * 0.55, 0], [w * 0.55, -long * 0.78], [w, -long * 0.72], [w, 0]]);
    ctx.restore();
  }
}

// ── Explorers ───────────────────────────────────────────────────────────────

type Pose = 'walk' | 'point' | 'climb' | 'hang' | 'sit' | 'photo';

interface Kit {
  ink: string;
  pale: string;
  lamp: string;
  skins: readonly string[];
  suits: readonly string[];
}

/** One explorer 1 high, feet at the origin, facing right. The lamp sits at (0.09, -0.93). */
function drawExplorer(ctx: Ctx, kit: Kit, pose: Pose, rolled: readonly number[], halo: string, px: number) {
  const [suitRoll, skinRoll, helmetRoll, bagRoll] = rolled;
  const skin = pick(kit.skins, skinRoll);
  const suit = contrastingColor(skin, [pick(kit.suits, suitRoll), ...kit.suits, kit.ink], 1.6);
  const dark = contrastingColor(suit, [kit.ink, kit.pale], 1.6);
  const helmet = contrastingColor(skin, [pick(withoutColor(kit.suits, suit), helmetRoll), kit.lamp, kit.pale], 1.3);
  const bag = contrastingColor(suit, [pick(withoutColor(kit.suits, suit), bagRoll), dark], 1.3);
  const poses: Record<Pose, { legs: Dot[][]; arms: Dot[][]; hip: Dot; neck: Dot }> = {
    walk: { hip: [0, -0.46], neck: [0.05, -0.76], legs: [[[-0.04, -0.24], [-0.19, -0.02]], [[0.13, -0.27], [0.16, -0.01]]], arms: [[[-0.08, -0.56], [0.04, -0.47]], [[0.18, -0.58], [0.3, -0.64]]] },
    point: { hip: [0, -0.46], neck: [0.02, -0.77], legs: [[[-0.07, -0.24], [-0.09, -0.01]], [[0.08, -0.24], [0.1, -0.01]]], arms: [[[-0.14, -0.6], [-0.13, -0.46]], [[0.2, -0.78], [0.38, -0.9]]] },
    climb: { hip: [-0.02, -0.44], neck: [0.05, -0.75], legs: [[[0.14, -0.32], [0.1, -0.12]], [[0.06, -0.2], [0.1, 0.02]]], arms: [[[0.17, -0.7], [0.13, -0.9]], [[0.17, -0.58], [0.13, -0.66]]] },
    hang: { hip: [-0.04, -0.4], neck: [-0.06, -0.72], legs: [[[0.15, -0.38], [0.2, -0.14]], [[0.1, -0.26], [0.2, -0.04]]], arms: [[[0.05, -0.82], [0.0, -1.02]], [[0.08, -0.55], [0.0, -0.56]]] },
    sit: { hip: [0, -0.1], neck: [0.02, -0.42], legs: [[[0.17, -0.12], [0.18, 0.12]], [[0.2, -0.08], [0.23, 0.14]]], arms: [[[-0.1, -0.24], [0.02, -0.12]], [[0.16, -0.26], [0.27, -0.3]]] },
    photo: { hip: [0, -0.4], neck: [0.06, -0.7], legs: [[[-0.1, -0.18], [-0.1, 0]], [[0.15, -0.24], [0.13, 0]]], arms: [[[0.1, -0.56], [0.22, -0.74]], [[0.17, -0.56], [0.27, -0.72]]] },
  };
  const { hip, neck, legs, arms } = poses[pose];
  const [hx, hy] = [neck[0] + 0.015, neck[1] - 0.12];
  // A light outline lifts the small figure off the crystals.
  const body = (grow: number, paint?: string) => {
    const c = (own: string) => paint ?? own;
    line(ctx, c(suit), 0.1 + grow, [neck, ...arms[0].slice(0, 1), arms[0][1]]);
    for (const leg of legs) {
      line(ctx, c(dark), 0.115 + grow, [hip, ...leg]);
      line(ctx, c(kit.ink), 0.1 + grow, [leg[1], [leg[1][0] + 0.07, leg[1][1]]]);
    }
    line(ctx, c(bag), 0.17 + grow, [[neck[0] - 0.15, neck[1] + 0.1], [hip[0] - 0.14, hip[1] - 0.05]]);
    line(ctx, c(suit), 0.21 + grow, [[neck[0], neck[1] + 0.06], hip]);
    line(ctx, c(suit), 0.1 + grow, [neck, arms[1][0], arms[1][1]]);
    ctx.fillStyle = c(skin);
    ctx.beginPath();
    ctx.arc(hx, hy, 0.105 + grow / 2, 0, TAU);
    ctx.fill();
    ctx.fillStyle = c(helmet);
    ctx.beginPath();
    ctx.arc(hx, hy - 0.02, 0.13 + grow / 2, Math.PI, TAU);
    ctx.rect(hx - 0.15 - grow / 2, hy - 0.035 - grow / 2, 0.31 + grow, 0.045 + grow);
    ctx.fill();
  };
  body(Math.max(0.055, 2 * px), halo);
  body(0);
  for (const arm of arms) {
    ctx.fillStyle = skin;
    ctx.beginPath();
    ctx.arc(arm[1][0], arm[1][1], 0.05, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = kit.lamp;
  ctx.beginPath();
  ctx.arc(hx + 0.12, hy - 0.07, 0.05, 0, TAU);
  ctx.fill();
  if (pose === 'photo') {
    ctx.fillStyle = kit.ink;
    ctx.fillRect(0.21, -0.82, 0.14, 0.1);
  }
}

// scheme-mode: semantic — haze in the background colour, crystals and suits in the foreground colours
export const crystalCaveExplorers: PatternGenerator = {
  name: 'crystal-cave-explorers',
  displayName: 'Crystal Cave Explorers',
  description:
    'A huge cave with crystal beams as thick as trees that cross in all directions, and small explorers with head lamps, ladders and ropes above an underground lake. Geology, selenite, caving, adventure.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const crystalSize = getParam(options, paramDefs, 'crystalSize');
    const lamps = getParam(options, paramDefs, 'lamps');
    const depth = getParam(options, paramDefs, 'depth');
    const granularity = getParam(options, paramDefs, 'granularity');
    const { width, height } = enterVisibleFrame(ctx, options);
    // The cave stays a cave when it gets finer: people never shrink to dots.
    const unit = Math.min(width, height) / granularity ** 0.82;
    const px = 1 / unit;
    const [halfX, halfY] = [width / 2 / unit, height / 2 / unit];

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const pale = byLight[0];
    const ink = byLight[byLight.length - 1];
    const bright = withoutColor(withoutColor(fgColors, ink), pale);
    const night = contrastRatio(bg, '#000000') < 4;
    const place = forkPlaces(rand);
    const [hueRoll, sideRoll, glowRoll, lakeRoll] = rolls(place(0), 4);

    const cool = nearestHue(bright, pick([200, 265, 175, 320], hueRoll));
    const glint = lerpColor(pale, '#ffffff', 0.55);
    const haze = night ? lerpColor(lerpColor(ink, cool, 0.5), pale, 0.12) : lerpColor(bg, cool, 0.16);
    const deep = night ? lerpColor(ink, cool, 0.12) : lerpColor(ink, cool, 0.34);
    const rock = lerpColor(ink, cool, night ? 0.1 : 0.16);

    /** Crystal colours at a distance: `far` runs from 0, close, to 1, lost in the haze. */
    const tonesOf = (hue: string, far: number): Tones => {
      const fade = (color: string) => lerpColor(color, haze, far);
      return {
        bright: fade(lerpColor(hue, glint, 0.62)),
        body: fade(lerpColor(hue, glint, 0.14)),
        clear: fade(lerpColor(hue, ink, night ? 0.42 : 0.36)),
        dark: fade(lerpColor(hue, ink, 0.66)),
        glint: fade(glint),
      };
    };
    // One family of hues per cave, with a second one for a few beams.
    const second = pick(withoutColor(bright, cool), glowRoll);
    const hues = [cool, lerpColor(cool, second, 0.45), second, lerpColor(cool, pale, 0.4), cool];

    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.beginPath();
    ctx.rect(-halfX, -halfY, halfX * 2, halfY * 2);
    ctx.clip();

    // ── The far end of the cave, lit from somewhere ──
    ctx.fillStyle = deep;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
    const glowX = (sideRoll - 0.5) * halfX * 0.9;
    const glow = ctx.createRadialGradient(glowX, -halfY * 0.15, 0, glowX, -halfY * 0.15, Math.max(halfX, halfY) * 1.15);
    glow.addColorStop(0, night ? lerpColor(haze, pale, 0.3) : lerpColor(bg, '#ffffff', 0.3));
    glow.addColorStop(0.35, haze);
    glow.addColorStop(1, lerpColor(haze, deep, 0.85));
    ctx.fillStyle = glow;
    ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);

    const water = halfY - 0.17 - lakeRoll * 0.05;
    const makeBeam = (random: Rand, x: number, y: number, angle: number, length: number, w: number, far: number): Beam => {
      const [hue, e1, e2, flip] = rolls(random, 4);
      const turned = flip < 0.5 ? angle : angle + Math.PI;
      return {
        x: x - Math.cos(turned) * length * 0.5,
        y: y - Math.sin(turned) * length * 0.5,
        angle: turned,
        length,
        w,
        tones: tonesOf(pick(hues, hue), far),
        edges: [mix(-0.5, -0.25, e1), mix(0.3, 0.6, e2)],
        flaws: rolls(random, 9),
      };
    };
    const onScreen = (beam: Beam) => {
      const [x0, y0] = along(beam, 0, 0);
      const [x1, y1] = along(beam, beam.length, 0);
      const r = beam.w * 1.6;
      return Math.max(x0, x1) > -halfX - r && Math.min(x0, x1) < halfX + r && Math.max(y0, y1) > -halfY - r && Math.min(y0, y1) < halfY + r;
    };

    // ── Beams at three distances, each lost a little more in the haze ──
    const near: Beam[] = [];
    const layers = [
      { step: 0.27, length: [0.7, 1.3], w: [0.014, 0.026], far: 0.74, id: 1, share: mix(0.2, 0.95, depth) },
      { step: 0.4, length: [0.9, 1.7], w: [0.028, 0.045], far: 0.48, id: 2, share: mix(0.35, 0.9, depth) },
      { step: 0.68, length: [1.3, 2.3], w: [0.062, 0.098], far: 0.08, id: 3, share: 0.92 },
    ] as const;
    for (const layer of layers) {
      const cols = Math.ceil(halfX / layer.step) + 1;
      const rows = Math.ceil(halfY / layer.step) + 1;
      const list: { beam: Beam; order: number }[] = [];
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const random = place(layer.id, col, row);
          const [jx, jy, lean, long, thick, chance, order] = rolls(random, 7);
          // Neighbours lean in opposite directions, so the beams cross.
          const way = (col + row) & 1 ? 1 : -1;
          const angle = way * mix(0.35, 1.25, lean);
          const beam = makeBeam(random, (col + (jx - 0.5) * 0.7) * layer.step, (row + (jy - 0.5) * 0.7) * layer.step, angle, mix(layer.length[0], layer.length[1], long) * mix(1, crystalSize, 0.5), mix(layer.w[0], layer.w[1], thick) * crystalSize, layer.far);
          if (chance < layer.share && onScreen(beam)) list.push({ beam, order });
        }
      }
      list.sort((a, b) => a.order - b.order);
      for (const { beam } of list) {
        // Close beams throw a soft shadow on what lies behind.
        if (layer.id === 3) {
          ctx.strokeStyle = withAlpha(deep, 0.2);
          ctx.lineCap = 'butt';
          ctx.lineWidth = beam.w * 2.7;
          ctx.beginPath();
          trace(ctx, [along(beam, 0, 0.12), along(beam, beam.length, 0.12)]);
          ctx.stroke();
          near.push(beam);
        }
        drawBeam(ctx, beam, px, beam.w * unit > 7);
      }
      if (layer.id < 3) {
        ctx.fillStyle = withAlpha(haze, 0.16 + 0.2 * depth);
        ctx.fillRect(-halfX, -halfY, halfX * 2, halfY * 2);
      }
    }

    // ── The lake at the bottom mirrors the beams ──
    const lake = lerpColor(deep, nearestHue(bright, 195), night ? 0.32 : 0.3);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-halfX, water, halfX * 2, halfY - water);
    ctx.clip();
    ctx.fillStyle = lake;
    ctx.fillRect(-halfX, water, halfX * 2, halfY);
    ctx.save();
    ctx.translate(0, water * 2);
    ctx.scale(1, -1);
    ctx.globalAlpha = 0.5;
    for (const beam of near) if (Math.max(along(beam, 0, 0)[1], along(beam, beam.length, 0)[1]) > water - 0.4) drawBeam(ctx, beam, px, false);
    ctx.restore();
    ctx.fillStyle = withAlpha(lake, 0.35);
    ctx.fillRect(-halfX, water, halfX * 2, halfY);
    const ripple = place(20);
    ctx.strokeStyle = withAlpha(glint, night ? 0.4 : 0.65);
    ctx.lineCap = 'round';
    for (let i = 0; i < 60; i++) {
      const [x, y, long] = rolls(ripple, 3);
      if (i > halfX * 24) continue;
      const deepness = y * y;
      ctx.lineWidth = Math.max(px, mix(0.0018, 0.005, deepness));
      const at = water + 0.008 + deepness * (halfY - water);
      const [mid, half] = [(x * 2 - 1) * halfX, mix(0.02, 0.1, long)];
      ctx.beginPath();
      ctx.moveTo(mid - half, at);
      ctx.quadraticCurveTo(mid, at + 0.004, mid + half, at);
      ctx.stroke();
    }
    ctx.restore();
    line(ctx, withAlpha(glint, 0.55), Math.max(px, 0.003), [[-halfX, water], [halfX, water]], 'butt');

    // ── Rock around the cave: ceiling, both walls and banks, with bushes of crystal ──
    const closeTones = [tonesOf(cool, 0), tonesOf(second, 0), tonesOf(lerpColor(cool, pale, 0.4), 0)];
    const edgeLine = (count: number, at: (t: number) => Dot, rough: number, id: number) => {
      const random = place(id);
      return Array.from({ length: count + 1 }, (_, i): Dot => {
        const [x, y] = at(i / count);
        const [a, b] = rolls(random, 2);
        return [x + (a - 0.5) * rough, y + (b - 0.5) * rough];
      });
    };
    const spanX = halfX + 0.15;
    const arch = (x: number) => -halfY + 0.05 + 0.2 * Math.min(1, Math.abs(x / halfX)) ** 5;
    const many = Math.max(10, Math.round(halfX * 11));
    const roof = edgeLine(many, (t) => [mix(-spanX, spanX, t), arch(mix(-spanX, spanX, t))], 0.06, 21);
    const bankAt = (x: number) => halfY + 0.06 - 0.3 * Math.max(0, Math.abs(x / halfX) - 0.42) ** 1.2 * 1.7;
    const bank = edgeLine(many, (t) => [mix(-spanX, spanX, t), bankAt(mix(-spanX, spanX, t))], 0.05, 22);
    const facets = (points: readonly Dot[], out: number, light: string) => {
      for (let i = 0; i < points.length - 1; i += 2) {
        const [[x0, y0], [x1, y1]] = [points[i], points[i + 1]];
        poly(ctx, light, [[x0, y0], [x1, y1], [mix(x0, x1, 0.3), y0 + out * 0.075]]);
        poly(ctx, lerpColor(light, rock, 0.55), [[x1, y1], [mix(x0, x1, 0.3), y0 + out * 0.075], [x1 + (x1 - x0) * 0.35, y1 + out * 0.13]]);
      }
    };

    // ── Paths: gently sloping beams on which the explorers walk ──
    interface Person {
      x: number;
      y: number;
      size: number;
      face: 1 | -1;
      pose: Pose;
      rolled: number[];
      aim: number;
    }
    const people: Person[] = [];
    /** Ropes and ladders wait until the rock and the light are painted. */
    const queue: (() => void)[] = [];
    const lineOf = (beam: Beam, u: number): Dot => {
      const up = Math.cos(beam.angle) >= 0 ? -1 : 1;
      return along(beam, u * beam.length, up * 0.97);
    };
    const rope = contrastingColor(rock, [nearestHue(bright, 42), pale], 2);
    const size = 0.094;
    const pathStepX = 1.08;
    const pathStepY = 0.62;
    const pathRows = Math.max(0, Math.round((halfY * 2 - 0.55) / pathStepY / 2));
    const pathCols = Math.ceil(halfX / pathStepX) + 1;
    const walks: Beam[] = [];
    for (let row = -pathRows; row <= pathRows; row++) {
      for (let col = -pathCols; col <= pathCols; col++) {
        const random = place(5, col, row);
        const [jx, jy, tilt, long, thick] = rolls(random, 5);
        const x = (col + (row & 1) * 0.5 + (jx - 0.5) * 0.36 + (glowRoll - 0.5) * 0.4) * pathStepX;
        const y = row * pathStepY + 0.05 + (jy - 0.5) * 0.14;
        const angle = ((col + row) & 1 ? 1 : -1) * mix(0.1, 0.36, tilt);
        const beam = makeBeam(random, x, y, angle, mix(0.95, 1.35, long), mix(0.05, 0.068, thick) * mix(1, crystalSize, 0.8), 0);
        const [cast, spacing, turn, extra, where] = rolls(random, 5);
        const crew = Array.from({ length: 3 }, () => rolls(random, 6));
        const seatRolls = rolls(random, 4);
        if (!onScreen(beam) || y > water - 0.1 || y < -halfY + 0.22) continue;
        walks.push(beam);
        const count = 1 + Math.floor(cast * 2.99);
        const face = turn < 0.5 ? 1 : -1;
        for (let i = 0; i < count; i++) {
          const u = mix(0.3, 0.52, spacing) + i * 0.15;
          const [px0, py0] = lineOf(beam, u);
          const pose = pick(['walk', 'walk', 'point', 'photo', 'sit'] as const, crew[i][4]);
          people.push({ x: px0, y: py0 + 0.004, size: size * mix(0.92, 1.08, crew[i][5]), face, pose, rolled: crew[i], aim: mix(-0.5, 0.3, crew[i][3]) });
        }
        // A rope ladder hangs from the beam, or somebody comes down a rope from the roof.
        const [hx, hy] = lineOf(beam, 0.16 + where * 0.08);
        if (extra < 0.6) {
          const drop = Math.min(water - hy, mix(0.3, 0.46, seatRolls[0]));
          queue.push(() => {
            const rung = 0.026;
            const half = 0.02;
            for (const side of [-1, 1]) line(ctx, rope, Math.max(1.3 * px, 0.0045), [[hx + side * half, hy], [hx + side * half * 1.05, hy + drop]]);
            const steps = Math.floor(drop / rung);
            ctx.lineWidth = Math.max(1.1 * px, 0.0045);
            ctx.beginPath();
            for (let i = 1; i <= steps; i++) {
              ctx.moveTo(hx - half, hy + i * rung);
              ctx.lineTo(hx + half, hy + i * rung);
            }
            ctx.stroke();
          });
          people.push({ x: hx - 0.012, y: hy + drop * mix(0.5, 0.8, seatRolls[1]), size: size * 0.96, face: 1, pose: 'climb', rolled: seatRolls, aim: -0.7 });
        } else {
          const rx = lineOf(beam, 0.9)[0] + 0.06;
          const ry = y - mix(0.12, 0.26, seatRolls[1]);
          queue.push(() => line(ctx, rope, Math.max(1.2 * px, 0.004), [[rx, Math.max(-halfY, ry - 0.75)], [rx, ry + 0.14]]));
          people.push({ x: rx, y: ry, size: size * 0.96, face: rx > 0 ? -1 : 1, pose: 'hang', rolled: seatRolls, aim: mix(0, 0.5, seatRolls[2]) });
        }
      }
    }
    for (const beam of walks) {
      ctx.strokeStyle = withAlpha(deep, 0.24);
      ctx.lineCap = 'butt';
      ctx.lineWidth = beam.w * 2.9;
      ctx.beginPath();
      trace(ctx, [along(beam, 0, Math.cos(beam.angle) > 0 ? 0.3 : -0.3), along(beam, beam.length, Math.cos(beam.angle) > 0 ? 0.3 : -0.3)]);
      ctx.stroke();
      drawBeam(ctx, beam, px, beam.w * unit > 7);
    }

    // A rubber boat on the lake.
    const boat = place(23);
    const boats = Math.max(1, Math.round(halfX * 0.6));
    const sails: { x: number; y: number }[] = [];
    for (let i = 0; i < 8; i++) {
      const [bx, by, turn, ...rest] = rolls(boat, 7);
      if (i >= boats) continue;
      const x = (((i + 0.25 + bx * 0.5) / boats) * 2 - 1) * halfX * 0.72;
      const y = water + 0.05 + by * 0.03;
      sails.push({ x, y });
      people.push({ x: x - 0.015, y: y - 0.012, size: size * 0.98, face: turn < 0.5 ? 1 : -1, pose: 'sit', rolled: rest, aim: -0.35 });
    }

    // ── Light cones: inside them the edges of the crystals glow ──
    const lampColor = lerpColor(nearestHue(bright, 48), glint, 0.45);
    const headOf = (person: Person): Dot => {
      const tall = { walk: 0.95, point: 0.96, climb: 0.94, hang: 0.91, sit: 0.61, photo: 0.89 }[person.pose];
      const lean = { walk: 0.185, point: 0.155, climb: 0.185, hang: 0.075, sit: 0.155, photo: 0.195 }[person.pose];
      return [person.x + person.face * lean * person.size, person.y - tall * person.size];
    };
    const reach = mix(0.34, 0.85, lamps);
    const spread = mix(0.13, 0.2, lamps);
    const edgesNear = [...near, ...walks];
    for (const person of people) {
      const [lx, ly] = headOf(person);
      if (Math.abs(lx) > halfX + reach || Math.abs(ly) > halfY + reach) continue;
      const aim = person.face > 0 ? person.aim : Math.PI - person.aim;
      const cone = () => {
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.arc(lx, ly, reach, aim - spread, aim + spread);
        ctx.closePath();
      };
      // Beams that the light reaches are painted once more, brighter and in the same order.
      ctx.save();
      cone();
      ctx.clip();
      const [mx, my] = [lx + Math.cos(aim) * reach * 0.5, ly + Math.sin(aim) * reach * 0.5];
      for (const beam of edgesNear) {
        const t = Math.max(0, Math.min(beam.length, (mx - beam.x) * Math.cos(beam.angle) + (my - beam.y) * Math.sin(beam.angle)));
        const [cx, cy] = along(beam, t, 0);
        if (Math.hypot(cx - mx, cy - my) > reach * 0.55 + beam.w) continue;
        const { bright: top, body, clear, dark } = beam.tones;
        const shine = (color: string, amount: number) => lerpColor(color, lampColor, amount * (0.35 + 0.65 * lamps));
        drawBeam(ctx, beam, px, true, { bright: shine(top, 0.5), body: shine(body, 0.42), clear: shine(clear, 0.34), dark: shine(dark, 0.2), glint });
      }
      ctx.restore();
      const beamLight = ctx.createRadialGradient(lx, ly, 0, lx, ly, reach);
      beamLight.addColorStop(0, withAlpha(lampColor, 0.3 + 0.45 * lamps));
      beamLight.addColorStop(0.45, withAlpha(lampColor, 0.12 + 0.2 * lamps));
      beamLight.addColorStop(1, withAlpha(lampColor, 0));
      ctx.fillStyle = beamLight;
      cone();
      ctx.fill();
    }

    // ── Rock in front, then ropes and people on top ──
    poly(ctx, rock, [[-spanX, -halfY - 0.2], ...roof, [spanX, -halfY - 0.2]]);
    facets(roof, -1, lerpColor(rock, haze, 0.2));
    poly(ctx, rock, [[-spanX, halfY + 0.2], ...bank, [spanX, halfY + 0.2]]);
    facets(bank, 1, lerpColor(rock, haze, 0.26));
    for (const [points, up, id] of [[roof, Math.PI, 24], [bank, 0, 25]] as const) {
      points.forEach(([x, y], i) => {
        const random = place(id, i);
        const [chance, big, lean] = rolls(random, 3);
        if (chance < (up ? 0.34 : 0.42) && Math.abs(y) < halfY + 0.01) drawBush(ctx, x, y + (up ? -0.012 : 0.012), mix(0.06, 0.15, big) * mix(1, crystalSize, 0.6), up + (lean - 0.5) * 0.5, closeTones, random);
      });
    }
    for (const draw of queue) draw();
    const kit: Kit = {
      ink: lerpColor(ink, '#000000', 0.2),
      pale,
      lamp: lerpColor(nearestHue(bright, 50), glint, 0.6),
      skins: hasWarmth(fgColors) ? ['#f0c39c', '#c68a5e', '#8d5b3e', '#e5b089'] : [lerpColor(pale, ink, 0.14), lerpColor(pale, ink, 0.42), lerpColor(pale, ink, 0.66)],
      suits: [nearestHue(bright, 12), nearestHue(bright, 45), nearestHue(bright, 140), ...bright].map((color) => contrastingColor(deep, [color, lerpColor(color, pale, 0.4), pale], 1.6)),
    };
    for (const { x, y } of sails) {
      const hull = contrastingColor(lake, [nearestHue(bright, 15), pale], 1.7);
      line(ctx, withAlpha(ink, 0.35), 0.035, [[x - 0.06, y + 0.02], [x + 0.07, y + 0.02]]);
      line(ctx, hull, 0.036, [[x - 0.065, y], [x + 0.065, y]]);
      line(ctx, lerpColor(hull, glint, 0.5), Math.max(px, 0.006), [[x - 0.06, y - 0.009], [x + 0.06, y - 0.009]]);
    }
    for (const person of people) {
      ctx.save();
      ctx.translate(person.x, person.y);
      ctx.scale(person.size * person.face, person.size);
      drawExplorer(ctx, kit, person.pose, person.rolled, withAlpha(lerpColor(ink, deep, 0.4), 0.85), px / person.size);
      ctx.restore();
      const [lx, ly] = headOf(person);
      const halo = ctx.createRadialGradient(lx, ly, 0, lx, ly, size * 0.5);
      halo.addColorStop(0, withAlpha(glint, 0.95));
      halo.addColorStop(0.3, withAlpha(lampColor, 0.6 * lamps + 0.2));
      halo.addColorStop(1, withAlpha(lampColor, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(lx - size * 0.5, ly - size * 0.5, size, size);
    }
    ctx.restore();
  },
};
