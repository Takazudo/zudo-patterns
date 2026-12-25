import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import {
  contrastingColor,
  forkPlaces,
  nearestHue,
  pictureTest,
  tossLayout,
  traceClosedPath,
  withoutColor,
  type Point,
  type Rand,
} from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shellSize', label: 'Shell Size', min: 0.75, max: 1.2, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chambers', label: 'Chambers (few to many)', min: 0.6, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'pearl', label: 'Pearl Shine', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Dot = readonly [number, number];
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const rolls = (rand: Rand, count: number) => Array.from({ length: count }, rand);
const pick = <T,>(list: readonly T[], roll: number): T => list[Math.min(list.length - 1, Math.floor(roll * list.length))];
const range = (count: number) => Array.from({ length: count }, (_, i) => i);

interface Tones {
  /** Outside of the shell. */
  coat: string;
  coatDark: string;
  coatLight: string;
  /** Freshly cut edge. */
  cut: string;
  /** Inside of the chambers, from light to deep. */
  light: string;
  mid: string;
  deep: string;
  line: string;
  /** Tints that shimmer on mother-of-pearl. */
  sheen: string[];
  pearl: number;
}

function disc(ctx: Ctx, color: string, x: number, y: number, rx: number, ry = rx, turn = 0) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, turn, 0, TAU);
  ctx.fill();
}

/** A smooth line through `points`, added to the current path. */
function through(ctx: Ctx, points: readonly Dot[], begin: boolean) {
  points.forEach(([x, y], i) => {
    if (i === 0) {
      if (begin) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    } else {
      const [bx, by] = points[i - 1];
      ctx.quadraticCurveTo(bx, by, (bx + x) / 2, (by + y) / 2);
    }
  });
  ctx.lineTo(...points[points.length - 1]);
}

function fillLoop(ctx: Ctx, color: string | CanvasGradient, ...sides: (readonly Dot[])[]) {
  ctx.fillStyle = color;
  ctx.beginPath();
  sides.forEach((side, i) => through(ctx, side, i === 0));
  ctx.closePath();
  ctx.fill();
}

function strokeLine(ctx: Ctx, color: string, width: number, points: readonly Dot[]) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.beginPath();
  through(ctx, points, true);
  ctx.stroke();
}

// ── Coiled shells ───────────────────────────────────────────────────────────

interface Coil {
  /** Growth of the radius per full turn. */
  growth: number;
  turns: number;
  /** Angle between two chamber walls. */
  step: number;
  /** Length of the open living chamber, in radians. */
  living: number;
  /** How far the chamber walls bow back towards the centre of the spiral. */
  bow: number;
  /** Extra folds in a chamber wall. */
  folds: number;
  ribs: number;
}

