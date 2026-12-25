import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createRandom, getParam, getStaticParamKeys, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, enterVisibleFrame, forkRand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'quietArea',
    label: 'Quiet Area',
    type: 'select',
    options: [
      { value: 0, label: 'Top' },
      { value: 1, label: 'Top left' },
      { value: 2, label: 'Top right' },
      { value: 3, label: 'Top centre' },
    ],
    defaultValue: 0,
  },
  { key: 'pileHeight', label: 'Pile Height', type: 'slider', min: 0.2, max: 0.75, step: 0.05, defaultValue: 0.5 },
  { key: 'shapeMix', label: 'Round Shapes', type: 'slider', min: 0, max: 1, step: 0.05, defaultValue: 0.45 },
  granularityParam({ min: 0.8 }),
];

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

type Kind = 'block' | 'arch' | 'wedge' | 'dome' | 'ball' | 'plank';
const ANGULAR: Kind[] = ['block', 'block', 'wedge', 'plank', 'block', 'arch'];
const ROUND: Kind[] = ['ball', 'dome', 'arch', 'ball', 'dome'];

/** A resting piece. `x` is its middle and `y` the height of its underside above the floor. */
interface Piece {
  kind: Kind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Which way a wedge falls, and which side a decoration sits on. */
  side: number;
  decor: number;
  colorPick: number;
}

/** The height profile of everything that has settled so far, sampled along the floor. */
class Skyline {
  readonly heights: Float64Array;
  /** Underside of the topmost overhang, 0 where the pile is solid down to the floor. */
  private readonly undersides: Float64Array;
  constructor(readonly from: number, readonly to: number, readonly step: number) {
    this.heights = new Float64Array(Math.ceil((to - from) / step) + 1);
    this.undersides = new Float64Array(this.heights.length);
  }
  index(x: number): number {
    return Math.max(0, Math.min(this.heights.length - 1, Math.round((x - this.from) / this.step)));
  }

  /** Height at which a flat underside comes to rest, or undefined when it would tip over. */
  restFlat(x: number, w: number): number | undefined {
    const a = this.index(x - w / 2 + this.step);
    const b = this.index(x + w / 2 - this.step);
    let top = 0;
    for (let i = a; i <= b; i++) top = Math.max(top, this.heights[i]);
    const slack = this.step * 0.75;
    let first = -1;
    let last = -1;
    for (let i = a; i <= b; i++) {
      if (this.heights[i] < top - slack) continue;
      if (first < 0) first = i;
      last = i;
    }
    const middle = (a + b) / 2;
    const margin = (b - a) * 0.14;
    return first <= middle - margin && last >= middle + margin ? top : undefined;
  }

  private restBall(at: number, r: number): number {
    const reach = Math.floor(r / this.step);
    let centre = r;
    for (let i = Math.max(0, at - reach); i <= Math.min(this.heights.length - 1, at + reach); i++) {
      const dx = (i - at) * this.step;
      centre = Math.max(centre, this.heights[i] + Math.sqrt(Math.max(0, r * r - dx * dx)));
    }
    return centre - r;
  }

  /** Let a ball roll downhill until it sits in a hollow or on something flat. Undefined when only thin air holds it. */
  rollBall(x: number, r: number): { x: number; y: number } | undefined {
    let at = this.index(x);
    let y = this.restBall(at, r);
    for (let move = 0; move < this.heights.length; move++) {
      const left = at > 0 ? this.restBall(at - 1, r) : Infinity;
      const right = at < this.heights.length - 1 ? this.restBall(at + 1, r) : Infinity;
      const lower = Math.min(left, right);
      if (lower >= y - 1e-6) break;
      at += left < right ? -1 : 1;
      y = lower;
    }
    const reach = Math.ceil(r / this.step) + 1;
    for (let i = Math.max(0, at - reach); i <= Math.min(this.heights.length - 1, at + reach); i++) {
      if (this.heights[i] > y + r && this.undersides[i] > y + r * 0.8) return undefined;
    }
    return { x: this.from + at * this.step, y };
  }

  add(piece: Piece): void {
    const { kind, x, y, w, h, side } = piece;
    const a = this.index(x - w / 2);
    const b = this.index(x + w / 2);
    for (let i = a; i <= b; i++) {
      const u = Math.max(-1, Math.min(1, (this.from + i * this.step - x) / (w / 2)));
      let top = h;
      if (kind === 'ball') top = h / 2 + (h / 2) * Math.sqrt(1 - u * u);
      if (kind === 'dome') top = h * Math.sqrt(1 - u * u);
      if (kind === 'wedge') top = (h * (1 + u * side)) / 2;
      const underside = kind === 'ball' ? y + h - top : y;
      if (underside > this.heights[i] + this.step * 2) this.undersides[i] = underside;
      this.heights[i] = Math.max(this.heights[i], y + top);
    }
  }
}

