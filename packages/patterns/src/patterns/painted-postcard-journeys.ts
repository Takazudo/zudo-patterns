import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'cardSize', label: 'Card Size', min: 0.75, max: 1.25, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'places', label: 'Kinds of Places', min: 0.25, max: 1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'layering', label: 'Layering', min: 0, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Distance between two cards, as a share of the canvas's short side. */
const CELL = 0.52;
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

interface Paints {
  /** The brightest and the darkest paint in the box */
  light: string;
  dark: string;
  /** The colour of the light in this picture: sky, mist and far hills lean to it */
  sky: string;
  glow: string;
  sea: string;
  land: string;
  far: string;
  /** Strong colours for roofs, sails and awnings */
  a: string;
  b: string;
  c: string;
}

/** A loaded brush. Pictures are 150 wide and 100 tall around the origin. */
class Brush {
  constructor(
    readonly ctx: Ctx,
    readonly random: Rand,
    private readonly pixels: number,
  ) {}

  shape(color: string, path: string, alpha = 1) {
    this.ctx.fillStyle = alpha < 1 ? withAlpha(color, alpha) : color;
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.fill();
  }
  line(color: string, width: number, path: string, alpha = 1) {
    const { ctx } = this;
    ctx.strokeStyle = alpha < 1 ? withAlpha(color, alpha) : color;
    ctx.lineWidth = Math.max(width, 0.9 / this.pixels);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    trace(ctx, path);
    ctx.stroke();
  }
  /** A dab with one blunt and one trailing end */
  dab(color: string, x: number, y: number, long: number, wide: number, turn = 0, alpha = 0.9) {
    const { ctx, random } = this;
    const [a, b] = [random(), random()];
    const [c, s] = [Math.cos(turn), Math.sin(turn)];
    const put = (u: number, v: number) => [x + c * u - s * v, y + s * u + c * v] as const;
    const half = long / 2;
    ctx.fillStyle = withAlpha(color, alpha);
    ctx.beginPath();
    ctx.moveTo(...put(-half, -wide * 0.3));
    ctx.quadraticCurveTo(...put(0, -wide * (0.55 + a * 0.3)), ...put(half * 0.9, -wide * 0.35));
    ctx.quadraticCurveTo(...put(half * 1.1, 0), ...put(half * (0.8 + b * 0.15), wide * 0.4));
    ctx.quadraticCurveTo(...put(0, wide * (0.4 + b * 0.3)), ...put(-half, wide * 0.35));
    ctx.quadraticCurveTo(...put(-half * 1.12, 0), ...put(-half, -wide * 0.3));
    ctx.fill();
  }
  /** Rows of broad dabs from one colour into another */
  wash(from: string, to: string, top: number, bottom: number, { rows = 7, spill = 4, left = -75, right = 75, slope = 0 } = {}) {
    const { ctx, random } = this;
    ctx.fillStyle = lerpColor(from, to, 0.5);
    ctx.fillRect(left, top + 1, right - left, bottom - top - 1);
    const tall = (bottom - top) / rows;
    for (let row = 0; row < rows; row++) {
      let x = left - spill * random();
      while (x < right - 6) {
        const long = Math.min(26 + random() * 34, right + spill * (0.2 + random()) - x);
        const t = (row + 0.5 + (random() - 0.5) * 0.7) / rows;
        this.dab(lerpColor(from, to, Math.max(0, Math.min(1, t))), x + long / 2, top + tall * (row + 0.5) + slope * x, long, tall * 1.5, slope + (random() - 0.5) * 0.06, 0.82);
        x += long * 0.78;
      }
    }
  }
  /** Leaves, stones or people as many small touches inside an ellipse */
  dabs(color: string, count: number, x: number, y: number, rx: number, ry: number, size: number, to = color, alpha = 0.95) {
    const { random } = this;
    for (let i = 0; i < count; i++) {
      const [a, r, t, turn] = [random() * TAU, Math.sqrt(random()), random(), random() * 3];
      this.dab(lerpColor(color, to, t), x + Math.cos(a) * r * rx, y + Math.sin(a) * r * ry, size * (0.8 + t * 0.6), size * 0.75, turn, alpha);
    }
  }
  sun(color: string, halo: string, x: number, y: number, r: number) {
    this.shape(halo, `E ${x} ${y} ${r * 1.9} ${r * 1.8}`, 0.35);
    this.shape(color, `E ${x} ${y} ${r} ${r * 0.97}`);
  }
  /** Glints on water */
  glints(color: string, x: number, top: number, bottom: number, wide: number, count = 9) {
    for (let i = 0; i < count; i++) {
      const t = (i + this.random() * 0.6) / count;
      this.dab(color, x + (this.random() - 0.5) * wide * (0.4 + t), mix(top, bottom, t), 7 + 12 * t * this.random(), 1.7 + t * 1.4, 0, 0.9);
    }
  }
}

type Place = (b: Brush, p: Paints) => void;

const lightTone = (p: Paints, color: string, t: number) => lerpColor(color, p.light, t);
const darkTone = (p: Paints, color: string, t: number) => lerpColor(color, p.dark, t);

const harbour: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 2);
  b.sun(p.light, p.glow, 34, -24, 8);
  const houses: [number, number, number, string][] = [[-74, 24, 34, p.a], [-52, 20, 42, p.light], [-34, 19, 31, p.b], [-17, 22, 38, p.c], [3, 17, 28, p.light], [18, 20, 34, p.a]];
  for (const [x, w, h, color] of houses) {
    const wall = lightTone(p, color, 0.35);
    b.shape(wall, `M ${x} 8 L ${x} ${8 - h} ${x + w} ${8 - h + 1} ${x + w} 8 Z`);
    b.shape(darkTone(p, p.a, 0.25), `M ${x - 2} ${9 - h} L ${x + w / 2} ${-4 - h} ${x + w + 2} ${9 - h} Z`);
    for (let r = 0; r < 2; r++) for (let c = 0; c < 2; c++) b.shape(darkTone(p, p.sea, 0.5), `R ${x + 3.5 + c * (w - 11)} ${14 - h + r * 11} 4 6`);
  }
  b.wash(p.sea, darkTone(p, p.sea, 0.35), 7, 50);
  for (const [x, , , color] of houses) for (let i = 0; i < 3; i++) b.dab(lightTone(p, color, 0.2), x + 10, 12 + i * 5, 15 - i * 3, 2, 0, 0.6);
  b.glints(p.light, 36, 12, 46, 20);
  const boat = (x: number, y: number, s: number, hull: string, sail: string) => {
    b.line(p.dark, 1.2 * s, `M ${x} ${y} L ${x} ${y - 40 * s}`);
    b.shape(sail, `M ${x + 2 * s} ${y - 39 * s} Q ${x + 22 * s} ${y - 20 * s} ${x + 20 * s} ${y - 5 * s} L ${x + 2 * s} ${y - 5 * s} Z`);
    b.shape(lightTone(p, sail, 0.45), `M ${x - 2 * s} ${y - 34 * s} L ${x - 14 * s} ${y - 5 * s} ${x - 2 * s} ${y - 5 * s} Z`);
    b.shape(hull, `M ${x - 21 * s} ${y - 2 * s} L ${x + 25 * s} ${y - 3 * s} Q ${x + 18 * s} ${y + 9 * s} ${x + 11 * s} ${y + 9 * s} L ${x - 13 * s} ${y + 9 * s} Z`);
    b.line(p.light, 1.6 * s, `M ${x - 18 * s} ${y + 1 * s} L ${x + 21 * s} ${y}`);
    b.dab(darkTone(p, p.sea, 0.6), x + 2, y + 11 * s, 40 * s, 3 * s, 0, 0.7);
  };
  boat(-34, 26, 0.85, p.b, p.light);
  boat(28, 35, 1.2, p.a, lightTone(p, p.c, 0.3));
};

