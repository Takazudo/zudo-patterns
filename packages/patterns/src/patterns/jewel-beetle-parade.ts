import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'beetleSize', label: 'Beetle Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'ornament', label: 'Ornament (simple to rich)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'stride', label: 'Stride', min: 0.2, max: 1, step: 0.05, defaultValue: 0.7 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Build = 'scarab' | 'stag' | 'rhino' | 'longhorn' | 'chafer' | 'weevil';
type Motif = 'stripes' | 'eyes' | 'chevrons' | 'rays' | 'leaves' | 'drops' | 'bands';

const BUILDS: readonly Build[] = ['scarab', 'stag', 'rhino', 'longhorn', 'chafer', 'weevil'];
const MOTIFS: readonly Motif[] = ['eyes', 'stripes', 'chevrons', 'rays', 'leaves', 'drops', 'bands'];

/** Widest half-width of the wing cases, where half the body length is 1. */
const GIRTH: Record<Build, number> = { scarab: 0.62, stag: 0.5, rhino: 0.6, longhorn: 0.42, chafer: 0.54, weevil: 0.55 };

/** The lines of one repeat, across the walking direction. Sizes are shares of the canvas's short side. */
const PERIOD = 0.86;
const LANES = [
  { offset: 0, half: 0.188, step: 0.57, tier: 0 },
  { offset: 0.375, half: 0.114, step: 0.345, tier: 1 },
  { offset: 0.575, half: 0.062, step: 0.195, tier: 2 },
] as const;

interface Shell {
  body: string;
  first: string;
  second: string;
  legs: string;
  gap: string;
}

function cutOut(ctx: Ctx, fill: string, gap: string, width: number) {
  ctx.lineJoin = 'round';
  ctx.strokeStyle = gap;
  ctx.lineWidth = width;
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
}

/** Run `draw` for the right half and again for its mirror image. */
function mirrored(ctx: Ctx, draw: (side: number) => void) {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    draw(side);
    ctx.restore();
  }
}

/** Six legs in a tripod gait: front and hind leg of one side move with the middle leg of the other. */
function drawLegs(ctx: Ctx, shell: Shell, girth: number, swing: number, thick: number) {
  const legs = [
    { hip: [girth * 0.5, -0.42], knee: [girth + 0.2, -0.66], foot: [girth + 0.24, -0.96], turn: 1 },
    { hip: [girth * 0.8, -0.08], knee: [girth + 0.28, -0.1], foot: [girth + 0.47, 0.16], turn: -1 },
    { hip: [girth * 0.8, 0.22], knee: [girth + 0.25, 0.44], foot: [girth + 0.31, 0.88], turn: 1 },
  ];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  mirrored(ctx, (side) => {
    for (const pass of [shell.gap, shell.legs]) {
      const extra = pass === shell.gap ? 0.1 : 0;
      ctx.strokeStyle = pass;
      for (const { hip, knee, foot, turn } of legs) {
        const move = swing * turn * side;
        const kneeY = knee[1] - move * 0.6;
        const footY = foot[1] - move;
        ctx.lineWidth = thick * 1.75 + extra;
        ctx.beginPath();
        ctx.moveTo(hip[0], hip[1]);
        ctx.lineTo(knee[0], kneeY);
        ctx.stroke();
        ctx.lineWidth = thick + extra;
        ctx.beginPath();
        ctx.moveTo(knee[0], kneeY);
        ctx.lineTo(foot[0], footY);
        ctx.stroke();
        const lean = Math.atan2(footY - kneeY, foot[0] - knee[0]);
        ctx.lineWidth = thick * 0.6 + extra;
        ctx.beginPath();
        ctx.moveTo(foot[0], footY);
        ctx.lineTo(foot[0] + Math.cos(lean - 0.5) * 0.12, footY + Math.sin(lean - 0.5) * 0.12);
        ctx.moveTo(foot[0], footY);
        ctx.lineTo(foot[0] + Math.cos(lean + 0.35) * 0.12, footY + Math.sin(lean + 0.35) * 0.12);
        ctx.stroke();
      }
    }
  });
}

