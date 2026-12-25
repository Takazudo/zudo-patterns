import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, hasWarmth, nearestHue, tossLayout, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'bubbleSize', label: 'Dream Bubble Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'dreamMix', label: 'Dream Mix (few dreams to all, with visitors)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'night', label: 'Night (dusk to deep night)', min: 0, max: 1, step: 0.05, defaultValue: 0.8 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
const SKIN = ['#f3c9a5', '#dba178', '#b07448', '#74492d'];
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  for (const [, name, rest] of text.matchAll(/([A-Z])([^A-Z]*)/g)) {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'M') ctx.moveTo(n[0], n[1]);
    else if (name === 'L') for (let i = 0; i < n.length; i += 2) ctx.lineTo(n[i], n[i + 1]);
    else if (name === 'Q') for (let i = 0; i < n.length; i += 4) ctx.quadraticCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3]);
    else if (name === 'C') for (let i = 0; i < n.length; i += 6) ctx.bezierCurveTo(n[i], n[i + 1], n[i + 2], n[i + 3], n[i + 4], n[i + 5]);
    else if (name === 'Z') ctx.closePath();
    else if (name === 'R') {
      ctx.moveTo(n[0], n[1]);
      ctx.roundRect(n[0], n[1], n[2], n[3], n[4] ?? 0);
    } else if (name === 'E') {
      const turn = n[4] ?? 0;
      ctx.moveTo(n[0] + Math.cos(turn) * n[2], n[1] + Math.sin(turn) * n[2]);
      ctx.ellipse(n[0], n[1], n[2], n[3], turn, 0, TAU);
    } else {
      const count = n.length / 2;
      const closed = name === 'O';
      const at = (i: number) => (closed ? (i + count) % count : Math.max(0, Math.min(count - 1, i))) * 2;
      ctx.moveTo(n[0], n[1]);
      for (let i = 0; i < (closed ? count : count - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        ctx.bezierCurveTo(
          n[b] + (n[c] - n[a]) / 6, n[b + 1] + (n[c + 1] - n[a + 1]) / 6,
          n[c] - (n[d] - n[b]) / 6, n[c + 1] - (n[d + 1] - n[b + 1]) / 6,
          n[c], n[c + 1],
        );
      }
      if (closed) ctx.closePath();
    }
  }
}

/** Draws in a motif's own units: about 100 from its centre to its edge. */
class Pen {
  /** Leave out what would be smaller than a pixel or two */
  readonly plain: boolean;
  private readonly thin: number;

  constructor(readonly ctx: Ctx, pixels: number, readonly gap: string) {
    this.plain = pixels < 0.62;
    this.thin = 1 / pixels;
  }
  fill(color: string, path: string) {
    this.ctx.fillStyle = color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string) {
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = Math.max(width, this.thin);
    this.ctx.lineCap = 'round';
    this.ctx.lineJoin = 'round';
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.stroke();
  }
  /** A shape with a thin line in the colour behind it, so it stands apart from its neighbours */
  cut(color: string, path: string, width = 3) {
    this.line(this.gap, width, path);
    this.fill(color, path);
  }
  /** A round-ended line with the same kind of gap */
  limb(color: string, width: number, path: string) {
    this.line(this.gap, width + 3, path);
    this.line(color, width, path);
  }
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  at(x: number, y: number, scale: number, turn: number, draw: () => void) {
    this.ctx.save();
    this.ctx.translate(x, y);
    this.ctx.rotate(turn);
    this.ctx.scale(scale, scale);
    draw();
    this.ctx.restore();
  }
}