const desert: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 6);
  b.sun(p.light, p.glow, -30, -20, 12);
  b.shape(lerpColor(p.far, p.glow, 0.4), 'M -76 8 Q -40 -10 -8 2 Q 30 -14 76 0 L 76 14 L -76 14 Z');
  const sand = lerpColor(p.glow, p.a, 0.3);
  b.wash(lightTone(p, sand, 0.25), sand, 6, 50, { rows: 5 });
  b.shape(darkTone(p, sand, 0.32), 'M -76 26 Q -44 6 -8 18 Q -30 28 -26 51 L -76 51 Z');
  b.shape(lightTone(p, sand, 0.4), 'M -8 18 Q 24 6 76 24 L 76 34 Q 26 20 -14 36 Q -20 26 -8 18 Z');
  b.shape(darkTone(p, sand, 0.42), 'M 76 30 Q 34 24 6 51 L 76 51 Z');
  const camel = (x: number, y: number, s: number) => {
    const c = darkTone(p, p.a, 0.62);
    b.shape(c, `M ${x - 13 * s} ${y} Q ${x - 12 * s} ${y - 8 * s} ${x - 6 * s} ${y - 8 * s} Q ${x - 1 * s} ${y - 17 * s} ${x + 4 * s} ${y - 8 * s} Q ${x + 9 * s} ${y - 6 * s} ${x + 12 * s} ${y - 14 * s} L ${x + 20 * s} ${y - 15 * s} ${x + 20 * s} ${y - 11 * s} ${x + 15 * s} ${y - 10 * s} Q ${x + 13 * s} ${y + 2 * s} ${x + 6 * s} ${y + 2 * s} L ${x - 11 * s} ${y + 2 * s} Z`);
    b.line(c, 1.7 * s, `M ${x - 11 * s} ${y} L ${x - 12 * s} ${y + 13 * s} M ${x - 7 * s} ${y} L ${x - 6 * s} ${y + 13 * s} M ${x + 5 * s} ${y} L ${x + 4 * s} ${y + 13 * s} M ${x + 9 * s} ${y - 2 * s} L ${x + 11 * s} ${y + 13 * s}`);
    b.shape(p.b, `M ${x - 4 * s} ${y - 12 * s} L ${x + 3 * s} ${y - 13 * s} ${x + 6 * s} ${y - 1 * s} ${x - 6 * s} ${y - 1 * s} Z`);
    b.shape(p.light, `E ${x} ${y - 19 * s} ${2.8 * s} ${2.8 * s} M ${x - 4 * s} ${y - 11 * s} L ${x} ${y - 18 * s} ${x + 4 * s} ${y - 11 * s} Z`);
  };
  camel(-14, 16, 1.25);
  camel(24, 18, 1.15);
  camel(57, 24, 1);
};

const templeGate: Place = (b, p) => {
  b.wash(p.sky, p.light, -50, 12);
  b.shape(lerpColor(p.far, p.sky, 0.35), 'M -76 10 L -46 -20 -22 2 8 -30 40 0 58 -12 76 4 L 76 14 L -76 14 Z');
  b.wash(p.sea, darkTone(p, p.sea, 0.4), 12, 50);
  const red = p.a;
  for (const x of [-27, 27]) {
    b.shape(red, `M ${x - 4} -26 L ${x + 4} -26 ${x + 5.5} 30 ${x - 5.5} 30 Z`);
    b.shape(darkTone(p, red, 0.4), `M ${x + 1.5} -26 L ${x + 4} -26 ${x + 5.5} 30 ${x + 2} 30 Z`);
    b.shape(p.dark, `R ${x - 6.5} 24 13 8 2`);
    b.dab(red, x, 38, 13, 4, 0, 0.55);
    b.dab(red, x + 2, 45, 9, 3, 0, 0.45);
  }
  b.shape(darkTone(p, red, 0.2), 'M -38 -20 L 38 -20 38 -14 -38 -14 Z M -4 -32 L 4 -32 4 -18 -4 -18 Z');
  b.shape(red, 'M -48 -38 Q 0 -29 48 -38 L 45 -29 Q 0 -23 -45 -29 Z');
  b.shape(p.dark, 'M -51 -43 Q 0 -32 51 -43 L 48 -37 Q 0 -28 -48 -37 Z');
  b.glints(p.light, 0, 18, 46, 40, 8);
  b.line(darkTone(p, p.land, 0.6), 2.4, 'W 78 -46 58 -40 44 -46');
  b.dabs(lightTone(p, p.a, 0.5), 26, 64, -42, 20, 9, 5, p.light);
  b.dabs(darkTone(p, p.land, 0.3), 20, -68, 14, 14, 9, 7, p.land);
};

const snowyPass: Place = (b, p) => {
  b.wash(p.sky, lightTone(p, p.sky, 0.55), -50, 20);
  const rock = lerpColor(p.far, p.dark, 0.3);
  b.shape(lerpColor(rock, p.sky, 0.45), 'M -76 14 L -58 -14 -40 4 -22 -18 0 10 L 0 24 L -76 24 Z');
  b.shape(rock, 'M -40 28 L 6 -44 22 -22 34 -34 78 24 L 78 34 L -40 34 Z');
  b.shape(p.light, 'M -40 28 L 6 -44 9 -36 2 -18 6 -8 -8 4 -6 16 -22 28 Z M 34 -34 L 40 -24 34 -14 42 -2 40 10 58 26 L 78 26 L 78 24 Z');
  b.shape(lightTone(p, rock, 0.35), 'M 9 -36 L 22 -22 18 -8 24 6 12 22 L 8 6 14 -10 Z');
  b.wash(p.light, lightTone(p, p.sky, 0.5), 25, 50, { rows: 4 });
  b.line(lerpColor(p.sky, p.dark, 0.35), 3, 'W -76 48 -30 42 -4 46 24 36 8 31 26 27');
  for (const [x, y, s] of [[-62, 38, 1.4], [-46, 32, 1], [58, 40, 1.35], [70, 33, 1]]) {
    for (let i = 0; i < 3; i++) {
      const [w, t] = [(6 + i * 4) * s, y - (26 - i * 8) * s];
      b.shape(darkTone(p, p.land, 0.35), `M ${x} ${t - 7 * s} L ${x + w} ${t + 7 * s} ${x - w} ${t + 7 * s} Z`);
      b.shape(p.light, `M ${x} ${t - 7 * s} L ${x + w * 0.3} ${t - 1} ${x - w * 0.9} ${t + 6 * s} Z`, 0.9);
    }
  }
  b.shape(p.a, 'M 0 35 L 12 30 24 36 Z');
  b.shape(darkTone(p, p.a, 0.5), 'R 3 34 18 9');
  b.shape(p.glow, 'R 6 36 4 4 R 13 36 4 4');
  b.shape(p.light, 'M -2 34 L 12 27 26 35 22 35 12 31 3 35 Z');
};