/** Horns, jaws, snouts and feelers, drawn under the head. */
function drawHeadgear(ctx: Ctx, shell: Shell, build: Build, random: Rand) {
  const { legs, gap, first } = shell;
  const reach = 0.9 + random() * 0.25;
  const line = (width: number, trace: () => void) => {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const [color, extra] of [[gap, 0.1], [legs, 0]] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = width + extra;
      ctx.beginPath();
      trace();
      ctx.stroke();
    }
  };
  if (build === 'stag') {
    mirrored(ctx, () => {
      ctx.beginPath();
      ctx.moveTo(0.05, -0.8);
      ctx.bezierCurveTo(0.5, -0.95, 0.52, -1.35 * reach, 0.14, -1.62 * reach);
      ctx.bezierCurveTo(0.26, -1.4 * reach, 0.27, -1.3 * reach, 0.2, -1.22 * reach);
      ctx.lineTo(0.05, -1.28 * reach);
      ctx.lineTo(0.2, -1.1 * reach);
      ctx.bezierCurveTo(0.22, -1.0, 0.16, -0.95, 0, -0.9);
      ctx.closePath();
      cutOut(ctx, legs, gap, 0.1);
      line(0.045, () => {
        ctx.moveTo(0.2, -0.8);
        ctx.lineTo(0.5, -0.98);
        ctx.lineTo(0.62, -1.24);
      });
    });
  } else if (build === 'rhino') {
    mirrored(ctx, () => {
      line(0.045, () => {
        ctx.moveTo(0.16, -0.82);
        ctx.quadraticCurveTo(0.4, -0.95, 0.46, -1.12);
      });
    });
    ctx.beginPath();
    ctx.moveTo(-0.12, -0.75);
    ctx.lineTo(-0.075, -1.32 * reach);
    ctx.quadraticCurveTo(-0.12, -1.46 * reach, -0.34, -1.5 * reach);
    ctx.quadraticCurveTo(-0.3, -1.66 * reach, -0.12, -1.6 * reach);
    ctx.quadraticCurveTo(-0.03, -1.56 * reach, 0, -1.48 * reach);
    ctx.quadraticCurveTo(0.03, -1.56 * reach, 0.12, -1.6 * reach);
    ctx.quadraticCurveTo(0.3, -1.66 * reach, 0.34, -1.5 * reach);
    ctx.quadraticCurveTo(0.12, -1.46 * reach, 0.075, -1.32 * reach);
    ctx.lineTo(0.12, -0.75);
    ctx.closePath();
    cutOut(ctx, legs, gap, 0.1);
  } else if (build === 'longhorn') {
    mirrored(ctx, () => {
      line(0.06, () => {
        ctx.moveTo(0.12, -0.82);
        ctx.bezierCurveTo(0.35, -1.5 * reach, 0.95, -1.45 * reach, 1.08, -0.7 * reach);
        ctx.bezierCurveTo(1.14, -0.3, 1.02, 0.1, 0.94, 0.34);
      });
      // Bands on the long feelers.
      ctx.strokeStyle = contrastingColor(legs, [first, gap], 1.5);
      ctx.lineWidth = 0.062;
      ctx.lineCap = 'butt';
      ctx.setLineDash([0.07, 0.2]);
      ctx.beginPath();
      ctx.moveTo(0.12, -0.82);
      ctx.bezierCurveTo(0.35, -1.5 * reach, 0.95, -1.45 * reach, 1.08, -0.7 * reach);
      ctx.bezierCurveTo(1.14, -0.3, 1.02, 0.1, 0.94, 0.34);
      ctx.stroke();
      ctx.setLineDash([]);
    });
  } else if (build === 'chafer') {
    mirrored(ctx, () => {
      line(0.05, () => {
        ctx.moveTo(0.14, -0.84);
        ctx.lineTo(0.34, -1.12);
      });
      for (let i = 0; i < 4; i++) {
        ctx.save();
        ctx.translate(0.34, -1.12);
        ctx.rotate(-0.35 + i * 0.42);
        ctx.beginPath();
        ctx.ellipse(0, -0.2 * reach, 0.05, 0.2 * reach, 0, 0, TAU);
        cutOut(ctx, legs, gap, 0.05);
        ctx.restore();
      }
    });
  } else if (build === 'weevil') {
    mirrored(ctx, () => {
      line(0.045, () => {
        ctx.moveTo(0.05, -1.12);
        ctx.lineTo(0.4, -1.04);
        ctx.lineTo(0.62, -1.28 * reach);
      });
      ctx.fillStyle = legs;
      ctx.beginPath();
      ctx.ellipse(0.64, -1.33 * reach, 0.06, 0.11, 0.5, 0, TAU);
      ctx.fill();
    });
    ctx.beginPath();
    ctx.moveTo(-0.15, -0.76);
    ctx.quadraticCurveTo(-0.06, -1.05, -0.09, -1.38 * reach);
    ctx.quadraticCurveTo(0, -1.48 * reach, 0.09, -1.38 * reach);
    ctx.quadraticCurveTo(0.06, -1.05, 0.15, -0.76);
    ctx.closePath();
    cutOut(ctx, legs, gap, 0.1);
  } else {
    mirrored(ctx, () => {
      line(0.05, () => {
        ctx.moveTo(0.14, -0.84);
        ctx.bezierCurveTo(0.24, -1.05, 0.46, -1.08, 0.52, -1.3 * reach);
      });
      ctx.fillStyle = legs;
      ctx.beginPath();
      ctx.arc(0.52, -1.32 * reach, 0.065, 0, TAU);
      ctx.fill();
    });
  }
}

