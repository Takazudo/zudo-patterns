import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'flagSize', label: 'Flag Size', min: 0.7, max: 1.4, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'cutDensity', label: 'Cut-Out Density', min: 0.2, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'sway', label: 'Sway', min: 0.1, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;
type Hem = 'scallops' | 'points' | 'swag';

/**
 * Scissors and chisel for one flag. The flag is 1 wide, hangs from y = 0 and is
 * mirrored about x = 0. Everything goes into one path filled with `evenodd`: a
 * shape inside the paper is a hole, a shape inside a hole is paper again.
 */
class Chisel {
  constructor(private readonly ctx: Ctx) {}

  dot(x: number, y: number, r: number): void {
    this.ctx.moveTo(x + r, y);
    this.ctx.arc(x, y, r, 0, TAU);
    this.ctx.closePath();
  }

  dots(x: number, y: number, r: number): void {
    this.dot(x, y, r);
    if (x !== 0) this.dot(-x, y, r);
  }

  diamond(x: number, y: number, w: number, h = w): void {
    this.shape([[x, y - h], [x + w, y], [x, y + h], [x - w, y]]);
  }

  shape(points: readonly (readonly [number, number])[]): void {
    points.forEach(([x, y], i) => (i ? this.ctx.lineTo(x, y) : this.ctx.moveTo(x, y)));
    this.ctx.closePath();
  }

  /** A petal from (x, y) outwards. */
  petal(x: number, y: number, angle: number, length: number, half: number): void {
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const at = (t: number, side: number) => [x + dx * length * t - dy * half * side, y + dy * length * t + dx * half * side] as const;
    this.ctx.moveTo(x, y);
    this.ctx.bezierCurveTo(...at(0.3, 1.25), ...at(0.85, 1.25), ...at(1, 0));
    this.ctx.bezierCurveTo(...at(0.85, -1.25), ...at(0.3, -1.25), x, y);
    this.ctx.closePath();
  }

  petals(x: number, y: number, angle: number, length: number, half: number): void {
    this.petal(x, y, angle, length, half);
    this.petal(-x, y, Math.PI - angle, length, half);
  }

  heart(x: number, y: number, s: number): void {
    const { ctx } = this;
    ctx.moveTo(x, y + s);
    ctx.bezierCurveTo(x - s * 0.5, y + s * 0.5, x - s * 1.15, y + s * 0.1, x - s * 1.02, y - s * 0.42);
    ctx.bezierCurveTo(x - s * 0.9, y - s * 0.95, x - s * 0.2, y - s * 0.95, x, y - s * 0.38);
    ctx.bezierCurveTo(x + s * 0.2, y - s * 0.95, x + s * 0.9, y - s * 0.95, x + s * 1.02, y - s * 0.42);
    ctx.bezierCurveTo(x + s * 1.15, y + s * 0.1, x + s * 0.5, y + s * 0.5, x, y + s);
    ctx.closePath();
  }

  /** A dove that looks towards the middle line; `side` is where it sits. */
  dove(side: 1 | -1, x: number, y: number, s: number): void {
    const { ctx } = this;
    const at = (px: number, py: number) => [side * x - side * px * s, y + py * s] as const;
    ctx.moveTo(...at(1.02, -0.42));
    ctx.lineTo(...at(0.8, -0.56));
    ctx.bezierCurveTo(...at(0.68, -0.76), ...at(0.4, -0.72), ...at(0.34, -0.48));
    ctx.bezierCurveTo(...at(0.26, -0.22), ...at(-0.1, -0.14), ...at(-0.5, -0.06));
    ctx.lineTo(...at(-1.05, -0.2));
    ctx.lineTo(...at(-0.86, 0.06));
    ctx.lineTo(...at(-1.0, 0.32));
    ctx.lineTo(...at(-0.44, 0.24));
    ctx.bezierCurveTo(...at(-0.1, 0.52), ...at(0.5, 0.44), ...at(0.68, 0.06));
    ctx.bezierCurveTo(...at(0.78, -0.12), ...at(0.76, -0.28), ...at(0.84, -0.36));
    ctx.closePath();
    const wing = (angle: number, length: number, px: number, py: number) => {
      const [wx, wy] = at(px, py);
      this.petal(wx, wy, side > 0 ? angle : Math.PI - angle, length * s, s * 0.13);
    };
    wing(-0.95, 0.8, -0.02, -0.3);
    wing(-0.6, 0.74, -0.2, -0.24);
    this.dot(...at(0.6, -0.5), s * 0.055);
  }
}