/** A shell that winds up in one plane, sawn through the middle. It fits a circle of radius 1. */
function drawCoil(ctx: Ctx, tones: Tones, coil: Coil, line: number, roll: number) {
  const { growth, turns, step, living, bow, folds, ribs } = coil;
  const b = Math.log(growth) / TAU;
  const end = turns * TAU;
  // The spiral reaches further on the side of the opening, so its centre moves the other way.
  const scale = 1.94 / (1 + Math.exp(-b * Math.PI));
  const [centreX, centreY] = [(0.97 - scale) * Math.cos(end), (0.97 - scale) * Math.sin(end)];
  const radius = (angle: number) => (angle <= 0 ? 0 : Math.exp(b * (angle - end)) * scale);
  const at = (angle: number, r: number): Dot => [centreX + Math.cos(angle) * r, centreY + Math.sin(angle) * r];
  const wall = (angle: number) => radius(angle) * 0.045;
  const rib = (angle: number) => (ribs > 0 ? 1 + 0.03 * Math.abs(Math.sin((angle * ribs) / 2)) : 1);
  const outer = (from: number, to: number, count: number, inset = 0) =>
    range(count + 1).map((i) => {
      const angle = mix(from, to, i / count);
      return at(angle, radius(angle) * (inset === 0 ? rib(angle) : 1) - wall(angle) * inset);
    });

  // Whole outline: the last turn, closed by the lip of the opening.
  const lip = (s: number): Dot => {
    const angle = end - 0.2 * Math.sin(Math.PI * s ** 1.2) - 0.16 * s ** 3;
    return at(angle, mix(radius(end - TAU), radius(end), s));
  };
  const rim = outer(end - TAU, end - 0.16, ribs > 0 ? 150 : 72);
  fillLoop(ctx, tones.coat, rim, range(9).map((i) => lip(1 - i / 8)));
  strokeLine(ctx, tones.line, line, rim);
  if (ribs > 0) {
    ctx.strokeStyle = tones.coatDark;
    ctx.lineWidth = Math.max(line * 0.8, 0.012);
    ctx.beginPath();
    for (let angle = end - TAU; angle < end - 0.2; angle += TAU / ribs) {
      ctx.moveTo(...at(angle, radius(angle) * 1.0));
      ctx.lineTo(...at(angle - 0.03, radius(angle) * 0.93));
    }
    ctx.stroke();
  }
  // Cut face: a slightly smaller copy in the pale colour of the sawn wall.
  fillLoop(ctx, tones.cut, outer(end - TAU, end - 0.17, 72, ribs > 0 ? 1.1 : 0.62), range(9).map((i) => lip(0.96 - (i / 8) * 0.96)));

  const septum = (angle: number, reverse = false): Dot[] => {
    const inner = radius(angle - TAU) + wall(angle) * 0.35;
    const outside = radius(angle) - wall(angle) * (ribs > 0 ? 1.9 : 1.35);
    const points = range(11).map((i) => {
      const s = i / 10;
      const back = bow * Math.sin(Math.PI * s ** 0.85) + folds * 0.055 * Math.sin(s * Math.PI * folds * 2);
      return at(angle - back + 0.12 * s, mix(inner, outside, s));
    });
    return reverse ? points.reverse() : points;
  };
  const cavity = (from: number, to: number, color: string | CanvasGradient, last?: Dot[]) => {
    const count = Math.max(2, Math.ceil((to - from) / 0.12));
    const outside = range(count + 1).map((i) => {
      const angle = mix(from, to, i / count) + 0.12;
      const own = mix(from, to, i / count);
      return at(angle, radius(own) - wall(own) * (ribs > 0 ? 1.9 : 1.35));
    });
    const inside = range(count + 1).map((i) => {
      const own = mix(to, from, i / count);
      return at(own, radius(own - TAU) + wall(own) * 0.35);
    });
    fillLoop(ctx, color, septum(from), outside, last ?? septum(to, true), inside);
  };
  // Chambers from the inside out. They get deeper in tone towards their older wall.
  const body = end - living;
  const count = Math.floor((body - TAU * 0.2) / step);
  for (let k = count; k >= 0; k--) {
    const to = body - k * step;
    const from = to - step;
    if (from <= 0.3 || radius(to) * step < line * 1.6) continue;
    const middle = (angle: number) => at(angle - bow * 0.8, (radius(angle) + radius(angle - TAU)) / 2);
    const gradient = ctx.createLinearGradient(...middle(from), ...middle(to + bow * 0.3));
    const tint = folds > 0 ? pick(tones.sheen, ((k * 0.37 + roll) % 1)) : tones.mid;
    gradient.addColorStop(0, tones.deep);
    gradient.addColorStop(0.5, folds > 0 ? lerpColor(tones.mid, tint, 0.55) : tones.mid);
    gradient.addColorStop(1, tones.light);
    // The gap between two cavities is the wall itself, in the cut colour.
    const gap = Math.min(step * 0.24, (line * 0.9) / Math.max(radius(to), 1e-3) + step * 0.09);
    cavity(from + gap / 2, to - gap / 2, gradient);
  }
  // The large living chamber, open at its end, with bands of pearl.
  const start = body + step * 0.06;
  const gradient = ctx.createLinearGradient(...at(start, radius(start) * 0.7), ...at(end, radius(end) * 0.75));
  gradient.addColorStop(0, tones.deep);
  gradient.addColorStop(0.45, tones.mid);
  gradient.addColorStop(1, tones.light);
  cavity(start, end - 0.3, gradient, range(11).map((i) => {
    const s = 1 - i / 10;
    const [x, y] = lip(mix(0.03, 0.95, s));
    const [cx, cy] = at(end - 1, radius(end) * 0.7);
    return [mix(x, cx, 0.02), mix(y, cy, 0.02)];
  }));
  tones.sheen.slice(0, 3).forEach((tint, i) => {
    const s = 0.24 + i * 0.23;
    const ribbon = (shift: number) =>
      range(15).map((j) => {
        const t = j / 14;
        const angle = mix(start + 0.14, end - 0.38 - i * 0.1, t);
        const lane = s + shift * Math.sin(Math.PI * t) + 0.03 * Math.sin(t * 7 + i * 2);
        return at(angle, mix(radius(angle - TAU), radius(angle), lane));
      });
    fillLoop(ctx, withAlpha(tint, 0.16 + 0.5 * tones.pearl), ribbon(-0.045 - 0.04 * tones.pearl), ribbon(0.045 + 0.04 * tones.pearl).reverse());
  });
  if (folds === 0) {
    // A thin tube runs through all the chambers.
    const tube = range(64).map((i) => {
      const angle = mix(TAU * 0.9, body, i / 63);
      return at(angle - bow * 0.7, mix(radius(angle - TAU), radius(angle), 0.46));
    });
    strokeLine(ctx, withAlpha(tones.cut, 0.85), Math.max(line * 0.7, 0.012), tube);
  }
}