const market: Place = (b, p) => {
  b.wash(p.glow, lightTone(p, p.glow, 0.4), -50, 20);
  b.shape(lightTone(p, p.a, 0.45), 'M -76 -44 L -26 -40 -26 20 -76 20 Z');
  b.shape(lightTone(p, p.c, 0.35), 'M 28 -46 L 76 -42 76 20 28 20 Z');
  for (const [x, y] of [[-66, -34], [-46, -34], [38, -36], [56, -36]]) b.shape(darkTone(p, p.sea, 0.45), `M ${x} ${y + 14} L ${x} ${y + 4} Q ${x + 4.5} ${y - 4} ${x + 9} ${y + 4} L ${x + 9} ${y + 14} Z`);
  b.line(p.dark, 0.9, 'M -30 -40 Q 0 -26 30 -42');
  [p.a, p.light, p.b, p.c, p.light, p.a].forEach((c, i) => b.shape(c, `M ${-24 + i * 9} ${-37 + Math.sin((i / 5) * 3) * 5} l 0 0 L ${-17 + i * 9} ${-37 + Math.sin((i / 5) * 3) * 5} ${-20.5 + i * 9} ${-28 + Math.sin((i / 5) * 3) * 5} Z`));
  b.wash(lightTone(p, p.far, 0.55), lightTone(p, p.far, 0.3), 20, 50, { rows: 4 });
  const stall = (x: number, y: number, s: number, color: string, goods: string) => {
    b.shape(darkTone(p, color, 0.55), `R ${x - 23 * s} ${y - 24 * s} ${46 * s} ${26 * s}`);
    b.line(p.dark, 1.6 * s, `M ${x - 24 * s} ${y - 30 * s} L ${x - 24 * s} ${y + 16 * s} M ${x + 24 * s} ${y - 30 * s} L ${x + 24 * s} ${y + 16 * s}`);
    for (let i = 0; i < 6; i++) {
      const [l, w] = [x + (-30 + i * 10) * s, 10 * s];
      b.shape(i % 2 ? p.light : color, `M ${l + (3 - i) * 1.4 * s + 2 * s} ${y - 40 * s} L ${l + (3 - i) * 1.4 * s + w} ${y - 40 * s} ${l + w} ${y - 24 * s} Q ${l + w / 2} ${y - 18 * s} ${l} ${y - 24 * s} Z`);
    }
    b.shape(lerpColor(p.far, p.dark, 0.35), `M ${x - 27 * s} ${y} L ${x + 27 * s} ${y} ${x + 24 * s} ${y + 15 * s} ${x - 24 * s} ${y + 15 * s} Z`);
    b.dabs(goods, 22, x, y - 2 * s, 23 * s, 4.5 * s, 6 * s, lightTone(p, goods, 0.35));
  };
  stall(-44, 26, 1, p.a, p.b);
  stall(46, 26, 1, p.b, p.glow);
  const person = (x: number, y: number, s: number, c: string) => {
    b.shape(c, `M ${x - 6 * s} ${y} L ${x - 4 * s} ${y - 18 * s} Q ${x} ${y - 22 * s} ${x + 4 * s} ${y - 18 * s} L ${x + 6 * s} ${y} Z`);
    b.shape(p.dark, `E ${x} ${y - 24 * s} ${3.4 * s} ${3.8 * s}`);
  };
  person(-6, 32, 0.85, p.c);
  person(8, 40, 1.1, p.dark);
  b.shape(p.glow, 'E 8 13 8 2.4');
};

const nightTrain: Place = (b, p) => {
  const [deep, dusk] = [darkTone(p, p.sea, 0.72), darkTone(p, p.sky, 0.45)];
  b.wash(deep, dusk, -50, 20);
  b.sun(p.light, dusk, 44, -30, 9);
  b.dabs(p.light, 14, -20, -34, 52, 13, 1.8);
  b.shape(darkTone(p, p.far, 0.55), 'M -76 12 L -50 -14 -28 4 -4 -18 26 8 50 -8 76 10 L 76 26 L -76 26 Z');
  b.wash(darkTone(p, p.land, 0.62), darkTone(p, p.land, 0.8), 20, 50, { rows: 4 });
  b.shape(darkTone(p, p.sea, 0.8), 'M -76 26 L 76 26 76 32 -76 32 Z');
  for (let i = 0; i < 5; i++) b.shape(deep, `M ${-66 + i * 32} 50 L ${-66 + i * 32} 40 Q ${-54 + i * 32} 26 ${-42 + i * 32} 40 L ${-42 + i * 32} 50 Z`);
  for (const [x, w] of [[-80, 50], [-27, 44]]) {
    b.shape(p.a, `R ${x} 4 ${w} 20 3`);
    b.shape(lightTone(p, p.a, 0.35), `R ${x} 4 ${w} 4 3`);
    for (let i = 0; i < 5; i++) b.shape(p.glow, `R ${x + 4 + i * (w / 5.2)} 10 6 7 1`);
  }
  b.shape(p.dark, 'M 20 24 L 20 0 34 0 34 8 62 8 Q 68 16 66 24 Z');
  b.shape(p.a, 'M 18 0 L 36 0 36 -4 18 -4 Z R 50 -4 6 13');
  b.shape(p.glow, 'R 23 4 8 7 1 E 66 14 3.4 3.4');
  b.shape(p.glow, 'M 68 12 L 92 4 92 26 68 17 Z', 0.4);
  for (let i = 0; i < 7; i++) b.dab(lightTone(p, dusk, 0.62 - i * 0.03), 50 - i * 15, -10 - i * 2.4 + Math.sin(i) * 3, 15 + i * 3, 7 + i * 1.6, 0.2, 0.85);
  for (let x = -72; x < 66; x += 13) b.shape(p.dark, `E ${x} 25 3.6 3.6`);
};

const lighthouse: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 16);
  for (const [x, y] of [[-52, -32], [-38, -28], [40, -34], [54, -30], [46, -28]]) b.dab(lightTone(p, p.sky, 0.65), x, y, 26, 9, 0.05, 0.9);
  b.wash(p.sea, darkTone(p, p.sea, 0.3), 14, 50);
  b.shape(darkTone(p, p.far, 0.4), 'O -76 20 -50 12 -20 16 14 14 32 24 26 40 0 52 -76 52');
  b.dabs(p.land, 30, -26, 18, 44, 5, 8, lightTone(p, p.land, 0.35));
  b.shape(p.light, 'M -26 16 L -21 -34 -3 -34 3 16 Z');
  b.shape(p.a, 'M -25 4 L -23.6 -8 0 -8 1.6 4 Z M -22.4 -20 L -21.2 -31 -2.6 -31 -1.4 -20 Z');
  b.shape(darkTone(p, p.light, 0.25), 'M -7 -34 L -3 -34 3 16 -3 16 Z', 0.6);
  b.shape(p.dark, 'R -24 -38 24 4 1 M -19 -50 L -12 -56 -5 -50 Z');
  b.shape(p.glow, 'R -18 -50 12 12 1');
  b.shape(p.light, 'M -6 -47 L 78 -52 78 -28 -6 -41 Z', 0.45);
  b.shape(p.b, 'M -62 10 L -47 0 -32 10 Z');
  b.shape(p.light, 'R -59 9 24 12');
  b.shape(darkTone(p, p.b, 0.4), 'R -50 12 6 9');
  for (let i = 0; i < 12; i++) b.dab(p.light, -10 + i * 7.4, 42 - i * 0.8 + Math.sin(i * 2) * 3, 11, 3.6, -0.3 + Math.sin(i) * 0.4);
  b.line(p.dark, 1.3, 'W 34 -10 39 -14 43 -9 47 -14 53 -11 W 54 0 58 -3 61 1 65 -3 69 0');
};