type Design = (cut: Chisel, density: number) => void;

const flower: Design = (cut, density) => {
  const [y, count] = [0.53, 8];
  for (let i = 0; i < count; i++) cut.petal(Math.cos(((i + 0.5) / count) * TAU) * 0.09, y + Math.sin(((i + 0.5) / count) * TAU) * 0.09, ((i + 0.5) / count) * TAU, 0.21, 0.07);
  cut.dot(0, y, 0.045);
  cut.petals(0.13, 0.88, -0.5, 0.24, 0.05);
  cut.petals(0.1, 0.94, 0.15, 0.24, 0.045);
  cut.diamond(0, 0.9, 0.035, 0.07);
  if (density > 0.35) for (const a of [0.42, 1.2]) cut.dots(Math.cos(a) * 0.38, y - Math.sin(a) * 0.35, 0.024);
};

const doves: Design = (cut, density) => {
  cut.dove(-1, 0.255, 0.6, 0.19);
  cut.dove(1, 0.255, 0.6, 0.19);
  cut.heart(0, 0.34, 0.09);
  cut.petals(0.035, 0.94, -0.9, 0.2, 0.042);
  cut.petals(0.05, 0.96, -0.25, 0.26, 0.045);
  cut.petal(0, 0.92, -Math.PI / 2, 0.2, 0.04);
  if (density > 0.35) {
    cut.dots(0.18, 0.28, 0.024);
    cut.dots(0.3, 0.33, 0.03);
  }
};

const bigHeart: Design = (cut, density) => {
  cut.heart(0, 0.58, 0.29);
  cut.heart(0, 0.565, 0.2);
  cut.heart(0, 0.55, 0.1);
  cut.petals(0.19, 0.95, -0.55, 0.2, 0.045);
  if (density > 0.35) {
    cut.diamond(0, 0.95, 0.045, 0.06);
    cut.dots(0.12, 0.97, 0.02);
  }
};

const sun: Design = (cut, density) => {
  const y = 0.6;
  const rays = 12;
  for (let i = 0; i < rays; i++) {
    const angle = (i / rays) * TAU + TAU / rays / 2;
    const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
    const long = i % 2 ? 0.36 : 0.29;
    cut.shape([
      [dx * 0.2 - dy * 0.036, y + dy * 0.2 + dx * 0.036],
      [dx * long, y + dy * long],
      [dx * 0.2 + dy * 0.036, y + dy * 0.2 - dx * 0.036],
    ]);
  }
  // A sleepy face
  cut.petals(0.035, y - 0.03, 0.05, 0.075, 0.018);
  cut.shape([[0, y - 0.03], [0.018, y + 0.035], [-0.018, y + 0.035]]);
  cut.petal(-0.07, y + 0.075, 0, 0.14, 0.022);
  if (density > 0.35) cut.dots(0.115, y + 0.045, 0.018);
};

const lattice: Design = (cut, density) => {
  const step = density < 0.45 ? 0.17 : density < 0.85 ? 0.128 : 0.108;
  const half = Math.floor(0.36 / step);
  for (let row = 0; row * step * 0.5 < 0.72; row++) {
    const odd = row % 2;
    for (let i = -half - 1; i <= half; i++) {
      const x = (i + (odd ? 0.5 : 0)) * step;
      if (Math.abs(x) > 0.37) continue;
      const y = 0.29 + row * step * 0.5;
      // Leave room for a flower in the middle.
      if (Math.hypot(x, y - 0.62) < 0.2) continue;
      cut.diamond(x, y, step * 0.36, step * 0.36);
    }
  }
  for (let i = 0; i < 6; i++) {
    const angle = (i / 6) * TAU + Math.PI / 6;
    cut.petal(Math.cos(angle) * 0.045, 0.62 + Math.sin(angle) * 0.045, angle, 0.125, 0.05);
  }
};