// ── Shells that climb round an axis ─────────────────────────────────────────

interface Spire {
  /** Half turns, counted from the opening up to the tip. */
  halves: number;
  /** Size of each half turn compared with the one below it. */
  shrink: number;
  /** Distance of a tube section from the axis, its half width and half height, for the lowest half turn. */
  out: number;
  wide: number;
  high: number;
  /** Sections lean by this angle. */
  slant: number;
  /** Drop of the lowest section's tail, for shells with a spout. */
  spout: number;
}

/** A tower shell sawn from tip to foot. The tip points up, and the shell fits a circle of radius 1. */
function drawSpire(ctx: Ctx, tones: Tones, spire: Spire, line: number) {
  const { halves, shrink, out, wide, high, slant, spout } = spire;
  const sections = range(halves).map((i) => {
    const size = shrink ** i;
    return { side: i % 2 === 0 ? 1 : -1, x: (i % 2 === 0 ? 1 : -1) * out * size, size, drop: 1 - size };
  });
  // The climb per half turn follows from the size, so the tower keeps its angle.
  const climb = high * 1.02;
  const tall = climb / (1 - shrink) + high * 1.1 + spout;
  const top = -tall / 2;
  const footY = tall / 2 - spout - high * 1.02;
  const y = (i: number) => footY - (climb * (1 - shrink ** i)) / (1 - shrink);
  // Outline: a bulge for every half turn and a notch where two turns meet.
  const flank = (side: 1 | -1): Point[] => {
    const points: Point[] = [];
    for (let i = side > 0 ? 0 : 1; i < halves; i += 2) {
      const [size, above] = [shrink ** i, shrink ** (i + 1)];
      points.push({ x: side * (out + wide * 1.02) * size, y: y(i) + high * 0.3 * size });
      points.push({ x: side * (out + wide * 0.93) * size, y: y(i) - high * 0.5 * size });
      points.push({ x: side * (out + wide * 0.6) * above, y: y(i + 1) + high * 0.08 * above });
    }
    return points;
  };
  const belly = out + wide;
  const foot: Point[] =
    spout > 0.1
      ? [
          { x: -belly * shrink * 0.9, y: footY + high * 0.35 },
          { x: -belly * 0.42, y: footY + high + spout * 0.2 },
          { x: -belly * 0.17, y: tall / 2 - spout * 0.22 },
          { x: -belly * 0.12, y: tall / 2 },
          { x: belly * 0.16, y: tall / 2 + 0.01 },
          { x: belly * 0.3, y: tall / 2 - spout * 0.35 },
          { x: belly * 0.72, y: footY + high * 1.02 },
        ]
      : [
          { x: -belly * shrink * 0.86, y: footY + high * 0.5 },
          { x: -belly * 0.4, y: footY + high * 0.98 },
          { x: belly * 0.3, y: footY + high * 1.12 },
          { x: belly * 0.82, y: footY + high * 0.86 },
        ];
  const outline = [...flank(-1).reverse(), ...foot, ...flank(1), { x: 0, y: top }];
  const layer = (color: string, grow: number) => {
    ctx.beginPath();
    traceClosedPath(ctx, outline);
    ctx.fillStyle = color;
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = grow * 2;
    ctx.stroke();
  };
  layer(tones.line, 0.034 + line);
  layer(tones.coat, 0.034);
  layer(tones.cut, 0.004);

  // The column in the middle.
  const column = range(halves * 4 + 1).map((i): Dot => {
    const t = i / 4;
    return [Math.sin(t * Math.PI) * -out * 0.13 * shrink ** t, y(t)];
  });
  strokeLine(ctx, tones.coatLight, Math.max(line, 0.035), column);

  sections.forEach(({ side, x, size }, i) => {
    if (wide * size < line * 1.4) return;
    ctx.save();
    ctx.translate(x, y(i));
    ctx.scale(side * size, size);
    ctx.rotate(slant);
    const [w, h] = [wide * 0.99, high * 0.95];
    // The opening of a shell with a spout reaches down into it.
    const drop = i === 0 && spout > 0.1 ? spout * 0.62 : 0;
    // Rounded outside, narrower towards the axis.
    const hollow = () => {
      ctx.beginPath();
      ctx.moveTo(-w * 0.98, h * 0.12);
      ctx.bezierCurveTo(-w * 0.85, -h * 0.75, -w * 0.2, -h * 1.05, w * 0.3, -h * 0.98);
      ctx.bezierCurveTo(w * 0.85, -h * 0.85, w * 1.05, -h * 0.2, w * 0.96, h * 0.32);
      ctx.bezierCurveTo(w * 0.8, h * 1.02 + drop, -w * 0.1 - drop * 0.2, h * 1.1 + drop, -w * 0.55 - drop * 0.3, h * 0.78 + drop * 0.9);
      ctx.quadraticCurveTo(-w * 1.0 + drop * 0.2, h * 0.55, -w * 0.98, h * 0.12);
      ctx.closePath();
    };
    hollow();
    const gradient = ctx.createLinearGradient(-w * 0.7, -h * 0.8, w * 0.6, h * 0.9);
    gradient.addColorStop(0, tones.deep);
    gradient.addColorStop(0.5, tones.mid);
    gradient.addColorStop(1, tones.light);
    ctx.strokeStyle = tones.coatLight;
    ctx.lineWidth = Math.max(line, 0.05) / size ** 0.4;
    ctx.stroke();
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (wide * size > line * 5) {
      tones.sheen.slice(0, 2).forEach((tint, k) => {
        ctx.strokeStyle = withAlpha(tint, 0.15 + 0.5 * tones.pearl);
        ctx.lineWidth = h * (0.1 + 0.12 * tones.pearl);
        ctx.beginPath();
        ctx.moveTo(-w * 0.6, h * (0.75 + k * 0.2));
        ctx.quadraticCurveTo(w * (0.75 - k * 0.3), h * (0.95 - k * 0.45), w * (0.78 - k * 0.24), -h * 0.6);
        ctx.stroke();
      });
    }
    ctx.restore();
    ctx.restore();
  });
}