/** Trace a piece in a box from (-w/2, -h) to (w/2, 0), with the floor at y = 0. */
function tracePiece(ctx: Ctx, { kind, w, h, side }: Piece): void {
  ctx.beginPath();
  switch (kind) {
    case 'ball':
      ctx.arc(0, -h / 2, h / 2, 0, TAU);
      break;
    case 'dome':
      ctx.moveTo(-w / 2, 0);
      ctx.ellipse(0, 0, w / 2, h, 0, Math.PI, TAU);
      break;
    case 'wedge':
      ctx.moveTo(-w / 2, 0);
      ctx.lineTo((side * w) / 2, -h);
      ctx.lineTo(w / 2, 0);
      break;
    case 'arch': {
      const r = Math.min(w * 0.3, h * 0.66);
      ctx.moveTo(-w / 2, 0);
      ctx.lineTo(-w / 2, -h);
      ctx.lineTo(w / 2, -h);
      ctx.lineTo(w / 2, 0);
      ctx.lineTo(r, 0);
      ctx.arc(0, 0, r, 0, Math.PI, true);
      break;
    }
    default: {
      const r = Math.min(w, h) * 0.1;
      ctx.moveTo(-w / 2 + r, 0);
      ctx.arcTo(-w / 2, 0, -w / 2, -h, r);
      ctx.arcTo(-w / 2, -h, w / 2, -h, r);
      ctx.arcTo(w / 2, -h, w / 2, 0, r);
      ctx.arcTo(w / 2, 0, -w / 2, 0, r);
    }
  }
  ctx.closePath();
}

/** Two-tone markings, clipped to the piece. `cutOut` means they show the background, so they must not eat the outline. */
function decorate(ctx: Ctx, piece: Piece, color: string, cutOut: boolean): void {
  const { kind, w, h, side, decor } = piece;
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.beginPath();
  if (kind === 'ball') {
    if (decor < 0.35 && cutOut) ctx.arc(0, -h / 2, h * 0.3, 0, TAU);
    else if (decor < 0.35) ctx.arc(0, -h / 2, h / 2 + 1, side * 0.5, side * 0.5 + Math.PI);
    else if (decor < 0.6) ctx.rect(-w / 2, -h * 0.62, w, h * 0.24);
    else if (decor < 0.75) ctx.arc(0, -h / 2, h * 0.2, 0, TAU);
  } else if (kind === 'dome') {
    if (decor < 0.45) ctx.ellipse(0, 0, w * 0.27, h * 0.54, 0, Math.PI, TAU);
  } else if (kind === 'arch') {
    if (decor < 0.45) {
      const r = Math.min(w * 0.3, h * 0.66);
      ctx.arc(0, 0, r * 1.32, Math.PI, TAU);
    }
  } else if (kind === 'wedge') {
    if (decor < 0.35 && !cutOut) ctx.rect(-w / 2, -h * 0.26, w, h * 0.27);
  } else if (kind === 'block') {
    if (decor < 0.22) for (let i = 0; i < 3; i++) ctx.rect(-w / 2, -h * (0.24 + i * 0.3), w, h * 0.13);
    else if (decor < 0.4) ctx.arc(0, -h / 2, Math.min(w, h) * 0.27, 0, TAU);
    else if (decor < 0.55 && !cutOut) {
      ctx.moveTo((-w / 2) * side, 0);
      ctx.lineTo((w / 2) * side, -h);
      ctx.lineTo((w / 2) * side, 0);
    }
  } else if (decor < 0.5) {
    for (const u of [-0.3, 0.3]) ctx.rect(u * w - h * 0.2, -h, h * 0.4, h);
  }
  ctx.fill();
}

