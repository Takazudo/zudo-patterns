import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, tossLayout, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'marbleSize', label: 'Marble Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'twist', label: 'Twist', min: 0.1, max: 1, step: 0.05, defaultValue: 0.5 },
  { type: 'slider', key: 'sparkle', label: 'Sparkle', min: 0.3, max: 1, step: 0.05, defaultValue: 0.75 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Marble {
  x: number;
  y: number;
  r: number;
  glass: string;
  /** Colours of the ribbon blades. */
  blades: string[];
  rand: Rand;
}

interface Tones {
  bg: string;
  light: string;
  dark: string;
  /** Whether the ground is dark, so light has to do the work of the shadow. */
  night: boolean;
}

/** The light comes from the upper left; shadows and bright spots lie along this direction. */
const LIGHT_ANGLE = 0.72;

/** Marbles that lie together inside a circle of radius 1. */
const GROUPS: readonly (readonly [number, number, number])[][] = [
  [[0, 0, 0.9]],
  [[-0.36, -0.12, 0.62], [0.58, 0.16, 0.355]],
  [[0, -0.54, 0.455], [-0.47, 0.27, 0.455], [0.47, 0.27, 0.455]],
  [[-0.1, -0.16, 0.7], [0.52, 0.66, 0.17], [-0.62, 0.62, 0.23]],
];

/**
 * Twisted blades around an axis that lies across the ball. A blade at angle θ
 * reaches from the axis to cos θ, and sin θ tells whether it points to the
 * viewer. Between two edge-on places it shows as one lens-shaped patch; at any
 * place along the axis the patch with the larger θ lies in front on one side,
 * and behind on the other side.
 */
function drawRibbon(ctx: Ctx, marble: Marble, tones: Tones, twist: number) {
  const { r, blades, rand } = marble;
  const turn = (0.5 + twist * 6.4) * (rand() < 0.5 ? 1 : -1);
  const start = rand() * TAU;
  const reach = 0.86 - rand() * 0.1;
  const girth = 0.5 + rand() * 0.12;
  const bow = (rand() - 0.5) * 0.3;
  const steps = r < 14 ? 16 : 44;
  const count = blades.length;
  const flip = Math.sign(turn);
  const width = (u: number) => girth * Math.max(0, 1 - Math.abs(u) ** 2.4) ** 0.85;
  const point = (u: number, v: number): [number, number] => {
    const x = u * reach;
    const y = v + bow * (1 - u * u);
    // The ball enlarges its middle.
    const lens = 1 + 0.13 * (1 - x * x - y * y);
    return [x * lens * r, y * lens * r];
  };
  const patches: { side: number; key: number; blade: number; from: number; to: number; front: number }[] = [];
  for (let blade = 0; blade < count; blade++) {
    const phase = start + (blade / count) * TAU;
    const angle = (u: number) => (phase + (turn / 2) * u) * flip;
    // On this mirrored scale the angle always grows along the axis.
    const [first, last] = [angle(-1), angle(1)];
    for (let n = Math.floor((first - Math.PI / 2) / Math.PI); n <= Math.ceil((last + Math.PI / 2) / Math.PI); n++) {
      const [low, high] = [(n - 0.5) * Math.PI, (n + 0.5) * Math.PI];
      const from = Math.max(-1, ((low - first) / (last - first)) * 2 - 1);
      const to = Math.min(1, ((high - first) / (last - first)) * 2 - 1);
      if (to - from < 1e-3) continue;
      const side = n % 2 === 0 ? 1 : -1;
      patches.push({ side, key: side * flip * (first - n * Math.PI), blade, from, to, front: side * flip });
    }
  }
  patches.sort((a, b) => a.key - b.key);
  for (const { blade, from, to, front } of patches) {
    const phase = start + (blade / count) * TAU;
    const span = Math.max(4, Math.ceil(((to - from) / 2) * steps));
    const edge = (share: number, backwards: boolean) => {
      for (let i = 0; i <= span; i++) {
        const u = from + ((backwards ? span - i : i) / span) * (to - from);
        const [x, y] = point(u, width(u) * Math.cos(phase + (turn / 2) * u) * share);
        ctx.lineTo(x, y);
      }
    };
    const color = blades[blade];
    const [back, near] = [lerpColor(color, tones.dark, 0.42), lerpColor(color, tones.light, 0.28)];
    const [x0] = point(from, 0);
    const [x1] = point(to, 0);
    const gradient = ctx.createLinearGradient(x0, 0, x1, 0);
    gradient.addColorStop(0, front > 0 ? back : near);
    gradient.addColorStop(0.5, color);
    gradient.addColorStop(1, front > 0 ? near : back);
    ctx.fillStyle = gradient;
    ctx.beginPath();
    edge(1, false);
    edge(0, true);
    ctx.closePath();
    ctx.fill();
    if (r < 9) continue;
    // A pale line along the outer edge shows how thin the glass ribbon is.
    ctx.strokeStyle = withAlpha(lerpColor(color, tones.light, 0.7), 0.9);
    ctx.lineWidth = Math.max(0.6, r * 0.02);
    ctx.beginPath();
    edge(1, false);
    ctx.stroke();
    ctx.strokeStyle = withAlpha(lerpColor(color, tones.dark, 0.5), 0.55);
    ctx.lineWidth = Math.max(0.5, r * 0.012);
    for (const share of [0.36, 0.68]) {
      ctx.beginPath();
      edge(share, false);
      ctx.stroke();
    }
  }
}

function drawShadow(ctx: Ctx, { x, y, r, blades }: Marble, tones: Tones, sparkle: number) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(LIGHT_ANGLE);
  ctx.save();
  ctx.translate(r * 0.62, 0);
  ctx.scale(1.3, 0.98);
  const shade = lerpColor(tones.dark, '#000000', tones.night ? 0.75 : 0.1);
  const soft = ctx.createRadialGradient(0, 0, r * 0.35, 0, 0, r);
  soft.addColorStop(0, withAlpha(shade, tones.night ? 0.75 : 0.42));
  soft.addColorStop(0.72, withAlpha(shade, tones.night ? 0.6 : 0.3));
  soft.addColorStop(1, withAlpha(shade, 0));
  ctx.fillStyle = soft;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.restore();

  // The ball works as a lens and throws a coloured spot into its own shadow.
  const glow = lerpColor(blades[0], tones.light, 0.3);
  ctx.translate(r * 1.22, 0);
  ctx.scale(1.25, 0.8);
  const spot = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.62);
  const strength = 0.45 + 0.55 * sparkle;
  spot.addColorStop(0, withAlpha(lerpColor(glow, tones.light, 0.75), strength));
  spot.addColorStop(0.3, withAlpha(glow, 0.85 * strength));
  spot.addColorStop(0.65, withAlpha(glow, 0.3 * strength));
  spot.addColorStop(1, withAlpha(glow, 0));
  ctx.fillStyle = spot;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.62, 0, TAU);
  ctx.fill();
  ctx.restore();
}

