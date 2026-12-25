import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'figureSize', label: 'Figure Size', min: 0.8, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'starDensity', label: 'Star Density', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'lineGlow', label: 'Line Glow', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Creature {
  /** x, y pairs in hundredths of the figure's radius, facing left. A pair given twice is a sharp corner. */
  outline: readonly number[];
  /** x, y and brightness 1 to 3 */
  stars: readonly (readonly [number, number, number])[];
  /** Pairs of star numbers */
  lines: readonly (readonly [number, number])[];
  /** Engraved lines inside the body */
  marks: readonly (readonly number[])[];
  eye: readonly [number, number];
}

// prettier-ignore
const CREATURES: Record<'bear' | 'whale' | 'swan' | 'fox' | 'hare' | 'lion', Creature> = {
  bear: {
    outline: [-97,-12, -90,-24, -76,-34, -71,-46, -62,-50, -54,-42, -38,-42, -12,-51, 20,-45, 54,-46, 80,-32, 90,-6, 87,20, 91,42, 92,57, 92,57, 66,58, 66,58, 67,42, 58,24, 47,17, 43,36, 38,57, 38,57, 12,57, 12,57, 17,42, 20,22, 0,19, -20,18, -18,38, -16,57, -16,57, -42,57, -42,57, -43,36, -47,18, -54,32, -62,50, -72,56, -86,50, -82,42, -72,30, -68,8, -70,2, -82,4, -93,0],
    stars: [[-91,-10,1],[-62,-43,2],[-14,-42,3],[32,-38,2],[78,-22,3],[80,18,1],[78,50,2],[40,10,2],[26,50,1],[-28,12,2],[-30,50,1],[-60,2,2],[-76,48,1]],
    lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[4,7],[7,8],[7,9],[9,10],[9,2],[9,11],[11,12],[11,0]],
    marks: [[-87,3, -79,-4, -74,-3], [-52,-20, -40,-6, -42,8], [58,-24, 46,-8, 50,8], [6,-34, 4,-22, 8,-12], [20,-32, 18,-20, 22,-10]],
    eye: [-78,-20],
  },
  whale: {
    outline: [-97,6, -94,-16, -74,-36, -38,-45, 0,-38, 34,-18, 56,-14, 68,-32, 70,-50, 54,-62, 42,-82, 42,-82, 64,-80, 79,-64, 79,-64, 90,-82, 112,-86, 112,-86, 106,-66, 90,-50, 88,-22, 74,10, 42,31, 4,38, 10,54, 4,70, 4,70, -20,58, -34,39, -62,36, -88,26],
    stars: [[-91,0,2],[-56,-34,2],[-4,-30,3],[40,-8,2],[76,-36,2],[50,-76,1],[102,-80,2],[44,22,1],[-4,28,2],[0,62,1],[-60,28,3]],
    lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[4,6],[3,7],[7,8],[8,9],[8,10],[10,0],[2,8]],
    marks: [[-96,8, -72,8, -54,-4], [-86,17, -58,17, -40,8], [-78,25, -40,24, -20,14], [66,-14, 60,2, 44,12], [80,-18, 72,2, 56,16]],
    eye: [-50,-14],
  },
  swan: {
    outline: [-98,-40, -98,-40, -84,-56, -70,-66, -54,-60, -48,-42, -55,-20, -56,-4, -42,4, -22,-8, 2,-36, 34,-60, 74,-74, 74,-74, 62,-54, 88,-54, 88,-54, 72,-35, 97,-30, 97,-30, 78,-14, 100,-2, 100,-2, 82,22, 48,42, 2,48, -42,43, -70,24, -78,-2, -72,-26, -67,-42, -74,-48, -84,-42],
    stars: [[-92,-42,1],[-61,-60,3],[-60,-24,1],[-66,6,2],[-34,20,2],[6,-22,2],[68,-68,3],[54,-18,1],[92,-4,2],[44,30,2],[-8,40,1]],
    lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[6,7],[7,8],[8,9],[9,10],[10,4],[5,7]],
    marks: [[-28,8, 6,-14, 48,-48], [-18,20, 22,2, 64,-26], [-4,30, 34,18, 76,2], [-24,30, 0,38, 22,38]],
    eye: [-75,-53],
  },
  fox: {
    outline: [-100,-6, -100,-6, -80,-22, -73,-32, -70,-56, -70,-56, -57,-38, -52,-60, -52,-60, -42,-34, -30,-26, 0,-32, 30,-30, 46,-26, 62,-42, 84,-52, 108,-48, 108,-48, 102,-28, 84,-12, 58,-6, 58,8, 76,24, 92,46, 92,46, 78,47, 78,47, 58,32, 36,22, 22,12, 0,10, -18,14, -34,28, -60,38, -84,38, -84,38, -84,28, -84,28, -62,24, -48,8, -56,-2, -78,2],
    stars: [[-95,-6,1],[-69,-47,2],[-48,-22,3],[2,-24,2],[44,-18,3],[78,-40,2],[103,-46,1],[52,14,1],[86,43,2],[-6,2,1],[-40,18,1],[-79,33,2],[-62,-5,1]],
    lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[5,6],[4,7],[7,8],[3,9],[9,10],[10,11],[10,2],[2,12],[12,0]],
    marks: [[88,-50, 81,-42, 86,-32, 79,-24, 84,-14], [-46,-8, -34,-2, -30,8], [34,-14, 28,0, 40,12], [12,-24, 10,-14, 14,-6]],
    eye: [-74,-18],
  },
  hare: {
    outline: [-92,-8, -84,-24, -70,-34, -58,-56, -38,-78, -20,-88, -20,-88, -26,-68, -40,-46, -24,-62, -2,-72, -2,-72, -14,-54, -38,-32, -30,-26, 0,-36, 34,-32, 60,-12, 74,-20, 84,-12, 80,0, 67,4, 70,18, 86,36, 100,56, 100,56, 84,57, 84,57, 62,38, 38,30, 24,18, 0,16, -20,22, -50,40, -82,48, -82,48, -84,38, -84,38, -60,26, -46,8, -58,4, -80,4],
    stars: [[-87,-6,1],[-60,-32,2],[-25,-80,3],[-7,-67,1],[-30,-20,2],[10,-28,2],[56,-8,3],[78,-10,1],[62,22,1],[91,53,2],[28,10,1],[-22,12,2],[-79,43,2]],
    lines: [[0,1],[1,2],[1,3],[1,4],[4,5],[5,6],[6,7],[6,8],[8,9],[5,10],[10,11],[11,12],[11,4],[8,10]],
    marks: [[-54,-42, -42,-60, -30,-74], [34,-16, 22,0, 36,16], [-44,-8, -30,-2, -28,8]],
    eye: [-73,-17],
  },
  lion: {
    outline: [-62,-30, -30,-36, 14,-32, 52,-34, 72,-18, 76,6, 72,24, 82,40, 84,57, 84,57, 58,58, 58,58, 58,42, 48,24, 40,16, 34,36, 30,57, 30,57, 6,57, 6,57, 10,40, 12,18, -14,18, -20,38, -18,57, -18,57, -44,57, -44,57, -44,34, -50,18, -58,34, -62,57, -62,57, -86,57, -86,57, -80,36, -76,10],
    stars: [[-96,-42,2],[-60,-62,3],[-22,-30,2],[14,-25,1],[56,-24,3],[93,-58,2],[70,20,1],[72,51,2],[36,8,2],[18,51,1],[-28,10,2],[-30,51,1],[-73,51,2],[-76,12,1]],
    lines: [[0,1],[1,2],[2,3],[3,4],[4,5],[4,6],[6,7],[4,8],[8,9],[8,10],[10,11],[10,2],[10,13],[13,12],[13,0]],
    marks: [[44,-18, 34,-2, 42,12], [-14,-22, -12,-10, -16,2], [4,-20, 6,-10, 2,0]],
    eye: [-76,-24],
  },
};
type Name = keyof typeof CREATURES;
const NAMES = Object.keys(CREATURES) as Name[];

