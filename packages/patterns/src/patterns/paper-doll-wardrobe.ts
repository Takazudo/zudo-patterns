import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { contrastRatio, getParam, getStaticParamKeys, lerpColor, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { forkPlaces, forkRand, hasWarmth, nearestHue, pictureTest, withoutColor, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'dollSize', label: 'Doll Size', min: 0.75, max: 1.3, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'outfits', label: 'Outfits (kinds, and dolls dressed)', min: 0.2, max: 1, step: 0.05, defaultValue: 0.85 },
  { type: 'slider', key: 'scraps', label: 'Paper Scraps', min: 0.1, max: 1, step: 0.05, defaultValue: 0.65 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
/** Height of a doll, as a share of the canvas's short side. */
const DOLL = 0.42;
type Ctx = CanvasRenderingContext2D;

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

/** The path and its mirror image about x = 0 */
function both(path: string): string {
  const mirrored = path.replace(/([A-Z])([^A-Z]*)/g, (_, name: string, rest: string) => {
    const n = (rest.match(/-?\d*\.?\d+/g) ?? []).map(Number);
    if (name === 'R') n[0] = -n[0] - n[2];
    else if (name === 'E') [n[0], n[4]] = [-n[0], Math.PI - (n[4] ?? 0)];
    else for (let i = 0; i < n.length; i += 2) n[i] = -n[i];
    return `${name} ${n.join(' ')} `;
  });
  return `${path} ${mirrored}`;
}

type Fabric = 'dots' | 'stripes' | 'checks' | 'flowers' | 'stars';

class Pen {
  readonly thin: number;
  readonly plain: boolean;
  constructor(readonly ctx: Ctx, readonly pixels: number) {
    this.thin = 1 / pixels;
    this.plain = pixels < 0.5;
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
  inside(path: string, draw: () => void) {
    this.ctx.save();
    this.ctx.beginPath();
    trace(this.ctx, path);
    this.ctx.clip();
    draw();
    this.ctx.restore();
  }
  star(color: string, x: number, y: number, r: number, points = 5) {
    const { ctx } = this;
    ctx.fillStyle = color;
    ctx.beginPath();
    for (let i = 0; i < points * 2; i++) {
      const a = (i / (points * 2)) * TAU - Math.PI / 2;
      const k = i % 2 ? r * 0.46 : r;
      ctx.lineTo(x + Math.cos(a) * k, y + Math.sin(a) * k);
    }
    ctx.closePath();
    ctx.fill();
  }
  /** A printed cloth inside `path` */
  print(kind: Fabric, path: string, base: string, mark: string, step = 11) {
    this.fill(base, path);
    if (this.plain && kind !== 'stripes') return;
    this.inside(path, () => {
      const { ctx } = this;
      ctx.fillStyle = mark;
      if (kind === 'stripes') {
        for (let y = -96; y < 100; y += step) ctx.fillRect(-70, y, 140, step * 0.42);
        return;
      }
      if (kind === 'checks') {
        ctx.fillStyle = withAlpha(mark, 0.55);
        for (let y = -96; y < 100; y += step) ctx.fillRect(-70, y, 140, step * 0.45);
        for (let x = -66; x < 70; x += step) ctx.fillRect(x, -96, step * 0.45, 200);
        return;
      }
      for (let row = 0, y = -96; y < 100; y += step * 0.86, row++) {
        for (let x = -70 + (row % 2) * step * 0.5; x < 70; x += step) {
          if (kind === 'stars') this.star(mark, x, y, step * 0.27);
          else if (kind === 'dots') this.fill(mark, `E ${x} ${y} ${step * 0.2} ${step * 0.2}`);
          else {
            const r = step * 0.17;
            this.fill(mark, `E ${x - r} ${y} ${r} ${r} E ${x + r} ${y} ${r} ${r} E ${x} ${y - r} ${r} ${r} E ${x} ${y + r} ${r} ${r}`);
            this.fill(base, `E ${x} ${y} ${r * 0.6} ${r * 0.6}`);
          }
        }
      }
    });
  }
}

interface Cloth {
  /** Main colour, two more, and the trimming */
  a: string;
  b: string;
  c: string;
  trim: string;
  ink: string;
  yellow: string;
  green: string;
  blue: string;
  steel: string;
  fabric: Fabric;
  shade: (color: string, t?: number) => string;
}

/**
 * All clothes are drawn on the one body that every doll shares: 200 tall, feet
 * at y = 95, waist at y = -8, shoulders at y = -38 and hands at (±40, 9).
 */
interface Outfit {
  cut: string;
  /** Ring that frames the face of a hooded costume: x, y, rx, ry, width */
  hood?: [number, number, number, number, number];
  tabs: [x: number, y: number, turn: number][];
  top: number;
  bottom: number;
  art: (pen: Pen, cloth: Cloth) => void;
}

const LONG = both('M 5 -38 Q 18 -41 23 -33 L 43 -5 32 4 14 -17 8 -20 Z');
const SHORT = both('M 5 -38 Q 18 -41 23 -33 L 32 -20 20 -13 14 -19 Z');
const CUFFS = both('M 38.5 -11 L 43 -5 32 4 27.5 -2.5 Z');
const LEGS = 'M -16 0 L 16 0 19 84 4 84 0 20 -4 84 -19 84 Z';
const SHOULDERS: [number, number, number][] = [[-13, -38, -0.12], [13, -38, 0.12]];

const RAINCOAT = 'M -16 -38 Q 0 -30 16 -38 L 17 -12 29 44 Q 0 53 -29 44 L -17 -12 Z';
const raincoat: Outfit = {
  cut: LONG + RAINCOAT,
  tabs: [...SHOULDERS, [-25, 22, -1.35], [25, 22, 1.35]],
  top: -47, bottom: 50,
  art: (pen, { yellow, c, ink, trim, shade }) => {
    pen.fill(shade(yellow, 0.12), LONG);
    pen.fill(yellow, RAINCOAT);
    pen.fill(shade(yellow, 0.3), `${CUFFS} M -29 44 L -27.6 38 Q 0 46 27.6 38 L 29 44 Q 0 53 -29 44 Z`);
    pen.fill(shade(yellow, 0.2), 'M -15 -37 Q 0 -22 15 -37 Q 19 -47 9 -45 Q 0 -39 -9 -45 Q -19 -47 -15 -37 Z');
    pen.line(shade(yellow, 0.42), 1.3, 'M 0 -28 L 1 49');
    pen.fill(shade(yellow, 0.22), 'R -21 14 14 13 2 R 8 14 14 13 2');
    pen.line(shade(yellow, 0.42), 1.1, 'M -21 18 L -7 18 M 8 18 L 22 18');
    for (const y of [-18, -4, 10, 24]) pen.fill(c, `E 5 ${y} 2.7 2.7`);
    pen.line(ink, 1, both('W 9 -26 7 -19 9 -14'));
    pen.fill(trim, both('E 9 -13 1.6 1.6'));
  },
};

const GOWN = 'M -14 -31 Q -7 -37 0 -28 Q 7 -37 14 -31 L 12 -8 Q 44 18 51 84 Q 44 91 34 87 Q 26 93 17 89 Q 8 94 0 89 Q -8 94 -17 89 Q -26 93 -34 87 Q -44 91 -51 84 Q -44 18 -12 -8 Z';
const ballGown: Outfit = {
  cut: `${GOWN} ${both('E 21 -29 9 8')}`,
  tabs: [...SHOULDERS.map(([x, y, t]) => [x * 0.8, y + 5, t] as [number, number, number]), [-39, 26, -1.2], [39, 26, 1.2]],
  top: -40, bottom: 92,
  art: (pen, { a, b, trim, shade, fabric }) => {
    pen.fill(shade(a, 0.1), both('E 21 -29 9 8'));
    pen.print(fabric === 'stripes' ? 'flowers' : fabric, GOWN, a, lerpColor(a, trim, 0.55), 15);
    pen.fill(lerpColor(a, trim, 0.78), 'M 0 -8 Q 14 30 17 89 Q 8 94 0 89 Q -8 94 -17 89 Q -14 30 0 -8 Z');
    for (const y of [22, 42, 62, 80]) pen.line(shade(a, 0.1), 2.4, `Q ${-16} ${y}`.replace('Q', 'M') + ` Q ${-8} ${y + 8} 0 ${y} Q 8 ${y + 8} 16 ${y}`);
    pen.line(shade(a, 0.28), 1.6, both('W 12 -8 24 26 33 84 M 12 -8 Q 34 16 44 60'));
    pen.fill(b, 'M -12.6 -12 L 12.6 -12 12 -5 -12 -5 Z');
    pen.fill(b, both('M 0 -8 Q 14 -20 15 -8 Q 14 2 0 -8 Z M 1 -7 L 11 14 4 12 Z'));
    pen.fill(shade(b, 0.3), 'E 0 -8 3 3');
    for (const [x, y] of [[-37, 58], [37, 58], [-30, 34], [30, 34]]) {
      pen.fill(b, `E ${x - 3} ${y} 3 3 E ${x + 3} ${y} 3 3 E ${x} ${y - 3} 3 3 E ${x} ${y + 3} 3 3`);
      pen.fill(trim, `E ${x} ${y} 1.9 1.9`);
    }
  },
};

const DRAGON = 'M -17 -40 Q 0 -46 17 -40 Q 25 0 23 34 L 21 80 Q 30 84 28 92 L 4 92 2 48 -2 48 -4 92 -28 92 Q -30 84 -21 80 L -23 34 Q -25 0 -17 -40 Z';
const TAIL = 'M 18 30 Q 44 42 46 66 Q 52 62 58 68 L 50 82 38 76 Q 40 58 18 54 Z';
const dragon: Outfit = {
  cut: `${LONG} ${DRAGON} ${TAIL} M -20 -80 L -15 -99 -6 -88 Z M 20 -80 L 15 -99 6 -88 Z`,
  hood: [0, -66, 23, 24, 9],
  tabs: [[-23, 20, -1.5], [-26, -60, -1.4], [26, -60, 1.4]],
  top: -99, bottom: 93,
  art: (pen, { green, yellow, a, trim, ink, shade }) => {
    pen.fill(shade(green, 0.16), TAIL + LONG);
    pen.fill(a, 'M 46 66 Q 52 62 58 68 L 50 82 38 76 Z');
    pen.fill(green, DRAGON);
    pen.line(green, 9, 'E 0 -66 23 24');
    pen.fill(yellow, 'M -20 -81 L -15 -99 -6 -89 Z M 20 -81 L 15 -99 6 -89 Z');
    for (const x of [-10, 0, 10]) pen.fill(a, `M ${x - 5} ${-88 + Math.abs(x) * 0.12} L ${x} ${-98 + Math.abs(x) * 0.3} ${x + 5} ${-88 + Math.abs(x) * 0.12} Z`);
    const belly = 'M -11 -36 Q 0 -40 11 -36 Q 16 0 12 40 Q 0 48 -12 40 Q -16 0 -11 -36 Z';
    pen.fill(yellow, belly);
    pen.inside(belly, () => pen.line(shade(yellow, 0.3), 1.8, 'W -16 -24 0 -20 16 -24 W -16 -10 0 -6 16 -10 W -16 4 0 8 16 4 W -16 18 0 22 16 18 W -16 32 0 36 16 32'));
    pen.fill(trim, both('M 6 92 L 8 86 11 92 Z M 13 92 L 15 86 18 92 Z M 20 92 L 22 86 25 92 Z M 31 3 L 33 -4 37 0 Z M 38 -2 L 39 -9 43 -5 Z'));
    pen.fill(ink, both('E 12 -87 2.2 2.6'));
    for (const [x, y] of [[-17, 60], [16, 66], [-18, -14], [18, 14]]) pen.fill(shade(green, 0.24), `E ${x} ${y} 3 2.4`);
  },
};

const DIVER = 'M -18 -38 L 18 -38 21 -4 20 80 Q 30 84 29 94 L 3 94 1 34 -1 34 -3 94 -29 94 Q -30 84 -20 80 L -21 -4 Z';
const diver: Outfit = {
  cut: `${LONG} ${DIVER} ${both('E 40 7 7.5 7')} R -8 -101 16 11 2`,
  hood: [0, -66, 23, 24, 10],
  tabs: [[-20, 14, -1.5], [20, 14, 1.5], [-27, -66, -1.5], [27, -66, 1.5]],
  top: -101, bottom: 95,
  art: (pen, { yellow, a, b, ink, trim, shade }) => {
    const suit = lerpColor(yellow, trim, 0.55);
    pen.fill(shade(suit, 0.14), LONG);
    pen.fill(suit, DIVER);
    pen.fill(shade(a, 0.1), both('E 40 7 7.5 7'));
    pen.fill(shade(yellow, 0.35), 'M -8 -101 L 8 -101 6 -88 -6 -88 Z');
    pen.line(shade(yellow, 0.18), 10, 'E 0 -66 23 24');
    pen.line(lerpColor(yellow, trim, 0.5), 2.4, 'M -22 -78 Q -14 -92 2 -92');
    for (let i = 0; i < 8; i++) pen.fill(shade(yellow, 0.5), `E ${Math.cos((i / 8) * TAU + 0.39) * 23} ${-66 + Math.sin((i / 8) * TAU + 0.39) * 24} 2 2`);
    pen.fill(shade(yellow, 0.18), 'M -22 -40 Q 0 -30 22 -40 L 24 -28 Q 0 -16 -24 -28 Z');
    for (const x of [-17, -6, 6, 17]) pen.fill(shade(yellow, 0.5), `E ${x} ${-27 + (1 - (x * x) / 289) * 4} 1.8 1.8`);
    pen.fill(ink, both('M 3 94 L 4 82 20 80 Q 30 84 29 94 Z'));
    pen.fill(shade(a, 0.1), 'M -21 0 L 21 0 21 8 -21 8 Z');
    pen.fill(yellow, 'R -5 -2 10 12 2');
    pen.fill(shade(suit, 0.4), 'R -4 -14 8 8 1');
    pen.line(b, 3.4, 'W 16 -30 34 -46 52 -40 46 -22');
    pen.line(shade(suit, 0.36), 1.2, both('M 5 50 L 19 50 M 25 -24 L 17 -12'));
  },
};

const SPACE = 'M -19 -38 L 19 -38 22 -4 21 80 Q 26 86 25 94 L 3 94 1 34 -1 34 -3 94 -25 94 Q -26 86 -21 80 L -22 -4 Z';
const astronaut: Outfit = {
  cut: `${LONG} ${SPACE} ${both('E 40 7 7 7')}`,
  hood: [0, -66, 24, 25, 9],
  tabs: [[-21, 14, -1.5], [21, 14, 1.5], [-28, -68, -1.5], [28, -68, 1.5]],
  top: -96, bottom: 95,
  art: (pen, { a, b, c, yellow, blue, trim, ink, shade }) => {
    const white = lerpColor(trim, blue, 0.2);
    pen.fill(shade(white, 0.12), LONG);
    pen.fill(white, SPACE);
    pen.line(white, 9, 'E 0 -66 24 25');
    pen.line(shade(white, 0.22), 1.3, 'E 0 -66 19.6 20.6');
    pen.fill(a, both('E 40 7 7 7'));
    pen.fill(a, both('M 3 94 L 3 85 22.6 83 Q 26 86 25 94 Z M 24 -31 L 29 -24 18 -15 13 -21 Z'));
    pen.fill(shade(white, 0.24), 'R -13 -26 26 19 3');
    [a, yellow, b, c].forEach((color, i) => pen.fill(color, `R ${-10 + i * 5.4} -22 3.6 4.4 1`));
    pen.fill(ink, 'R -10 -15 12 5 1');
    pen.line(b, 2.6, 'W 11 -12 20 0 14 12 4 6');
    pen.line(shade(white, 0.3), 1.5, both('M 4 34 L 20 34 M 4 58 L 20 58 M 4 72 L 20 72'));
    pen.fill(b, 'M -22 -2 L 22 -2 22 3 -22 3 Z');
    pen.star(yellow, -18, -30, 4.6);
  },
};

const KIMONO = 'M -17 -38 L 17 -38 19 4 23 84 -23 84 -19 4 Z';
const KSLEEVE = both('M 8 -38 L 24 -37 48 -6 47 26 25 28 16 -8 Z');
const kimono: Outfit = {
  cut: KIMONO + KSLEEVE,
  tabs: [...SHOULDERS, [-22, 50, -1.5], [22, 50, 1.5]],
  top: -40, bottom: 86,
  art: (pen, { a, b, c, trim, shade }) => {
    pen.print('flowers', KSLEEVE, shade(a, 0.1), lerpColor(a, trim, 0.65), 13);
    pen.print('flowers', KIMONO, a, lerpColor(a, trim, 0.7), 16);
    pen.fill(shade(a, 0.3), both('M 47 20 L 47 26 25 28 24 22 Z'));
    pen.line(shade(a, 0.34), 1.5, 'M 6 14 L 11 84');
    pen.line(trim, 5, 'M 10 -39 L -8 -8 M -10 -39 L 4 -14');
    pen.line(b, 2, 'M 13 -38 L -5 -7 M -13 -38 L 3 -11');
    pen.fill(b, 'M -18.6 -10 L 18.6 -10 19.4 13 -19.4 13 Z');
    pen.fill(shade(b, 0.28), 'M -18.8 -1 L 18.9 -1 19 4 -19 4 Z');
    pen.fill(c, 'E 0 1.5 5 5');
    pen.fill(shade(a, 0.3), 'M -22.6 78 L 22.6 78 23 84 -23 84 Z');
  },
};

const ROBE = 'M -16 -38 Q 0 -30 16 -38 L 19 0 34 84 Q 0 94 -34 84 L -19 0 Z';
const RSLEEVE = both('M 5 -38 Q 18 -41 23 -33 L 52 -8 40 24 Q 24 14 14 -14 Z');
const wizardRobe: Outfit = {
  cut: ROBE + RSLEEVE,
  tabs: [...SHOULDERS, [-28, 44, -1.35], [28, 44, 1.35]],
  top: -42, bottom: 91,
  art: (pen, { blue, a, yellow, shade }) => {
    pen.fill(shade(blue, 0.18), RSLEEVE);
    pen.fill(blue, ROBE);
    pen.fill(yellow, both('M 52 -8 L 40 24 36 22 48.5 -11 Z'));
    pen.fill(yellow, 'M -34 84 L -32.8 77 Q 0 87 32.8 77 L 34 84 Q 0 94 -34 84 Z');
    pen.fill(shade(a, 0.05), 'M -7 -33 Q 0 -30 7 -33 L 12 88 Q 0 91 -12 88 Z');
    for (const [x, y, r] of [[-17, 20, 5], [21, 42, 5.6], [-22, 60, 5.6], [17, 4, 3.6], [26, 66, 3.4], [-12, -14, 3.4], [-28, -12, 3.4], [30, -8, 3.6]]) pen.star(yellow, x, y, r);
    for (const y of [2, 34, 64]) {
      pen.fill(yellow, `E 0 ${y} 6.4 6.4`);
      pen.fill(shade(a, 0.05), `E 2.8 ${y - 1.2} 5 5`);
    }
    pen.fill(yellow, 'M -18 -9 L 18 -9 18.6 -4 -18.6 -4 Z');
  },
};

const BIB = 'M -11 -26 L 11 -26 16 0 -16 0 Z';
const overalls: Outfit = {
  cut: `${SHORT} M -16 -37 Q 0 -30 16 -37 L 16 4 -16 4 Z ${LEGS}`,
  tabs: [...SHOULDERS, [-17, 12, -1.5], [17, 12, 1.5], [-18.6, 66, -1.5], [18.6, 66, 1.5]],
  top: -41, bottom: 86,
  art: (pen, { a, blue, yellow, trim, shade }) => {
    pen.print('stripes', `${SHORT} M -16 -37 Q 0 -30 16 -37 L 16 4 -16 4 Z`, trim, a, 7);
    pen.fill(blue, `${LEGS} ${BIB}`);
    pen.line(blue, 5, both('M 9 -25 L 13 -37'));
    pen.fill(yellow, both('E 9 -22 2.4 2.4'));
    pen.fill(shade(blue, 0.22), 'R -7 -19 14 11 2');
    pen.fill(shade(blue, 0.18), both('M 17.8 76 L 19 84 4 84 3.6 76 Z R 6 6 9 11 2'));
    pen.line(shade(blue, 0.4), 1.2, 'M -16 0 L 16 0 M 0 2 L 0 20');
    pen.fill(a, 'R 5 44 10 11 1');
    pen.line(trim, 1.1, 'M 5.8 46 L 5.8 53 M 14.2 46 L 14.2 53 M 7 44.8 L 13 44.8 M 7 54.2 L 13 54.2');
    pen.line(yellow, 2, 'M -3 -20 L -1 -28 M 2 -20 L 4 -27');
  },
};

const PCOAT = both('M 4 -38 L 16 -38 19 -4 30 40 Q 20 45 11 42 L 8 -8 Z');
const PLEGS = 'M -15 0 L 15 0 17 50 19 52 19 86 Q 26 88 25 94 L 4 94 2 24 -2 24 -4 94 -25 94 Q -26 88 -19 86 L -19 52 -17 50 Z';
const pirate: Outfit = {
  cut: `${LONG} ${PCOAT} ${PLEGS} M -12 -37 L 12 -37 14 6 -14 6 Z`,
  tabs: [...SHOULDERS, [-26, 24, -1.35], [26, 24, 1.35]],
  top: -41, bottom: 95,
  art: (pen, { a, b, yellow, trim, ink, shade }) => {
    pen.print('stripes', 'M -12 -37 L 12 -37 14 6 -14 6 Z', trim, b, 7);
    pen.fill(shade(b, 0.45), PLEGS);
    pen.fill(ink, both('M 2.8 50 L 19 48 19 86 Q 26 88 25 94 L 4 94 Z'));
    pen.fill(shade(ink === '#000000' ? '#333333' : ink, -0.3), both('M 2.6 48 L 20 46 20 54 3 56 Z'));
    pen.fill(shade(a, 0.12), LONG);
    pen.fill(a, PCOAT);
    pen.line(yellow, 1.8, both('M 6 -37 L 9.4 -8 12 41 M 30 39 Q 20 44 12 41.4'));
    pen.fill(yellow, both('M 39 -12 L 44 -5 32 4 27 -3 Z'));
    for (const y of [-24, -12, 2, 16]) pen.fill(yellow, both(`E 13.4 ${y} 1.9 1.9`));
    pen.fill(shade(yellow, 0.55), 'M -14 0 L 14 0 14 7 -14 7 Z');
    pen.line(yellow, 2, 'R -4.6 -1 9.2 9 1');
    pen.fill(trim, 'M 0 -37 L 8 -38 5 -27 9 -20 0 -24 -9 -20 -5 -27 -8 -38 Z');
  },
};

const PLATE = 'M -17 -37 Q 0 -31 17 -37 L 18 -14 Q 14 2 0 6 Q -14 2 -18 -14 Z';
const SKIRT_PLATES = 'M -15 -2 L 15 -2 21 20 -21 20 Z';
const knight: Outfit = {
  cut: `${LONG} ${PLATE} ${SKIRT_PLATES} ${LEGS} ${both('E 19 -33 10 9 Q 1 1 1 1'.replace(' Q 1 1 1 1', ''))} ${both('M 3 84 L 19 84 Q 28 88 26 94 L 3 94 Z')}`,
  tabs: [[-20, 14, -1.45], [20, 14, 1.45], [-18.5, 62, -1.5], [18.5, 62, 1.5]],
  top: -42, bottom: 95,
  art: (pen, { steel, a, yellow, trim, ink, shade }) => {
    pen.fill(shade(steel, 0.2), LONG + LEGS);
    pen.fill(steel, both('M 3 84 L 19 84 Q 28 88 26 94 L 3 94 Z'));
    pen.fill(steel, both('M 4 26 L 17 26 18 46 4 46 Z M 4 56 L 18 56 19 82 4 82 Z E 11 51 7 6 E 28 -14 7 6'));
    pen.fill(steel, SKIRT_PLATES);
    pen.line(shade(steel, 0.4), 1.4, 'M -17.6 7 L 17.6 7 M -19.4 14 L 19.4 14 M -7 -2 L -9 20 M 7 -2 L 9 20');
    pen.fill(lerpColor(steel, trim, 0.3), PLATE);
    pen.fill(lerpColor(steel, trim, 0.45), both('E 19 -33 10 9'));
    pen.line(shade(steel, 0.4), 1.4, `${both('E 19 -33 10 9')} ${PLATE}`);
    pen.fill(a, 'M -8 -28 L 8 -28 8 -14 Q 6 -5 0 -2 Q -6 -5 -8 -14 Z');
    pen.star(yellow, 0, -17, 6);
    pen.line(trim, 1.8, 'M -13 -29 L -14 -15');
    pen.fill(ink, both('E 11 51 1.6 1.6 E 28 -14 1.6 1.6'));
  },
};

const LEOTARD = 'M -14 -34 Q -7 -36 0 -28 Q 7 -36 14 -34 L 12 -8 15 6 -15 6 -12 -8 Z';
const TUTU = 'O -46 4 -34 -6 -12 -9 12 -9 34 -6 46 4 38 14 26 11 14 18 0 13 -14 18 -26 11 -38 14';
const tutu: Outfit = {
  cut: `${LEOTARD} ${TUTU} ${both('M 7 -31 L 11 -40 16 -39 14 -30 Z')}`,
  tabs: [[-10.5, -40, -0.1], [10.5, -40, 0.1], [-10, 16, Math.PI], [10, 16, Math.PI]],
  top: -44, bottom: 20,
  art: (pen, { a, b, trim, shade }) => {
    pen.line(a, 3.4, both('M 10 -30 L 13 -39'));
    pen.fill(lerpColor(a, trim, 0.68), TUTU);
    pen.fill(lerpColor(a, trim, 0.45), 'O -34 3 -20 -6 0 -8 20 -6 34 3 26 8 16 6 8 11 0 8 -8 11 -16 6 -26 8');
    pen.fill(a, LEOTARD.replace('L 12 -8 15 6 -15 6 -12 -8', 'L 12 -8 9 -2 0 2 -9 -2 -12 -8'));
    pen.line(shade(a, 0.25), 1.2, 'M 0 -28 L 0 0 M -7 -31 L -5 -3 M 7 -31 L 5 -3');
    for (let i = -4; i <= 4; i++) pen.line(shade(a, 0.05), 1, `M ${i * 3} 1 L ${i * 9} ${11 - Math.abs(i) * 1.4}`);
    pen.fill(b, both('M 0 -27 Q 9 -35 10 -27 Q 9 -20 0 -27 Z'));
    pen.fill(shade(b, 0.3), 'E 0 -27 2.2 2.2');
  },
};

const PARKA = 'M -18 -38 Q 0 -32 18 -38 L 22 -8 26 36 Q 0 43 -26 36 L -22 -8 Z';
const winterCoat: Outfit = {
  cut: `${LONG} ${PARKA} ${both('E 40 7 8 7.6')} O -20 -38 -14 -47 0 -44 14 -47 20 -38 12 -30 0 -27 -12 -30 M -10 -30 L 1 -28 -2 6 -13 4 Z`,
  tabs: [[-23, 14, -1.4], [23, 14, 1.4], [-18, -44, -0.7], [18, -44, 0.7]],
  top: -48, bottom: 41,
  art: (pen, { a, b, c, trim, ink, shade, fabric }) => {
    pen.fill(shade(b, 0.1), both('E 40 7 8 7.6'));
    pen.print(fabric === 'dots' ? 'checks' : fabric, `${LONG} ${PARKA}`, a, shade(a, 0.22), 13);
    const fur = lerpColor(trim, ink, 0.1);
    pen.fill(fur, both('O 26 -4 32 2 40 -5 46 -8 41 -15 33 -10'));
    pen.fill(fur, 'O -28 37 -26 29 -13 33 0 32 13 33 26 29 28 37 14 42 0 43 -14 42');
    pen.line(shade(a, 0.45), 1.5, 'M 0 -28 L 0 33');
    for (const y of [-4, 12]) {
      pen.line(trim, 1.8, `M -8 ${y} L 8 ${y}`);
      pen.fill(shade(c, 0.2), `R -10 ${y - 2} 6 4 2 R 4 ${y - 2} 6 4 2`);
    }
    pen.fill(b, 'O -20 -38 -14 -47 0 -44 14 -47 20 -38 12 -30 0 -27 -12 -30');
    pen.print('stripes', 'M -10 -31 L 1 -29 -2 6 -13 4 Z', b, trim, 9);
    pen.line(shade(b, 0.3), 1.3, 'W -17 -39 -6 -35 8 -36 18 -40');
  },
};

const SAILOR = 'M -15 -37 L 15 -37 14 -6 32 38 Q 0 48 -32 38 L -14 -6 Z';
const sailorDress: Outfit = {
  cut: SHORT + SAILOR,
  tabs: [...SHOULDERS, [-24, 14, -1.2], [24, 14, 1.2]],
  top: -41, bottom: 45,
  art: (pen, { blue, a, trim, ink, shade }) => {
    const white = lerpColor(trim, ink, 0.04);
    pen.fill(shade(white, 0.08), SHORT);
    pen.fill(white, SAILOR);
    pen.fill(blue, 'M -14.6 -8 L 14.6 -8 32 38 Q 0 48 -32 38 Z');
    pen.line(shade(blue, 0.3), 1.6, 'M -9 -4 L -20 41 M -3 -4 L -7 44 M 3 -4 L 7 44 M 9 -4 L 20 41');
    pen.line(white, 1.8, 'M -29.6 33 Q 0 43 29.6 33');
    pen.fill(blue, both('M 0 -20 L 3 -38 15 -38 21 -22 13 -17 Z R 0 0 0 0'));
    pen.line(white, 1.3, both('M 2 -22 L 13 -20 18 -24'));
    pen.fill(a, both('M 0 -18 Q 13 -26 13 -16 Q 12 -8 0 -18 Z M 0 -17 L 9 0 2 -2 Z'));
    pen.fill(shade(a, 0.3), 'E 0 -17 2.6 2.6');
    pen.line(blue, 2.2, both('M 29.4 -22.5 L 19 -15.5'));
  },
};

const BEE = 'O -17 -38 0 -34 17 -38 27 -14 28 10 18 32 0 40 -18 32 -28 10 -27 -14';
const bee: Outfit = {
  cut: `${BEE} ${both('E 44 -24 21 12 -0.5 E 40 0 14 8.5 0.25')} M -6 36 L 0 52 6 36 Z`,
  tabs: [...SHOULDERS, [-24, 24, -1.9], [24, 24, 1.9]],
  top: -44, bottom: 50,
  art: (pen, { yellow, blue, ink, trim, shade }) => {
    pen.fill(lerpColor(blue, trim, 0.72), both('E 44 -24 21 12 -0.5 E 40 0 14 8.5 0.25'));
    pen.line(lerpColor(blue, trim, 0.35), 1.2, both('W 26 -14 42 -24 60 -32 M 34 -20 L 46 -16 M 30 0 L 50 2'));
    pen.fill(ink, 'M -6 36 L 0 51 6 36 Z');
    pen.fill(yellow, BEE);
    pen.inside(BEE, () => pen.line(ink, 7.6, 'W -34 -14 0 -8 34 -14 W -34 6 0 12 34 6 W -34 26 0 32 34 26'));
    pen.fill(lerpColor(yellow, trim, 0.45), 'O -15 -39 -8 -33 0 -36 8 -33 15 -39 12 -28 5 -30 0 -26 -5 -30 -12 -28');
    pen.fill(shade(yellow, 0.35), 'E 0 -20 2 2');
  },
};

const PONCHO = 'M -10 -37 Q 0 -31 10 -37 Q 30 -30 50 8 L 0 40 -50 8 Q -30 -30 -10 -37 Z';
const poncho: Outfit = {
  cut: `${PONCHO} M -50 8 L -52 14 0 47 52 14 50 8 0 40 Z`,
  tabs: [[-14, -37, -0.4], [14, -37, 0.4], [-28, 24, -2.5], [28, 24, 2.5]],
  top: -44, bottom: 46,
  art: (pen, { a, b, c, yellow, trim, shade }) => {
    pen.fill(a, PONCHO);
    pen.inside(PONCHO, () => {
      pen.line(b, 8, 'M -60 -14 L 0 24 60 -14');
      pen.line(trim, 2.6, 'M -60 -21 L 0 17 60 -21 M -60 -7 L 0 31 60 -7');
      pen.line(yellow, 4, 'M -60 -34 L 0 4 60 -34');
      for (let i = -5; i <= 5; i++) pen.fill(c, `E ${i * 9} ${24 - Math.abs(i) * 5.7} 2.7 2.7`);
      pen.line(c, 3.4, 'M -60 1 L 0 39 60 1');
    });
    for (let i = -9; i <= 9; i++) pen.line(i % 2 ? shade(a, 0.2) : yellow, 1.8, `M ${i * 5.4} ${39 - Math.abs(i) * 3.4} L ${i * 5.6} ${46 - Math.abs(i) * 3.5}`);
    pen.line(shade(a, 0.35), 2.4, 'W -10 -36 0 -31 10 -36');
  },
};

const SWIM = 'M -14 -34 L -8 -34 Q 0 -24 8 -34 L 14 -34 13 -8 17 22 3 24 0 14 -3 24 -17 22 -13 -8 Z';
const swimsuit: Outfit = {
  cut: `${SWIM} ${both('M 8 -33 L 9 -40 15 -40 14 -33 Z')} E 0 -4 38 15 O 24 0 23 -14 21 -24 28 -34 38 -30 40 -20 36 -10 38 2 M 38 -28 Q 50 -30 52 -23 Q 46 -19 38 -21 Z O -34 -6 -44 -14 -30 -14 -20 -8`,
  tabs: [[-12, -39, 0], [12, -39, 0], [-10, 22, Math.PI], [10, 22, Math.PI]],
  top: -46, bottom: 32,
  art: (pen, { a, b, yellow, trim, ink, shade }) => {
    pen.print('stripes', `${SWIM} ${both('M 8 -33 L 9 -40 15 -40 14 -33 Z')}`, trim, b, 8);
    // A rubber ring in the shape of a duck
    pen.fill(yellow, 'E 0 -4 38 15');
    pen.fill(shade(yellow, 0.22), 'M -38 -4 Q -36 12 0 11 Q 36 12 38 -4 Q 36 4 0 4 Q -36 4 -38 -4 Z');
    pen.fill(yellow, 'O 24 0 23 -14 21 -24 28 -34 38 -30 40 -20 36 -10 38 2');
    pen.fill(a, 'M 38 -28 Q 50 -30 52 -23 Q 46 -19 38 -21 Z');
    pen.fill(ink, 'E 33 -26 2.1 2.4');
    pen.fill(shade(yellow, 0.22), 'O -34 -6 -44 -14 -30 -14 -20 -8');
  },
};

const PARTY = 'M -13 -34 Q 0 -26 13 -34 L 13 -8 Q 30 2 36 30 Q 0 46 -36 30 Q -30 2 -13 -8 Z';
const partyDress: Outfit = {
  cut: `${PARTY} ${both('O 8 -38 18 -42 28 -34 24 -24 13 -28')}`,
  tabs: [...SHOULDERS, [-31, 14, -1.2], [31, 14, 1.2]],
  top: -44, bottom: 41,
  art: (pen, { a, b, c, yellow, trim, shade, fabric }) => {
    pen.fill(shade(b, 0.08), both('O 8 -38 18 -42 28 -34 24 -24 13 -28'));
    pen.print(fabric, PARTY, a, trim, 13);
    pen.fill(b, 'O -36 31 -37 24 -28 28 -20 25 -11 31 0 27 11 31 20 25 28 28 37 24 36 31 20 38 0 41 -20 38');
    pen.fill(c, 'M -13 -13 L 13 -13 13.6 -6 -13.6 -6 Z');
    pen.fill(trim, both('O 0 -30 9 -31 14 -35 12 -25 4 -23'));
    pen.fill(yellow, 'E 0 -9.5 3.4 3.4');
  },
};

const TALL_OUTFITS: Outfit[] = [ballGown, diver, kimono, dragon, overalls, wizardRobe, astronaut, pirate, knight];
const SHORT_OUTFITS: Outfit[] = [raincoat, tutu, bee, winterCoat, partyDress, poncho, sailorDress, swimsuit];

// ── Hats sit on the head at y = -80; shoes on the feet at (±11, 90)

const HATS: Outfit[] = [
  {
    cut: 'E 0 -80 40 8 M -20 -80 Q -20 -101 0 -101 Q 20 -101 20 -80 Z', tabs: [[0, -73, Math.PI]], top: -102, bottom: -66,
    art: (pen, { yellow, a, shade }) => {
      pen.fill(yellow, 'E 0 -80 40 8');
      pen.fill(shade(yellow, 0.12), 'M -20 -80 Q -20 -101 0 -101 Q 20 -101 20 -80 Q 0 -74 -20 -80 Z');
      pen.fill(a, 'M -20 -86 Q 0 -80 20 -86 L 20 -79 Q 0 -73 -20 -79 Z M 18 -82 L 34 -72 24 -70 Z');
      pen.line(shade(yellow, 0.35), 1, 'M -14 -95 Q 0 -90 14 -95 M -33 -80 Q -26 -76 -20 -75');
    },
  },
  {
    cut: 'M -27 -78 L -4 -124 Q 6 -132 18 -122 L 10 -114 27 -78 Z E 0 -78 38 7', tabs: [[0, -72, Math.PI]], top: -128, bottom: -66,
    art: (pen, { blue, yellow, shade }) => {
      pen.fill(shade(blue, 0.15), 'E 0 -78 38 7');
      pen.fill(blue, 'M -25 -78 L -4 -124 Q 6 -132 18 -122 L 10 -114 25 -78 Q 0 -72 -25 -78 Z');
      pen.fill(yellow, 'M -22 -85 Q 0 -79 22 -85 L 25 -78 Q 0 -72 -25 -78 Z');
      for (const [x, y, r] of [[-6, -98, 5], [9, -92, 3.4], [2, -112, 3.4]]) pen.star(yellow, x, y, r);
    },
  },
  {
    cut: 'M -23 -76 L -28 -100 -13 -90 0 -106 13 -90 28 -100 23 -76 Z', tabs: [[-23, -84, -1.4], [23, -84, 1.4]], top: -106, bottom: -76,
    art: (pen, { yellow, a, b, c, trim, shade }) => {
      pen.fill(yellow, 'M -23 -76 L -28 -100 -13 -90 0 -106 13 -90 28 -100 23 -76 Q 0 -70 -23 -76 Z');
      pen.fill(shade(yellow, 0.25), 'M -24.4 -83 Q 0 -77 24.4 -83 L 23 -76 Q 0 -70 -23 -76 Z');
      [a, b, c].forEach((color, i) => pen.fill(color, `E ${-13 + i * 13} -79.${i} 2.8 2.8`));
      pen.fill(trim, 'E -28 -100 3 3 E 0 -106 3 3 E 28 -100 3 3');
    },
  },
  {
    cut: 'M -22 -76 L -20 -92 Q -38 -98 -28 -111 Q -20 -122 -8 -114 Q 0 -124 10 -114 Q 24 -120 29 -108 Q 34 -96 20 -92 L 22 -76 Z', tabs: [[-22, -83, -1.5], [22, -83, 1.5]], top: -120, bottom: -74,
    art: (pen, { trim, blue, shade }) => {
      const white = lerpColor(trim, blue, 0.16);
      pen.fill(white, 'M -20 -90 Q -38 -98 -28 -111 Q -20 -122 -8 -114 Q 0 -124 10 -114 Q 24 -120 29 -108 Q 34 -96 20 -90 Z');
      pen.fill(shade(white, 0.12), 'M -20 -92 Q 0 -86 20 -92 L 22 -76 Q 0 -70 -22 -76 Z');
      pen.line(shade(white, 0.28), 1.4, 'M -9 -93 L -12 -106 M 0 -92 L 0 -108 M 9 -93 L 12 -106');
    },
  },
  {
    cut: 'M -25 -72 Q -26 -100 0 -102 Q 26 -100 25 -72 Z E 0 -106 9 9', tabs: [[-25, -80, -1.5], [25, -80, 1.5]], top: -114, bottom: -70,
    art: (pen, { a, b, trim, shade }) => {
      pen.print('stripes', 'M -24 -80 Q -24 -100 0 -102 Q 24 -100 24 -80 Z', a, trim, 10);
      pen.fill(b, 'E 0 -107 8.6 8.6');
      pen.fill(shade(a, 0.2), 'M -26 -82 Q 0 -76 26 -82 L 25 -71 Q 0 -65 -25 -71 Z');
    },
  },
  {
    cut: 'M -40 -88 Q -20 -78 0 -78 Q 20 -78 40 -88 Q 30 -100 18 -98 Q 10 -116 0 -116 Q -10 -116 -18 -98 Q -30 -100 -40 -88 Z', tabs: [[0, -77, Math.PI]], top: -116, bottom: -70,
    art: (pen, { ink, yellow, a, trim }) => {
      pen.fill(lerpColor(ink, a, 0.12), 'M -40 -88 Q -20 -78 0 -78 Q 20 -78 40 -88 Q 30 -100 18 -98 Q 10 -116 0 -116 Q -10 -116 -18 -98 Q -30 -100 -40 -88 Z');
      pen.line(yellow, 2.2, 'M -38 -88 Q -20 -79 0 -79 Q 20 -79 38 -88');
      pen.star(trim, 0, -97, 7.6);
      pen.line(a, 4, 'W 18 -97 28 -112 40 -112');
    },
  },
];

const SHOES: Outfit[] = [
  {
    cut: both('M 4 62 L 20 62 20 82 Q 30 84 29 95 L 4 95 Z'), tabs: [[-12, 62, 0], [12, 62, 0]], top: 54, bottom: 96,
    art: (pen, { a, trim, shade }) => {
      pen.fill(a, both('M 4 62 L 20 62 20 82 Q 30 84 29 95 L 4 95 Z'));
      pen.fill(shade(a, 0.3), both('R 4 91 25 4 1 R 3 61 18 5 2'));
      pen.line(trim, 1.8, both('M 8 71 L 8 82'));
    },
  },
  {
    cut: both('M 4 80 Q 5 74 9 76 Q 14 82 20 76 L 22 80 Q 28 92 18 95 L 8 95 Q 2 92 4 80 Z M 6 78 L 14 58 22 78 Z'), tabs: [], top: 56, bottom: 96,
    art: (pen, { b, trim, shade }) => {
      pen.line(b, 2.4, both('M 5 78 L 19 60 M 21 78 L 7 60'));
      pen.fill(lerpColor(b, trim, 0.25), both('M 4 80 Q 5 74 9 76 Q 14 86 20 76 L 22 80 Q 28 92 18 95 L 8 95 Q 2 92 4 80 Z'));
      pen.fill(shade(b, 0.2), both('E 13 85 2.6 2'));
    },
  },
  {
    cut: both('M 4 66 L 18 66 19 78 Q 30 80 30 88 L 4 88 Z E 10 93 4.6 4.6 E 24 93 4.6 4.6'), tabs: [[-11, 66, 0], [11, 66, 0]], top: 58, bottom: 98,
    art: (pen, { blue, a, yellow, trim, shade }) => {
      pen.fill(blue, both('M 4 66 L 18 66 19 78 Q 30 80 30 88 L 4 88 Z'));
      pen.fill(shade(blue, 0.35), both('R 3 86 28 3.4 1'));
      pen.fill(a, both('E 10 93 4.6 4.6 E 24 93 4.6 4.6'));
      pen.fill(trim, both('E 10 93 1.7 1.7 E 24 93 1.7 1.7'));
      pen.line(yellow, 1.8, both('M 12 71 L 18 70 M 13 76 L 19 75'));
    },
  },
  {
    cut: both('M 6 74 L 16 74 18 84 Q 38 90 40 96 L 4 96 Z'), tabs: [[-11, 74, 0], [11, 74, 0]], top: 66, bottom: 97,
    art: (pen, { green, shade }) => {
      pen.fill(green, both('M 6 74 L 16 74 18 84 Q 38 90 40 96 L 4 96 Z'));
      pen.line(shade(green, 0.3), 1.5, both('M 16 86 L 32 95 M 13 87 L 20 95 M 7 79 L 17 79'));
    },
  },
];

interface Look {
  hair: (pen: Pen, hair: string, dark: string) => void;
  /** Hair that hangs behind the shoulders */
  back?: (pen: Pen, hair: string, dark: string) => void;
  ears?: 'cat' | 'bear';
  glasses?: boolean;
  beard?: boolean;
}

const CAP = 'M -22 -62 Q -25 -92 0 -92 Q 25 -92 22 -62 Q 18 -72 14 -78 Q 0 -70 -14 -78 Q -19 -72 -22 -62 Z';
const LOOKS: Look[] = [
  { hair: (pen, hair) => pen.fill(hair, 'M -23 -52 Q -28 -92 0 -92 Q 28 -92 23 -52 Q 15 -52 16 -66 L 14 -77 -14 -77 -16 -66 Q -15 -52 -23 -52 Z') },
  {
    hair: (pen, hair) => pen.fill(hair, CAP),
    back: (pen, hair, dark) => {
      for (const s of [-1, 1]) for (let i = 0; i < 4; i++) pen.fill(i % 2 ? dark : hair, `E ${s * (24 + i * 1.2)} ${-52 + i * 9} 5.4 6`);
    },
  },
  { hair: (pen, hair) => pen.fill(hair, 'M -20 -66 Q -26 -90 -6 -91 Q 14 -99 21 -82 Q 23 -74 20 -66 Q 16 -76 8 -78 Q -4 -74 -14 -78 Q -18 -72 -20 -66 Z') },
  { hair: (pen, hair) => pen.fill(hair, CAP), back: (pen, hair) => pen.fill(hair, both('E 22 -86 12 12')) },
  { hair: (pen, hair) => pen.fill(hair, CAP), ears: 'cat' },
  { hair: (pen, hair) => pen.fill(hair, 'M -21 -64 Q -24 -80 -12 -86 Q -18 -74 -21 -64 Z M 21 -64 Q 24 -80 12 -86 Q 18 -74 21 -64 Z'), glasses: true, beard: true },
  {
    hair: (pen, hair, dark) => {
      pen.fill(hair, CAP);
      pen.line(dark, 1.3, 'W -10 -88 -4 -82 6 -80');
    },
    back: (pen, hair) => pen.fill(hair, 'O 12 -88 26 -92 36 -78 34 -58 26 -46 28 -64 20 -76'),
  },
  {
    hair: (pen, hair) => pen.fill(hair, 'M -22 -66 Q -18 -76 -8 -77 Q 6 -72 22 -66 Q 22 -90 0 -90 Q -22 -90 -22 -66 Z'),
    back: (pen, hair) => pen.fill(hair, 'E 0 -74 31 27 E -26 -62 12 12 E 26 -62 12 12 E -20 -92 13 12 E 20 -92 13 12 E 0 -98 14 11'),
  },
  { hair: () => {}, ears: 'bear' },
  { hair: (pen, hair) => pen.fill(hair, CAP), glasses: true, back: (pen, hair) => pen.fill(hair, 'M -23 -72 Q -32 -40 -24 -26 L 24 -26 Q 32 -40 23 -72 Z') },
];

const BODY = `${both('M 4 -46 L 5 -40 Q 18 -40 21 -34 L 43 4 Q 44 14 37 14 Q 32 13 32 7 L 15 -18 13 -8 Q 17 2 16 14 L 15 84 Q 26 86 25 95 L 5 95 3 20 0 16 0 -46 Z')}`;

const TEE = 'M -7 -39.5 Q 0 -31 7 -39.5 Q 19 -41 22.4 -34.6 L 32 -19 21.4 -12 14.4 -19 13.8 -8 17 6 -17 6 -13.8 -8 -14.4 -19 -21.4 -12 -32 -19 -22.4 -34.6 Q -19 -41 -7 -39.5 Z';
const SHORTS = 'M -16.4 2 L 16.4 2 18.2 49.5 2.6 49.5 0 21 -2.6 49.5 -18.2 49.5 Z';
const UNDERSUIT = 'M -12 -35 L -8 -35 Q 0 -24 8 -35 L 12 -35 12 -8 15 14 2 16 0 13 -2 16 -15 14 -12 -8 Z';

// scheme-mode: semantic — bg as the cutting table, the light end as paper, the palette as clothes
export const paperDollWardrobe: PatternGenerator = {
  name: 'paper-doll-wardrobe',
  displayName: 'Paper Doll Wardrobe',
  description:
    'Paper dolls with a wardrobe to cut out: raincoats, ball gowns, diving suits, dragon and bee costumes, kimono, armour, hats and shoes with little folding tabs, dashed cut lines, curled paper edges, scissors and snipped scraps.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand, width, height } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const dollSize = getParam(options, paramDefs, 'dollSize');
    const outfits = getParam(options, paramDefs, 'outfits');
    const scraps = getParam(options, paramDefs, 'scraps');
    const granularity = getParam(options, paramDefs, 'granularity');
    const whole = forkRand(rand);
    const placeOf = forkPlaces(rand);
    const scrapOf = forkPlaces(rand);

    const strongest = fgColors.reduce((best, color) => (contrastRatio(color, bg) > contrastRatio(best, bg) ? color : best));
    const night = contrastRatio(bg, '#ffffff') > contrastRatio(bg, '#000000');
    const [light, dark] = night ? [strongest, bg] : [bg, strongest];
    const colors = [...new Set(withoutColor(fgColors, strongest).filter((color) => contrastRatio(color, bg) >= 1.25))];
    for (const t of [0.3, 0.55, 0.75]) if (colors.length < 3) colors.push(lerpColor(strongest, bg, t));
    const by = (hue: number) => nearestHue(colors, hue);
    const ink = lerpColor(dark, '#000000', 0.12);
    const paper = night ? lerpColor(light, '#ffffff', 0.12) : lerpColor(light, '#ffffff', 0.6);
    // Bees and brass need a light colour next to the ink
    const yellow = contrastRatio(by(45), ink) > 2.2 ? by(45) : lerpColor(by(45), paper, 0.55);
    const warm = hasWarmth(options.colorScheme.palette);
    const skins = warm ? ['#f6d3b8', '#8d5a3c', '#e2ab82', '#c58456', '#fbe0cc', '#6b412c'] : [0.12, 0.5, 0.24, 0.38, 0.06, 0.62].map((t) => lerpColor(light, dark, t));
    const shade = (color: string, t = 0.2) => (t < 0 ? lerpColor(color, paper, -t) : lerpColor(color, dark, t));

    // ── The table: a cutting mat
    const mat = lerpColor(bg, colors[Math.floor(whole() * colors.length)], night ? 0.22 : 0.5);
    ctx.fillStyle = mat;
    ctx.fillRect(0, 0, width, height);

    const size = DOLL * Math.hypot(Math.min(width, height) / granularity, 230) * 0.94 * dollSize;
    const px = size / 200;
    const visible = pictureTest(options, { unit: px });
    const pen = new Pen(ctx, px);
    const [slideX, slideY] = [whole() * 100, whole() * 700];

    const sort = <T>(items: T[]) =>
      items
        .map((item) => ({ item, key: whole() }))
        .sort((a, b) => a.key - b.key)
        .map(({ item }) => item);
    const keep = <T>(items: T[]) => items.slice(0, Math.max(2, Math.round(items.length * outfits)));
    const [tall, short, hats, shoes] = [keep(sort(TALL_OUTFITS)), keep(sort(SHORT_OUTFITS)), sort(HATS), sort(SHOES)];
    const looks = sort(LOOKS);
    const fabrics: Fabric[] = ['dots', 'flowers', 'checks', 'stars', 'stripes'];
    const pick = <T>(items: readonly T[], i: number) => items[((i % items.length) + items.length) % items.length];

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(px, px);
    const [halfW, halfH] = [width / px / 2, height / px / 2];
    ctx.strokeStyle = withAlpha(night ? light : lerpColor(mat, light, 0.8), night ? 0.1 : 0.4);
    const grid = 25;
    for (const [every, wide] of [[1, 0.6], [4, 1.5]]) {
      if (grid * every * px < 7) continue;
      ctx.lineWidth = Math.max(wide, pen.thin * wide);
      ctx.beginPath();
      const [gx, gy] = [slideX % (grid * 4), slideY % (grid * 4)];
      for (let i = -Math.ceil(halfW / grid) - 4; i <= halfW / grid + 4; i++) {
        if (i % every !== 0) continue;
        ctx.moveTo(i * grid + gx, -halfH);
        ctx.lineTo(i * grid + gx, halfH);
      }
      for (let i = -Math.ceil(halfH / grid) - 4; i <= halfH / grid + 4; i++) {
        if (i % every !== 0) continue;
        ctx.moveTo(-halfW, i * grid + gy);
        ctx.lineTo(halfW, i * grid + gy);
      }
      ctx.stroke();
    }

    // A cloth as pale as the paper would vanish on it
    const dye = (color: string) => (contrastRatio(color, paper) < 1.3 ? lerpColor(color, dark, 0.28) : color);
    /** The colour, or if it is close to the skin another one that stands out from it */
    const against = (color: string, skin: string, taken?: string) => {
      const start = colors.indexOf(color);
      const choices = [
        ...colors.map((_, i) => pick(colors, start + i)).filter((c) => contrastRatio(c, paper) >= 1.4),
        ...[0.35, 0.55, 0.8].map((t) => lerpColor(color, dark, t)),
        // A palette of pale skin tones has nothing dark of its own
        ...[0.35, 0.5, 0.65].map((t) => lerpColor(color, '#000000', t)),
        lerpColor(color, paper, 0.7),
      ];
      return choices.find((c) => c !== taken && contrastRatio(c, skin) >= 1.9) ?? ink;
    };
    const cloth = (roll: number, k: number): Cloth => {
      const at = Math.floor(roll * colors.length) + k;
      return {
        a: dye(pick(colors, at)),
        b: dye(pick(colors, at + 1)),
        c: dye(pick(colors, at + 2)),
        trim: paper,
        ink,
        yellow: dye(yellow),
        green: dye(by(130)),
        blue: dye(by(215)),
        steel: lerpColor(by(215), lerpColor(paper, dark, 0.4), 0.7),
        fabric: pick(fabrics, k),
        shade,
      };
    };

    const tabPath = ([x, y, turn]: [number, number, number], long = 9) => {
      const [c, s] = [Math.cos(turn), Math.sin(turn)];
      const put = (u: number, v: number) => `${x + c * u - s * v} ${y + s * u + c * v}`;
      return ` M ${put(-5.5, 3)} L ${put(-3.6, -long)} ${put(3.6, -long)} ${put(5.5, 3)} Z`;
    };

    /** Fill and stroke the outline of a piece grown by `grow` */
    const outline = (piece: Outfit, path: string, color: string, grow: number) => {
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      ctx.lineWidth = grow * 2;
      ctx.beginPath();
      trace(ctx, path);
      ctx.fill();
      ctx.stroke();
      if (piece.hood) {
        const [x, y, rx, ry, wide] = piece.hood;
        ctx.lineWidth = wide + grow * 2;
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
        ctx.stroke();
      }
    };
    const shadowOf = (piece: Outfit, path: string, grow: number, lift: number) => {
      for (const [d, alpha] of [[lift * 1.7, 0.09], [lift, 0.15]]) {
        ctx.save();
        ctx.translate(d * 0.45, d);
        ctx.rotate(lift * 0.0024);
        // One flat layer, so that crossing parts do not darken each other
        ctx.globalAlpha = 1;
        outline(piece, path, lerpColor(mat, '#000000', night ? alpha * 2.6 : alpha * 1.5), grow);
        ctx.restore();
      }
    };

    const wear = (piece: Outfit, colorsOf: Cloth, lean: number, slip: number) => {
      ctx.save();
      ctx.translate(slip, Math.abs(slip) * 0.4);
      ctx.translate(0, -30);
      ctx.rotate(lean);
      ctx.translate(0, 30);
      const path = piece.cut + piece.tabs.map((tab) => tabPath(tab, 6)).join('');
      ctx.save();
      ctx.translate(1.1, 2);
      outline(piece, path, lerpColor(skins[1], '#000000', 0.45), 1.4);
      ctx.restore();
      outline(piece, path, paper, 1.7);
      piece.art(pen, colorsOf);
      ctx.restore();
    };

    const drawDoll = (random: Rand, k: number, turn: number) => {
      const [skinRoll, hairRoll, dress, which, lean, slip, hatRoll, colorRoll] = Array.from({ length: 8 }, random);
      const look = pick(looks, k);
      const animal = look.ears !== undefined;
      const fur = look.ears === 'cat' ? lerpColor(by(30), paper, 0.35) : lerpColor(by(25), dark, 0.32);
      const skin = animal ? fur : skins[Math.floor(skinRoll * skins.length)];
      const hair = look.beard ? lerpColor(paper, dark, 0.14) : [lerpColor(dark, by(20), 0.15), lerpColor(by(25), dark, 0.45), by(18), lerpColor(by(45), paper, 0.1)][Math.floor(hairRoll * 4)];
      const hairDark = lerpColor(hair, dark, 0.3);
      const stand = 'M -37 106 Q -36 88 0 88 Q 36 88 37 106 Z';
      const figure: Outfit = { cut: '', tabs: [], top: -100, bottom: 104, art: () => {} };
      ctx.rotate(turn);
      const head = 'E 0 -66 21 22';
      const ears = look.ears === 'cat' ? ' M -20 -74 L -21 -96 -5 -86 Z M 20 -74 L 21 -96 5 -86 Z' : look.ears === 'bear' ? ' E -17 -84 8 8 E 17 -84 8 8' : '';
      const mass = `${BODY} ${head}${ears} ${stand}`;
      shadowOf(figure, mass, 3, 3.4);
      if (look.back && !animal) {
        ctx.save();
        // Paper left around the hair
        ctx.lineJoin = 'round';
        const outlinePen = new Pen(ctx, px);
        const wide = { fill: (_: string, path: string) => outlinePen.line(paper, 6, path), line: () => {} } as unknown as Pen;
        look.back(wide, hair, hairDark);
        ctx.restore();
      }
      if (!animal) pen.line(paper, 6, CAP);
      outline(figure, mass, paper, 3);
      pen.fill(lerpColor(paper, pick(colors, k), 0.5), 'M -33 103 Q -31 91 0 91 Q 31 91 33 103 Z');
      if (look.back) look.back(pen, hair, hairDark);
      pen.fill(shade(skin, 0.1), BODY);
      pen.fill(skin, BODY.replace(/M 4 -46/, 'M 3 -46'));
      if (look.ears) {
        pen.fill(skin, ears);
        pen.fill(lerpColor(skin, by(5), 0.4), look.ears === 'cat' ? 'M -17 -80 L -18 -91 -10 -85 Z M 17 -80 L 18 -91 10 -85 Z' : 'E -17 -84 4 4 E 17 -84 4 4');
      }
      // Every doll has clothes of its own; a costume on top hides all but the plain suit
      const dressed = dress < 0.15 + outfits * 0.8;
      const shirt = against(pick(colors, k + 1), skin);
      const shorts = against(pick(colors, k + 2), skin, shirt);
      if (dressed) pen.fill(shirt, UNDERSUIT);
      else {
        const mark = contrastRatio(paper, shirt) > 1.5 ? paper : lerpColor(shirt, dark, 0.45);
        pen.fill(shorts, SHORTS);
        pen.fill(shade(shorts, 0.24), both('M 2.6 45 L 17.8 45 18.2 49.5 2.6 49.5 Z'));
        pen.line(shade(shorts, 0.34), 1.2, 'M 0 8 L 0 21 M 8 7 Q 9 14 16.6 15 M -8 7 Q -9 14 -16.6 15');
        pen.print(k % 2 ? 'dots' : 'stripes', TEE, shirt, mark, k % 2 ? 9 : 8);
        pen.line(shade(shirt, 0.3), 1.8, 'M -7 -39 Q 0 -30 7 -39 M 31 -19.4 L 21.4 -13 M -31 -19.4 L -21.4 -13 M -16.6 5 L 16.6 5');
      }
      pen.fill(shade(skin, 0.14), 'M -5 -46 Q 0 -40 5 -46 L 5 -43 Q 0 -37 -5 -43 Z');
      pen.fill(skin, head);

      // Face
      const features = contrastRatio(ink, skin) > 2.6 ? ink : lerpColor(ink, '#000000', 0.6);
      if (animal) {
        pen.fill(lerpColor(skin, paper, 0.6), 'E 0 -58 10 7.5');
        pen.fill(features, 'M -3.4 -62.6 L 3.4 -62.6 0 -58.6 Z');
        if (!pen.plain) pen.line(features, 1.2, look.ears === 'cat' ? 'W -5 -55 -2.4 -54 0 -57 2.4 -54 5 -55 M 12 -59 L 24 -62 M 12 -56 L 24 -55 M -12 -59 L -24 -62 M -12 -56 L -24 -55' : 'W -5 -55 -2.4 -54 0 -57 2.4 -54 5 -55');
      } else {
        pen.line(features, 1.7, 'W -5 -55.4 0 -53 5 -55.4');
        look.hair(pen, hair, hairDark);
      }
      pen.fill(features, 'E -8 -65 2.4 3 E 8 -65 2.4 3');
      pen.fill(withAlpha(by(5), 0.42), 'E -13.4 -58.6 3.8 2.7 E 13.4 -58.6 3.8 2.7');
      if (look.beard) pen.fill(hair, 'O -18 -60 -8 -56 0 -58 8 -56 18 -60 14 -44 0 -36 -14 -44');
      if (look.glasses) pen.line(features, 1.6, 'E -8.4 -65 6.4 6.2 E 8.4 -65 6.4 6.2 M -2 -65 L 2 -65');

      if (dressed) {
        const all = [...short, ...tall];
        const piece = pick(all, k * 3 + Math.floor(which * 2));
        wear(piece, cloth(colorRoll, k), (lean - 0.5) * 0.2, (slip - 0.5) * 7);
        if (hatRoll < 0.45 && !piece.hood && !animal) wear(pick(hats, k), cloth(colorRoll, k + 1), (lean - 0.4) * 0.3, 0);
      }
    };

    const drawPiece = (piece: Outfit, random: Rand, k: number, turn: number, grow = 1) => {
      const [colorRoll, loose, curl, ...jag] = Array.from({ length: 11 }, random);
      const mid = (piece.top + piece.bottom) / 2;
      const path = piece.cut + piece.tabs.map((tab) => tabPath(tab)).join('');
      ctx.rotate(turn);
      ctx.scale(grow, grow);
      ctx.translate(0, -mid);
      if (loose < 0.42) {
        // Still on its printed sheet, waiting for the scissors
        const [l, r, t, b] = [-57, 57, piece.top - 13, piece.bottom + 11];
        const cornerX = [l, r, r, l].map((v, i) => v + (jag[i] - 0.5) * 7);
        const cornerY = [t, t, b, b].map((v, i) => v + (jag[i + 4] - 0.5) * 8);
        const flap = 11 + curl * 8;
        const sheet = () => {
          ctx.beginPath();
          ctx.moveTo(cornerX[0], cornerY[0]);
          ctx.lineTo(cornerX[1], cornerY[1]);
          ctx.lineTo(cornerX[2], cornerY[2] - flap);
          ctx.quadraticCurveTo(cornerX[2] - flap * 0.4, cornerY[2] - flap * 0.4, cornerX[2] - flap, cornerY[2]);
          ctx.lineTo(cornerX[3], cornerY[3]);
          ctx.closePath();
        };
        for (const [d, alpha] of [[5.4, 0.1], [2.6, 0.15]]) {
          ctx.save();
          ctx.translate(d * 0.45, d);
          ctx.fillStyle = withAlpha('#000000', night ? alpha * 2 : alpha);
          sheet();
          ctx.fill();
          ctx.restore();
        }
        ctx.fillStyle = paper;
        sheet();
        ctx.fill();
        ctx.fillStyle = lerpColor(paper, dark, 0.17);
        ctx.beginPath();
        ctx.moveTo(cornerX[2], cornerY[2] - flap);
        ctx.quadraticCurveTo(cornerX[2] - flap * 1.1, cornerY[2] - flap * 1.15, cornerX[2] - flap, cornerY[2]);
        ctx.quadraticCurveTo(cornerX[2] - flap * 0.4, cornerY[2] - flap * 0.4, cornerX[2], cornerY[2] - flap);
        ctx.fill();
        // A wide dashed stroke whose inner part is painted over leaves a cut line
        const cutInk = lerpColor(dark, paper, 0.25);
        const line = Math.max(1.1, pen.thin);
        ctx.setLineDash([Math.max(4.4, pen.thin * 3), Math.max(3.4, pen.thin * 2.4)]);
        outline(piece, path, cutInk, 3.6 + line);
        ctx.setLineDash([]);
        outline(piece, path, paper, 3.6);
      } else {
        shadowOf(piece, path, 2.4, 2 + curl * 3.2);
        outline(piece, path, paper, 2.4);
      }
      if (px > 0.55) {
        for (const tab of piece.tabs) {
          const [x, y, a] = tab;
          pen.line(lerpColor(paper, dark, 0.4), 0.8, `M ${x - Math.cos(a) * 5 + Math.sin(a) * 1.6} ${y - Math.sin(a) * 5 - Math.cos(a) * 1.6} L ${x + Math.cos(a) * 5 + Math.sin(a) * 1.6} ${y + Math.sin(a) * 5 - Math.cos(a) * 1.6}`);
        }
      }
      piece.art(pen, cloth(colorRoll, k));
    };

    const drawScissors = (color: string, open: number) => {
      const steel = lerpColor(paper, dark, 0.22);
      for (const [dx, dy, alpha] of [[2, 4, 0.16], [0, 0, 1]]) {
        const cover = alpha < 1;
        ctx.save();
        ctx.translate(dx, dy);
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.rotate(s * open);
          const tone = (c: string) => (cover ? lerpColor(mat, '#000000', night ? 0.35 : 0.22) : c);
          pen.fill(tone(s < 0 ? steel : lerpColor(steel, dark, 0.14)), `M ${s * 1} -46 Q ${s * 6} -40 ${s * 4.6} 4 L ${-s * 3} 6 Z`);
          pen.line(tone(color), 5.4, `E ${-s * 11} 27 8.4 12 ${s * 0.4}`);
          pen.line(tone(color), 6, `M ${-s * 1} 4 L ${-s * 6} 17`);
          ctx.restore();
        }
        if (!cover) pen.fill(lerpColor(steel, dark, 0.45), 'E 0 2 2.7 2.7');
        ctx.restore();
      }
    };

    // ── Snippets below everything
    const cell = 46;
    for (let i = -Math.ceil(halfW / cell) - 2; i <= halfW / cell + 2; i++) {
      for (let j = -Math.ceil(halfH / cell) - 2; j <= halfH / cell + 2; j++) {
        const random = scrapOf(i, j);
        const [x, y, chance, turn, kind, tone, long] = Array.from({ length: 7 }, random);
        const [cx, cy] = [(i + x) * cell, (j + y) * cell];
        if (chance > scraps * 0.95 || !visible(cx, cy, 22)) continue;
        const color = tone < 0.4 ? paper : lerpColor(pick(colors, Math.floor(tone * 40)), paper, 0.15);
        const shapes = [
          `M -9 -6 L ${8 + long * 6} -4 2 9 Z`,
          `M ${-12 - long * 8} -2.6 L ${12 + long * 8} -3.4 ${13 + long * 8} 2 ${-11 - long * 8} 2.6 Z`,
          'M -8 -7 L 7 -8 9 4 0 8 -7 5 Z',
          'M -12 6 Q 0 -14 12 6 L 8 8 Q 0 -6 -8 8 Z',
        ];
        const shape = shapes[Math.floor(kind * shapes.length)];
        ctx.save();
        ctx.translate(cx, cy);
        ctx.save();
        ctx.translate(0.9, 1.8);
        ctx.rotate(turn * TAU);
        pen.fill(lerpColor(mat, '#000000', night ? 0.4 : 0.2), shape);
        ctx.restore();
        ctx.rotate(turn * TAU);
        pen.fill(color, shape);
        if (kind > 0.25 && kind < 0.5) pen.fill(lerpColor(color, dark, 0.14), `M 0 -3 L ${12 + long * 8} -3.4 ${13 + long * 8} 2 1 2.4 Z`);
        ctx.restore();
      }
    }

    // ── Columns of dolls and clothes. Each column repeats one set of slots.
    const columnW = 111;
    const slots = [
      { kind: 'doll', long: 212 },
      { kind: 'short', long: 121 },
      { kind: 'tall', long: 206 },
      { kind: 'small', long: 74 },
      { kind: 'short', long: 121 },
    ] as const;
    const setLong = slots.reduce((sum, { long }) => sum + long, 0);
    // For each list, the strides that keep two of a kind as far apart as they can be
    const slant = 0.6 * setLong;
    const spread = (count: number, perSet: number) => {
      let best = { across: 1, down: 1, far: 0 };
      for (let across = 0; across < count; across++) {
        for (let down = 0; down < count; down++) {
          let far = Infinity;
          for (let c = -9; c <= 9; c++) {
            for (let s = -14; s <= 14; s++) {
              if ((c === 0 && s === 0) || (c * across + s * down) % count !== 0) continue;
              far = Math.min(far, Math.hypot(c * columnW, (s * setLong) / perSet + c * slant));
            }
          }
          if (far > best.far) best = { across, down, far };
        }
      }
      return (col: number, step: number) => col * best.across + step * best.down;
    };
    const [dollAt, shortAt, tallAt, hatAt, shoeAt] = [spread(looks.length, 1), spread(short.length, 2), spread(tall.length, 1), spread(hats.length, 1), spread(shoes.length, 1)];
    const setsAcross = Math.ceil(halfW / columnW) + 2;
    const setsDown = Math.ceil(halfH / setLong) + 2;
    const jobs: { x: number; y: number; rank: number; draw: () => void }[] = [];
    for (let col = -setsAcross; col <= setsAcross; col++) {
      // Each column starts lower than the one before it, so dolls never stand in rows
      const start = Math.round((-col * slant) / setLong);
      for (let set = start - setsDown; set <= start + setsDown; set++) {
        let y = set * setLong + col * slant + (slideY % setLong);
        slots.forEach(({ kind, long }, slot) => {
          const random = placeOf(col, set, slot);
          const [jx, jy, lean, rank, extra, extraTurn] = Array.from({ length: 6 }, random);
          const own = forkRand(random);
          const [cx, cy] = [(col + (jx - 0.5) * 0.1) * columnW + slideX, y + long / 2 + (jy - 0.5) * 10];
          y += long;
          if (!visible(cx, cy, 125)) return;
          const k = { doll: dollAt(col, set), short: shortAt(col, set * 2 + (slot > 2 ? 1 : 0)), tall: tallAt(col, set), small: hatAt(col, set) }[kind];
          const turn = (lean - 0.5) * 0.24;
          jobs.push({
            x: cx,
            y: cy,
            rank: rank + (kind === 'doll' ? 0.5 : 0),
            draw: () => {
              if (kind === 'doll') drawDoll(own, k, turn);
              else if (kind === 'short') drawPiece(pick(short, k), own, k, turn);
              else if (kind === 'tall') drawPiece(pick(tall, k), own, k, turn, 0.98);
              else {
                ctx.save();
                ctx.translate(-23, (extra - 0.5) * 8);
                drawPiece(pick(hats, k), own, k, turn - 0.1, 0.66);
                ctx.restore();
                ctx.translate(27, 0);
                if (extra < 0.2 + scraps * 0.4) {
                  ctx.rotate((extraTurn - 0.5) * 2.4);
                  drawScissors(pick(colors, k + 1), 0.12 + extra * 0.4);
                } else drawPiece(pick(shoes, shoeAt(col, set)), own, k + 2, turn + 0.1, 0.8);
              }
            },
          });
        });
      }
    }
    jobs.sort((a, b) => a.rank - b.rank);
    for (const { x, y, draw } of jobs) {
      ctx.save();
      ctx.translate(x, y);
      draw();
      ctx.restore();
    }
    ctx.restore();
  },
};