/** A bright patch bent along the ball: a slice of a ring, with soft corners. */
function traceWindow(ctx: Ctx, r: number, inner: number, outer: number, from: number, to: number) {
  const middle = (inner + outer) / 2;
  ctx.beginPath();
  ctx.arc(0, 0, outer * r, from, to);
  ctx.quadraticCurveTo(Math.cos(to + 0.09) * middle * r, Math.sin(to + 0.09) * middle * r, Math.cos(to) * inner * r, Math.sin(to) * inner * r);
  ctx.arc(0, 0, inner * r, to, from, true);
  ctx.quadraticCurveTo(Math.cos(from - 0.09) * middle * r, Math.sin(from - 0.09) * middle * r, Math.cos(from) * outer * r, Math.sin(from) * outer * r);
  ctx.closePath();
}

function drawMarble(ctx: Ctx, marble: Marble, tones: Tones, twist: number, sparkle: number) {
  const { x, y, r, glass, blades, rand } = marble;
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.save();
  ctx.clip();

  const [lx, ly] = [Math.cos(LIGHT_ANGLE), Math.sin(LIGHT_ANGLE)];
  const body = ctx.createLinearGradient(-lx * r, -ly * r, lx * r, ly * r);
  body.addColorStop(0, lerpColor(glass, tones.dark, 0.3));
  body.addColorStop(0.45, glass);
  body.addColorStop(1, lerpColor(glass, tones.light, 0.6));
  ctx.fillStyle = body;
  ctx.fillRect(-r * 1.1, -r * 1.1, r * 2.2, r * 2.2);

  // Light that has passed the ribbon gathers on the far side.
  const far = ctx.createRadialGradient(lx * r * 0.62, ly * r * 0.62, 0, lx * r * 0.62, ly * r * 0.62, r * 0.8);
  far.addColorStop(0, withAlpha(lerpColor(blades[0], tones.light, 0.72), 0.95));
  far.addColorStop(1, withAlpha(lerpColor(blades[0], tones.light, 0.6), 0));
  ctx.fillStyle = far;
  ctx.fillRect(-r * 1.1, -r * 1.1, r * 2.2, r * 2.2);

  ctx.save();
  ctx.rotate(rand() * TAU);
  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';
  drawRibbon(ctx, marble, tones, twist);
  ctx.restore();

  // A dark rim that thins out towards the bright side.
  const rim = ctx.createRadialGradient(lx * r * 0.07, ly * r * 0.07, r * 0.72, 0, 0, r);
  const edge = lerpColor(glass, tones.dark, 0.72);
  rim.addColorStop(0, withAlpha(edge, 0));
  rim.addColorStop(0.62, withAlpha(edge, 0.16));
  rim.addColorStop(1, withAlpha(edge, 0.72));
  ctx.fillStyle = rim;
  ctx.fillRect(-r * 1.1, -r * 1.1, r * 2.2, r * 2.2);

  const shine = 0.4 + 0.6 * sparkle;
  ctx.strokeStyle = withAlpha(tones.light, 0.75 * shine);
  ctx.lineWidth = Math.max(0.7, r * 0.05);
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.87, LIGHT_ANGLE - 0.62, LIGHT_ANGLE + 0.5);
  ctx.stroke();
  ctx.restore();

  const toLight = LIGHT_ANGLE + Math.PI;
  ctx.fillStyle = withAlpha(tones.light, 0.25 + 0.72 * sparkle);
  traceWindow(ctx, r, 0.56, 0.8, toLight - 0.38, toLight + 0.16);
  ctx.fill();
  if (r > 5) {
    traceWindow(ctx, r, 0.6, 0.78, toLight + 0.33, toLight + 0.44);
    ctx.fill();
  }
  if (r > 16) {
    // Tiny air bubbles inside the glass.
    ctx.lineWidth = Math.max(0.6, r * 0.014);
    ctx.strokeStyle = withAlpha(tones.light, 0.6);
    for (let i = 0; i < 3; i++) {
      const a = rand() * TAU;
      const d = (0.25 + rand() * 0.45) * r;
      const size = (0.018 + rand() * 0.03) * r;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * d, Math.sin(a) * d, size, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// scheme-mode: semantic — ribbons from the foregrounds, clear glass and light spots as tints of them and bg
export const catsEyeMarbles: PatternGenerator = {
  name: 'cats-eye-marbles',
  displayName: "Cat's Eye Marbles",
  description:
    "Glass cat's eye marbles with twisted coloured ribbons inside, window highlights and coloured spots of light in their shadows, some touching in small groups. Toy, glass balls, game, translucent.",
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const marbleSize = getParam(options, paramDefs, 'marbleSize');
    const twist = getParam(options, paramDefs, 'twist');
    const sparkle = getParam(options, paramDefs, 'sparkle');
    const granularity = getParam(options, paramDefs, 'granularity');

    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const tones: Tones = {
      bg,
      light: lighten(byLight[0], 0.75),
      dark: byLight[byLight.length - 1],
      night: contrastRatio(bg, '#000000') < 4,
    };
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.35);
    const pool = visible.length > 0 ? visible : fgColors;

    const marbles: Marble[] = [];
    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.03,
      tiers: [
        { radius: 0.31 * marbleSize, jitter: 0.12 },
        { radius: 0.13 * marbleSize, jitter: 0.2 },
        { radius: 0.055 * marbleSize, jitter: 0.25, fill: 0.7 },
      ],
    });
    for (const { x, y, r, rotation, tier, rand: random } of items) {
      const group = GROUPS[tier === 0 ? Math.floor(random() * GROUPS.length) : 0];
      const [cos, sin] = [Math.cos(rotation), Math.sin(rotation)];
      for (const [gx, gy, gr] of group) {
        const first = Math.floor(random() * pool.length);
        const main = pool[first];
        const second = contrastingColor(main, [pool[(first + 1) % pool.length], pool[(first + 2) % pool.length], bg], 1.3);
        const third = random() < 0.5 ? lerpColor(main, tones.light, 0.55) : second;
        const blades = random() < 0.5 ? [main, second, third] : [main, second, main, third];
        const tint = pool[(first + 1 + Math.floor(random() * 3)) % pool.length];
        const clear = lerpColor(bg, tones.light, tones.night ? 0.16 : 0.35);
        marbles.push({
          x: x + (gx * cos - gy * sin) * r,
          y: y + (gx * sin + gy * cos) * r,
          r: gr * r,
          glass: lerpColor(clear, tint, random() < 0.45 ? 0.3 : 0.1),
          blades,
          rand: forkRand(random),
        });
      }
    }
    marbles.sort((a, b) => a.y - b.y);
    for (const marble of marbles) drawShadow(ctx, marble, tones, sparkle);
    for (const marble of marbles) drawMarble(ctx, marble, tones, twist, sparkle);
  },
};