const canal: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 0);
  const row: [number, number, number, string][] = [[-76, 21, 58, p.a], [-54, 18, 50, p.c], [-35, 20, 62, p.b], [17, 19, 56, p.b], [37, 18, 48, p.a], [56, 22, 60, p.c]];
  for (const [x, w, h, c] of row) {
    const [wall, top] = [lightTone(p, c, 0.12), 20 - h];
    b.shape(wall, `M ${x} 20 L ${x} ${top + 4} ${x + w * 0.2} ${top + 4} ${x + w * 0.2} ${top - 2} ${x + w * 0.38} ${top - 2} ${x + w * 0.38} ${top - 8} ${x + w * 0.62} ${top - 8} ${x + w * 0.62} ${top - 2} ${x + w * 0.8} ${top - 2} ${x + w * 0.8} ${top + 4} ${x + w} ${top + 4} ${x + w} 20 Z`);
    for (let r = 0; r < 3; r++) for (let k = 0; k < 2; k++) {
      b.shape(p.light, `R ${x + 3 + k * (w - 11)} ${top + 7 + r * 13} 5.4 9`);
      b.shape(darkTone(p, p.sea, 0.6), `R ${x + 4 + k * (w - 11)} ${top + 8 + r * 13} 3.4 7`);
    }
  }
  b.shape(lerpColor(p.far, p.glow, 0.4), 'M -14 20 L -14 -4 -4 -14 6 -4 17 -6 17 20 Z');
  b.wash(p.sea, darkTone(p, p.sea, 0.4), 20, 50);
  for (const [x, w, , c] of row) for (let i = 0; i < 4; i++) b.dab(c, x + w / 2, 24 + i * 5.4, w * 0.9 - i * 2, 2.6, 0, 0.6);
  b.shape(darkTone(p, p.far, 0.25), 'M -30 24 Q 0 -10 30 24 L 24 24 Q 0 0 -24 24 Z M -32 22 Q 0 -16 32 22 L 32 18 Q 0 -20 -32 18 Z');
  b.shape(p.dark, 'M -34 38 Q -18 46 12 45 Q 32 45 44 32 L 40 32 Q 26 40 8 39 L -26 39 Z');
  b.shape(p.a, 'M -8 39 L 10 39 10 34 -8 34 Z');
  b.line(p.dark, 3.4, 'M -20 39 L -19 27');
  b.shape(p.light, 'E -19 22 3.2 3.4');
  b.line(p.dark, 1.2, 'M -26 18 L -10 50');
};

const waterfall: Place = (b, p) => {
  b.wash(p.sky, lightTone(p, p.sky, 0.5), -50, 0);
  const rock = lerpColor(p.far, p.dark, 0.35);
  b.shape(rock, 'M -76 -34 L -48 -40 -22 -32 -16 28 -76 40 Z M 76 -38 L 46 -42 20 -32 18 28 76 40 Z');
  b.shape(lightTone(p, rock, 0.25), 'M -70 -20 L -46 -28 -40 6 -60 20 Z M 68 -20 L 44 -30 40 8 58 22 Z');
  b.shape(lerpColor(p.sea, p.light, 0.5), 'M -23 -32 Q 0 -36 21 -32 L 19 30 L -17 30 Z');
  for (let i = 0; i < 15; i++) b.dab(i % 3 ? p.light : p.sea, -18 + i * 2.6, -14 + ((i * 17) % 34) - 2, 34, 2.6, Math.PI / 2, 0.9);
  b.wash(p.sea, darkTone(p, p.sea, 0.35), 27, 50, { rows: 4 });
  b.dabs(p.light, 34, 0, 28, 29, 6, 7, lightTone(p, p.sea, 0.6));
  for (const [x, y, rx, ry, n] of [[-58, -36, 24, 11, 34], [54, -38, 26, 11, 34], [-66, 30, 18, 15, 34], [66, 32, 18, 14, 34]]) b.dabs(darkTone(p, p.land, 0.35), n, x, y, rx, ry, 9, lightTone(p, p.land, 0.2));
  ['a', 'glow', 'b', 'c'].forEach((key, i) => b.line(p[key as 'a'], 3, `W -40 ${10 + i * 3} -10 ${-7 + i * 3} 24 ${-8 + i * 3} 48 ${8 + i * 3}`, 0.5));
};

const palmIsland: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 8);
  b.sun(p.light, p.glow, -34, -4, 13);
  b.wash(p.sea, lightTone(p, p.sea, 0.3), 6, 50);
  b.glints(p.light, -34, 9, 46, 24, 11);
  const sand = lightTone(p, p.glow, 0.35);
  b.shape(sand, 'M 78 26 Q 40 16 4 30 Q -20 40 -34 52 L 78 52 Z');
  b.line(p.light, 3, 'W 60 22 30 23 2 32 -20 42 -32 50');
  const palm = (x: number, y: number, s: number, lean: number) => {
    const [tx, ty] = [x + lean * 24 * s, y - 56 * s];
    b.line(darkTone(p, p.a, 0.5), 4 * s, `W ${x} ${y} ${x + lean * 5 * s} ${y - 26 * s} ${tx} ${ty}`);
    for (const a of [-2.9, -2.3, -1.6, -0.9, -0.3, 0.25, 2.85]) {
      const [ex, ey] = [tx + Math.cos(a) * 25 * s, ty + Math.sin(a) * 13 * s + 9 * s];
      b.shape(a < -1.2 ? p.land : darkTone(p, p.land, 0.3), `M ${tx} ${ty} Q ${tx + Math.cos(a) * 16 * s} ${ty + Math.sin(a) * 20 * s - 5 * s} ${ex} ${ey} Q ${tx + Math.cos(a) * 12 * s} ${ty + Math.sin(a) * 12 * s + 3 * s} ${tx} ${ty} Z`);
    }
    b.shape(darkTone(p, p.a, 0.4), `E ${tx - 2 * s} ${ty + 3 * s} ${2.6 * s} ${2.6 * s} E ${tx + 3 * s} ${ty + 3 * s} ${2.6 * s} ${2.6 * s}`);
  };
  palm(52, 34, 1.15, -0.7);
  palm(62, 40, 0.86, 0.3);
  b.line(darkTone(p, p.a, 0.4), 1.5, 'M 12 46 L 16 22');
  b.shape(p.a, 'M 0 26 Q 14 8 32 28 Q 26 25 21 27 Q 16 22 11 26 Q 6 23 0 26 Z');
  b.shape(p.light, 'M 16 16.5 Q 24 19 21 27 Q 16 22 11 26 Q 11 19 16 16.5 Z');
  b.shape(p.b, 'M 18 46 L 40 42 43 46 21 50 Z');
};