/** A cone shell sawn lengthwise: thin walls wrapped round each other like a paper bag. */
function drawCone(ctx: Ctx, tones: Tones, line: number, walls: number) {
  const outline = (grow: number) => {
    const g = grow;
    ctx.beginPath();
    ctx.moveTo(0, -0.98 - g);
    ctx.quadraticCurveTo(0.12, -0.8 - g, 0.44 + g, -0.66 - g);
    ctx.quadraticCurveTo(0.6 + g, -0.58 - g, 0.56 + g, -0.42);
    ctx.quadraticCurveTo(0.4 + g, 0.3, 0.13 + g, 0.96 + g);
    ctx.quadraticCurveTo(0, 1.03 + g, -0.12 - g, 0.94 + g);
    ctx.quadraticCurveTo(-0.42 - g, 0.3, -0.56 - g, -0.42);
    ctx.quadraticCurveTo(-0.6 - g, -0.58 - g, -0.44 - g, -0.66 - g);
    ctx.quadraticCurveTo(-0.12, -0.8 - g, 0, -0.98 - g);
    ctx.closePath();
  };
  outline(0.03);
  ctx.fillStyle = tones.coat;
  ctx.fill();
  ctx.strokeStyle = tones.line;
  ctx.lineWidth = line;
  ctx.stroke();
  outline(-0.022);
  ctx.fillStyle = tones.cut;
  ctx.fill();
  ctx.save();
  ctx.clip();
  // Long narrow rooms on both sides of the axis, the oldest ones innermost.
  for (const side of [1, -1]) {
    for (let k = 0; k < walls; k++) {
      const near = (k + (side > 0 ? 0 : 0.5)) / walls;
      const [a, c] = [near * 0.94, near * 0.94 + 0.62 / walls];
      const top = mix(-0.84, -0.6, (a + c) / 2);
      const edge = (s: number): Dot[] =>
        range(9).map((i) => {
          const t = i / 8;
          return [side * (0.05 + s * mix(0.5, 0.06, t ** 0.9)), mix(top, 0.62 + 0.28 * near, t)];
        });
      const gradient = ctx.createLinearGradient(0, top, 0, 0.8);
      gradient.addColorStop(0, tones.light);
      gradient.addColorStop(0.4, tones.mid);
      gradient.addColorStop(1, tones.deep);
      const inner = edge(a);
      const outside = edge(c);
      ctx.fillStyle = gradient;
      ctx.beginPath();
      through(ctx, inner, true);
      through(ctx, outside.reverse(), false);
      ctx.quadraticCurveTo(side * (0.05 + ((a + c) / 2) * 0.5), top - 0.055, inner[0][0], inner[0][1]);
      ctx.fill();
      if (k === walls - 1 || k === walls - 2) {
        const lane = edge(mix(a, c, 0.62)).slice(1, 7);
        ctx.lineCap = 'round';
        strokeLine(ctx, withAlpha(tones.sheen[k % tones.sheen.length], 0.2 + 0.6 * tones.pearl), 0.018 + 0.03 * tones.pearl, lane);
      }
    }
  }
  ctx.restore();
}