const starPath = (x: number, y: number, r: number, points = 5, inner = 0.45, turn = -Math.PI / 2) => {
  const corners = Array.from({ length: points * 2 }, (_, i) => {
    const a = turn + (i / (points * 2)) * TAU;
    const d = i % 2 ? r * inner : r;
    return `${(x + Math.cos(a) * d).toFixed(2)} ${(y + Math.sin(a) * d).toFixed(2)}`;
  });
  return `M${corners[0]}L${corners.slice(1).join(' ')}Z`;
};
/** Four-pointed twinkle with hollow sides */
const twinkle = (x: number, y: number, r: number) =>
  `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;
const puff = (x: number, y: number, s: number) =>
  `M${x - 13 * s} ${y}C${x - 19 * s} ${y} ${x - 18 * s} ${y - 9 * s} ${x - 11 * s} ${y - 8 * s}C${x - 9 * s} ${y - 17 * s} ${x + 4 * s} ${y - 17 * s} ${x + 5 * s} ${y - 9 * s}C${x + 13 * s} ${y - 12 * s} ${x + 19 * s} ${y} ${x + 11 * s} ${y}Z`;

// ── Dreams. The picture shows about 150 x 92 units around the origin. ───────

interface DreamColors {
  sky: string;
  light: string;
  ink: string;
  /** Bright colours that stand out from the dream's own sky */
  a: string;
  b: string;
  c: string;
  skin: string;
}
type Dream = (pen: Pen, colors: DreamColors) => void;

const whale: Dream = (pen, { light, ink, a, b, c }) => {
  pen.fill(light, `${puff(-54, 30, 1.25)}${puff(52, 34, 1.1)}${puff(44, -22, 0.6)}`);
  pen.fill(c, `${starPath(-56, -14, 6)}${starPath(22, -36, 4)}${starPath(60, 6, 4)}`);
  const body = 'M-46 6C-47 -16 -30 -27 -8 -26C15 -25 28 -8 43 -10C46 -17 42 -26 34 -32C46 -34 54 -29 55 -22C60 -29 69 -31 77 -27C73 -18 65 -9 56 -6C49 16 24 28 -8 28C-34 28 -45 20 -46 6Z';
  pen.cut(a, body, 4);
  pen.inside(body, () => {
    pen.fill(light, 'M-50 8C-34 15 -14 15 2 11C10 20 4 30 -8 34L-50 34Z');
    pen.line(a, 1.6, 'M-38 14Q-36 22 -32 30M-27 16Q-26 23 -22 30M-16 16Q-15 23 -12 30M-5 15Q-4 22 -3 30');
  });
  pen.cut(b, 'M2 12C0 24 8 38 22 42C25 30 20 16 12 9Z', 2.4);
  pen.fill(ink, 'E-29 1 3 3.6');
  pen.line(ink, 1.8, 'M-45 9Q-34 14 -22 11');
  pen.line(light, 3, 'M-14 -28C-14 -36 -20 -42 -27 -38M-14 -28C-14 -38 -6 -43 -1 -37');
};

const cakeTower: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.fill(lerpColor(sky, light, 0.35), 'E0 40 62 9');
  pen.cut(light, 'E0 36 46 6');
  const tiers: [number, number, number, string][] = [[36, 14, 22, a], [26, -7, 21, b], [16, -26, 19, a]];
  for (const [w, y, h, color] of tiers) {
    pen.cut(color, `R${-w} ${y} ${w * 2} ${h} 3`);
    const n = Math.round(w / 5);
    const step = (w * 2) / n;
    let drip = `M${-w} ${y + 3}`;
    for (let i = 0; i < n; i++) {
      const deep = y + (i % 2 ? 7 : 12);
      drip += `C${-w + i * step} ${deep + 3} ${-w + (i + 1) * step} ${deep + 3} ${-w + (i + 1) * step} ${y + 6}`;
    }
    pen.fill(light, `${drip}L${w} ${y + 2}Q${w} ${y - 2} ${w - 4} ${y - 2}L${-w + 4} ${y - 2}Q${-w} ${y - 2} ${-w} ${y + 3}Z`);
    if (!pen.plain) for (let i = 0; i < n - 1; i++) pen.fill(c, `E${-w + (i + 1) * step} ${y + h - 4} 1.7 1.7`);
  }
  for (const [x, y] of [[-28, 10], [28, 10], [-19, -11], [19, -11]]) {
    pen.fill(c, `E${x} ${y} 4.4 4.4`);
    pen.line(ink, 1, `M${x} ${y - 4}Q${x + 1} ${y - 9} ${x + 5} ${y - 10}`);
  }
  for (const x of [-9, 0, 9]) {
    pen.line(x ? c : ink, 2.6, `M${x} -28L${x} -38`);
    pen.fill(light, `M${x} -47Q${x + 4} -40 ${x} -39Q${x - 4} -40 ${x} -47Z`);
  }
  pen.fill(c, `${starPath(-52, -18, 6)}${starPath(50, -24, 7)}${starPath(58, 8, 4)}${starPath(-60, 12, 4)}`);
};

const moonWalk: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.fill(light, `${twinkle(-60, -8, 6)}${twinkle(-16, -36, 5)}${twinkle(62, -30, 5)}E-40 -34 1.4 1.4E30 -12 1.4 1.4E20 -40 1.2 1.2`);
  pen.fill(a, 'E46 -18 14 14');
  pen.line(b, 3.4, 'M27 -11C24 -5 34 -9 48 -16C62 -24 70 -32 65 -32');
  const ground = 'M-90 60L-90 26Q-40 10 0 13Q50 15 90 32L90 60Z';
  pen.fill(light, ground);
  pen.fill(lerpColor(light, sky, 0.32), 'E-52 30 12 4E34 26 9 3E6 36 15 5E62 36 8 3');
  // Astronaut in mid step
  pen.cut(lerpColor(light, ink, 0.25), 'R-27 -16 12 22 4', 2.6);
  pen.limb(light, 8, 'M-6 4L-13 11L-20 14');
  pen.limb(light, 8, 'M-4 4L6 8L6 17L10 17');
  pen.cut(light, 'O-16 -14 -4 -16 4 -10 4 2 -4 9 -14 7 -19 -2', 2.6);
  pen.limb(light, 7, 'M0 -9L12 -13L19 -21');
  pen.cut(light, 'E-3 -25 12.5 12', 2.6);
  pen.fill(ink, 'E0 -25 9 7.6');
  pen.line(light, 1.6, 'M2 -30Q6 -28 6.6 -25');
  pen.fill(c, 'R-9 -8 8 6 1.5');
  pen.line(ink, 1.8, 'M20 14L20 -30');
  pen.fill(b, 'M21 -30L38 -25L21 -17Z');
};

/** What a sheep counts: people in pyjamas, one after the other over a fence. */
const countingPeople: Dream = (pen, { sky, light, ink, a, b, c, skin }) => {
  pen.fill(lerpColor(sky, light, 0.5), 'E54 -30 9 9');
  pen.fill(lerpColor(sky, ink, 0.28), 'M-90 60L-90 28Q-45 17 0 22Q45 27 90 18L90 60Z');
  for (const x of [-13, 0, 13]) pen.cut(light, `M${x - 3.4} 36L${x - 3.4} 7L${x} 2L${x + 3.4} 7L${x + 3.4} 36Z`, 2);
  pen.cut(light, 'R-23 12 46 5 1M0 0R-23 24 46 5 1', 2);
  pen.ctx.setLineDash([3, 5]);
  pen.line(light, 1.6, 'M-66 14Q-54 -10 -42 14Q-2 -64 42 16Q54 -8 66 14');
  pen.ctx.setLineDash([]);
  const jumper = (x: number, y: number, turn: number, color: string, hair: string, up: boolean) =>
    pen.at(x, y, 1, turn, () => {
      pen.limb(color, 6, up ? 'M-2 6L-12 9L-17 4' : 'M-3 7L-5 21');
      pen.limb(color, 6, up ? 'M2 6L11 10L17 6' : 'M3 7L5 21');
      pen.limb(color, 5, up ? 'M-3 -6L-13 -13' : 'M-4 -5L-11 4');
      pen.limb(color, 5, up ? 'M3 -6L13 -13' : 'M4 -5L11 4');
      pen.cut(color, 'O-6 -8 0 -10 6 -8 7 6 0 9 -7 6', 2);
      if (!pen.plain) pen.line(light, 1.2, 'M-5 -3L5 -3M-6 2L6 2');
      pen.cut(skin, 'E0 -17 7 7.4', 2);
      pen.fill(hair, 'M-7.6 -16C-9 -28 9 -28 7.6 -16C4 -21 -3 -22 -7.6 -16Z');
      pen.line(ink, 1.1, 'M-4 -15.5Q-2.6 -14 -1.4 -15.5M1.4 -15.5Q2.6 -14 4 -15.5');
    });
  jumper(-52, 10, -0.06, a, ink, false);
  jumper(0, -18, 0.12, b, c, true);
  jumper(53, 12, 0.08, c, ink, false);
};

const teacupShip: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.fill(lerpColor(sky, light, 0.55), `${puff(-50, -20, 0.9)}${puff(54, -10, 0.7)}`);
  pen.line(ink, 2.6, 'M0 4L0 -43');
  pen.cut(light, 'M3 -40C20 -34 28 -16 30 -2L3 -2Z', 2.4);
  pen.cut(b, 'M-3 -34C-14 -26 -22 -12 -24 -2L-3 -2Z', 2.4);
  pen.fill(c, 'M0 -45L15 -40L0 -36Z');
  pen.line(c, 4, 'M8 -18L24 -18M8 -10L27 -10');
  pen.limb(a, 5, 'M34 6C52 2 52 26 26 24');
  const cup = 'M-38 2L38 2C37 22 24 34 10 36L-10 36C-24 34 -37 22 -38 2Z';
  pen.cut(a, cup, 3);
  pen.inside(cup, () => {
    pen.fill(light, 'R-40 2 80 5');
    pen.fill(light, 'E-22 18 4.6 4.6E0 18 4.6 4.6E22 18 4.6 4.6');
    pen.fill(b, 'E-22 18 2 2E0 18 2 2E22 18 2 2');
  });
  const wave = (y: number, shift: number, color: string) => {
    let path = `M-96 60L-96 ${y}`;
    for (let x = -96 + shift; x < 96; x += 22) path += `Q${x + 6} ${y + 9} ${x + 14} ${y + 3}Q${x + 17} ${y - 5} ${x + 22} ${y}`;
    pen.fill(color, `${path}L96 60Z`);
  };
  wave(27, 0, lerpColor(b, light, 0.25));
  wave(34, -11, light);
};

const fishKing: Dream = (pen, { light, ink, a, b, c }) => {
  pen.cut(b, 'O30 0 50 -20 66 -26 60 -4 66 22 48 16', 3);
  pen.line(light, 1.8, 'M42 -4L58 -14M43 1L58 1M42 6L57 13');
  pen.cut(b, 'O-14 -22 2 -36 24 -34 24 -16', 3);
  pen.cut(b, 'O-8 22 0 36 16 34 14 18', 3);
  const body = 'O-52 2 -40 -16 -14 -26 14 -20 38 -3 14 19 -14 25 -40 17';
  pen.cut(a, body, 3);
  pen.inside(body, () => {
    pen.fill(light, 'O-60 0 -44 -22 -24 -20 -20 2 -26 24 -48 22');
    let scales = '';
    for (let i = 0; i < 5; i++) for (let j = 0; j < 5; j++) scales += `M${-13 + i * 11 + (j % 2) * 5} ${-22 + j * 9}Q${-5 + i * 11 + (j % 2) * 5} ${-17 + j * 9} ${-13 + i * 11 + (j % 2) * 5} ${-12 + j * 9}`;
    if (!pen.plain) pen.line(light, 1.8, scales);
  });
  pen.fill(ink, 'E-36 -4 4.4 5');
  pen.fill(light, 'E-37.4 -5.6 1.4 1.4');
  pen.line(ink, 2, 'M-51 6Q-44 11 -38 8');
  pen.cut(c, 'M-40 -22L-45 -42L-34 -34L-27 -46L-20 -35L-9 -42L-13 -25Q-27 -30 -40 -22Z', 2.4);
  pen.line(light, 2, 'E-64 -12 4 4M0 0E-68 -26 2.6 2.6M0 0E46 34 3.4 3.4');
};

const cloudCastle: Dream = (pen, { sky, light, ink, a, b, c }) => {
  const arcs = [a, b, c];
  arcs.forEach((color, i) => {
    pen.ctx.lineCap = 'butt';
    pen.line(color, 7, `M${-66 + i * 7} 34C${-66 + i * 7} ${-62 + i * 9} ${66 - i * 7} ${-62 + i * 9} ${66 - i * 7} 34`);
  });
  const wall = lerpColor(light, sky, 0.16);
  const tower = (x: number, w: number, top: number, roof: string) => {
    pen.cut(light, `R${x - w} ${top} ${w * 2} ${36 - top}`, 2.4);
    pen.cut(roof, `M${x - w - 3} ${top}L${x} ${top - w * 2.3}L${x + w + 3} ${top}Z`, 2.4);
    pen.fill(ink, `M${x - 2.4} ${top + 14}L${x - 2.4} ${top + 8}Q${x} ${top + 4} ${x + 2.4} ${top + 8}L${x + 2.4} ${top + 14}Z`);
  };
  tower(0, 9, -18, a);
  pen.cut(wall, 'M-24 36L-24 6L-18 6L-18 10L-12 10L-12 6L-6 6L-6 10L0 10L0 6L6 6L6 10L12 10L12 6L18 6L18 10L24 10L24 36Z', 2.4);
  tower(-24, 8, -4, b);
  tower(24, 8, -4, b);
  pen.fill(ink, 'M-7 36L-7 24Q0 14 7 24L7 36Z');
  pen.line(ink, 1.4, 'M0 -39L0 -46');
  pen.fill(c, 'M0 -47L10 -44L0 -40Z');
  pen.cut(light, `${puff(-36, 44, 1.7)}${puff(36, 44, 1.7)}${puff(0, 46, 1.6)}`, 2);
};

const elephantBall: Dream = (pen, { light, ink, a, b, c }) => {
  pen.line(light, 1.6, 'M-78 -28Q-39 -16 0 -30Q39 -16 78 -28');
  [[-58, -22], [-38, -20], [-19, -22], [19, -22], [38, -20], [58, -22]].forEach(([x, y], i) => pen.fill([b, light, c][i % 3], `M${x - 5} ${y - 1}L${x + 5} ${y - 1}L${x} ${y + 9}Z`));
  const ball = 'E0 34 20 20';
  pen.cut(light, ball, 3);
  pen.inside(ball, () => {
    pen.fill(b, 'M0 34L-24 24L-24 42ZM0 34L24 24L24 42ZM0 34L-8 8L10 8ZM0 34L-8 60L10 60Z');
    pen.fill(c, 'E0 34 5 5');
  });
  // Elephant on one front foot and two hind feet, trunk up
  pen.limb(a, 3, 'M27 -6Q36 -2 34 8');
  pen.limb(a, 11, 'M16 4L12 13');
  pen.limb(a, 11, 'M-8 6L-6 13');
  pen.limb(a, 10, 'M-10 2Q-26 6 -28 16');
  pen.cut(a, 'O-16 -14 4 -18 22 -12 28 0 20 10 0 11 -14 6', 2.6);
  pen.line(pen.gap, 11, 'M-28 -12C-42 -8 -46 -20 -42 -32');
  pen.line(a, 8, 'M-28 -12C-42 -8 -46 -20 -42 -32');
  pen.cut(a, 'E-22 -14 13 12', 2.6);
  pen.line(a, 9, 'M-28 -12Q-32 -10 -35 -11');
  pen.cut(lerpColor(a, light, 0.45), 'O-18 -24 -8 -28 0 -18 -4 -4 -14 -2 -19 -10', 2.4);
  pen.fill(ink, 'E-27 -17 1.8 2.2');
  pen.cut(c, 'M-29 -25L-18 -40L-13 -26Q-21 -30 -29 -25Z', 2);
  pen.fill(light, 'E-18 -40 2.6 2.6');
  pen.fill(c, `${starPath(-44, -42, 6)}${starPath(54, 12, 6)}${starPath(-58, 14, 5)}`);
};

const umbrellaFlight: Dream = (pen, { sky, light, ink, a, b, c, skin }) => {
  const town = lerpColor(sky, ink, 0.42);
  pen.fill(town, 'M-90 60L-90 28L-70 28L-70 18L-62 10L-54 18L-54 34L-40 34L-40 22L-26 22L-26 36L-10 36L-10 26L-2 18L6 26L6 38L22 38L22 28L36 28L36 34L46 34L46 14L54 6L62 14L62 26L90 26L90 60Z');
  pen.fill(light, 'R-64 21 4 5R-36 27 4 4R-31 27 4 4R-4 29 4 5R27 32 4 4R52 18 4 5');
  pen.fill(light, `${puff(-52, -20, 0.8)}${puff(52, -22, 0.7)}`);
  pen.at(2, -4, 1, 0.12, () => {
    pen.limb(ink, 2.2, 'M0 -34L0 -4');
    const dome = 'M-34 -18C-32 -46 32 -46 34 -18Q28 -24 23 -18Q17 -24 11.5 -18Q6 -24 0 -18Q-6 -24 -11.5 -18Q-17 -24 -23 -18Q-28 -24 -34 -18Z';
    pen.cut(a, dome, 2.8);
    pen.inside(dome, () => pen.fill(light, 'M0 -40Q-18 -34 -23 -16L-11 -16Q-10 -32 0 -40ZM0 -40Q18 -34 23 -16L11 -16Q10 -32 0 -40Z'));
    pen.limb(ink, 5, 'M9 24L15 35L20 35');
    pen.limb(ink, 5, 'M4 25L1 37L6 38');
    pen.limb(b, 5, 'M7 6L0 -5');
    pen.cut(b, 'M4 3C12 0 16 4 16 10L20 27Q9 32 -2 27Z', 2.4);
    pen.limb(b, 5, 'M13 7Q22 12 26 6');
    pen.cut(skin, 'E9 -5 6.6 7', 2);
    pen.fill(c, 'M2 -6C1 -17 18 -17 17 -5C18 2 21 4 24 3C20 8 14 5 14 -4C10 -9 5 -9 2 -6Z');
    pen.line(ink, 1.1, 'M5.4 -3Q6.8 -1.6 8 -3');
  });
};

const octopusTea: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.ctx.scale(0.92, 0.92);
  const tea = (x: number, y: number, color: string) =>
    pen.at(x, y, 1, 0, () => {
      pen.limb(color, 2.4, 'M8 -5C16 -6 15 4 7 3');
      pen.cut(color, 'M-9 -8L9 -8C9 2 5 6 0 6C-5 6 -9 2 -9 -8Z', 2.2);
      pen.fill(light, 'E0 -8 9 2.4');
      pen.line(light, 1.6, 'M-3 -14Q-6 -18 -3 -22M3 -14Q0 -18 3 -22');
    });
  for (const s of [-1, 1]) {
    pen.at(0, 0, 1, 0, () => {
      pen.ctx.scale(s, 1);
      pen.limb(a, 9, 'M10 12C24 30 44 30 52 12C54 6 50 2 47 5');
      pen.limb(a, 9, 'M12 6C28 12 34 -4 38 -14C40 -20 35 -23 33 -19');
      pen.limb(a, 9, 'M6 16C10 34 24 42 36 38C42 36 40 30 36 31');
      if (!pen.plain) pen.fill(light, 'E26 26 1.8 1.8E34 28 1.8 1.8E42 25 1.8 1.8E26 6 1.6 1.6E31 0 1.6 1.6E15 32 1.6 1.6E22 37 1.6 1.6');
    });
  }
  pen.cut(a, 'O0 -34 19 -28 25 -10 18 8 14 18 0 16 -14 18 -18 8 -25 -10 -19 -28', 3);
  pen.cut(ink === sky ? c : ink, 'R-13 -50 26 18 2M0 0R-20 -35 40 5 2.5', 2.4);
  pen.fill(c, 'R-13 -40 26 5');
  pen.fill(light, 'E-9 -10 6 7E9 -10 6 7');
  pen.fill(ink, 'E-8 -8 2.8 3.6E10 -8 2.8 3.6');
  pen.line(ink, 2, 'M-6 4Q0 9 6 4');
  tea(-48, -2, b);
  tea(48, -2, c);
  tea(-36, -26, c);
  tea(36, -26, b);
};

const submarine: Dream = (pen, { sky, light, ink, a, b, c }) => {
  const weed = lerpColor(sky, ink, 0.35);
  pen.line(weed, 5, 'M-62 52C-70 36 -54 30 -62 10M-48 52C-52 40 -42 34 -48 22M64 52C58 36 72 30 64 14M52 52C48 42 56 36 52 28');
  pen.limb(b, 6, 'M8 -22L8 -40L20 -40');
  pen.cut(b, 'M-14 -14L-10 -30L18 -30L22 -14Z', 2.6);
  pen.cut(b, 'O44 -2 58 -18 62 0 58 20', 2.6);
  const hull = 'O-48 4 -40 -12 -16 -20 18 -20 42 -9 50 3 40 18 14 26 -18 25 -41 17';
  pen.cut(a, hull, 3);
  pen.inside(hull, () => pen.fill(lerpColor(a, ink, 0.22), 'M-60 14Q0 24 60 12L60 40L-60 40Z'));
  for (const x of [-26, -2, 22]) {
    pen.fill(ink, `E${x} 0 9 9`);
    pen.fill(light, `E${x} 0 6.6 6.6`);
  }
  pen.fill(c, 'E-26 1 3.6 3.6E-2 1 3.6 3.6');
  const fish = (x: number, y: number, s: number, color: string) => pen.fill(color, `E${x} ${y} ${7 * s} ${4.4 * s}M${x + 5 * s} ${y}L${x + 12 * s} ${y - 5 * s}L${x + 12 * s} ${y + 5 * s}Z`);
  fish(-52, -22, 1, c);
  fish(46, -30, 1.2, light);
  fish(-34, 38, 1, light);
  pen.line(light, 1.7, 'E-8 -36 3 3M0 0E-18 -40 2 2M0 0E66 -10 2.6 2.6M0 0E70 -22 1.8 1.8');
};

const doughnutPlanet: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.fill(light, `${twinkle(-62, -20, 6)}${twinkle(60, 24, 6)}${twinkle(-46, 30, 4)}E30 -38 1.5 1.5E-20 -40 1.5 1.5E66 -4 1.5 1.5`);
  pen.at(-4, 2, 1, -0.24, () => {
    pen.cut(lerpColor(c, light, 0.35), 'E0 3 38 32', 3);
    pen.cut(a, 'O0 -31 22 -26 36 -8 34 8 24 11 18 20 6 17 -4 24 -14 18 -26 20 -32 8 -37 -4 -24 -25', 1);
    pen.fill(sky, 'E0 -3 12 8.4');
    pen.line(lerpColor(a, ink, 0.3), 2, 'M-11 -6C-7 -13 7 -13 11 -6');
    pen.line(light, 2.8, 'M-22 -12L-17 -15M14 -20L19 -18M22 2L26 -2M-24 8L-19 10M-2 14L3 13M-6 -22L-1 -24');
    pen.line(b, 2.8, 'M-29 0L-25 -3M4 -17L9 -20M27 -11L29 -6M-12 12L-8 9M13 11L18 9');
  });
  pen.at(50, -20, 1, 0.75, () => {
    pen.fill(c, 'M-4 12L0 26L4 12Z');
    pen.cut(b, 'M-6 4L-13 14L-5 12ZM6 4L13 14L5 12Z', 1.6);
    pen.cut(light, 'M0 -18C9 -9 8 4 5 13L-5 13C-8 4 -9 -9 0 -18Z', 2);
    pen.fill(ink, 'E0 -3 3 3');
  });
};

const snailHouse: Dream = (pen, { sky, light, ink, a, b, c }) => {
  pen.fill(lerpColor(sky, ink, 0.3), 'M-90 60L-90 32Q0 24 90 34L90 60Z');
  pen.line(b, 2, 'M-62 34L-62 20M56 34L56 16M64 34L64 24');
  pen.fill(c, 'E-62 16 6 5E56 12 6 5E64 21 4 3.4');
  pen.limb(b, 2.6, 'M-42 8L-50 -8M-36 6L-36 -10');
  pen.cut(b, 'M-50 12C-50 0 -30 -2 -27 14C-24 26 0 22 24 22C44 22 56 30 62 36L-34 36C-46 34 -50 24 -50 12Z', 2.8);
  pen.fill(ink, 'E-50 -9 2.6 2.6E-36 -11 2.6 2.6');
  pen.line(ink, 1.8, 'M-48 18Q-43 22 -38 19');
  pen.cut(a, 'E8 2 31 30', 3);
  pen.line(light, 3.4, 'M36 10C30 26 6 30 -6 18C-18 4 -8 -16 10 -16C26 -14 30 2 20 10C10 16 0 8 4 0C7 -5 13 -4 13 0');
  // Roof, chimney and door make the shell a home
  pen.cut(c, 'M14 -32L14 -44L22 -44L22 -28Z', 2);
  pen.cut(c, 'M-22 -14C-12 -26 -2 -34 8 -42C18 -34 28 -26 38 -14C20 -24 -4 -24 -22 -14Z', 2.6);
  pen.line(light, 2, 'M18 -49Q14 -53 19 -56');
  pen.cut(ink, 'M2 34L2 24Q8 16 14 24L14 34Z', 2);
  pen.fill(light, 'E11 28 1.3 1.3');
};

const moonLadder: Dream = (pen, { sky, light, ink, a, b, c, skin }) => {
  pen.line(light, 1.2, 'M-54 -60L-54 -22M-34 -60L-34 -2M56 -60L56 -8M68 -60L68 -28');
  pen.fill(c, `${starPath(-54, -16, 8)}${starPath(-34, 4, 6)}${starPath(56, -2, 8)}${starPath(68, -23, 6)}`);
  pen.cut(light, 'M10 -44C40 -36 44 12 8 22C28 0 26 -26 10 -44Z', 3);
  pen.line(ink, 1.6, 'M29 -14Q32.4 -11 35 -14');
  pen.fill(lerpColor(light, a, 0.5), 'E29 -6 3 2');
  let rungs = 'M-28 58L-1 -22M-16 58L11 -20';
  for (let i = 0; i < 8; i++) rungs += `M${-26.5 + i * 3.4} ${50 - i * 9.6}L${-14 + i * 3.4} ${50 - i * 9.6}`;
  pen.line(b, 2.8, rungs);
  pen.limb(a, 5, 'M-11 20L-20 27L-20 34');
  pen.limb(a, 5, 'M-7 20L-6 30L-12 38');
  pen.cut(a, 'O-10 -2 -1 1 -3 20 -13 21 -15 8', 2.4);
  pen.limb(a, 4.6, 'M-5 4L6 -3');
  pen.limb(a, 4.6, 'M-9 6L-2 11');
  pen.cut(skin, 'E-5 -9 6.6 6.8', 2);
  pen.fill(ink, 'M-12 -8C-14 -20 3 -20 1 -10C-3 -14 -6 -14 -12 -8Z');
  pen.fill(lerpColor(sky, light, 0.6), `${puff(-40, 44, 1.4)}${puff(40, 46, 1.6)}`);
};

const DREAMS: Dream[] = [whale, cakeTower, moonWalk, teacupShip, elephantBall, fishKing, cloudCastle, umbrellaFlight, octopusTea, doughnutPlanet, submarine, snailHouse, moonLadder];

// ── Sleepers. They lie on y = 32 or hang above it, about 130 wide. ──────────

interface SleepColors {
  /** Night-dimmed colours */
  a: string;
  b: string;
  c: string;
  pale: string;
  ink: string;
  skin: string;
  leaf: string;
}
interface Sleeper {
  /** Where the dream starts */
  head: [number, number];
  draw: (pen: Pen, colors: SleepColors) => void;
}

const shutEyes = (pen: Pen, color: string, points: [number, number][], r = 3) =>
  pen.line(color, 1.7, points.map(([x, y]) => `M${x - r} ${y}Q${x} ${y + r} ${x + r} ${y}`).join(''));

const inBed = (cap: boolean, cat: boolean): Sleeper => ({
  head: [-34, -18],
  draw: (pen, { a, b, c, pale, ink, skin }) => {
    pen.cut(b, 'R-62 18 7 16 2R55 18 7 16 2');
    pen.cut(b, 'M-68 22L-68 -22C-68 -34 -50 -34 -50 -22L-50 22Z');
    pen.cut(b, 'M54 22L54 -2C54 -11 68 -11 68 -2L68 22Z');
    pen.cut(pale, 'R-52 8 108 13 4');
    pen.cut(pale, 'O-50 4 -48 -8 -34 -11 -20 -7 -18 5 -34 9');
    pen.cut(skin, 'E-33 -12 12.5 12');
    shutEyes(pen, ink, [[-38, -11], [-28, -11]]);
    pen.fill(lerpColor(skin, a, 0.35), 'E-41 -6.4 2.6 1.8E-25 -6.4 2.6 1.8');
    pen.line(ink, 1.4, 'M-35 -5Q-33 -3.4 -31 -5');
    if (cap) {
      pen.cut(a, 'M-45 -16C-42 -30 -24 -31 -21 -16C-28 -20 -38 -20 -45 -16ZM-40 -23C-46 -34 -56 -36 -60 -26C-54 -28 -48 -24 -44 -17Z', 2.4);
      pen.line(pale, 4, 'M-45 -16Q-33 -21.5 -21 -16');
      pen.cut(pale, 'E-60 -23 4 4', 2);
    } else {
      pen.fill(ink, 'M-46 -10C-48 -30 -18 -30 -20 -10C-23 -18 -32 -21 -36 -18C-40 -19 -45 -15 -46 -10Z');
    }
    const cover = 'M-26 12C-25 0 -20 -5 -10 -7C4 -11 20 -14 32 -20C42 -24 50 -18 53 -6L56 14L56 18L-26 18Z';
    pen.cut(c, cover);
    pen.inside(cover, () => {
      if (cap) pen.line(pale, 4, 'M-8 -20Q-2 0 -8 24M10 -24Q16 0 10 24M28 -30Q34 0 28 24M46 -30Q50 0 46 24');
      else pen.fill(pale, 'E-8 2 3.6 3.6E8 -4 3.6 3.6E4 10 3.6 3.6E22 6 3.6 3.6E26 -9 3.6 3.6E40 -2 3.6 3.6E40 12 3.6 3.6E-14 13 3.6 3.6');
      pen.line(pale, 9, 'M-26 12C-24 0 -18 -6 -8 -9');
    });
    if (cat) {
      pen.cut(ink, 'O2 -14 14 -22 30 -23 38 -16 32 -11 16 -7', 2.4);
      pen.cut(ink, 'M-4 -13L-5 -24L2 -20L8 -21L14 -26L15 -14C13 -7 -2 -6 -4 -13Z', 2.4);
      shutEyes(pen, pale, [[1, -15], [10, -15.6]], 2);
      pen.line(ink, 4, 'M36 -16Q46 -12 40 -6');
    }
    pen.fill(a, 'M34 34C32 28 40 28 45 32L48 34ZM48 34C46 28 54 28 59 32L62 34Z');
  },
});

const inHammock: Sleeper = {
  head: [-34, -18],
  draw: (pen, { a, b, c, pale, ink, skin, leaf }) => {
    for (const s of [-1, 1]) {
      pen.limb(b, 7, `M${s * 72} 34Q${s * 69} 0 ${s * 73} -34`);
      const crown = `M${s * 73} -34`;
      pen.cut(leaf, `${crown}Q${s * 58} -52 ${s * 42} -38Q${s * 58} -40 ${s * 73} -34${crown}Q${s * 82} -54 ${s * 98} -42Q${s * 86} -42 ${s * 73} -34${crown}Q${s * 62} -34 ${s * 52} -22Q${s * 66} -28 ${s * 73} -34${crown}Q${s * 88} -36 ${s * 96} -22Q${s * 82} -28 ${s * 73} -34Z`, 2);
    }
    pen.line(pale, 2, 'M-70 -18L-56 -12M-70 -18L-54 -4M70 -18L56 -12M70 -18L54 -4');
    pen.cut(lerpColor(c, ink, 0.3), 'M-58 -14C-36 -2 34 -2 58 -14C40 20 -40 20 -58 -14Z', 2);
    pen.limb(a, 11, 'M-14 4L14 -13L30 4');
    pen.limb(skin, 7, 'M31 0L46 -13');
    pen.cut(a, 'O-26 -4 -12 -8 0 2 -4 14 -24 12', 2);
    pen.cut(skin, 'E-34 -9 11 10.6');
    pen.cut(pale, 'O-50 -12 -40 -17 -33 -26 -24 -23 -22 -13 -15 -7 -28 -10 -40 -10', 2.4);
    pen.line(a, 3, 'M-39 -15Q-30 -14 -22 -12');
    pen.line(ink, 1.4, 'M-37 -3Q-34 -1 -31 -3');
    const cloth = 'M-60 -14C-42 12 42 12 60 -14C46 34 -46 34 -60 -14Z';
    pen.limb(skin, 5, 'M-10 8L-8 30L-3 32');
    pen.cut(c, cloth);
    pen.inside(cloth, () => pen.line(pale, 3.6, 'M-44 -16Q-38 14 -30 34M-22 -4Q-20 16 -16 34M0 0L0 34M22 -4Q20 16 16 34M44 -16Q38 14 30 34'));
  },
};

const inNest: Sleeper = {
  head: [-20, -20],
  draw: (pen, { a, b, c, pale, ink, leaf }) => {
    pen.limb(b, 9, 'M-90 33C-50 24 -20 36 20 29C46 24 66 30 90 20');
    pen.limb(b, 5, 'M52 26Q66 12 80 8');
    pen.cut(leaf, 'M78 9C74 -6 86 -14 94 -14C96 -2 90 8 78 9ZM60 18C48 14 46 2 50 -4C60 -2 66 8 60 18ZM-72 28C-86 24 -88 12 -84 6C-74 8 -68 18 -72 28Z', 2.4);
    pen.cut(a, 'M22 -4C40 -8 54 -20 62 -28C66 -14 54 8 30 12Z', 2.4);
    pen.cut(a, 'O-36 0 -34 -22 -20 -32 -4 -26 8 -14 28 -10 36 4 20 20 -20 20', 3);
    pen.cut(lerpColor(a, pale, 0.4), 'O-2 -8 16 -10 34 -2 24 10 6 10 -4 2', 2.4);
    if (!pen.plain) pen.line(a, 1.8, 'M6 -3Q14 0 24 -2M8 3Q15 6 22 4');
    pen.cut(c, 'M-37 -14L-50 -8L-35 -5Z', 2);
    shutEyes(pen, contrastingColor(a, [ink, pale]), [[-24, -17]], 4);
    pen.fill(lerpColor(a, c, 0.5), 'E-24 -8 4 2.6');
    pen.cut(pale, 'O-32 8 -28 -1 -20 2 -20 12', 2);
    const bowl = 'M-46 4C-26 12 24 12 46 2C46 24 26 36 0 36C-28 36 -46 24 -46 4Z';
    pen.cut(b, bowl);
    pen.inside(bowl, () => {
      pen.line(lerpColor(b, pale, 0.42), 2.4, 'M-48 12Q-10 24 44 8M-40 24Q0 14 46 18M-30 32Q10 20 40 26M-44 8Q-20 30 20 34');
      pen.line(lerpColor(b, ink, 0.4), 2, 'M-46 18Q0 30 46 12M-30 12Q10 34 36 28');
    });
    pen.line(b, 2.4, 'M-44 6L-54 0M44 4L55 -3M-40 14L-54 14M42 12L54 11');
  },
};

const catCushion: Sleeper = {
  head: [-26, -18],
  draw: (pen, { a, c, pale, ink }) => {
    const pad = 'O-66 24 -52 12 0 10 52 12 66 24 52 35 0 36 -52 35';
    pen.cut(c, pad);
    pen.inside(pad, () => pen.line(pale, 3, 'M-70 25Q0 34 70 25'));
    pen.fill(pale, 'E-66 24 4 4E66 24 4 4');
    const body = 'O-40 14 -36 -4 -12 -20 20 -20 44 -4 46 14 20 22 -20 22';
    pen.cut(a, body);
    pen.inside(body, () => pen.line(contrastingColor(a, [ink, pale]), 5, 'M2 -26Q6 -16 2 -8M16 -26Q20 -14 15 -6M30 -22Q33 -12 27 -3'));
    pen.limb(a, 9, 'M42 10C36 24 4 26 -14 18');
    pen.cut(a, 'M-44 -2L-46 -24L-34 -16Q-26 -19 -18 -16L-7 -24L-8 -2C-10 14 -42 14 -44 -2Z');
    const mark = contrastingColor(a, [ink, pale]);
    pen.fill(mark, 'M-42 -18L-42 -11L-36 -14ZM-11 -18L-11 -11L-17 -14Z');
    shutEyes(pen, mark, [[-34, -3], [-18, -3]], 3.6);
    pen.fill(mark, 'M-28 1L-24 1L-26 4Z');
    pen.line(mark, 1.3, 'M-30 7Q-27 8 -26 4Q-25 8 -22 7M-40 3L-52 1M-40 6L-51 8M-12 3L0 1M-12 6L-1 8');
  },
};

const dogBasket: Sleeper = {
  head: [-30, -14],
  draw: (pen, { a, b, c, pale, ink }) => {
    pen.cut(lerpColor(b, ink, 0.35), 'E0 4 60 14');
    pen.cut(c, 'O-52 4 -30 -8 10 -12 44 -6 54 6 20 16 -30 16', 2.4);
    pen.cut(a, 'O-20 8 -12 -14 14 -26 40 -14 46 6 20 16', 3);
    pen.limb(a, 7, 'M42 -4Q58 -10 54 -22');
    pen.fill(lerpColor(a, ink, 0.4), 'O8 -20 20 -23 32 -16 26 -8 12 -8');
    const basket = 'M-62 6C-40 20 40 20 62 6L54 34Q0 40 -54 34Z';
    pen.cut(b, basket);
    pen.inside(basket, () => {
      const weave = lerpColor(b, pale, 0.45);
      let rows = '';
      for (let y = 0; y < 3; y++) for (let x = -4; x <= 4; x++) rows += `M${x * 14 - 5 + (y % 2) * 7} ${19 + y * 7}Q${x * 14 + (y % 2) * 7} ${22 + y * 7} ${x * 14 + 5 + (y % 2) * 7} ${19 + y * 7}`;
      pen.line(weave, 2.6, rows);
    });
    pen.limb(lerpColor(b, pale, 0.2), 6, 'M-61 7C-40 20 40 20 61 7');
    // Head rests on the rim
    pen.cut(a, 'O-54 6 -48 -4 -40 -14 -26 -18 -12 -12 -8 2 -16 13 -34 15 -48 14', 3);
    pen.cut(lerpColor(a, ink, 0.45), 'O-22 -16 -10 -16 -2 -4 -2 14 -12 18 -18 6', 2.4);
    pen.fill(ink, 'E-54 4 5 4');
    shutEyes(pen, contrastingColor(a, [ink, pale]), [[-34, -4]], 4.4);
    pen.line(contrastingColor(a, [ink, pale]), 1.5, 'M-50 10Q-42 13 -34 9');
  },
};

const sheepMeadow: Sleeper = {
  head: [-40, -16],
  draw: (pen, { c, pale, ink, leaf }) => {
    pen.fill(leaf, 'M-78 34C-60 22 60 22 78 34C60 40 -60 40 -78 34Z');
    pen.line(leaf, 3, 'M-70 32L-74 20M-64 30L-62 18M68 32L74 18M60 30L58 20');
    let wool = '';
    for (let i = 0; i < 11; i++) {
      const t = (i / 11) * TAU;
      wool += `E${(8 + Math.cos(t) * 34).toFixed(1)} ${(4 + Math.sin(t) * 17).toFixed(1)} 13 12`;
    }
    pen.line(pen.gap, 3, wool);
    pen.fill(pale, `${wool}E8 4 36 20`);
    if (!pen.plain) pen.line(lerpColor(pale, ink, 0.3), 2, 'M-4 -4Q2 -10 8 -4Q12 -1 8 3M20 4Q28 0 30 8Q30 13 25 13M-10 13Q-4 9 0 14M26 -11Q32 -13 34 -7');
    pen.limb(ink, 6, 'M-14 29L-26 30');
    pen.limb(ink, 6, 'M34 28L46 30');
    pen.cut(ink, 'O-34 -12 -20 -22 -10 -20 -16 -8', 2.4);
    pen.cut(ink, 'O-46 -10 -32 -18 -20 -10 -24 8 -36 17 -48 12 -50 0', 2.8);
    pen.cut(pale, 'O-44 -12 -40 -22 -30 -24 -20 -20 -20 -10 -30 -8 -38 -8', 2);
    shutEyes(pen, contrastingColor(ink, [pale, pen.gap]), [[-37, 1]], 4);
    pen.line(contrastingColor(ink, [pale, pen.gap]), 1.4, 'M-47 9Q-42 12 -38 10');
    pen.fill(c, 'E-62 20 3.6 3.6E58 18 3.6 3.6E74 16 3 3');
  },
};

const inArmchair: Sleeper = {
  head: [-8, -32],
  draw: (pen, { a, b, c, pale, ink, skin }) => {
    pen.cut(ink, 'R-32 28 6 8 1R20 28 6 8 1');
    pen.cut(c, 'M-34 22L-36 -26C-36 -48 28 -48 28 -26L26 22Z');
    pen.line(lerpColor(c, ink, 0.35), 2, 'M-22 -30Q-4 -36 14 -30');
    pen.limb(a, 12, 'M6 14L34 12L46 26');
    pen.limb(a, 12, 'M0 18L28 18L38 31');
    pen.cut(pale, 'M40 34C36 26 46 24 58 28L60 34ZM50 28C46 20 56 18 68 23L70 29Z', 2.4);
    pen.cut(b, 'O-20 -10 -4 -14 10 -8 16 8 12 20 -12 22 -22 10', 2.8);
    pen.cut(skin, 'E-6 -22 11.6 12');
    pen.fill(ink, 'M-19 -20C-21 -40 9 -40 7 -20C4 -28 -4 -31 -8 -28C-13 -30 -17 -26 -19 -20Z');
    shutEyes(pen, ink, [[-11, -20], [-1, -20]]);
    pen.fill(ink, 'E-6 -13.6 2 2.4');
    pen.cut(pale, 'M-14 6Q-3 0 4 8Q12 2 22 8L18 18Q10 12 2 18Q-6 10 -16 16Z', 2.2);
    pen.line(ink, 1.3, 'M4 8L2 18M-9 8Q-4 6 0 9M9 9Q13 7 17 10');
    pen.limb(b, 7, 'M-16 -4L-20 10L-10 13');
    pen.cut(lerpColor(c, pale, 0.18), 'M-44 34L-46 6C-46 -5 -28 -5 -28 6L-28 34ZM20 34L20 8C20 -2 36 -2 36 8L34 34Z');
  },
};

const bearBag: Sleeper = {
  head: [-44, -20],
  draw: (pen, { a, b, c, pale, ink }) => {
    pen.fill(lerpColor(c, ink, 0.4), 'E0 33 74 5');
    pen.cut(pale, 'O-70 24 -66 10 -46 4 -26 8 -22 24 -46 32');
    const bag = 'M-30 -6C-10 -18 30 -14 58 0C74 8 74 28 58 32C30 36 -14 36 -30 30Z';
    pen.cut(c, bag);
    pen.inside(bag, () => {
      let quilt = '';
      for (let i = -3; i < 5; i++) quilt += `M${i * 22} -20L${i * 22 + 50} 40M${i * 22 + 50} -20L${i * 22} 40`;
      pen.line(lerpColor(c, pale, 0.4), 2.4, quilt);
      pen.line(pale, 11, 'M-28 -12L-28 36');
    });
    pen.cut(b, 'E-60 -9 7 7M0 0E-30 -13 7 7', 2.6);
    pen.cut(b, 'E-44 5 20.5 19');
    pen.cut(lerpColor(b, pale, 0.5), 'E-45 11 9.6 7', 1);
    pen.fill(ink, 'E-45 7.6 3.6 2.6');
    pen.line(ink, 1.5, 'M-45 10L-45 13Q-48 16 -51 14M-45 13Q-42 16 -39 14');
    shutEyes(pen, contrastingColor(b, [ink, pale]), [[-54, 1], [-35, 0]], 3.6);
    pen.cut(a, 'M-58 -10C-52 -24 -40 -28 -22 -30C-18 -30 -18 -26 -22 -24C-30 -20 -32 -16 -31 -11C-40 -15 -50 -15 -58 -10Z', 2.4);
    pen.cut(pale, 'E-19 -27 5 5', 2);
    pen.line(pale, 4.4, 'M-58 -10Q-45 -16 -31 -11');
  },
};

const PEOPLE: Sleeper[] = [inBed(true, false), inHammock, inArmchair, inBed(false, true), bearBag];
const ANIMALS: Sleeper[] = [inNest, catCushion, sheepMeadow, dogBasket];

// ── Clouds ──────────────────────────────────────────────────────────────────

interface Cloud {
  x: number;
  y: number;
  rx: number;
  ry: number;
  bumps: { a: number; r: number }[];
}

function makeCloud(random: Rand, x: number, y: number, rx: number, ry: number): Cloud {
  const count = 9 + Math.floor(random() * 3);
  const turn = random();
  return { x, y, rx, ry, bumps: Array.from({ length: 12 }, (_, i) => ({ a: ((i + turn + (random() - 0.5) * 0.35) / count) * TAU, r: 0.9 + random() * 0.45 })).slice(0, count) };
}

/** Round puffs along an ellipse. `grow` moves the outline out or in. */
function traceCloud(ctx: Ctx, { x, y, rx, ry, bumps }: Cloud, grow: number) {
  const puffSize = (Math.PI * (rx + ry)) / bumps.length / 2;
  ctx.moveTo(x + rx * 0.82, y);
  ctx.ellipse(x, y, rx * 0.82 + grow * 0.4, ry * 0.82 + grow * 0.4, 0, 0, TAU);
  for (const { a, r } of bumps) {
    const [px, py, pr] = [x + Math.cos(a) * rx * 0.74, y + Math.sin(a) * ry * 0.7, puffSize * r * 0.86 + grow];
    ctx.moveTo(px + pr, py);
    ctx.arc(px, py, pr, 0, TAU);
  }
}

// scheme-mode: semantic — bg and one deep palette colour for the night, the rest for sleepers and dreams
export const thoughtBubbleDreams: PatternGenerator = {
  name: 'thought-bubble-dreams',
  displayName: 'Thought Bubble Dreams',
  description:
    'Sleepers in beds, hammocks, baskets and nests under puffy thought clouds that show their dreams: a flying whale, a cake tower, a moon walk, a castle, a tea party octopus and a sheep that counts people. Cozy bedtime illustration.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const bubbleSize = getParam(options, paramDefs, 'bubbleSize');
    const dreamMix = getParam(options, paramDefs, 'dreamMix');
    const night = getParam(options, paramDefs, 'night');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);

    // ── Colours
    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const darkPaper = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, ink] = darkPaper ? [strongest, bg] : [bg, strongest];
    const others = withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.3);
    const colors = [...new Set(others)];
    for (const t of [0.42, 0.68, 0.22]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const blue = nearestHue(colors, 225);
    const deep = darkPaper ? lerpColor(bg, blue, 0.05) : lerpColor(blue, ink, 0.38);
    const dusk = darkPaper ? lerpColor(bg, blue, 0.34) : lerpColor(bg, blue, 0.17);
    // The fall of night is quick: halfway colours are dull and hide the sleepers
    const fall = Math.max(0, Math.min(1, (night - 0.2) / 0.35));
    const sky = lerpColor(dusk, deep, fall * fall * (3 - 2 * fall) * mix(0.86, 1, night));
    const skyIsDark = contrastRatio(sky, light) > contrastRatio(sky, ink);
    const glow = skyIsDark ? light : ink;
    const warm = hasWarmth(fgColors);

    // ── Layout
    // Motifs shrink more slowly once they get small, so every dream stays readable.
    const short = Math.min(width, height);
    const unit = Math.hypot(short / granularity, 190) * 0.957;
    const layout = { width, height, granularity: short / unit };

    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, width, height);
    for (const { x, y, r, rand: random } of tossLayout(whole, { ...layout, tiers: [{ radius: 0.3, jitter: 0.3 }], gap: 0 })) {
      ctx.fillStyle = lerpColor(sky, skyIsDark ? glow : light, 0.05 + random() * 0.04);
      ctx.beginPath();
      traceCloud(ctx, makeCloud(random, x, y, r * 1.2, r * 0.42), 0);
      ctx.fill();
    }

    const items = tossLayout(rand, {
      ...layout,
      gap: 0.012,
      tiers: [
        { radius: 0.255, jitter: 0.05 },
        { radius: 0.135, jitter: 0.12 },
        { radius: 0.034, jitter: 0.3, fill: 0.7 },
        { radius: 0.01, jitter: 0.4, fill: 0.15 + night * 0.4 },
      ],
    });

    const shift = Math.floor(whole() * 97);
    const order = DREAMS.map((dream) => ({ dream, key: whole() })).sort((p, q) => p.key - q.key).map(({ dream }) => dream);
    const kinds = Math.round(mix(3, DREAMS.length, (dreamMix - 0.2) / 0.8));
    const visitors = withoutColor(colors, sky).filter((color) => contrastRatio(color, sky) >= 1.5);

    const small = items.filter(({ tier }) => tier > 1);
    for (const { x, y, r, tier, rotation, rand: random } of small) {
      const [kind, tint, chance] = [random(), random(), random()];
      const pen = new Pen(ctx, r / 100, sky);
      const color = visitors.length > 0 ? visitors[Math.floor(tint * visitors.length)] : glow;
      ctx.save();
      ctx.translate(x, y);
      ctx.scale(r / 100, r / 100);
      if (tier === 3) pen.fill(tint < 0.6 ? glow : color, kind < 0.5 ? twinkle(0, 0, 100) : 'E0 0 46 46');
      else if (chance > dreamMix * 0.9 || r < 7) pen.fill(tint < 0.5 ? glow : color, kind < 0.6 ? twinkle(0, 0, 100) : starPath(0, 0, 88, 5, 0.48, rotation));
      else {
        ctx.rotate((rotation - Math.PI) * 0.14);
        // Small visitors that have slipped out of somebody's dream
        if (kind < 0.25) {
          pen.fill(color, 'O-80 0 -40 -40 20 -34 60 0 20 34 -40 40M50 0L100 -44L88 0L100 44Z');
          pen.fill(sky, 'E-44 -10 9 9');
        } else if (kind < 0.5) {
          pen.fill(color, 'M-90 0C-84 -100 84 -100 90 0Q75 -18 60 0Q45 -18 30 0Q15 -18 0 0Q-15 -18 -30 0Q-45 -18 -60 0Q-75 -18 -90 0Z');
          pen.line(glow, 11, 'M0 0L0 64Q0 84 20 82Q34 80 34 66');
        } else if (kind < 0.72) {
          pen.fill(glow, puff(0, 34, 5));
        } else {
          pen.fill(color, 'M-20 -80C70 -70 90 50 -10 88C30 40 40 -30 -20 -80Z');
          pen.fill(glow, twinkle(-40, -10, 34));
        }
      }
      ctx.restore();
    }

    const big = items.filter(({ tier }) => tier < 2).sort((p, q) => p.y - q.y);
    for (const { x, y, r, tier, rand: random } of big) {
      const [castRoll, countRoll, skyRoll, mixRoll, flipRoll, skinRoll, leanRoll, twinRoll] = Array.from({ length: 8 }, random);
      const own = forkRand(random);
      // Kinds follow the place, so close neighbours differ
      const cell = tier === 0 ? 0.52 : 0.3;
      const [col, row] = [Math.floor((x - width / 2) / unit / cell), Math.floor((y - height / 2) / unit / cell)];
      const kindOf = (count: number, a: number, b: number) => (((col * a + row * b + tier * 2 + shift) % count) + count) % count;
      const cast = tier === 0 ? (castRoll < 0.6 ? PEOPLE : ANIMALS) : ANIMALS;
      const sleeper = cast[kindOf(cast.length, 1, 2)];
      const dreamAt = kindOf(kinds, 1, 3);
      const dream = sleeper === sheepMeadow && countRoll < 0.8 ? countingPeople : order[dreamAt];
      const scale = (r / 100) * 1.12;
      const flip = flipRoll < 0.5 ? -1 : 1;
      const tone = warm ? SKIN[Math.floor(skinRoll * SKIN.length)] : lerpColor(light, ink, 0.08 + skinRoll * 0.3);

      const dim = (color: string) => lerpColor(color, sky, 0.24);
      const start = Math.floor(mixRoll * colors.length) + shift;
      const turned = colors.map((_, i) => colors[(i + start) % colors.length]);
      const seen = turned.filter((color) => contrastRatio(dim(color), sky) >= 1.6);
      const cloth = seen.length > 0 ? seen : [glow];
      const nap: SleepColors = {
        a: dim(cloth[0]),
        b: dim(cloth[1 % cloth.length]),
        c: dim(cloth[2 % cloth.length]),
        pale: lerpColor(light, sky, 0.14),
        ink: lerpColor(ink, sky, 0.1),
        skin: lerpColor(tone, sky, 0.12),
        leaf: dim(contrastingColor(sky, [nearestHue(colors, 135), ...cloth], 1.4)),
      };

      ctx.save();
      ctx.translate(x, y);
      ctx.scale(scale, scale);
      const pen = new Pen(ctx, scale, sky);

      ctx.save();
      ctx.translate(0, 52);
      ctx.scale(flip * 0.92, 0.92);
      sleeper.draw(pen, nap);
      ctx.restore();

      // ── The dream
      const cloudX = (leanRoll - 0.5) * 24;
      const cloud = makeCloud(own, cloudX, 2 - 47 * bubbleSize, 86 * bubbleSize, 48 * bubbleSize);
      const [headX, headY] = [sleeper.head[0] * flip * 0.92, sleeper.head[1] * 0.92 + 52];
      const foot = cloud.y + cloud.ry * 0.86;
      ctx.fillStyle = glow;
      for (const [t, size] of [[0.24, 2.6], [0.55, 4.2], [0.9, 6.4]]) {
        const [px, py] = [mix(headX, headX * 0.72 + cloudX * 0.3, t), mix(headY - 4, foot + 2, t)];
        ctx.beginPath();
        ctx.arc(px, py, size, 0, TAU);
        ctx.arc(px + size * 0.9, py + size * 0.3, size * 0.7, 0, TAU);
        ctx.fill();
      }
      const scenes = turned.filter((color) => contrastRatio(color, light) >= 1.35);
      const dreamUp = (at: Cloud, what: Dream, size: number, scene: string) => {
        const rest = withoutColor(turned, scene);
        const loud = rest.filter((color) => contrastRatio(color, scene) >= 1.5);
        while (loud.length < 3) loud.push([contrastingColor(scene, [ink, light], 2), light, lerpColor(scene, light, 0.55)][loud.length]);
        for (const [grow, color] of [[7 * size, withAlpha(glow, 0.14)], [0, glow]] as const) {
          ctx.fillStyle = color;
          ctx.beginPath();
          traceCloud(ctx, at, grow);
          ctx.fill();
        }
        ctx.save();
        ctx.beginPath();
        traceCloud(ctx, at, -5.5 * Math.sqrt(size));
        ctx.clip();
        ctx.fillStyle = scene;
        ctx.fillRect(at.x - 170, at.y - 120, 340, 240);
        ctx.translate(at.x, at.y);
        ctx.scale(size, size);
        what(new Pen(ctx, scale * size, scene), { sky: scene, light, ink: contrastingColor(scene, [ink, light], 1.6), a: loud[0], b: loud[1], c: loud[2], skin: tone });
        ctx.restore();
      };
      const scene = scenes.length > 0 ? scenes[Math.floor(skyRoll * scenes.length)] : colors[0];
      dreamUp(cloud, dream, bubbleSize, scene);
      // Two dreams touch, and something of the second one slips into the first
      const side = leanRoll < 0.5 ? 1 : -1;
      const twin = makeCloud(own, cloud.x + side * 78 * bubbleSize, cloud.y + 46 * bubbleSize, 36 * bubbleSize, 21 * bubbleSize);
      if (twinRoll < dreamMix * 0.62 && scale > 0.5) {
        const second = withoutColor(scenes.length > 0 ? scenes : colors, scene);
        dreamUp(twin, order[(dreamAt + 1 + Math.floor(countRoll * (kinds - 1))) % kinds], 0.43 * bubbleSize, second[Math.floor(countRoll * second.length)]);
      }
      ctx.restore();
    }
  },
};