const balloons: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 24);
  b.shape(lerpColor(p.far, p.glow, 0.45), 'M -76 18 L -60 2 -50 16 -34 -4 -22 18 -8 6 4 20 22 0 34 18 50 4 62 18 76 8 L 76 30 L -76 30 Z');
  b.wash(lerpColor(p.far, p.a, 0.35), darkTone(p, p.far, 0.25), 24, 50, { rows: 4 });
  for (const [x, h, w] of [[-62, 34, 8], [-48, 24, 6], [34, 30, 8], [48, 42, 9], [66, 28, 7]]) b.shape(lightTone(p, p.far, 0.25), `M ${x - w} 46 L ${x - w * 0.3} ${46 - h} ${x + w * 0.3} ${46 - h} ${x + w} 46 Z`);
  const balloon = (x: number, y: number, s: number, c: string, d: string) => {
    b.shape(c, `M ${x - 4 * s} ${y + 25 * s} C ${x - 12 * s} ${y + 14 * s} ${x - 20 * s} ${y + 8 * s} ${x - 20 * s} ${y - 3 * s} C ${x - 20 * s} ${y - 27 * s} ${x + 20 * s} ${y - 27 * s} ${x + 20 * s} ${y - 3 * s} C ${x + 20 * s} ${y + 8 * s} ${x + 12 * s} ${y + 14 * s} ${x + 4 * s} ${y + 25 * s} Z`);
    b.shape(d, `M ${x - 2 * s} ${y + 25 * s} C ${x - 9 * s} ${y + 8 * s} ${x - 9 * s} ${y - 15 * s} ${x} ${y - 21 * s} C ${x + 9 * s} ${y - 15 * s} ${x + 9 * s} ${y + 8 * s} ${x + 2 * s} ${y + 25 * s} Z`);
    b.shape(p.light, `M ${x - 17 * s} ${y - 8 * s} Q ${x - 13 * s} ${y - 17 * s} ${x - 7 * s} ${y - 19 * s} Q ${x - 13 * s} ${y - 10 * s} ${x - 14 * s} ${y} Z`, 0.5);
    b.line(p.dark, 0.8 * s, `M ${x - 4 * s} ${y + 25 * s} L ${x - 3 * s} ${y + 31 * s} M ${x + 4 * s} ${y + 25 * s} L ${x + 3 * s} ${y + 31 * s}`);
    b.shape(darkTone(p, p.a, 0.5), `R ${x - 4 * s} ${y + 30 * s} ${8 * s} ${6 * s} 1`);
  };
  balloon(-32, -14, 1.2, p.a, p.light);
  balloon(24, -20, 0.95, p.b, p.glow);
  balloon(58, -4, 0.62, p.c, p.light);
  balloon(-4, 8, 0.48, p.light, p.a);
};

const windmill: Place = (b, p) => {
  b.wash(p.sky, lightTone(p, p.sky, 0.6), -50, 14);
  for (const [x, y] of [[-46, -30], [-34, -26], [40, -34], [28, -28]]) b.dab(p.light, x, y, 28, 10, 0, 0.9);
  b.shape(p.land, 'M -76 12 Q -20 4 76 12 L 76 24 L -76 24 Z');
  const rows = [p.a, p.glow, p.b, p.light, p.c];
  for (let i = 0; i < 9; i++) {
    const c = rows[i % rows.length];
    const [t0, t1] = [i / 9, (i + 1) / 9];
    b.shape(i % 2 ? darkTone(p, p.land, 0.25) : c, `M ${-20 + t0 * 36} 16 L ${-20 + t1 * 36} 16 ${mix(-110, 130, t1)} 52 ${mix(-110, 130, t0)} 52 Z`);
    if (i % 2 === 0) for (let k = 0; k < 9; k++) {
      const u = 0.1 + (k / 9) * 0.9;
      b.dab(lightTone(p, c, 0.35), mix(-20 + (t0 + t1) * 18, mix(-110, 130, (t0 + t1) / 2), u * u), mix(16, 52, u * u), 3 + u * 8, 2 + u * 3.4, 0.2);
    }
  }
  b.shape(lightTone(p, p.a, 0.2), 'M 30 20 L 35 -18 51 -18 57 20 Z');
  b.shape(darkTone(p, p.a, 0.35), 'M 46 -18 L 51 -18 57 20 50 20 Z M 33 -17 Q 43 -32 53 -17 Z');
  b.shape(p.dark, 'R 40 9 7 11 R 41 -8 5 6');
  for (let i = 0; i < 4; i++) {
    const a = 0.45 + (i * Math.PI) / 2;
    const [c, s] = [Math.cos(a), Math.sin(a)];
    b.line(p.dark, 1.5, `M 43 -20 L ${43 + c * 32} ${-20 + s * 32}`);
    b.shape(p.light, `M ${43 + c * 8} ${-20 + s * 8} L ${43 + c * 31} ${-20 + s * 31} ${43 + c * 31 - s * 8} ${-20 + s * 31 + c * 8} ${43 + c * 8 - s * 7} ${-20 + s * 8 + c * 7} Z`, 0.92);
  }
};

const aurora: Place = (b, p) => {
  const deep = darkTone(p, p.sea, 0.75);
  b.wash(deep, darkTone(p, p.sky, 0.5), -50, 24);
  b.dabs(p.light, 18, 0, -24, 72, 24, 1.8);
  [p.land, p.sea, p.b].forEach((c, k) => {
    for (let i = 0; i < 22; i++) {
      const x = -74 + i * 7;
      const y = -30 + k * 11 + Math.sin(i * 0.42 + k * 1.7) * 8;
      b.dab(lightTone(p, c, 0.35), x, y, 27, 7.4, Math.PI / 2 + 0.12, 0.6);
    }
  });
  b.shape(darkTone(p, p.far, 0.5), 'M -76 14 L -52 0 -30 12 -4 -2 30 14 54 4 76 14 L 76 30 L -76 30 Z');
  b.wash(lerpColor(p.light, p.sky, 0.25), lerpColor(p.light, p.sky, 0.5), 24, 50, { rows: 4 });
  for (const [x, y, s] of [[-52, 40, 1], [-66, 36, 0.8], [62, 42, 1.1]]) b.shape(darkTone(p, p.land, 0.72), `M ${x} ${y - 34 * s} L ${x + 11 * s} ${y} ${x - 11 * s} ${y} Z`);
  b.shape(p.light, 'M -22 42 Q -20 20 0 20 Q 20 20 22 42 Z');
  b.line(lerpColor(p.sky, p.dark, 0.3), 1, 'M -20 33 L 20 33 M -14 25 L 14 25 M -8 33 L -8 25 M 8 33 L 8 25 M 0 25 L 0 20 M -15 42 L -15 33 M 15 42 L 15 33');
  b.shape(p.glow, 'M -7 42 L -7 36 Q 0 28 7 36 L 7 42 Z');
  b.shape(p.dark, 'E 34 34 3 3.4 M 29 44 L 31 37 37 37 39 44 Z');
};

const bridgeCity: Place = (b, p) => {
  b.wash(p.sky, p.glow, -50, 16);
  b.sun(p.glow, p.a, -8, 6, 14);
  const towers = [[-76, 26], [-66, 38], [-55, 22], [34, 30], [44, 46], [55, 34], [65, 24]];
  for (const [x, h] of towers) {
    b.shape(lerpColor(p.far, p.sky, 0.25), `R ${x} ${16 - h} 11 ${h}`);
    for (let r = 0; r < h / 8 - 1; r++) b.dab(p.glow, x + 3 + (r % 2) * 5, 20 - h + r * 7, 3, 3, 0);
  }
  b.wash(p.sea, darkTone(p, p.sea, 0.45), 16, 50);
  b.glints(p.glow, -8, 19, 46, 26, 10);
  const red = p.a;
  for (const x of [-34, 34]) {
    b.shape(red, `M ${x - 6} 34 L ${x - 5} -38 ${x - 1.6} -38 ${x - 1.6} 34 Z M ${x + 1.6} 34 L ${x + 1.6} -38 ${x + 5} -38 ${x + 6} 34 Z R ${x - 5} -30 10 3 R ${x - 5} -16 10 3 R ${x - 5} -2 10 3`);
    b.shape(p.dark, `R ${x - 9} 31 18 6 1`);
  }
  b.line(darkTone(p, red, 0.2), 1.8, 'M -80 -4 Q -52 6 -34 -37 Q 0 32 34 -37 Q 52 6 80 -4');
  for (let x = -72; x <= 72; x += 6) {
    const d = Math.abs(x) < 34 ? x / 34 : (Math.abs(x) - 34) / 40;
    const y = Math.abs(x) < 34 ? 0 - 36 * d * d - 2 : -36 + 36 * Math.min(1, d * 1.2);
    b.line(darkTone(p, red, 0.2), 0.6, `M ${x} ${y} L ${x} 12`);
  }
  b.shape(red, 'M -78 10 L 78 10 78 16 -78 16 Z');
  b.shape(p.light, 'M -10 40 L 18 40 14 46 -6 46 Z R 0 35 8 5');
};