// ── Whole little shells ─────────────────────────────────────────────────────

type Small = (ctx: Ctx, tones: Tones, line: number) => void;

const scallop: Small = (ctx, tones, line) => {
  const ribs = 9;
  const at = (s: number, r: number): Dot => [Math.sin(s * 1.12) * r, 0.62 - Math.cos(s * 1.12) * r];
  for (const side of [1, -1]) {
    ctx.fillStyle = tones.coatDark;
    ctx.beginPath();
    ctx.moveTo(0, 0.52);
    ctx.lineTo(side * 0.42, 0.5);
    ctx.lineTo(side * 0.34, 0.78);
    ctx.lineTo(0, 0.76);
    ctx.fill();
  }
  ctx.fillStyle = tones.coat;
  ctx.strokeStyle = tones.line;
  ctx.lineWidth = line;
  ctx.beginPath();
  ctx.moveTo(0, 0.74);
  for (let i = 0; i < ribs; i++) {
    const [a, b] = [(i / ribs) * 2 - 1, ((i + 1) / ribs) * 2 - 1];
    const reach = (s: number) => 1.5 - 0.22 * s * s;
    ctx.lineTo(...at(a, reach(a)));
    ctx.quadraticCurveTo(...at((a + b) / 2, reach((a + b) / 2) * 1.09), ...at(b, reach(b)));
  }
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  for (let i = 0; i < ribs; i++) {
    const s = ((i + 0.5) / ribs) * 2 - 1;
    fillLoop(ctx, tones.coatLight, [at(s, 0.2), at(s - 0.055, 1.38 - 0.2 * s * s), at(s + 0.055, 1.38 - 0.2 * s * s)]);
  }
  ctx.strokeStyle = withAlpha(tones.coatDark, 0.75);
  ctx.lineWidth = Math.max(line, 0.05);
  for (const r of [0.75, 1.12]) {
    ctx.beginPath();
    through(ctx, range(15).map((i) => at((i / 14) * 1.9 - 0.95, r)), true);
    ctx.stroke();
  }
};