const DESIGNS: Design[] = [flower, doves, bigHeart, sun, lattice];
const HEMS: Hem[] = ['scallops', 'points', 'swag'];
const HEIGHT = 1.22;

function traceFlag(ctx: Ctx, hem: Hem): void {
  ctx.moveTo(-0.5, 0);
  ctx.lineTo(0.5, 0);
  if (hem === 'swag') {
    ctx.lineTo(0.5, HEIGHT - 0.16);
    for (const [from, to, low] of [[0.5, 0.25, 0.06], [0.25, -0.25, 0.16], [-0.25, -0.5, 0.06]] as const) {
      const y = HEIGHT - 0.16;
      ctx.bezierCurveTo(from, y + low, to, y + low, to, y);
    }
  } else {
    const count = hem === 'scallops' ? 5 : 7;
    const w = 1 / count;
    const y = HEIGHT - (hem === 'scallops' ? w / 2 : 0.12);
    ctx.lineTo(0.5, y);
    for (let i = 0; i < count; i++) {
      const right = 0.5 - i * w;
      if (hem === 'scallops') ctx.arc(right - w / 2, y, w / 2, 0, Math.PI);
      else {
        ctx.lineTo(right - w / 2, y + 0.12);
        ctx.lineTo(right - w, y);
      }
    }
  }
  ctx.closePath();
}

function cutBorders(cut: Chisel, hem: Hem, density: number): void {
  const across = Math.round(3 + density * 7.7);
  for (let i = 0; i < across; i++) {
    const x = ((i + 0.5) / across - 0.5) * 0.88;
    if (i % 2 || density < 0.4) cut.dot(x, 0.13, 0.022);
    else cut.diamond(x, 0.13, 0.03, 0.045);
  }
  const down = Math.round(density * 11);
  for (let i = 0; i < down; i++) {
    const y = 0.25 + ((i + 0.5) / down) * 0.76;
    const h = Math.min(0.045, (0.76 / down) * 0.32);
    for (const side of [-1, 1]) cut.shape([[side * 0.46, y - h], [side * 0.415, y], [side * 0.46, y + h]]);
  }
  if (hem === 'swag') {
    cut.petal(0, HEIGHT - 0.17, Math.PI / 2, 0.1, 0.04);
    cut.petals(0.1, HEIGHT - 0.15, 1.75, 0.07, 0.025);
    cut.dots(0.375, HEIGHT - 0.16, 0.03);
  } else {
    const count = hem === 'scallops' ? 5 : 7;
    for (let i = 0; i < count; i++) {
      const x = (i + 0.5) / count - 0.5;
      if (hem === 'scallops') cut.dot(x, HEIGHT - 0.11, 0.042);
      else cut.diamond(x, HEIGHT - 0.13, 0.03, 0.05);
    }
  }
}