const jungleRuin: Place = (b, p) => {
  b.wash(p.glow, lightTone(p, p.sky, 0.3), -50, 24);
  b.dabs(lerpColor(p.land, p.glow, 0.4), 40, 0, 4, 76, 16, 14, lerpColor(p.land, p.sky, 0.4));
  const stone = lerpColor(p.light, p.far, 0.42);
  for (let i = 0; i < 6; i++) {
    const [w, y] = [44 - i * 6.4, 34 - i * 10.4];
    b.shape(lightTone(p, stone, 0.2), `M ${-w} ${y} L ${-w + 3} ${y - 11} ${w - 3} ${y - 11} ${w} ${y} Z`);
    b.shape(darkTone(p, stone, 0.3), `M ${w * 0.28} ${y} L ${w * 0.28} ${y - 11} ${w - 3} ${y - 11} ${w} ${y} Z`, 0.75);
    b.line(darkTone(p, stone, 0.45), 0.9, `M ${-w + 3} ${y - 11} L ${w - 3} ${y - 11}`);
  }
  b.shape(lightTone(p, stone, 0.35), 'R -11 -44 22 16');
  b.shape(p.dark, 'R -4 -39 8 11');
  b.shape(lightTone(p, stone, 0.45), 'M -8 34 L -4 -28 4 -28 8 34 Z');
  for (let y = -24; y < 34; y += 5) b.line(darkTone(p, stone, 0.4), 0.8, `M ${-4.6 - (y + 28) * 0.06} ${y} L ${4.6 + (y + 28) * 0.06} ${y}`);
  b.wash(p.land, darkTone(p, p.land, 0.4), 33, 50, { rows: 3 });
  for (const [x, y, n] of [[-66, 20, 44], [66, 18, 44], [-60, -34, 18], [64, -34, 18]]) b.dabs(darkTone(p, p.land, 0.45), n, x, y, 20, 26, 11, p.land);
  const bird = (x: number, y: number, s: number, c: string) => b.shape(c, `M ${x} ${y} Q ${x + 8 * s} ${y - 14 * s} ${x + 19 * s} ${y - 14 * s} Q ${x + 12 * s} ${y - 5 * s} ${x + 8 * s} ${y + 1 * s} L ${x + 2 * s} ${y + 15 * s} L ${x} ${y + 5 * s} Q ${x - 9 * s} ${y + 5 * s} ${x - 15 * s} ${y - 6 * s} Q ${x - 6 * s} ${y - 7 * s} ${x} ${y} Z`);
  bird(-38, -26, 1, p.a);
  bird(38, -10, 0.8, p.b);
};

const cherryCastle: Place = (b, p) => {
  b.wash(p.sky, lightTone(p, p.sky, 0.55), -50, 20);
  b.shape(lerpColor(p.far, p.sky, 0.4), 'M -76 14 Q -50 6 -36 -10 L -28 -10 Q -14 8 10 14 L 10 24 L -76 24 Z');
  b.shape(p.light, 'M -44 0 L -36 -10 -28 -10 -20 0 -27 -3 -32 1 -38 -3 Z');
  b.shape(darkTone(p, p.far, 0.3), 'M -6 36 Q 2 26 4 14 L 60 14 Q 62 26 70 36 Z');
  b.dabs(lightTone(p, p.far, 0.3), 24, 32, 26, 28, 7, 7, darkTone(p, p.far, 0.15));
  const roof = darkTone(p, p.sea, 0.55);
  for (const [y, w, h] of [[14, 25, 15], [-6, 18, 13], [-23, 11, 10]]) {
    b.shape(p.light, `R ${32 - w * 0.78} ${y - h} ${w * 1.56} ${h}`);
    for (let i = 0; i < 4; i++) b.shape(roof, `R ${32 - w * 0.6 + i * w * 0.34} ${y - h * 0.62} ${w * 0.16} ${h * 0.34}`);
    b.shape(roof, `M ${32 - w * 1.24} ${y - h + 3} Q ${32 - w * 0.7} ${y - h} ${32 - w * 0.5} ${y - h - 8} L ${32 + w * 0.5} ${y - h - 8} Q ${32 + w * 0.7} ${y - h} ${32 + w * 1.24} ${y - h + 3} Z`);
  }
  b.shape(p.glow, 'M 25 -41 L 23 -46 28 -42 Z M 39 -41 L 41 -46 36 -42 Z');
  b.wash(p.sea, darkTone(p, p.sea, 0.3), 36, 50, { rows: 3 });
  const [pink, pale] = [lightTone(p, p.a, 0.45), lightTone(p, p.a, 0.8)];
  b.line(darkTone(p, p.a, 0.7), 5, 'W -58 52 -54 30 -62 6');
  b.line(darkTone(p, p.a, 0.7), 3, 'W -54 30 -36 12 -22 6');
  b.dabs(pink, 60, -56, -6, 24, 20, 8, pale);
  b.dabs(pink, 34, -28, 6, 17, 11, 7, pale);
  b.dabs(pale, 14, -10, 42, 50, 7, 3, pink);
};

const PLACES: Place[] = [harbour, desert, templeGate, snowyPass, market, nightTrain, lighthouse, balloons, canal, palmIsland, aurora, windmill, waterfall, bridgeCity, jungleRuin, cherryCastle];