const cowrie: Small = (ctx, tones, line) => {
  disc(ctx, tones.line, 0, 0, 0.66 + line, 0.94 + line);
  disc(ctx, tones.coat, 0, 0, 0.66, 0.94);
  disc(ctx, tones.cut, 0.02, 0.02, 0.5, 0.8);
  ctx.strokeStyle = tones.coatDark;
  ctx.lineCap = 'round';
  ctx.lineWidth = Math.max(line, 0.055);
  ctx.beginPath();
  for (let i = 0; i < 9; i++) {
    const y = -0.56 + i * 0.14;
    const x = 0.07 * Math.sin(i * 0.5);
    ctx.moveTo(x - 0.24, y - 0.03);
    ctx.lineTo(x + 0.24, y + 0.03);
  }
  ctx.stroke();
  strokeLine(ctx, tones.line, 0.13, [[0.02, -0.66], [0.08, -0.3], [0.07, 0.15], [-0.03, 0.68]]);
};

const auger: Small = (ctx, tones, line) => {
  const whorls = 7;
  const [top, foot] = [-1, 0.86];
  ctx.fillStyle = tones.coat;
  ctx.strokeStyle = tones.line;
  ctx.lineWidth = line;
  for (let i = 0; i < whorls; i++) {
    const [a, b] = [(i / whorls) ** 1.25, ((i + 1) / whorls) ** 1.25];
    const [ya, yb] = [mix(top, foot, a), mix(top, foot, b)];
    const [wa, wb] = [a * 0.36 + 0.015, b * 0.36 + 0.015];
    ctx.fillStyle = i % 2 === 0 ? tones.coat : tones.coatLight;
    ctx.beginPath();
    ctx.moveTo(-wa, ya + 0.03);
    ctx.quadraticCurveTo(-wb * 1.16, (ya + yb) / 2, -wb, yb + 0.06);
    ctx.quadraticCurveTo(0, yb + 0.13, wb, yb - 0.02);
    ctx.quadraticCurveTo(wb * 1.16, (ya + yb) / 2 - 0.04, wa, ya - 0.05);
    ctx.quadraticCurveTo(0, ya + 0.06, -wa, ya + 0.03);
    ctx.fill();
    ctx.stroke();
    if (i > 1) {
      ctx.fillStyle = tones.coatDark;
      for (const x of [-0.55, 0, 0.55]) disc(ctx, tones.coatDark, x * wb, (ya + yb) / 2 + 0.03 - x * 0.05, wb * 0.13, wb * 0.2, 0.2);
    }
  }
  disc(ctx, tones.deep, 0.14, 0.86, 0.13, 0.17, 0.5);
};

const clam: Small = (ctx, tones, line) => {
  const shape = (k: number): Dot[] =>
    range(25).map((i) => {
      const a = (i / 24) * TAU - Math.PI / 2;
      return [Math.cos(a) * 0.96 * k + 0.06 * (1 - k), 0.62 * (1 - k) * -1 + (Math.sin(a) * (Math.sin(a) < 0 ? 0.62 : 0.72) + 0.05) * k];
    });
  [1, 0.8, 0.6, 0.41, 0.22].forEach((k, i) => {
    fillLoop(ctx, [tones.coat, tones.coatLight, tones.coat, tones.coatLight, tones.coatDark][i], shape(k));
    if (i > 0) return;
    ctx.strokeStyle = tones.line;
    ctx.lineWidth = line;
    ctx.stroke();
  });
};

const sandDollar: Small = (ctx, tones, line) => {
  disc(ctx, tones.line, 0, 0, 0.9 + line);
  disc(ctx, tones.coatLight, 0, 0, 0.9);
  for (let i = 0; i < 5; i++) {
    ctx.save();
    ctx.rotate((i / 5) * TAU);
    disc(ctx, tones.coat, 0, -0.42, 0.13, 0.28);
    disc(ctx, tones.coatLight, 0, -0.42, 0.055, 0.2);
    disc(ctx, tones.coatDark, 0, 0.74, 0.04, 0.09);
    ctx.restore();
  }
  disc(ctx, tones.coatDark, 0, 0, 0.07);
};