// scheme-mode: semantic — touching pieces take different shuffled foregrounds, split by background gaps
export const shapePileBottom: PatternGenerator = {
  name: 'shape-pile-bottom',
  displayName: 'Shape Pile Bottom',
  description:
    'Toy blocks, balls, arches, domes and wedges stacked in a balanced pile along the bottom edge, with clear space above for a title, banner or heading',
  paramDefs,
  generate(ctx: Ctx, options: PatternOptions) {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const { width, height } = enterVisibleFrame(ctx, options);
    const quietArea = getParam(options, paramDefs, 'quietArea');
    const pileHeight = getParam(options, paramDefs, 'pileHeight');
    const shapeMix = getParam(options, paramDefs, 'shapeMix');
    const granularity = getParam(options, paramDefs, 'granularity');

    const random = createRandom(Math.floor(forkRand(rand)() * 4294967296));
    const unit = (Math.min(width, height) * 0.17) / granularity;
    const phase = random() * TAU;
    /** The highest a pile may reach at `x`: low where the title goes, with some seeded unevenness. */
    const limit = (x: number) => {
      const t = x / width;
      const uneven = 0.16 * Math.sin(t * 5.2 + phase) + 0.09 * Math.sin(t * 11 + phase * 2);
      const lean = [0.86, 0.36 + 1.05 * t, 1.41 - 1.05 * t, 0.42 + 3.2 * (t - 0.5) ** 2][quietArea];
      return Math.max(unit * 0.55, height * pileHeight * (lean + uneven));
    };

    const margin = unit * 1.5;
    const skyline = new Skyline(-margin, width + margin, Math.max(0.75, unit / 60));
    const pieces: Piece[] = [];
    const span = width + margin * 2;
    // Big pieces settle first, then middling ones, then small ones that fill the hollows.
    const area = (span * height * pileHeight) / (unit * unit);
    const rounds = [
      { size: 1.75, tries: Math.ceil(area * 0.35) },
      { size: 1.05, tries: Math.ceil(area * 2) },
      { size: 0.5, tries: Math.ceil(area * 1.6) },
    ];
    for (const { size, tries } of rounds) {
      for (let attempt = 0; attempt < Math.min(1800, tries); attempt++) {
        const own = createRandom(Math.floor(random() * 4294967296));
        const set = own() < shapeMix ? ROUND : ANGULAR;
        const kind = set[Math.floor(own() * set.length)];
        const s = unit * size * (0.82 + own() * 0.36);
        const stretch = own();
        const [w, h] = {
          block: stretch < 0.35 ? [s * 0.62, s * 1.15] : stretch < 0.7 ? [s, s * 0.95] : [s * 1.35, s * 0.62],
          arch: [s * 1.45, s * 0.86],
          wedge: [s * 1.15, s * (0.7 + stretch * 0.35)],
          dome: [s * 1.2, s * 0.6],
          ball: [s * 0.88, s * 0.88],
          plank: [s * 2.1, s * 0.26],
        }[kind];
        let x = -margin + w / 2 + own() * (span - w);
        // Aim small pieces at low places first.
        const other = -margin + w / 2 + own() * (span - w);
        if (skyline.heights[skyline.index(other)] < skyline.heights[skyline.index(x)]) x = other;
        const side = own() < 0.5 ? -1 : 1;
        let y: number | undefined;
        if (kind === 'ball') {
          const rest = skyline.rollBall(x, w / 2);
          x = rest?.x ?? x;
          y = rest?.y;
        } else {
          y = skyline.restFlat(x, w);
        }
        const decor = own();
        const colorPick = own();
        if (y === undefined || y + h > limit(x) * (size < 1 ? 1.12 : 1)) continue;
        const piece: Piece = { kind, x, y, w, h, side, decor, colorPick };
        skyline.add(piece);
        pieces.push(piece);
      }
    }

    const gap = Math.min(unit * 0.045, Math.max(1, Math.min(width, height) * 0.006));
    const colors: string[] = [];
    pieces.forEach((piece, i) => {
      const { x, y, w, h, colorPick } = piece;
      const touching = new Set<string>();
      for (let j = 0; j < i; j++) {
        const o = pieces[j];
        if (Math.abs(o.x - x) < (o.w + w) / 2 + gap * 2 && o.y < y + h + gap * 2 && y < o.y + o.h + gap * 2) {
          touching.add(colors[j]);
        }
      }
      const start = Math.floor(colorPick * fgColors.length);
      const order = [...fgColors.slice(start), ...fgColors.slice(0, start)];
      const color = order.find((c) => !touching.has(c)) ?? order[0];
      colors.push(color);
      if (x + w / 2 < 0 || x - w / 2 > width) return;
      ctx.save();
      ctx.translate(x, height - y - gap / 2);
      // Shrink a hair, so background shows between neighbours even in one colour.
      ctx.scale((w - gap) / w, (h - gap) / h);
      tracePiece(ctx, piece);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.clip();
      const marking = contrastingColor(color, [...order.filter((c) => c !== color), bg], 1.7);
      decorate(ctx, piece, marking, marking === bg);
      ctx.restore();
    });
    ctx.restore();
  },
};