/** Smooth curve through x, y pairs. */
function trace(ctx: Ctx, pairs: readonly number[], closed: boolean) {
  const count = pairs.length / 2;
  const at = (i: number) => {
    const k = closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i));
    return [pairs[k * 2], pairs[k * 2 + 1]];
  };
  ctx.moveTo(pairs[0], pairs[1]);
  for (let i = 0; i < (closed ? count : count - 1); i++) {
    const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    if (b[0] === c[0] && b[1] === c[1]) continue;
    ctx.bezierCurveTo(
      b[0] + (c[0] - a[0]) / 6,
      b[1] + (c[1] - a[1]) / 6,
      c[0] - (d[0] - b[0]) / 6,
      c[1] - (d[1] - b[1]) / 6,
      c[0],
      c[1],
    );
  }
  if (closed) ctx.closePath();
}

/** The middle of a figure, so it sits centred in its circle. */
function middleOf(creature: Creature): [number, number] {
  const range = (axis: number) => {
    const values = creature.outline.filter((_, i) => i % 2 === axis);
    return (Math.min(...values) + Math.max(...values)) / 2;
  };
  return [range(0), range(1)];
}

/** Add a star with `points` slim points to the current path. */
function traceSparkle(ctx: Ctx, x: number, y: number, r: number, points: number, waist: number, turn = 0) {
  for (let i = 0; i <= points * 2; i++) {
    const angle = turn - Math.PI / 2 + (i / points) * Math.PI;
    const reach = i % 2 ? r * waist : r;
    const [px, py] = [x + Math.cos(angle) * reach, y + Math.sin(angle) * reach];
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

interface Inks {
  body: string;
  mark: string;
  line: string;
  star: string;
  bg: string;
}

function drawFigure(ctx: Ctx, name: Name, inks: Inks, glow: number, fine: number) {
  const creature = CREATURES[name];
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Pale engraving
  ctx.fillStyle = inks.body;
  ctx.strokeStyle = inks.body;
  if (name === 'lion') {
    ctx.lineWidth = 7;
    ctx.beginPath();
    trace(ctx, [66, -20, 88, -16, 97, -34, 92, -54], false);
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(93, -62, 9, 15, 0.15, 0, TAU);
    ctx.fill();
  }
  ctx.beginPath();
  trace(ctx, creature.outline, true);
  ctx.fill();
  ctx.strokeStyle = inks.mark;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  if (name === 'lion') {
    // Mane, face and ear
    ctx.beginPath();
    for (let i = 0; i < 13; i++) {
      const angle = (i / 13) * TAU;
      const [x, y] = [-60 + Math.cos(angle) * 27, -24 + Math.sin(angle) * 27];
      ctx.moveTo(x + 12, y);
      ctx.arc(x, y, 12, 0, TAU);
    }
    ctx.stroke();
    ctx.fillStyle = lerpColor(inks.body, inks.mark, 0.6);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-60, -24, 28, 0, TAU);
    ctx.fill();
    ctx.fillStyle = inks.body;
    ctx.beginPath();
    ctx.arc(-46, -46, 8, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    trace(ctx, [-44, -24, -50, -42, -66, -45, -80, -36, -94, -25, -99, -15, -92, -6, -76, -1, -56, -7], true);
    ctx.fill();
  } else if (name === 'whale') {
    // Water spout
    ctx.lineWidth = 3.2;
    ctx.beginPath();
    trace(ctx, [-52, -48, -54, -66, -68, -72, -76, -62], false);
    trace(ctx, [-52, -48, -49, -68, -36, -74, -28, -64], false);
    ctx.stroke();
  }
  ctx.lineWidth = 1.7;
  ctx.beginPath();
  for (const mark of creature.marks) trace(ctx, mark, false);
  ctx.stroke();
  ctx.fillStyle = inks.mark;
  ctx.beginPath();
  ctx.arc(creature.eye[0], creature.eye[1], 2.8, 0, TAU);
  ctx.fill();

  // Lines and stars, glowing
  const traceLines = () => {
    ctx.beginPath();
    for (const [a, b] of creature.lines) {
      const [ax, ay] = creature.stars[a];
      const [bx, by] = creature.stars[b];
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
    }
  };
  // On light paper the halo is a clearing in the tint, because dark ink cannot shine.
  const shines = contrastRatio(inks.star, '#000000') > contrastRatio(inks.body, '#000000');
  ctx.strokeStyle = shines ? inks.star : inks.bg;
  ctx.fillStyle = ctx.strokeStyle;
  for (const [width, alpha] of [[13, 0.14], [7.5, 0.2]] as const) {
    ctx.globalAlpha = Math.min(1, alpha * (0.35 + glow) * (shines ? 1 : 2.2));
    ctx.lineWidth = width * (0.35 + 0.8 * glow);
    traceLines();
    ctx.stroke();
    ctx.beginPath();
    for (const [x, y, size] of creature.stars) {
      const r = (5 + size * 3.4) * (0.45 + 0.75 * glow) * (width / 10);
      ctx.moveTo(x + r, y);
      ctx.arc(x, y, r, 0, TAU);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = inks.line;
  ctx.lineWidth = fine;
  traceLines();
  ctx.stroke();
  for (const [x, y, size] of creature.stars) {
    ctx.beginPath();
    if (size === 1) ctx.arc(x, y, 3.1, 0, TAU);
    else {
      traceSparkle(ctx, x, y, size === 3 ? 14 : 9.5, 4, 0.3);
      if (size === 3) traceSparkle(ctx, x, y, 8.6, 4, 0.42, Math.PI / 4);
    }
    ctx.strokeStyle = inks.body;
    ctx.lineWidth = 2.4;
    ctx.stroke();
    ctx.fillStyle = inks.star;
    ctx.fill();
  }
}

/** Small things between the figures: a ringed planet, a crescent moon, a comet or a sun. */
function drawWanderer(ctx: Ctx, random: Rand, color: string, other: string, bg: string) {
  const kind = random();
  const turn = (random() - 0.5) * 1.2;
  ctx.save();
  ctx.rotate(turn);
  ctx.lineCap = 'round';
  ctx.fillStyle = color;
  if (kind < 0.3) {
    ctx.strokeStyle = other;
    ctx.lineWidth = 0.13;
    ctx.beginPath();
    ctx.ellipse(0, 0, 1.0, 0.3, 0, 0, TAU);
    ctx.stroke();
    ctx.strokeStyle = bg;
    ctx.beginPath();
    ctx.arc(0, 0, 0.58, Math.PI, TAU);
    ctx.lineTo(0.58, 0.02);
    ctx.ellipse(0, 0, 0.58, 0.16, 0, 0, Math.PI);
    ctx.closePath();
    ctx.lineWidth = 0.14;
    ctx.stroke();
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, 0.58, 0.16 * Math.PI, 0.84 * Math.PI);
    ctx.closePath();
    ctx.fill();
  } else if (kind < 0.6) {
    ctx.beginPath();
    ctx.arc(0, 0, 0.78, 0.32 * Math.PI, 1.68 * Math.PI);
    ctx.arc(0.3, 0, 0.66, 1.62 * Math.PI, 0.38 * Math.PI, true);
    ctx.closePath();
    ctx.fill();
  } else if (kind < 0.82) {
    for (const [y, length, width] of [[-0.2, 0.95, 0.09], [0, 1.3, 0.13], [0.2, 0.85, 0.09]]) {
      ctx.strokeStyle = other;
      ctx.lineWidth = width;
      ctx.beginPath();
      ctx.moveTo(-0.45, y);
      ctx.lineTo(-0.45 + length, y * 2.1);
      ctx.stroke();
    }
    ctx.beginPath();
    traceSparkle(ctx, -0.52, 0, 0.55, 5, 0.5, -0.3);
    ctx.strokeStyle = bg;
    ctx.lineWidth = 0.14;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fill();
  } else {
    ctx.beginPath();
    traceSparkle(ctx, 0, 0, 1, 12, 0.62);
    ctx.fill();
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(0, 0, 0.5, 0, TAU);
    ctx.fill();
    ctx.fillStyle = other;
    ctx.beginPath();
    ctx.arc(0, 0, 0.38, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// scheme-mode: semantic — bg sky, tints for the drawn animals, the warmest strong foreground for stars
export const constellationCreatures: PatternGenerator = {
  name: 'constellation-creatures',
  displayName: 'Constellation Creatures',
  description:
    'An old star chart full of animals: glowing constellation lines and stars trace pale drawings of a bear, whale, swan, fox, hare and lion. Night sky, zodiac, astronomy map.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const figureSize = getParam(options, paramDefs, 'figureSize');
    const starDensity = getParam(options, paramDefs, 'starDensity');
    const lineGlow = getParam(options, paramDefs, 'lineGlow');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    const visible = fgColors.filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : fgColors;
    const ink = pool.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const warm = nearestHue(pool, 46);
    const bright = withoutColor(pool, ink);

    // ── Chart: rings and spokes around one pole
    const angle = whole() * TAU;
    const away = 0.75 + whole() * 0.7;
    const poleX = width / 2 + Math.cos(angle) * away * unit;
    const poleY = height / 2 + Math.sin(angle) * away * unit;
    const far = Math.hypot(Math.abs(poleX - width / 2) + width / 2, Math.abs(poleY - height / 2) + height / 2);
    const chart = lerpColor(bg, ink, 0.24);

    // A pale band of dust, repeated across the plane
    const tilt = angle + 0.7;
    const [ux, uy] = [Math.cos(tilt), Math.sin(tilt)];
    const bandGap = 1.7;
    const shift = whole();
    const phase = whole() * TAU;
    const dust = lerpColor(bg, nearestHue(bright, 250), 0.13);
    const reach = Math.hypot(width, height) / 2 / unit + 0.4;
    const curve = (t: number) => Math.sin(t * 1.9 + phase) * 0.14 + Math.sin(t * 4.3 + phase * 2) * 0.03;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    ctx.rotate(tilt);
    ctx.fillStyle = dust;
    for (let i = Math.floor(-reach / bandGap - shift) - 1; i <= reach / bandGap + 1; i++) {
      const middle = (i + shift) * bandGap;
      ctx.beginPath();
      const steps = Math.ceil(reach / 0.05);
      for (let s = -steps; s <= steps; s++) ctx.lineTo(s * 0.05, middle + curve(s * 0.05) - 0.15 - Math.sin(s * 0.17 + phase) * 0.03);
      for (let s = steps; s >= -steps; s--) ctx.lineTo(s * 0.05, middle + curve(s * 0.05) + 0.15 + Math.sin(s * 0.23 + phase) * 0.035);
      ctx.fill();
    }
    ctx.restore();
    const inBand = (x: number, y: number) => {
      const [dx, dy] = [(x - width / 2) / unit, (y - height / 2) / unit];
      const across = -dx * uy + dy * ux - curve(dx * ux + dy * uy);
      const row = across / bandGap - shift;
      return Math.abs(row - Math.round(row)) * bandGap < 0.13;
    };

    ctx.strokeStyle = chart;
    ctx.lineWidth = Math.max(0.8, 0.0042 * unit);
    const RING = 0.36;
    ctx.beginPath();
    for (let ring = 1; ring * RING * unit < far; ring++) {
      const r = ring * RING * unit;
      ctx.moveTo(poleX + r, poleY);
      ctx.arc(poleX, poleY, r, 0, TAU);
    }
    for (let spoke = 0; spoke < 24; spoke++) {
      const a = (spoke / 24) * TAU + phase;
      const from = spoke % 2 ? RING * 2 : RING;
      ctx.moveTo(poleX + Math.cos(a) * from * unit, poleY + Math.sin(a) * from * unit);
      ctx.lineTo(poleX + Math.cos(a) * far, poleY + Math.sin(a) * far);
    }
    ctx.stroke();
    // Every third ring carries a scale of ticks.
    ctx.beginPath();
    for (let ring = 2; ring * RING * unit < far; ring += 3) {
      const ticks = ring * 36;
      for (let i = 0; i < ticks; i++) {
        const a = (i / ticks) * TAU + phase;
        const [c, s] = [Math.cos(a), Math.sin(a)];
        const inner = ring * RING * unit;
        const outer = inner + (i % 6 === 0 ? 0.026 : 0.014) * unit;
        const [x, y] = [poleX + c * inner, poleY + s * inner];
        if (x < -unit * 0.1 || x > width + unit * 0.1 || y < -unit * 0.1 || y > height + unit * 0.1) continue;
        ctx.moveTo(x, y);
        ctx.lineTo(poleX + c * outer, poleY + s * outer);
      }
      const rim = (ring * RING + 0.026) * unit;
      ctx.moveTo(poleX + rim, poleY);
      ctx.arc(poleX, poleY, rim, 0, TAU);
    }
    ctx.stroke();

    // ── Free stars
    const starInk = contrastingColor(bg, [warm, ink], 2.6);
    const scatter = (tiers: { radius: number; jitter: number; fill: number }[], accept?: (x: number, y: number) => boolean) => {
      // Dots under a pixel would only turn the sky grey.
      const seen = tiers.filter((tier) => tier.radius * unit >= 1.1);
      for (const star of tossLayout(rand, { width, height, granularity, gap: 0.012, tiers: seen, accept })) {
        const pick = star.rand();
        const color = pick < 0.5 ? starInk : pick < 0.75 ? ink : bright[Math.floor(star.rand() * bright.length)];
        ctx.fillStyle = star.tier === 2 ? lerpColor(color, bg, 0.3) : color;
        ctx.beginPath();
        if (star.tier === 0) traceSparkle(ctx, star.x, star.y, star.r, 4, 0.26);
        else if (star.tier === 1) traceSparkle(ctx, star.x, star.y, star.r, 5, 0.45, star.rotation);
        else ctx.arc(star.x, star.y, star.r, 0, TAU);
        ctx.fill();
      }
    };
    scatter([
      { radius: 0.021, jitter: 0.2, fill: 0.075 * starDensity },
      { radius: 0.0105, jitter: 0.25, fill: 0.17 * starDensity },
      { radius: 0.0036, jitter: 0.4, fill: 0.27 * starDensity },
    ]);
    scatter(
      [
        { radius: 0.013, jitter: 0.2, fill: 0.12 * starDensity },
        { radius: 0.008, jitter: 0.25, fill: 0.25 * starDensity },
        { radius: 0.0033, jitter: 0.4, fill: 0.7 * starDensity },
      ],
      inBand,
    );

    // ── Figures
    const figures = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.015,
      tiers: [
        { radius: 0.28, jitter: 0.05 },
        { radius: 0.195, jitter: 0.08 },
        { radius: 0.13, jitter: 0.1 },
        { radius: 0.042, jitter: 0.2, fill: 0.5 },
      ],
    });
    const order = whole() * NAMES.length;
    for (const figure of figures) {
      const random = figure.rand;
      ctx.save();
      ctx.translate(figure.x, figure.y);
      const color = bright[Math.floor(random() * bright.length)];
      if (figure.tier === 3) {
        ctx.scale(figure.r * 0.82, figure.r * 0.82);
        const other = contrastingColor(color, [warm, ink, lerpColor(color, bg, 0.5)], 1.4);
        drawWanderer(ctx, random, color, other, bg);
        ctx.restore();
        continue;
      }
      const name = NAMES[Math.floor(random() * NAMES.length + order) % NAMES.length];
      const body = lerpColor(bg, color, 0.42);
      const [mx, my] = middleOf(CREATURES[name]);
      const scale = (figure.r * figureSize * 1.02) / 100;
      ctx.rotate((figure.rotation / TAU - 0.5) * 0.85);
      ctx.scale(random() < 0.5 ? -scale : scale, scale);
      ctx.translate(-mx, -my);
      drawFigure(
        ctx,
        name,
        { body, mark: lerpColor(bg, color, 0.8), line: contrastingColor(body, [ink], 1.5), star: contrastingColor(body, [warm, color, ink], 2.3), bg },
        lineGlow,
        Math.max(1.1 / scale, 1.5 + figure.tier * 0.35),
      );
      ctx.restore();
    }
  },
};