const starfish: Small = (ctx, tones, line) => {
  ctx.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    const [tip, dip] = [a, a + TAU / 10];
    const p = (angle: number, r: number): Dot => [Math.cos(angle) * r, Math.sin(angle) * r];
    if (i === 0) ctx.moveTo(...p(a - TAU / 10, 0.4));
    ctx.quadraticCurveTo(...p(tip - 0.2, 0.72), ...p(tip - 0.07, 1));
    ctx.quadraticCurveTo(...p(tip, 1.08), ...p(tip + 0.07, 1));
    ctx.quadraticCurveTo(...p(tip + 0.2, 0.72), ...p(dip, 0.4));
  }
  ctx.closePath();
  ctx.fillStyle = tones.coat;
  ctx.fill();
  ctx.strokeStyle = tones.line;
  ctx.lineWidth = line;
  ctx.lineJoin = 'round';
  ctx.stroke();
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * TAU - Math.PI / 2;
    for (const r of [0.2, 0.42, 0.62, 0.8]) disc(ctx, tones.coatLight, Math.cos(a) * r, Math.sin(a) * r, 0.075 - r * 0.045);
  }
  disc(ctx, tones.coatLight, 0, 0, 0.07);
};

const SMALL: readonly Small[] = [scallop, cowrie, auger, clam, sandDollar, scallop, starfish];