// scheme-mode: semantic — bg as the faded map, the strongest colour as ink, the palette as paint
export const paintedPostcardJourneys: PatternGenerator = {
  name: 'painted-postcard-journeys',
  displayName: 'Painted Postcard Journeys',
  description:
    'Small painted postcards of harbours, deserts, temple gates, snowy passes, markets, night trains and lighthouses pinned over a faded map, in loose brush strokes with pale taped edges, string from pin to pin and dried leaves.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const cardSize = getParam(options, paramDefs, 'cardSize');
    const places = getParam(options, paramDefs, 'places');
    const layering = getParam(options, paramDefs, 'layering');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);
    const mapOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.3, 0.55, 0.75]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const by = (hue: number) => nearestHue(colors, hue);
    const paper = lerpColor(light, by(45), 0.06);
    const string = lerpColor(by(5), strongest, 0.12);

    const size = CELL * Math.hypot(Math.min(width, height) / granularity, 230) * 0.94;
    const visible = pictureTest(options, { unit: size });
    const px = (size * cardSize) / 172;
    const [slideX, slideY, spin] = [whole(), whole(), (whole() - 0.5) * 0.24];
    const order = PLACES.map((place) => ({ place, key: whole() }))
      .sort((a, b) => a.key - b.key)
      .slice(0, Math.max(4, Math.round(PLACES.length * places)))
      .map(({ place }) => place);

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(spin);
    const cols = Math.ceil(Math.hypot(width, height) / size / 2) + 2;
    const inFrame = (x: number, y: number, reach: number) => visible(x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin), reach);

    // ── The map: land, coast lines, roads, a grid and little signs
    const mapInk = lerpColor(bg, strongest, night ? 0.3 : 0.36);
    const seaTone = lerpColor(bg, by(205), night ? 0.16 : 0.24);
    ctx.fillStyle = seaTone;
    ctx.fillRect(-width, -height, width * 2, height * 2);
    const landAt = (x: number, y: number) =>
      Math.sin(x * 1.1 + slideX * TAU) * Math.cos(y * 1.3 + slideY * TAU) + 0.55 * Math.sin(x * 2.3 - y * 1.7 + slideY * 9) + 0.3 * Math.sin(x * 4.1 + y * 3.7 + slideX * 7);
    const fine = 0.125;
    const span = Math.ceil(cols / fine);
    const crossing = (from: number, to: number, level: number) => (level - from) / (to - from);
    const contour = (level: number, fill: boolean) => {
      ctx.beginPath();
      for (let i = -span; i < span; i++) {
        for (let j = -span; j < span; j++) {
          const [x, y] = [i * fine, j * fine];
          if (!inFrame(x, y, 0.2)) continue;
          const corners = [[x, y], [x + fine, y], [x + fine, y + fine], [x, y + fine]];
          const values = corners.map(([u, v]) => landAt(u, v));
          const inside = values.map((v) => v > level);
          if (!inside.includes(true)) continue;
          const outline: number[][] = [];
          const cuts: number[][] = [];
          for (let k = 0; k < 4; k++) {
            const n = (k + 1) % 4;
            if (inside[k]) outline.push(corners[k]);
            if (inside[k] !== inside[n]) {
              const t = crossing(values[k], values[n], level);
              const cut = [mix(corners[k][0], corners[n][0], t), mix(corners[k][1], corners[n][1], t)];
              outline.push(cut);
              cuts.push(cut);
            }
          }
          const path = fill ? outline : cuts;
          path.forEach(([u, v], k) => (k === 0 || (!fill && k % 2 === 0) ? ctx.moveTo(u * size, v * size) : ctx.lineTo(u * size, v * size)));
          if (fill) ctx.closePath();
        }
      }
    };
    const land = lerpColor(bg, by(80), night ? 0.12 : 0.2);
    contour(0.1, true);
    ctx.fillStyle = land;
    ctx.strokeStyle = land;
    ctx.lineWidth = 1;
    ctx.fill();
    ctx.stroke();
    contour(0.75, true);
    ctx.fillStyle = lerpColor(land, by(35), night ? 0.12 : 0.22);
    ctx.fill();
    const hair = Math.max(1, size * 0.006);
    for (const [level, alpha, wide] of [[0.1, 0.9, 1.6], [-0.08, 0.45, 0.8], [-0.24, 0.28, 0.8], [0.75, 0.4, 0.8]]) {
      contour(level, false);
      ctx.strokeStyle = withAlpha(mapInk, alpha);
      ctx.lineWidth = hair * wide;
      ctx.stroke();
    }
    ctx.strokeStyle = withAlpha(mapInk, 0.26);
    ctx.lineWidth = hair * 0.8;
    ctx.beginPath();
    for (let i = -cols; i <= cols; i++) {
      const [gx, gy] = [(i + slideX) * size * 0.9, (i + slideY) * size * 0.9];
      ctx.moveTo(gx, -cols * size);
      ctx.lineTo(gx, cols * size);
      ctx.moveTo(-cols * size, gy);
      ctx.lineTo(cols * size, gy);
    }
    ctx.stroke();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (let i = -cols * 2; i <= cols * 2; i++) {
      for (let j = -cols * 2; j <= cols * 2; j++) {
        const random = mapOf(i, j);
        const [x, y, roll] = [(i + random()) * 0.5, (j + random()) * 0.5, random()];
        if (!inFrame(x, y, 0.2)) continue;
        const [cx, cy, s] = [x * size, y * size, size * 0.034];
        const height = landAt(x, y);
        ctx.strokeStyle = withAlpha(mapInk, 0.75);
        ctx.lineWidth = hair * 1.3;
        ctx.beginPath();
        if (height > 0.7) {
          for (const d of [-1.5, 0, 1.4]) {
            ctx.moveTo(cx + d * s - s, cy + s * 0.6);
            ctx.lineTo(cx + d * s, cy - s * (d === 0 ? 1.2 : 0.7));
            ctx.lineTo(cx + d * s + s, cy + s * 0.6);
          }
        } else if (height > 0.18) {
          ctx.rect(cx - s * 0.5, cy - s * 0.3, s, s * 0.8);
          ctx.moveTo(cx - s * 0.7, cy - s * 0.3);
          ctx.lineTo(cx, cy - s);
          ctx.lineTo(cx + s * 0.7, cy - s * 0.3);
        } else if (height < -0.3 && roll < 0.6) {
          for (const d of [-0.6, 0.4]) {
            ctx.moveTo(cx - s * 1.6, cy + d * s);
            ctx.quadraticCurveTo(cx - s * 0.8, cy + d * s - s * 0.8, cx, cy + d * s);
            ctx.quadraticCurveTo(cx + s * 0.8, cy + d * s + s * 0.8, cx + s * 1.6, cy + d * s);
          }
        }
        ctx.stroke();
      }
    }

    // ── Cards, laid down one over the other
    interface Card {
      x: number;
      y: number;
      turn: number;
      place: Place;
      random: Rand;
      col: number;
      row: number;
      depth: number;
    }
    const cards: Card[] = [];
    // Strides that show every place along a row and never the same one next door
    const shares = (a: number, b: number): number => (b === 0 ? a : shares(b, a % b));
    const across = [5, 3, 7].find((n) => shares(n, order.length) === 1) ?? 1;
    const down = [3, 4, 2, 6, 1].find((n) => [n, across - n, across + n].every((d) => d % order.length !== 0)) ?? 2;
    const [stepX, stepY] = [mix(1.16, 0.93, layering), mix(0.98, 0.72, layering)].map((step) => step * mix(1, cardSize, 0.75));
    const reachX = Math.ceil(cols / stepX) + 1;
    const reachY = Math.ceil(cols / stepY) + 1;
    for (let col = -reachX; col <= reachX; col++) {
      for (let row = -reachY; row <= reachY; row++) {
        const random = placeOf(col, row);
        const [jx, jy, turn, depth] = [random(), random(), random(), random()];
        cards.push({
          x: (col + slideX + (Math.abs(row) % 2) * 0.5 + (jx - 0.5) * 0.18) * stepX,
          y: (row + slideY + (jy - 0.5) * 0.2) * stepY,
          turn: (turn - 0.5) * mix(0.3, 0.5, layering),
          place: order[(((col * across + row * down) % order.length) + order.length) % order.length],
          random,
          col,
          row,
          depth,
        });
      }
    }
    const pinOf = ({ x, y, turn }: Card) => {
      const reach = -0.27 * cardSize;
      return { x: x - Math.sin(turn) * reach, y: y + Math.cos(turn) * reach };
    };
    const leaf = (x: number, y: number, turn: number, long: number, color: string) => {
      ctx.save();
      ctx.translate(x * size, y * size);
      ctx.rotate(turn);
      const s = long * size;
      ctx.lineJoin = 'round';
      for (const [shift, fillStyle] of [[0.03, withAlpha('#000000', night ? 0.35 : 0.18)], [0, color]] as const) {
        ctx.fillStyle = fillStyle;
        ctx.beginPath();
        for (let i = 0; i < 7; i++) {
          const t = i / 6;
          const [px0, py0] = [0, s * (0.5 - t) + shift * s];
          for (const side of i === 6 ? [0] : [-1, 1]) {
            const a = side * 1.05;
            const l = s * (0.34 - t * 0.12);
            const [ex, ey] = [px0 + Math.sin(a) * l, py0 - Math.cos(a) * l];
            const [nx, ny] = [Math.cos(a) * l * 0.26, Math.sin(a) * l * 0.26];
            ctx.moveTo(px0, py0);
            ctx.quadraticCurveTo((px0 + ex) / 2 + nx, (py0 + ey) / 2 + ny, ex, ey);
            ctx.quadraticCurveTo((px0 + ex) / 2 - nx, (py0 + ey) / 2 - ny, px0, py0);
          }
        }
        ctx.fill();
      }
      ctx.strokeStyle = lerpColor(color, dark, 0.35);
      ctx.lineWidth = Math.max(1, s * 0.02);
      ctx.beginPath();
      ctx.moveTo(0, s * 0.72);
      ctx.quadraticCurveTo(s * 0.05, 0, 0, -s * 0.5);
      ctx.stroke();
      ctx.restore();
    };

    const paint = (card: Card) => {
      const { random } = card;
      const [skyRoll, swap, curl, tapeRoll] = [random(), random(), random(), random()];
      const own = forkRand(random);
      const shift = Math.floor(swap * colors.length);
      const pick = (i: number) => colors[(shift + i) % colors.length];
      const warm = by(8);
      const skyBase = [by(205), by(28), by(300), by(190)][Math.floor(skyRoll * 4)];
      const p: Paints = {
        light: lerpColor(light, '#ffffff', night ? 0.15 : 0.3),
        dark: lerpColor(dark, '#000000', 0.12),
        sky: lerpColor(skyBase, light, 0.3),
        glow: lerpColor(by(45), light, 0.25),
        sea: by(205),
        land: by(125),
        far: lerpColor(by(260), by(200), 0.5),
        a: swap < 0.6 ? warm : pick(0),
        b: pick(1),
        c: pick(2),
      };
      const [w, h] = [150, 100];
      ctx.save();
      ctx.translate(card.x * size, card.y * size);
      ctx.rotate(card.turn);
      ctx.scale(px, px);
      const [cw, ch] = [w / 2 + 8, h / 2 + 8];
      const lift = curl * 5;
      const edge = `M ${-cw} ${-ch} L ${cw} ${-ch} ${cw} ${ch - 14} Q ${cw - 1} ${ch - 4} ${cw - 7} ${ch - lift * 0.6} L ${-cw} ${ch} Z`;
      ctx.fillStyle = '#000000';
      for (const [d, alpha] of [[7, 0.08], [4.4, 0.1], [2, 0.13]]) {
        ctx.save();
        ctx.translate(d * 0.5, d);
        ctx.globalAlpha = night ? alpha * 2 : alpha;
        ctx.beginPath();
        trace(ctx, edge);
        ctx.fill();
        ctx.restore();
      }
      const brush = new Brush(ctx, own, px);
      brush.shape(lerpColor(paper, '#ffffff', night ? 0.28 : 0.45), edge);
      // The painting runs over its taped frame a little
      ctx.save();
      ctx.beginPath();
      const rough: number[] = [];
      for (let i = 0; i < 44; i++) {
        const t = (i / 44) * 4;
        const side = Math.floor(t);
        const u = (t - side) * 2 - 1;
        const out = own() < 0.16 ? own() * 5.5 : (own() - 0.4) * 1.6;
        const [ex, ey] = [w / 2 + out, h / 2 + out];
        rough.push(...[[u * (w / 2), -ey], [ex, u * (h / 2)], [-u * (w / 2), ey], [-ex, -u * (h / 2)]][side]);
      }
      rough.forEach((v, i) => i % 2 === 0 && (i === 0 ? ctx.moveTo(v, rough[i + 1]) : ctx.lineTo(v, rough[i + 1])));
      ctx.closePath();
      ctx.clip();
      card.place(brush, p);
      ctx.restore();
      if (tapeRoll < 0.3) {
        const side = tapeRoll < 0.15 ? -1 : 1;
        ctx.save();
        ctx.translate(side * (cw - 6), ch - 6);
        ctx.rotate(-side * 0.75);
        ctx.fillStyle = withAlpha(lerpColor(pick(0), light, 0.45), 0.85);
        ctx.fillRect(-21, -7, 42, 14);
        ctx.fillStyle = withAlpha('#ffffff', 0.18);
        ctx.fillRect(-21, -4, 42, 3);
        ctx.restore();
      }
      ctx.restore();
    };

    cards.sort((a, b) => a.depth - b.depth || a.col - b.col || a.row - b.row);
    for (const card of cards) {
      const fallen = forkRand(card.random);
      if (!inFrame(card.x, card.y, 0.85)) continue;
      const [roll, dx, dy, turn, tone] = [fallen(), fallen(), fallen(), fallen(), fallen()];
      if (roll < 0.6) leaf(card.x + (dx < 0.5 ? -0.46 : 0.46) * cardSize, card.y + (dy - 0.5) * 0.7, turn * TAU, 0.34, lerpColor([by(35), by(12), by(95)][Math.floor(tone * 3)], dark, 0.12));
      paint(card);
    }

    // ── String from pin to pin, over everything
    const pins = new Map(cards.map((card) => [`${card.col} ${card.row}`, card]));
    const tug = (from: Card, to: Card) => {
      const [a, b] = [pinOf(from), pinOf(to)];
      if (!inFrame((a.x + b.x) / 2, (a.y + b.y) / 2, 1)) return;
      const sag = 0.08 + (from.depth * 0.5 + to.depth * 0.5) * 0.07;
      for (const [d, color, wide] of [[0.022, withAlpha('#000000', night ? 0.4 : 0.22), 1.1], [0, string, 1]] as const) {
        ctx.strokeStyle = color;
        ctx.lineWidth = Math.max(1.2, size * 0.0098) * wide;
        ctx.beginPath();
        ctx.moveTo(a.x * size, (a.y + d) * size);
        ctx.quadraticCurveTo(((a.x + b.x) / 2) * size, ((a.y + b.y) / 2 + sag + d) * size, b.x * size, (b.y + d) * size);
        ctx.stroke();
      }
    };
    for (const card of cards) {
      const { col, row } = card;
      const next = pins.get(`${col + 1} ${row}`);
      if (next && (col + row * 2) % 3 !== 0) tug(card, next);
      const below = pins.get(`${col} ${row + 1}`);
      if (below && (((col - row) % 3) + 3) % 3 === 0) tug(card, below);
    }
    for (const card of cards) {
      const { x, y } = pinOf(card);
      if (!inFrame(x, y, 0.1)) continue;
      const r = Math.max(2.4, size * 0.03);
      const head = colors[(((card.col + card.row * 2) % colors.length) + colors.length) % colors.length];
      ctx.fillStyle = withAlpha('#000000', 0.25);
      ctx.beginPath();
      ctx.ellipse(x * size + r * 0.5, y * size + r * 0.7, r * 1.05, r * 0.9, 0.4, 0, TAU);
      ctx.fill();
      ctx.fillStyle = lerpColor(head, dark, 0.3);
      ctx.beginPath();
      ctx.arc(x * size, y * size, r, 0, TAU);
      ctx.fill();
      ctx.fillStyle = head;
      ctx.beginPath();
      ctx.arc(x * size - r * 0.1, y * size - r * 0.12, r * 0.8, 0, TAU);
      ctx.fill();
      ctx.fillStyle = withAlpha('#ffffff', 0.65);
      ctx.beginPath();
      ctx.arc(x * size - r * 0.3, y * size - r * 0.34, r * 0.25, 0, TAU);
      ctx.fill();
    }
    ctx.restore();
  },
};