/** Decoration of the right wing case. The caller clips it to the shell and mirrors it. */
function drawMotif(ctx: Ctx, motif: Motif, w: number, main: string, inner: string, rich: boolean, spin: number) {
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'miter';
  if (motif === 'eyes') {
    const spots = [[w * 0.53, 0.06 + spin * 0.06, 0.25], [w * 0.4, 0.57 + spin * 0.04, 0.155]];
    for (const [x, y, r] of spots) {
      const rings = rich ? [[1, main], [0.72, inner], [0.44, main], [0.17, inner]] : [[1, main], [0.5, inner]];
      for (const [scale, color] of rings as [number, string][]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, r * scale, 0, TAU);
        ctx.fill();
      }
    }
  } else if (motif === 'stripes') {
    const count = spin > 0.5 ? 3 : 2;
    for (let i = 0; i < count; i++) {
      const bulge = (w * 1.12 * (i + 0.62)) / count;
      const trace = () => {
        ctx.beginPath();
        ctx.moveTo(bulge * 0.62, -0.42);
        ctx.bezierCurveTo(bulge * 1.18, -0.05, bulge * 1.05, 0.5, 0.02 + bulge * 0.12, 1.02);
        ctx.stroke();
      };
      ctx.strokeStyle = main;
      ctx.lineWidth = (0.36 * w * 2) / count / 1.2;
      trace();
      if (rich) {
        ctx.strokeStyle = inner;
        ctx.lineWidth *= 0.34;
        trace();
      }
    }
  } else if (motif === 'chevrons') {
    const slope = spin > 0.5 ? -0.34 : 0.3;
    for (let i = -1; i < 6; i++) {
      const y = -0.2 + i * 0.27;
      for (const [color, from, to] of [[main, 0, 0.145], [inner, 0.175, 0.215]] as const) {
        if (color === inner && !rich) continue;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, y + from);
        ctx.lineTo(w * 1.1, y + from + slope);
        ctx.lineTo(w * 1.1, y + to + slope);
        ctx.lineTo(0, y + to);
        ctx.fill();
      }
    }
  } else if (motif === 'rays') {
    const count = 5;
    for (let i = 0; i < count; i++) {
      const from = -0.12 + (i / count) * 1.72;
      const to = from + 1.72 / count / 1.9;
      ctx.fillStyle = main;
      ctx.beginPath();
      ctx.moveTo(0, -0.3);
      ctx.lineTo(Math.cos(from) * 1.6, -0.3 + Math.sin(from) * 1.6);
      ctx.lineTo(Math.cos(to) * 1.6, -0.3 + Math.sin(to) * 1.6);
      ctx.fill();
    }
    ctx.fillStyle = inner;
    ctx.beginPath();
    ctx.arc(0, -0.3, 0.27, 0, TAU);
    ctx.fill();
    if (rich) {
      ctx.fillStyle = main;
      ctx.beginPath();
      ctx.arc(0, -0.3, 0.15, 0, TAU);
      ctx.fill();
    }
  } else if (motif === 'leaves') {
    for (let i = 0; i < 4; i++) {
      const y = -0.02 + i * 0.27;
      const length = [0.36, 0.38, 0.32, 0.22][i] * (w / 0.55);
      ctx.save();
      ctx.translate(0.045, y);
      ctx.rotate(-0.72);
      ctx.fillStyle = main;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(length * 0.5, -length * 0.42, length * 1.12, 0);
      ctx.quadraticCurveTo(length * 0.5, length * 0.42, 0, 0);
      ctx.fill();
      if (rich) {
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.arc(length * 0.52, 0, length * 0.12, 0, TAU);
        ctx.fill();
      }
      ctx.restore();
    }
  } else if (motif === 'drops') {
    for (let row = 0; row < 5; row++) {
      const y = -0.1 + row * 0.23;
      const open = w * Math.sqrt(Math.max(0, 1 - ((y - 0.12) / 0.92) ** 2));
      const count = row % 2 ? 1 : 2;
      for (let i = 0; i < count; i++) {
        const x = count === 1 ? open * 0.5 : open * (0.24 + i * 0.5);
        const r = 0.085 * (w / 0.5) * (1 - Math.max(0, y - 0.3) * 0.5);
        ctx.fillStyle = main;
        ctx.beginPath();
        ctx.moveTo(x, y - r * 1.7);
        ctx.quadraticCurveTo(x + r * 1.15, y - r * 0.1, x + r * 0.75, y + r * 0.62);
        ctx.quadraticCurveTo(x, y + r * 1.5, x - r * 0.75, y + r * 0.62);
        ctx.quadraticCurveTo(x - r * 1.15, y - r * 0.1, x, y - r * 1.7);
        ctx.fill();
        if (rich) {
          ctx.fillStyle = inner;
          ctx.beginPath();
          ctx.arc(x, y + r * 0.38, r * 0.36, 0, TAU);
          ctx.fill();
        }
      }
    }
  } else {
    for (let i = 0; i < 3; i++) {
      const y = -0.02 + i * 0.36;
      ctx.fillStyle = main;
      ctx.beginPath();
      ctx.moveTo(0, y - 0.1);
      ctx.quadraticCurveTo(w * 0.35, y + 0.02, w * 0.62, y - 0.13);
      ctx.quadraticCurveTo(w * 0.85, y - 0.22, w * 1.1, y - 0.12);
      ctx.lineTo(w * 1.1, y + 0.08);
      ctx.quadraticCurveTo(w * 0.85, y - 0.02, w * 0.62, y + 0.06);
      ctx.quadraticCurveTo(w * 0.35, y + 0.2, 0, y + 0.09);
      ctx.fill();
      if (rich) {
        ctx.fillStyle = inner;
        ctx.beginPath();
        ctx.arc(w * 0.32, y + 0.17, 0.05, 0, TAU);
        ctx.arc(w * 0.78, y + 0.09, 0.05, 0, TAU);
        ctx.fill();
      }
    }
  }
}