// scheme-mode: semantic — bg is the sand; foregrounds paint the shells, the lightest colour the sawn edges
export const nautilusShellCutaways: PatternGenerator = {
  name: 'nautilus-shell-cutaways',
  displayName: 'Nautilus Shell Cutaways',
  description:
    'Sea shells sawn in half show pearly spiral chambers: nautilus, ammonite, turret, whelk, top and cone shells lie on rippled sand between small scallops, cowries and starfish. Beach, ocean, fossil, collection.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shellSize = getParam(options, paramDefs, 'shellSize');
    const chambers = getParam(options, paramDefs, 'chambers');
    const pearl = getParam(options, paramDefs, 'pearl');
    const granularity = getParam(options, paramDefs, 'granularity');
    const unit = Math.min(width, height) / granularity;

    // ── Colours ──
    const byLight = [bg, ...fgColors].sort((p, q) => contrastRatio(q, '#000000') - contrastRatio(p, '#000000'));
    const [pale, ink] = [byLight[0], byLight[byLight.length - 1]];
    const found = withoutColor(withoutColor(byLight, ink), pale);
    const colors = found.some((color) => color !== pale) ? found : [0.35, 0.5, 0.65].map((t) => lerpColor(ink, pale, t));
    const sandTone = lerpColor(nearestHue(colors, 38), pale, 0.2);
    const line = lerpColor(ink, colors[0], 0.12);
    const tonesFor = (roll: number, other: number): Tones => {
      const coat = contrastingColor(bg, [pick(colors, roll), ...colors, ink], 1.5);
      const inside = pick(colors, other);
      const start = Math.floor(other * colors.length);
      return {
        coat,
        coatDark: lerpColor(coat, ink, 0.45),
        coatLight: lerpColor(coat, pale, 0.55),
        cut: lerpColor(pale, coat, 0.06),
        light: lerpColor(inside, pale, 0.72),
        mid: lerpColor(lerpColor(inside, coat, 0.25), pale, 0.22),
        deep: lerpColor(inside, ink, 0.62),
        line,
        sheen: range(3).map((i) => lerpColor(colors[(start + 1 + i * 2) % colors.length], pale, 0.35)),
        pearl,
      };
    };

    // ── Sand ──
    const place = forkPlaces(rand);
    const wave = rolls(place(0), 6);
    const pitch = 0.075 * unit;
    const spin = (wave[0] - 0.5) * 0.7;
    const half = Math.hypot(width, height) / 2;
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(spin);
    ctx.lineCap = 'round';
    const rows = Math.ceil(half / pitch) + 1;
    const step = Math.max(4, unit * 0.035);
    const columns = Math.ceil(half / step);
    const visible = pictureTest({ width, height }, { unit: 1, angle: spin });
    for (let row = -rows; row <= rows; row++) {
      const [thick, tone] = rolls(place(1, row), 2);
      const y = (x: number, shift: number) =>
        row * pitch + shift +
        Math.sin((x / unit) * 5.2 + wave[1] * TAU + row * 0.16) * pitch * 0.55 +
        Math.sin((x / unit) * 11.7 + wave[2] * TAU + row * 0.5) * pitch * 0.2;
      const body = (x: number) => pitch * mix(0.12, 0.3, thick) * (0.6 + 0.4 * Math.sin((x / unit) * 3.1 + row * 1.7));
      const points = range(columns * 2 + 1)
        .map((i) => (i - columns) * step)
        .filter((x) => visible(x, row * pitch, pitch + step * 1.5));
      if (points.length < 2) continue;
      fillLoop(
        ctx,
        lerpColor(bg, sandTone, mix(0.1, 0.24, tone) * (bg === ink ? 0.6 : 1)),
        points.map((x): Dot => [x, y(x, -body(x))]),
        points.map((x): Dot => [x, y(x, body(x))]).reverse(),
      );
    }
    ctx.restore();

    const items = tossLayout(rand, {
      width,
      height,
      granularity,
      gap: 0.016,
      tiers: [
        { radius: 0.27, jitter: 0.12 },
        { radius: 0.15, jitter: 0.14 },
        { radius: 0.062, jitter: 0.2 },
        { radius: 0.011, jitter: 0.5, fill: 0.5 },
      ].filter(({ radius }) => radius * unit > 0.9),
    });
    const shade = lerpColor(bg, ink, 0.24);
    /** A copy of a shell in one flat tone is its shadow. */
    const shadow: Tones = { coat: shade, coatDark: shade, coatLight: shade, cut: shade, light: shade, mid: shade, deep: shade, line: shade, sheen: [shade, shade, shade], pearl: 1 };
    for (const { x, y, r, rotation, tier, rand: own } of items) {
      const [kind, coat, inside, flip, extra] = rolls(own, 5);
      const paints = tonesFor(coat, (inside * 0.8 + coat + 0.15) % 1);
      if (tier === 3) {
        if (r > 1.2) disc(ctx, kind < 0.72 ? lerpColor(bg, sandTone, 0.55) : paints.coat, x, y, r, r * mix(0.7, 1, extra), rotation);
        continue;
      }
      const size = r * (tier === 2 ? 1 : 1.1 * shellSize);
      const thin = Math.max(0.9, size * 0.012) / size;
      const paint = (tones: Tones) => {
        if (tier === 2) SMALL[Math.floor(kind * SMALL.length)](ctx, tones, thin);
        else if (kind < 0.34) {
          drawCoil(ctx, tones, { growth: 3.1, turns: 2.6, step: 0.36 / chambers, living: 1.95, bow: 0.3, folds: 0, ribs: 0 }, thin, extra);
        } else if (kind < 0.52) {
          drawCoil(ctx, tones, { growth: 1.95, turns: 4.3, step: 0.27 / chambers, living: 2.3, bow: 0.1, folds: 1, ribs: 34 }, thin, extra);
        } else if (kind < 0.66) {
          drawSpire(ctx, tones, { halves: Math.round(12 * mix(0.75, 1.1, (chambers - 0.6) / 0.9)), shrink: 0.835, out: 0.2, wide: 0.165, high: 0.155, slant: 0.24, spout: 0.03 }, thin);
        } else if (kind < 0.8) {
          drawSpire(ctx, tones, { halves: Math.round(7 * mix(0.8, 1.2, (chambers - 0.6) / 0.9)), shrink: 0.69, out: 0.36, wide: 0.31, high: 0.27, slant: 0.38, spout: 0.5 }, thin);
        } else if (kind < 0.9) {
          drawSpire(ctx, tones, { halves: Math.round(8 * mix(0.8, 1.2, (chambers - 0.6) / 0.9)), shrink: 0.76, out: 0.5, wide: 0.39, high: 0.23, slant: 0.16, spout: 0 }, thin);
        } else {
          drawCone(ctx, tones, thin, Math.round(mix(3, 6, (chambers - 0.6) / 0.9)));
        }
      };
      for (const [colors, shift] of [[shadow, 1], [paints, 0]] as const) {
        ctx.save();
        ctx.translate(x + shift * size * 0.05, y + shift * size * 0.075);
        ctx.rotate(rotation);
        ctx.scale(flip < 0.5 ? size : -size, size);
        ctx.lineJoin = 'round';
        paint(colors);
        ctx.restore();
      }
    }
  },
};