// scheme-mode: semantic — bg sky, one foreground colour per flag
export const papelPicadoBanners: PatternGenerator = {
  name: 'papel-picado-banners',
  displayName: 'Papel Picado Banners',
  description:
    'Strings of cut tissue-paper flags with scalloped hems and mirrored cut-outs: flowers, doves, hearts, smiling suns and lattices. Mexican fiesta bunting for celebrations.',
  paramDefs,

  generate(ctx: Ctx, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const flagSize = getParam(options, paramDefs, 'flagSize');
    const cutDensity = getParam(options, paramDefs, 'cutDensity');
    const sway = getParam(options, paramDefs, 'sway');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);
    const places = forkPlaces(rand);

    const unit = (Math.min(width, height) / granularity) * flagSize;
    const visible = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.3);
    const pool = visible.length > 0 ? visible : [fgColors[0]];
    const colors = pool.length > 1 ? pool : [pool[0], lerpColor(pool[0], bg, 0.32), lerpColor(pool[0], bg, 0.16)];
    const cord = contrastingColor(bg, [darken(pool[0], 0.6), ...pool], 2.5);

    // Three strings of different sizes repeat down the picture.
    const strings = [
      { size: 0.37, drop: 0.45 },
      { size: 0.22, drop: 0.25 },
      { size: 0.29, drop: 0.34 },
    ];
    const cycle = strings.reduce((sum, { drop }) => sum + drop, 0);
    const [reachX, reachY] = [width / 2 / unit, height / 2 / unit];
    const slide = (setting() - 0.5) * 0.3 - 0.42;
    const rows: { y: number; size: number; index: number }[] = [];
    for (let turn = Math.floor((-reachY - 1) / cycle) - 1; turn * cycle < reachY + 1; turn++) {
      let y = turn * cycle + slide;
      strings.forEach(({ size, drop }, i) => {
        rows.push({ y, size, index: turn * strings.length + i });
        y += drop;
      });
    }

    const cut = new Chisel(ctx);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    // Lower strings first: the flags above hang in front of them.
    for (const { y: rowY, size, index } of rows.reverse()) {
      const rowRand = places(index, 1 << 20);
      const [offset, spanRoll, sagRoll, colorRoll, lean] = Array.from({ length: 5 }, rowRand);
      const span = size * (4.6 + spanRoll * 1.6);
      const sag = span * (0.05 + sagRoll * 0.05);
      if (rowY > reachY + 0.1 || rowY + sag + size * 1.5 < -reachY) continue;
      const start = offset * span;
      const cordAt = (x: number) => {
        const u = (((x - start) / span) % 1 + 1) % 1;
        return { y: rowY + sag * (1 - (2 * u - 1) ** 2), slope: (sag * 4 * (1 - 2 * u)) / span };
      };
      const pitch = size * 1.07;
      const first = Math.floor(colorRoll * colors.length);
      const reach = Math.ceil((reachX + size) / pitch) + 1;
      for (let i = -reach; i <= reach; i++) {
        const random = places(index, i);
        const [designRoll, hemRoll, tilt, shear, turnRoll, skip] = Array.from({ length: 6 }, random);
        const x = (i + offset) * pitch;
        const { y, slope } = cordAt(x);
        const design = DESIGNS[Math.floor(designRoll * DESIGNS.length)];
        const hem = HEMS[Math.floor(hemRoll * HEMS.length)];
        const step = colors.length > 2 ? 1 + Math.floor(skip * 2) * (i % 2 === 0 ? 1 : 0) : 1;
        const color = colors[(((first + i * 2 + step) % colors.length) + colors.length) % colors.length];
        ctx.save();
        ctx.translate(x, y);
        // Flags hang straight down from a sloping cord. A breeze pushes the
        // hems to one side and turns some flags a little.
        ctx.transform(1 - turnRoll * 0.16 * sway, slope, ((shear - 0.5) * 0.42 + (lean - 0.5) * 0.5) * sway, 1 + (tilt - 0.5) * 0.1 * sway, 0, 0);
        ctx.scale(size, size);

        // A thin gap keeps flags of one colour apart.
        ctx.beginPath();
        traceFlag(ctx, hem);
        ctx.lineJoin = 'round';
        ctx.lineWidth = 0.022;
        ctx.strokeStyle = bg;
        ctx.stroke();
        ctx.beginPath();
        traceFlag(ctx, hem);
        cutBorders(cut, hem, cutDensity);
        design(cut, cutDensity);
        ctx.save();
        ctx.translate(0.018, 0.026);
        ctx.fillStyle = withAlpha('#000000', 0.2);
        ctx.fill('evenodd');
        ctx.restore();
        ctx.fillStyle = color;
        ctx.fill('evenodd');
        // The hem folded and glued over the cord
        ctx.fillStyle = darken(color, 0.82);
        ctx.fillRect(-0.5, 0, 1, 0.055);
        ctx.restore();
      }
      ctx.beginPath();
      for (let x = -reachX - 0.1; x <= reachX + 0.12; x += 0.02) {
        const { y } = cordAt(x);
        if (x === -reachX - 0.1) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = cord;
      ctx.lineWidth = 0.0065;
      ctx.stroke();
    }
    ctx.restore();
  },
};