function traceWingCase(ctx: Ctx, w: number, build: Build) {
  const shoulder = build === 'longhorn' ? 0.94 : 0.82;
  const low = build === 'longhorn' ? 0.8 : 0.95;
  ctx.beginPath();
  ctx.moveTo(0, -0.3);
  ctx.bezierCurveTo(w * 0.4, -0.36, w * shoulder, -0.34, w * 0.93, -0.12);
  ctx.bezierCurveTo(w * 1.08, 0.16, w * low, 0.72, w * 0.3, 0.95);
  ctx.quadraticCurveTo(w * 0.12, 1.02, 0, 0.98);
  ctx.closePath();
}

function traceNeckShield(ctx: Ctx, w: number, build: Build) {
  const front = build === 'stag' ? 0.86 : build === 'longhorn' || build === 'weevil' ? 0.5 : 0.62;
  ctx.beginPath();
  ctx.moveTo(-w * 0.86, -0.36);
  ctx.bezierCurveTo(-w * 1.02, -0.52, -w * front - 0.04, -0.72, -w * front * 0.8, -0.76);
  ctx.quadraticCurveTo(0, -0.7, w * front * 0.8, -0.76);
  ctx.bezierCurveTo(w * front + 0.04, -0.72, w * 1.02, -0.52, w * 0.86, -0.36);
  ctx.quadraticCurveTo(0, -0.26, -w * 0.86, -0.36);
  ctx.closePath();
}

