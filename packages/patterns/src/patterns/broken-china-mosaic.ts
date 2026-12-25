import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, nearestHue, pictureTest, withoutColor, type Point, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'shardSize', label: 'Shard Size', min: 0.75, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'chinaMix', label: 'Painted China', min: 0.2, max: 1, step: 0.05, defaultValue: 0.8 },
  { type: 'slider', key: 'curves', label: 'Curves', min: 0.15, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Radius of a dinner plate in drawing units, and as a share of the canvas's short side */
const PLATE = 50;
const PLATE_SHARE = 0.128;
type Ctx = CanvasRenderingContext2D;

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

const known = new Map<string, [name: string, numbers: number[]][]>();

/**
 * Path text with absolute numbers: M, L, Q, C and Z as in SVG, E x y rx ry [turn]
 * for an ellipse, R x y w h [r] for a box, and O or W for a closed or an open
 * curve through the listed points.
 */
function trace(ctx: Ctx, text: string) {
  // Every shard paints its whole dish again, so each path text is read only once
  let steps = known.get(text);
  if (!steps) {
    steps = Array.from(text.matchAll(/([A-Z])([^A-Z]*)/g), ([, name, rest]) => [name, (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number)]);
    if (known.size > 1500) known.clear();
    known.set(text, steps);
  }
  for (const [name, n] of steps) {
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

class Glaze {
  constructor(readonly ctx: Ctx, private readonly thin: number) {}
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
  /** The same small path set `count` times around the plate */
  ring(count: number, draw: (i: number) => void, from = 0) {
    const { ctx } = this;
    for (let i = 0; i < count; i++) {
      ctx.save();
      ctx.rotate(from + (i / count) * TAU);
      draw(i);
      ctx.restore();
    }
  }
}

interface Tones {
  white: string;
  blue: string;
  gold: string;
  red: string;
  green: string;
  a: string;
  b: string;
  ink: string;
}

const blossom = (g: Glaze, color: string, heart: string, x: number, y: number, r: number, petals = 6) => {
  let path = '';
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * TAU + 0.3;
    path += `E ${x + Math.cos(a) * r * 0.58} ${y + Math.sin(a) * r * 0.58} ${r * 0.46} ${r * 0.34} ${a} `;
  }
  g.fill(color, path);
  g.fill(heart, `E ${x} ${y} ${r * 0.28} ${r * 0.28}`);
};

/** Plates have radius 100 around the origin. */
type Design = (g: Glaze, t: Tones) => void;

const birdPlate: Design = (g, { white, blue, red, green, gold }) => {
  g.fill(blue, 'E 0 0 100 100');
  g.ring(20, () => g.fill(white, 'E 86 0 5.4 7'));
  g.fill(white, 'E 0 0 73 73');
  g.line(blue, 2.4, 'E 0 0 66 66');
  g.line(lerpColor(blue, green, 0.5), 4.4, 'W -62 34 -28 36 6 30 34 38 60 26');
  for (const [x, y, a] of [[-48, 26, -0.7], [-38, 45, 0.7], [22, 44, 0.6], [46, 22, -0.8], [40, 44, 0.9]]) g.fill(green, `E ${x} ${y} 11 5 ${a}`);
  blossom(g, red, gold, -54, 14, 12, 5);
  blossom(g, red, gold, 50, 4, 13, 5);
  g.fill(blue, 'M -54 -20 Q -44 -28 -37 -30 Q -24 -42 -8 -28 Q 20 -20 30 6 L 62 30 46 32 24 24 Q 0 36 -20 22 Q -40 8 -40 -14 Z');
  g.fill(red, 'M -39 -10 Q -22 2 -14 24 Q -36 14 -39 -10 Z');
  g.fill(lerpColor(blue, white, 0.45), 'M -10 -14 Q 20 -10 32 16 Q 8 22 -6 6 Z');
  g.line(blue, 1.8, 'M 0 -6 Q 14 0 22 14 M -2 2 Q 8 8 14 16');
  g.fill(gold, 'M -56 -20 L -40 -27 -40 -16 Z');
  g.fill(white, 'E -28 -24 4.6 4.6');
  g.fill(lerpColor(blue, '#000000', 0.5), 'E -28.6 -24 2.4 2.4');
};

const rosePlate: Design = (g, { white, red, green, gold }) => {
  g.fill(gold, 'E 0 0 100 100');
  g.fill(white, 'E 0 0 94 94');
  g.line(gold, 3, 'E 0 0 82 82');
  for (const a of [0.5, 2.2, 3.9, 5.4]) {
    g.ctx.save();
    g.ctx.rotate(a);
    g.fill(green, 'M 34 0 Q 52 -22 76 0 Q 52 22 34 0 Z');
    g.line(white, 1.8, 'M 40 0 L 68 0');
    g.ctx.restore();
  }
  const pale = lerpColor(red, white, 0.35);
  for (let i = 0; i < 6; i++) g.fill(i % 2 ? pale : lerpColor(red, white, 0.18), `E ${Math.cos((i / 6) * TAU) * 25} ${Math.sin((i / 6) * TAU) * 25} 23 21`);
  g.fill(red, 'E 0 0 28 27');
  g.line(pale, 4, 'W -20 6 -8 20 14 16 20 -4 6 -18 -10 -12 -10 4 4 8 9 -2 1 -6');
};

const ringPlate: Design = (g, { white, blue, gold }) => {
  g.fill(blue, 'E 0 0 100 100');
  g.fill(white, 'E 0 0 90 90');
  g.line(blue, 3, 'E 0 0 82 82 E 0 0 75 75');
  g.line(blue, 9, 'E 0 0 58 58');
  g.line(gold, 3, 'E 0 0 47 47');
  g.line(blue, 3, 'E 0 0 34 34');
  g.ring(8, () => g.fill(blue, 'M 0 0 Q 12 -7 26 0 Q 12 7 0 0 Z'));
};

const wreathPlate: Design = (g, { white, a, b, gold, green }) => {
  g.fill(white, 'E 0 0 100 100');
  g.line(green, 6, 'E 0 0 96 96');
  g.line(green, 2.6, 'E 0 0 66 66');
  g.ring(9, (i) => {
    g.fill(green, 'E 58 14 10 4.6 0.9 E 76 14 10 4.6 -0.9');
    blossom(g, i % 2 ? a : b, gold, 67, 0, 15, 5);
  });
  blossom(g, a, gold, 0, 0, 32, 8);
};

const fishPlate: Design = (g, { white, blue, a, gold, ink }) => {
  g.fill(white, 'E 0 0 100 100');
  g.ring(14, () => g.line(blue, 5, 'M 84 -19 Q 98 -10 86 0 Q 76 10 84 19'));
  g.line(blue, 3, 'E 0 0 70 70');
  g.fill(a, 'M -56 0 Q -20 -40 26 -8 L 54 -30 Q 48 0 54 30 L 26 8 Q -20 40 -56 0 Z');
  g.fill(gold, 'M -14 -24 Q 4 -44 20 -36 Q 14 -24 10 -17 Z M -10 24 Q 0 40 12 36 L 8 18 Z');
  g.line(white, 3, 'M -24 -20 Q -12 0 -24 20 M -8 -14 Q 2 -7 -8 0 Q 2 7 -8 14 M 8 -10 Q 18 0 8 10 M 36 -10 L 48 -18 M 36 0 L 48 0 M 36 10 L 48 18');
  g.fill(white, 'E -38 -5 6.6 6.6');
  g.fill(ink, 'E -39 -5 3.4 3.4');
};

const folkPlate: Design = (g, { white, a, b, gold, red }) => {
  g.fill(b, 'E 0 0 100 100');
  g.ring(16, () => g.fill(white, 'E 88 0 5 5'));
  g.fill(white, 'E 0 0 77 77');
  g.ring(8, (i) => {
    g.fill(i % 2 ? a : red, 'M 16 0 Q 44 -26 72 0 Q 44 26 16 0 Z');
    g.fill(gold, 'M 26 0 Q 42 -11 56 0 Q 42 11 26 0 Z');
  });
  g.ring(8, () => g.fill(b, 'E 62 0 5.6 5.6'), Math.PI / 8);
  g.fill(b, 'E 0 0 17 17');
  g.fill(gold, 'E 0 0 8 8');
};

const lemonPlate: Design = (g, { white, gold, green, blue }) => {
  g.fill(white, 'E 0 0 100 100');
  g.line(blue, 5, 'E 0 0 95 95');
  g.line(green, 3, 'E 0 0 58 58');
  g.ring(7, () => {
    g.fill(green, 'M 58 -8 Q 60 -32 84 -34 Q 82 -12 58 -8 Z M 56 10 Q 42 22 30 14 Q 40 0 56 10 Z');
    g.fill(gold, 'M 54 2 Q 60 -8 72 -3 Q 82 0 87 9 Q 80 18 69 16 Q 56 14 54 2 Z');
    g.line(lerpColor(gold, white, 0.6), 3, 'M 62 2 Q 66 -1 71 1');
  });
};

const checkPlate: Design = (g, { white, red, green, ink, a }) => {
  g.fill(white, 'E 0 0 100 100');
  g.ring(24, (i) => g.fill(i % 2 ? red : white, `M 80 -10.6 Q 81.4 0 80 10.6 L 99.2 13 Q 100.6 0 99.2 -13 Z`));
  g.ring(24, (i) => g.fill(i % 2 ? white : red, `M 64 -8.4 Q 65 0 64 8.4 L 80 10.6 Q 81.4 0 80 -10.6 Z`));
  g.line(green, 4, 'M -16 14 Q -12 -24 14 -40 M 22 20 Q 20 -14 14 -40');
  g.fill(green, 'M 14 -40 Q 32 -54 48 -38 Q 32 -26 14 -40 Z');
  g.fill(lerpColor(red, a, 0.2), 'E -18 24 17 16 E 22 28 17 16');
  g.fill(white, 'E -24 18 4.4 3 -0.6 E 16 22 4.4 3 -0.6');
  g.fill(ink, 'E -16 12 2 1.4 E 22 16 2 1.4');
};

const nightPlate: Design = (g, { blue, gold, white }) => {
  g.fill(gold, 'E 0 0 100 100');
  g.fill(lerpColor(blue, '#000000', 0.18), 'E 0 0 93 93');
  g.line(gold, 2.6, 'E 0 0 70 70');
  g.ring(12, (i) => g.fill(i % 2 ? white : gold, 'M 82 -8 L 84 -2 90 0 84 2 82 8 80 2 74 0 80 -2 Z'));
  g.fill(gold, 'M 16 -44 Q -40 -42 -38 6 Q -34 48 20 40 Q -12 30 -12 -2 Q -12 -30 16 -44 Z');
  g.fill(white, 'M 24 -18 L 28 -6 40 -2 28 2 24 14 20 2 8 -2 20 -6 Z M 40 22 L 42 28 48 30 42 32 40 38 38 32 32 30 38 28 Z');
};

const cottagePlate: Design = (g, { white, green, red, blue, gold }) => {
  g.fill(green, 'E 0 0 100 100');
  g.fill(white, 'E 0 0 92 92');
  g.ring(18, () => g.fill(green, 'M 78 0 Q 82 -9 90 -7 Q 90 1 78 0 Z M 78 2 Q 80 11 88 11 Q 89 4 78 2 Z'));
  g.fill(lerpColor(blue, white, 0.62), 'E 0 0 70 70');
  g.fill(lerpColor(green, white, 0.25), 'M -69 12 Q -30 -8 6 12 Q 40 -4 69 12 Q 60 70 0 70 Q -60 70 -69 12 Z');
  g.fill(white, 'R -28 0 46 34 E -24 -40 12 7 E -12 -44 12 9');
  g.fill(red, 'M -36 4 L -20 -22 12 -22 28 4 Z R 4 -34 9 16');
  g.fill(blue, 'R -20 10 11 11 R 2 12 10 22');
  g.fill(lerpColor(green, blue, 0.35), 'E 44 -8 17 24');
  g.line(lerpColor(red, green, 0.4), 5, 'M 44 8 L 44 36');
  g.line(gold, 7, 'M 6 36 Q 6 50 -14 66');
};

const plainPlate: Design = (g, { a, white, gold }) => {
  g.fill(a, 'E 0 0 100 100');
  g.line(lerpColor(a, white, 0.55), 5, 'E 0 0 84 84');
  g.line(gold, 3, 'E 0 0 74 74');
  g.fill(lerpColor(a, white, 0.16), 'E 0 0 60 60');
};

const DESIGNS: Design[] = [birdPlate, folkPlate, rosePlate, ringPlate, lemonPlate, nightPlate, wreathPlate, fishPlate, checkPlate, cottagePlate];

interface Pot {
  body: string;
  /** Handle and spout, laid as whole pieces */
  extras: (g: Glaze, color: string, halo: string, joint: number) => void;
  paint: (g: Glaze, t: Tones, body: string) => void;
  reach: number;
}
const bent = (path: string, wide: number) => (g: Glaze, color: string, halo: string, joint: number) => {
  g.line(halo, wide + joint * 2, path);
  g.line(color, wide, path);
  g.ctx.save();
  g.ctx.translate(-wide * 0.16, -wide * 0.2);
  g.line(withAlpha('#ffffff', 0.55), wide * 0.2, path);
  g.ctx.restore();
};
const CUP = 'M -30 -24 L 30 -24 Q 29 14 13 22 L 13 27 -13 27 -13 22 Q -29 14 -30 -24 Z';
const TEAPOT = 'M -14 -22 Q -12 -32 0 -32 Q 12 -32 14 -22 Q 34 -14 33 6 Q 31 24 16 28 L -16 28 Q -31 24 -33 6 Q -34 -14 -14 -22 Z';
const JUG = 'M -20 -34 L 22 -34 Q 14 -16 22 2 Q 26 24 14 30 L -14 30 Q -26 24 -22 2 Q -14 -14 -20 -34 Z';
const POTS: Pot[] = [
  {
    body: CUP, reach: 34, extras: bent('M 29 -14 C 48 -18 48 10 24 10', 6.5),
    paint: (g, { white, blue, gold }, body) => {
      g.fill(white, body);
      g.line(blue, 2.4, 'M -32 -8 L 32 -8 M -32 -2 L 32 -2 M -30 4 L 30 4 M -28 10 L 28 10');
      g.line(gold, 6, 'M -32 -23 L 32 -23');
    },
  },
  {
    body: TEAPOT, reach: 44,
    extras: (g, color, halo, joint) => {
      bent('M -30 -6 C -54 -16 -52 20 -28 16', 6)(g, color, halo, joint);
      const spout = 'M 26 14 Q 44 10 44 -10 L 54 -16 Q 54 18 30 26 Z';
      g.line(halo, joint * 2, spout);
      g.fill(color, spout);
      g.line(halo, joint * 2, 'E 0 -37 5 5');
      g.fill(color, 'E 0 -37 5 5');
    },
    paint: (g, { a, white, gold, red }, body) => {
      g.fill(a, body);
      g.line(gold, 3, 'M -20 -20 Q 0 -13 20 -20');
      blossom(g, white, gold, 0, 5, 17, 7);
      g.fill(red, 'E -24 8 3.6 3.6 E 24 8 3.6 3.6');
    },
  },
  {
    body: CUP, reach: 34, extras: bent('M -29 -14 C -48 -18 -48 10 -24 10', 6.5),
    paint: (g, { white, red, green, gold }, body) => {
      g.fill(white, body);
      g.line(gold, 5, 'M -32 -23 L 32 -23');
      g.fill(green, 'E -15 6 7 3 0.7 E 15 6 7 3 -0.7 E 0 15 3 6');
      blossom(g, red, gold, 0, -2, 15, 6);
    },
  },
  {
    body: JUG, reach: 38, extras: bent('M 18 -26 C 42 -26 42 8 23 10', 6),
    paint: (g, { blue, white, gold }, body) => {
      g.fill(blue, body);
      let dots = '';
      for (let row = 0; row < 6; row++) for (let i = -3; i < 4; i++) dots += `E ${i * 9 + (row % 2) * 4.5} ${-24 + row * 9.6} 2.3 2.3 `;
      g.fill(white, dots);
      g.line(gold, 4, 'M -22 -33 L 24 -33');
    },
  },
];

/** Cut a polygon by the half plane nearer to `a` than to `b` */
function nearer(poly: Point[], a: Point, b: Point): Point[] {
  const [mx, my, nx, ny] = [(a.x + b.x) / 2, (a.y + b.y) / 2, b.x - a.x, b.y - a.y];
  const side = (p: Point) => (p.x - mx) * nx + (p.y - my) * ny;
  const out: Point[] = [];
  for (let i = 0; i < poly.length; i++) {
    const [p, q] = [poly[i], poly[(i + 1) % poly.length]];
    const [sp, sq] = [side(p), side(q)];
    if (sp <= 0) out.push(p);
    if (sp < 0 !== sq < 0 && sp !== sq) {
      const t = sp / (sp - sq);
      out.push({ x: mix(p.x, q.x, t), y: mix(p.y, q.y, t) });
    }
  }
  return out;
}

// scheme-mode: semantic — bg as the mortar, the light end as white china, the palette as glazes
export const brokenChinaMosaic: PatternGenerator = {
  name: 'broken-china-mosaic',
  displayName: 'Broken China Mosaic',
  description:
    'A wavy garden bench and wall covered with broken plates, cups and teapots: birds, roses, lemons, blue rings and gold rims split into glossy curved shards, set in thick pale joints that follow the big rolling forms.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const shardSize = getParam(options, paramDefs, 'shardSize');
    const chinaMix = getParam(options, paramDefs, 'chinaMix');
    const curves = getParam(options, paramDefs, 'curves');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const seedOf = forkPlaces(rand);
    const clusterOf = forkPlaces(rand);
    const plateOf = forkPlaces(rand);
    const tileOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.12, 0.42, 0.66]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const by = (hue: number) => nearestHue(colors, hue);
    const pick = <T>(items: readonly T[], i: number) => items[((i % items.length) + items.length) % items.length];
    const white = lerpColor(light, '#ffffff', night ? 0.2 : 0.72);
    const mortar = night ? lerpColor(bg, light, 0.2) : lerpColor(lerpColor(bg, dark, 0.13), by(40), 0.08);
    const ink = lerpColor(dark, '#000000', 0.2);
    /** Night palettes can hold glazes almost as pale as the china: fire those darker */
    const fired = (color: string) => (contrastRatio(color, white) < 1.7 ? lerpColor(color, dark, 0.5) : color);
    const tonesFor = (k: number): Tones => ({
      white,
      blue: fired(by(218)),
      gold: fired(lerpColor(by(44), dark, 0.06)),
      red: fired(by(6)),
      green: fired(by(135)),
      a: fired(pick(colors, k)),
      b: fired(pick(colors, k + 2)),
      ink,
    });

    const px = (PLATE_SHARE * Math.hypot(Math.min(width, height) / granularity, 230) * 0.94) / PLATE;
    const visible = pictureTest(options, { unit: px });
    const glaze = new Glaze(ctx, 1 / px);
    const joint = Math.max(3.2, 1.5 / px);
    const [slideX, slideY, phaseA, phaseB, shift] = [whole() * 400, whole() * 300, whole() * TAU, whole() * TAU, Math.floor(whole() * 60)];

    ctx.fillStyle = mortar;
    ctx.fillRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(px, px);
    const [halfW, halfH] = [width / px / 2, height / px / 2];

    // ── The form: wall, rolled edge, bench, rolled edge, over and over
    const bands = [
      { kind: 'wall', tall: 122 },
      { kind: 'roll', tall: 21 },
      { kind: 'bench', tall: 88 },
      { kind: 'roll', tall: 21 },
    ] as const;
    const period = bands.reduce((sum, { tall }) => sum + tall, 0);
    const swell = curves * 44;
    /** Height of the seam that would run at `base` on a flat wall */
    const seam = (base: number, x: number) => base + swell * (Math.sin(x / 74 + phaseA + base * 0.0021) + 0.36 * Math.sin(x / 33 + phaseB + base * 0.006));

    const polygon = (points: readonly Point[]) => {
      ctx.beginPath();
      points.forEach(({ x, y }, i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
    };
    /** Paint inside a shard, give it a bright and a dark edge, and lay the joint around it */
    const shard = (points: readonly Point[], glint: number, paint: () => void) => {
      ctx.save();
      polygon(points);
      ctx.clip();
      ctx.save();
      paint();
      ctx.restore();
      const inset = joint * 0.5;
      ctx.lineWidth = joint * 0.8;
      ctx.lineJoin = 'bevel';
      ctx.save();
      if (px > 0.9) {
        ctx.translate(-inset, -inset);
        ctx.strokeStyle = withAlpha(ink, 0.17);
        polygon(points);
        ctx.stroke();
        ctx.translate(inset, inset);
      }
      ctx.translate(inset, inset);
      ctx.strokeStyle = withAlpha('#ffffff', 0.5);
      polygon(points);
      ctx.stroke();
      ctx.restore();
      if (glint < 0.3 && px > 0.8) {
        const { x, y } = points[0];
        const next = points[1];
        ctx.strokeStyle = withAlpha('#ffffff', 0.42);
        ctx.lineWidth = joint * (0.8 + glint * 3);
        ctx.lineCap = 'round';
        ctx.beginPath();
        const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
        const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
        ctx.moveTo(mix(x, cx, 0.42), mix(y, cy, 0.42));
        ctx.lineTo(mix(mix(x, next.x, 0.55), cx, 0.42), mix(mix(y, next.y, 0.55), cy, 0.42));
        ctx.stroke();
      }
      ctx.restore();
      ctx.strokeStyle = mortar;
      ctx.lineWidth = joint;
      ctx.lineJoin = 'round';
      polygon(points);
      ctx.stroke();
    };

    /** Small pieces: neighbours come from the same dish, so lines and flowers run on from one to the next */
    // Far away they grow, so that shards stay shards and do not turn into gravel
    const coarse = Math.max(1, Math.min(1.7, 1 / px));
    const cell = 19.5 * mix(1, shardSize, 0.8) * coarse;
    const crumbs = (band: number, set: number, base: number, tall: number) => {
      const seedAt = (i: number, j: number) => {
        const random = seedOf(set * 4 + band, i, j);
        return { x: (i + 0.5 + (random() - 0.5) * 0.86) * cell, y: (j + 0.5 + (random() - 0.5) * 0.8) * cell, glint: random(), tilt: random() - 0.5 };
      };
      const rows = Math.ceil(tall / cell) + 1;
      const first = Math.floor((-halfW - slideX) / cell) - 2;
      const last = Math.ceil((halfW - slideX) / cell) + 2;
      for (let i = first; i <= last; i++) {
        for (let j = -1; j < rows; j++) {
          const seed = seedAt(i, j);
          const place = (p: Point) => ({ x: p.x + slideX, y: seam(base, p.x + slideX) + p.y });
          const centre = place(seed);
          if (!visible(centre.x, centre.y, cell * 1.6)) continue;
          let poly: Point[] = [
            { x: seed.x - cell * 1.6, y: seed.y - cell * 1.6 }, { x: seed.x + cell * 1.6, y: seed.y - cell * 1.6 },
            { x: seed.x + cell * 1.6, y: seed.y + cell * 1.6 }, { x: seed.x - cell * 1.6, y: seed.y + cell * 1.6 },
          ];
          for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) if (di !== 0 || dj !== 0) poly = nearer(poly, seed, seedAt(i + di, j + dj));
          // Straight cuts along the two seams of the band
          poly = nearer(poly, { x: 0, y: joint * 0.4 + 1 }, { x: 0, y: joint * 0.4 - 1 });
          poly = nearer(poly, { x: 0, y: tall - joint * 0.4 - 1 }, { x: 0, y: tall - joint * 0.4 + 1 });
          if (poly.length < 3) continue;
          const points = poly.map(place);
          const [gi, gj] = [Math.floor(seed.x / 47), Math.floor(seed.y / 47)];
          const dish = clusterOf(set * 4 + band, gi, gj);
          const [style, hue, angle, second] = [dish(), dish(), dish(), dish()];
          const middle = place({ x: (gi + 0.5) * 47, y: (gj + 0.5) * 47 });
          const color = pick(colors, Math.floor(hue * 60));
          const painted = second < chinaMix;
          const ground = style < 0.22 || (painted && style < 0.8) ? white : color;
          shard(points, seed.glint, () => {
            polygon(points);
            ctx.fillStyle = lerpColor(ground, ground === white ? color : white, 0.05 + Math.abs(seed.tilt) * 0.12);
            ctx.fill();
            if (!painted || px < 0.55) return;
            ctx.save();
            ctx.translate(middle.x, middle.y);
            ctx.rotate(angle * TAU + seed.tilt * 0.22);
            if (style < 0.27) {
              let lines = '';
              for (let l = -5; l <= 5; l++) lines += `M -52 ${l * 7} L 52 ${l * 7} `;
              glaze.line(by(218), 2, lines);
            } else if (style < 0.5) {
              glaze.fill(by(135), 'E 24 -14 13 6 -0.6 E -22 18 13 6 -0.6 E 14 24 11 5 1 E -14 -24 11 5 1');
              blossom(glaze, color, lerpColor(by(44), dark, 0.06), 0, 0, 23, 6);
              blossom(glaze, pick(colors, Math.floor(hue * 60) + 1), white, 31, 14, 11, 5);
              blossom(glaze, pick(colors, Math.floor(hue * 60) + 1), white, -31, -12, 11, 5);
            } else if (style < 0.66) {
              glaze.fill(color, 'R -60 -9 120 13');
              glaze.line(lerpColor(by(44), dark, 0.06), 3, 'M -60 10 L 60 10');
              glaze.line(color, 1.6, 'M -60 16 L 60 16 M -60 -15 L 60 -15');
            } else {
              let dots = '';
              for (let a = -4; a <= 4; a++) for (let b = -4; b <= 4; b++) dots += `E ${a * 11 + (Math.abs(b) % 2) * 5.5} ${b * 9.6} 2.6 2.6 `;
              glaze.fill(style < 0.8 ? color : white, dots);
            }
            ctx.restore();
          });
        }
      }
    };

    /** Break a dish into a few middle pieces and a ring of rim pieces, each laid a little out of place */
    const setDish = (radius: number, random: Rand, inner: number, outer: number, paint: () => void) => {
      const seeds: Point[] = [];
      const start = random() * TAU;
      const scatter = (count: number, distance: number, from: number) => {
        for (let i = 0; i < count; i++) {
          const a = from + ((i + (random() - 0.5) * 0.7) / count) * TAU;
          const d = radius * distance * (0.86 + random() * 0.28);
          seeds.push({ x: Math.cos(a) * d, y: Math.sin(a) * d });
        }
      };
      scatter(inner, inner === 1 ? 0.12 : 0.34, start);
      scatter(outer, 0.86, start + 0.4);
      const far = radius * 1.3;
      for (const seed of seeds) {
        const [glint, tilt, dx, dy] = [random(), random(), random(), random()];
        let points: Point[] = [{ x: -far, y: -far }, { x: far, y: -far }, { x: far, y: far }, { x: -far, y: far }];
        for (const other of seeds) if (other !== seed) points = nearer(points, seed, other);
        if (points.length < 3) continue;
        shard(points, glint, () => {
          ctx.translate((dx - 0.5) * radius * 0.09, (dy - 0.5) * radius * 0.09);
          ctx.rotate((tilt - 0.5) * 0.13);
          paint();
        });
      }
    };
    /** Pieces along the rim and in the middle, fewer when the shards are large */
    const broken = (count: number) => Math.max(4, Math.round(count / mix(1, shardSize, 1.1) / mix(1, coarse, 0.4)));

    const plate = (x: number, y: number, r: number, k: number, random: Rand, painted: boolean) => {
      const [turn, kind] = [(random() - 0.5) * 0.9, random()];
      const design = painted ? pick(DESIGNS, k) : kind < 0.5 ? plainPlate : ringPlate;
      const tones = tonesFor(k);
      const large = r > 36;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(turn);
      glaze.fill(mortar, `E 0 0 ${r + joint} ${r + joint}`);
      ctx.beginPath();
      ctx.arc(0, 0, r + joint * 0.6, 0, TAU);
      ctx.clip();
      setDish(r, random, shardSize > 1.25 || !large ? 1 : coarse > 1.2 ? 2 : 3, broken(large ? 8 : 6), () => {
        glaze.fill(mortar, 'R -200 -200 400 400');
        ctx.scale(r / 100, r / 100);
        design(glaze, tones);
        glaze.line(withAlpha(ink, 0.1), 2.4, 'E 0 0 62 62');
        glaze.line(withAlpha('#ffffff', 0.5), 4, 'M -52 -72 Q -76 -52 -84 -22');
      });
      ctx.restore();
    };

    const pot = (x: number, y: number, scale: number, k: number, random: Rand, painted: boolean) => {
      const { body, extras, paint } = pick(POTS, k);
      const tones = tonesFor(k * 2 + 1);
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((random() - 0.5) * 0.4);
      ctx.scale(scale, scale);
      extras(glaze, painted ? tones.a : lerpColor(tones.a, white, 0.3), mortar, joint);
      glaze.line(mortar, joint * 2.2, body);
      ctx.beginPath();
      trace(ctx, body);
      ctx.clip();
      setDish(34, random, 1, broken(5), () => {
        glaze.fill(mortar, 'R -200 -200 400 400');
        if (painted) paint(glaze, tones, body);
        else glaze.fill(tones.b, body);
      });
      glaze.line(mortar, joint * 0.6, body);
      ctx.restore();
    };

    const strip = (base: number, tall: number, from: number, to: number) => {
      ctx.beginPath();
      for (let x = -halfW - 8; x <= halfW + 8; x += 6) ctx.lineTo(x, seam(base, x) + tall * from);
      for (let x = halfW + 8; x >= -halfW - 8; x -= 6) ctx.lineTo(x, seam(base, x) + tall * to);
      ctx.closePath();
    };

    const slope = (base: number, x: number) => (seam(base, x + 12) - seam(base, x - 12)) / 24;
    const roll = (set: number, band: number, top: number, tall: number) => {
      // One row of tiles, bent over the edge
      strip(top, tall, 0, 1);
      ctx.fillStyle = mortar;
      ctx.fill();
      const wide = 23 * mix(1, shardSize, 0.8);
      const first = Math.floor((-halfW - slideX) / wide) - 2;
      const last = Math.ceil((halfW - slideX) / wide) + 2;
      const edgeAt = (i: number) => {
        const random = tileOf(set * 4 + band, i);
        return { x: (i + (random() - 0.5) * 0.5) * wide + slideX, lean: (random() - 0.5) * 7, tone: random(), glint: random() };
      };
      for (let i = first; i <= last; i++) {
        const [a, b] = [edgeAt(i), edgeAt(i + 1)];
        const mid = (a.x + b.x) / 2;
        if (!visible(a.x, seam(top, a.x), 40)) continue;
        const at = (x: number, v: number) => ({ x, y: seam(top, x) + v });
        const points = [at(a.x + a.lean, 0), at(mid, 0), at(b.x + b.lean, 0), at(b.x - b.lean, tall), at(mid, tall), at(a.x - a.lean, tall)];
        const color = i % 2 ? white : pick(colors, Math.floor(i / 2) + set + band);
        shard(points, a.glint, () => {
          polygon(points);
          ctx.fillStyle = color;
          ctx.fill();
          if (a.tone > chinaMix * 0.7 || px < 0.55) return;
          ctx.translate(mid, seam(top, mid) + tall / 2);
          ctx.rotate(Math.atan(slope(top, mid)));
          const gold = lerpColor(by(44), dark, 0.06);
          if (i % 2) blossom(glaze, pick(colors, i + set), gold, 0, 0, 7, 5);
          else glaze.line(a.tone < chinaMix * 0.35 ? white : gold, 2, 'M -20 -5 L 20 -5 M -20 5 L 20 5');
        });
      }
    };
    const field = (set: number, band: number, top: number, tall: number, wall: boolean) => {
      crumbs(band, set, top, tall);
      const step = wall ? 116 : 92;
      const first = Math.floor((-halfW - slideX) / step) - 1;
      const last = Math.ceil((halfW - slideX) / step) + 1;
      for (let i = first; i <= last; i++) {
        const random = plateOf(set * 4 + band, i);
        const [jx, jy, size, china] = [random(), random(), random(), random()];
        const own = forkRand(random);
        const x = (i + 0.5 + (jx - 0.5) * 0.12) * step + slideX;
        const lean = slope(top, x);
        // Where the form runs steeply, less of a plate fits between the two edges
        const fit = Math.cos(Math.atan(lean));
        const y = seam(top, x) + tall / 2 + (jy - 0.5) * (wall ? 12 : 8) * fit;
        if (!visible(x, y, 70)) continue;
        const painted = china < chinaMix * 1.1;
        const k = i * 3 + set * 5 + shift;
        if (wall) plate(x, y, PLATE * Math.min(0.9 + size * 0.16, fit * 1.2), k, own, painted);
        else if ((((i + set) % 3) + 3) % 3 === 0) plate(x, y, (33 + size * 5) * Math.min(1, fit * 1.15), k + 1, own, painted);
        else pot(x, y, (1.02 + size * 0.14) * Math.min(1, fit * 1.12), i + set * 2 + shift, own, painted);
      }
    };
    /** The form turns away from the light: from, to, tone and strength across a band */
    const shades: Record<'wall' | 'roll' | 'bench', [number, number, string, number][]> = {
      wall: [[0, 0.05, ink, 0.2], [0, 0.11, ink, 0.12], [0.8, 1, ink, 0.05], [0.9, 1, ink, 0.07]],
      roll: [[0.12, 0.34, '#ffffff', 0.3], [0.66, 1, ink, 0.14], [0.84, 1, ink, 0.16]],
      bench: [[0, 0.09, ink, 0.24], [0, 0.18, ink, 0.12], [0.3, 0.6, '#ffffff', 0.06], [0.76, 1, ink, 0.07], [0.88, 1, ink, 0.09]],
    };

    const sets = Math.ceil((halfH + 90) / period) + 1;
    // The rolled edges lie over the dishes on both sides of them
    for (const rolls of [false, true]) {
      for (let set = -sets; set <= sets; set++) {
        let base = set * period + (slideY % period);
        bands.forEach(({ kind, tall }, band) => {
          const top = base;
          base += tall;
          if ((kind === 'roll') !== rolls || top - 70 > halfH || base + 70 < -halfH) return;
          if (kind === 'roll') roll(set, band, top, tall);
          else field(set, band, top, tall, kind === 'wall');
          for (const [from, to, tone, alpha] of shades[kind]) {
            strip(top, tall, from, to);
            ctx.fillStyle = withAlpha(tone, alpha);
            ctx.fill();
          }
          if (kind !== 'roll') return;
          ctx.strokeStyle = mortar;
          ctx.lineWidth = joint * 1.1;
          for (const edge of [0, 1]) {
            ctx.beginPath();
            for (let x = -halfW - 8; x <= halfW + 8; x += 6) ctx.lineTo(x, seam(top, x) + tall * edge);
            ctx.stroke();
          }
        });
      }
    }
    ctx.restore();
  },
};