/** One beetle seen from above, walking up; half its body length is 1. */
function drawBeetle(ctx: Ctx, shell: Shell, build: Build, motif: Motif, ornament: number, swing: number, random: Rand) {
  const { body, first, second, legs, gap } = shell;
  const w = GIRTH[build] * (0.95 + random() * 0.1);
  const spin = random();
  const steps = [0.3, 0.5, 0.72].map((level) => ornament >= level + (random() - 0.5) * 0.18);
  const shieldKind = Math.floor(random() * 3);
  const shieldSwap = random() < 0.5;
  drawLegs(ctx, shell, w, swing, build === 'longhorn' ? 0.065 : 0.078);
  drawHeadgear(ctx, shell, build, random);
  ctx.beginPath();
  ctx.ellipse(0, -0.78, build === 'stag' ? 0.32 : 0.23, 0.17, 0, 0, TAU);
  cutOut(ctx, legs, gap, 0.1);
  // Neck shield
  const shield = shieldSwap ? first : body;
  const onShield = shieldSwap ? body : first;
  traceNeckShield(ctx, w, build);
  cutOut(ctx, shield, gap, 0.1);
  if (steps[1]) {
    ctx.fillStyle = onShield;
    ctx.beginPath();
    if (shieldKind === 0) {
      for (const x of [-0.56, 0, 0.56]) {
        const r = x === 0 ? 0.1 : 0.068;
        ctx.moveTo(x * w + r, -0.52);
        ctx.arc(x * w, -0.52, r, 0, TAU);
      }
    } else if (shieldKind === 1) {
      for (const side of [-1, 1]) {
        ctx.moveTo(side * w * 0.12, -0.68);
        ctx.quadraticCurveTo(side * w * 0.62, -0.66, side * w * 0.7, -0.4);
        ctx.quadraticCurveTo(side * w * 0.4, -0.52, side * w * 0.12, -0.42);
        ctx.closePath();
      }
    } else {
      ctx.moveTo(-w * 0.72, -0.4);
      ctx.lineTo(0, -0.68);
      ctx.lineTo(w * 0.72, -0.4);
      ctx.quadraticCurveTo(0, -0.46, -w * 0.72, -0.4);
    }
    ctx.fill();
  }
  // Wing cases
  mirrored(ctx, () => {
    traceWingCase(ctx, w, build);
    cutOut(ctx, body, gap, 0.1);
  });
  mirrored(ctx, () => {
    ctx.save();
    traceWingCase(ctx, w, build);
    ctx.clip();
    ctx.fillStyle = body;
    ctx.fill();
    drawMotif(ctx, motif, w, first, second, steps[0], spin);
    if (steps[2]) {
      // A beaded rim
      traceWingCase(ctx, w, build);
      ctx.strokeStyle = body;
      ctx.lineWidth = 0.17;
      ctx.stroke();
      ctx.strokeStyle = second === body ? first : second;
      ctx.lineCap = 'round';
      ctx.lineWidth = 0.055;
      ctx.setLineDash([0.001, 0.115]);
      ctx.beginPath();
      const inner = w * 0.9;
      ctx.moveTo(inner * 0.9, -0.2);
      ctx.bezierCurveTo(inner * 1.09, 0.16, inner * 0.92, 0.66, inner * 0.3, 0.89);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();
  });
  // Seam and the small plate between the wing cases
  ctx.strokeStyle = gap;
  ctx.lineCap = 'butt';
  ctx.lineWidth = 0.045;
  ctx.beginPath();
  ctx.moveTo(0, -0.28);
  ctx.lineTo(0, 1);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-0.13, -0.33);
  ctx.quadraticCurveTo(0, -0.29, 0.13, -0.33);
  ctx.lineTo(0, -0.08);
  ctx.closePath();
  cutOut(ctx, legs, gap, 0.05);
  // Eyes
  ctx.fillStyle = contrastingColor(legs, [gap, first, second], 2);
  ctx.beginPath();
  for (const side of [-1, 1]) {
    const x = side * (build === 'stag' ? 0.21 : 0.14);
    ctx.moveTo(x + 0.045, -0.83);
    ctx.arc(x, -0.83, 0.045, 0, TAU);
  }
  ctx.fill();
}

// scheme-mode: semantic — bg ground and gaps, the strongest foreground for legs, three foregrounds per wing case
export const jewelBeetleParade: PatternGenerator = {
  name: 'jewel-beetle-parade',
  displayName: 'Jewel Beetle Parade',
  description:
    'Large ornate beetles seen from above march in loose curved lines, their mirrored wing cases painted with eyes, rays, chevrons and beads. Scarab, stag beetle, insects.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const beetleSize = getParam(options, paramDefs, 'beetleSize');
    const ornament = getParam(options, paramDefs, 'ornament');
    const stride = getParam(options, paramDefs, 'stride');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const place = forkPlaces(rand);

    const unit = Math.min(width, height) / granularity;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.4);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const count = pool.length;

    const tilt = (whole() * 2 - 1) * 0.3;
    const shiftX = whole() * 10;
    const shiftY = whole() * PERIOD;
    const wave = TAU / (2.1 + whole() * 0.7);
    const sway = 0.075 + whole() * 0.03;
    const heading = whole() < 0.5 ? 1 : -1;
    const colorShift = Math.floor(whole() * 97);
    const line = (x: number) => Math.sin((x + shiftX) * wave) * sway;
    const lean = (x: number) => Math.atan(Math.cos((x + shiftX) * wave) * sway * wave);

    const reachX = (width * Math.cos(tilt) + height * Math.abs(Math.sin(tilt))) / 2 / unit;
    const reachY = (height * Math.cos(tilt) + width * Math.abs(Math.sin(tilt))) / 2 / unit + sway;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(tilt);
    ctx.scale(unit, unit);

    const lanes: { row: number; lane: (typeof LANES)[number]; y: number }[] = [];
    for (let row = Math.floor((-reachY - shiftY) / PERIOD) - 1; row <= (reachY - shiftY) / PERIOD + 1; row++) {
      for (const lane of LANES) {
        const y = row * PERIOD + shiftY + lane.offset;
        if (Math.abs(y) < reachY + lane.half * 1.8) lanes.push({ row, lane, y });
      }
    }

    // Pale paths under the lines
    for (const { row, lane, y } of lanes) {
      const color = pool[(((row * 3 + lane.tier + colorShift) % count) + count) % count];
      ctx.strokeStyle = lerpColor(bg, color, 0.17);
      ctx.lineWidth = lane.half * 1.18;
      ctx.lineCap = 'butt';
      ctx.beginPath();
      const from = Math.floor((-reachX - 0.2) / 0.06);
      for (let i = from; i * 0.06 <= reachX + 0.2; i++) ctx.lineTo(i * 0.06, y + line(i * 0.06));
      ctx.stroke();
    }

    for (const tier of [2, 1, 0]) {
      for (const { row, lane, y } of lanes) {
        if (lane.tier !== tier) continue;
        const own = place(row, tier);
        const slide = own() * lane.step;
        const direction = own() < 0.82 ? heading : -heading;
        const first = Math.floor((-reachX - lane.half * 2 - slide) / lane.step);
        const last = Math.ceil((reachX + lane.half * 2 - slide) / lane.step);
        for (let i = first; i <= last; i++) {
          const random = place(row, tier, i);
          const x = i * lane.step + slide + (random() - 0.5) * lane.step * 0.12;
          const drift = (random() - 0.5) * lane.half * 0.16;
          const wobble = (random() - 0.5) * 0.24;
          const build = BUILDS[Math.floor(random() * BUILDS.length)];
          const motif = MOTIFS[Math.floor(random() * MOTIFS.length)];
          const body = pool[(((i * 2 + row * 3 + tier + colorShift + Math.floor(random() * 2)) % count) + count) % count];
          const rest = withoutColor(pool, body);
          const pickAt = Math.floor(random() * rest.length);
          const pale = lerpColor(body, bg, 0.62);
          const firstColor = contrastingColor(body, [rest[pickAt], rest[(pickAt + 1) % rest.length], bg, pale], 1.45);
          const others = withoutColor(rest, firstColor);
          const secondColor = contrastingColor(firstColor, [others[pickAt % others.length], bg, body], 1.45);
          const legs = body === ink ? contrastingColor(bg, [rest[pickAt], ink], 1.6) : ink;
          const phase = Math.sin(random() * TAU);
          const size = lane.half * beetleSize * (0.94 + random() * 0.12);
          ctx.save();
          ctx.translate(x, y + line(x) + drift);
          ctx.rotate(lean(x) + wobble + (direction > 0 ? Math.PI / 2 : -Math.PI / 2));
          ctx.scale(size, size);
          const swing = stride * 0.3 * (phase < 0 ? -1 : 1) * (0.55 + 0.45 * Math.abs(phase));
          drawBeetle(
            ctx,
            { body, first: firstColor, second: secondColor, legs, gap: bg },
            build,
            motif,
            ornament,
            swing,
            random,
          );
          ctx.restore();
        }
      }
    }
    ctx.restore();
  },
};
