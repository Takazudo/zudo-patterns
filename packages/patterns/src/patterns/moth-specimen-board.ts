import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  createRandom,
  getParam,
  getStaticParamKeys,
  lerpColor,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkRand, type Rand } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'wingSpan', label: 'Wing Span', min: 0.6, max: 1.1, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'markDensity', label: 'Wing Markings', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  { type: 'slider', key: 'bodyWidth', label: 'Body Width', min: 0.5, max: 2, step: 0.1, defaultValue: 1 },
  granularityParam({ min: 0.7 }),
];

const TAU = Math.PI * 2;
type Ctx = CanvasRenderingContext2D;

interface Wings {
  /** Fore wing tip and outer lower corner. */
  tipX: number;
  tipY: number;
  cornerX: number;
  cornerY: number;
  hook: number;
  /** Hind wing reach. */
  hindX: number;
  hindY: number;
  tail: number;
  scallops: number;
}

interface Moth {
  wings: Wings;
  fore: string;
  hind: string;
  mark: string;
  spot: string;
  body: string;
  line: string;
  gap: string;
  bodyWidth: number;
  markDensity: number;
  /** Which markings this moth can have, in the order they appear. */
  marks: readonly number[];
  bands: number;
  eyeAt: number;
  feathered: boolean;
  rand: Rand;
}

/** Wing shapes, from broad silk moths to narrow hawk moths. */
function wingsFor(random: Rand): Wings {
  const kind = Math.floor(random() * 5);
  const v = () => (random() - 0.5) * 0.12;
  const [a, b, c, d, e, f, g, h] = [v(), v(), v(), v(), v(), v(), v(), random()];
  const base: Wings = [
    { tipX: 0.98, tipY: -0.62, cornerX: 0.8, cornerY: 0.12, hook: 0.1, hindX: 0.68, hindY: 0.7, tail: 0, scallops: 0 },
    { tipX: 0.95, tipY: -0.5, cornerX: 0.62, cornerY: 0.12, hook: 0.16, hindX: 0.52, hindY: 0.62, tail: 0.6, scallops: 0 },
    { tipX: 1.0, tipY: -0.3, cornerX: 0.56, cornerY: 0.18, hook: 0.02, hindX: 0.5, hindY: 0.5, tail: 0, scallops: 0 },
    { tipX: 0.9, tipY: -0.6, cornerX: 0.82, cornerY: 0.02, hook: 0, hindX: 0.76, hindY: 0.66, tail: 0, scallops: 5 },
    { tipX: 0.88, tipY: -0.36, cornerX: 0.7, cornerY: 0.3, hook: -0.04, hindX: 0.62, hindY: 0.74, tail: 0.12, scallops: 4 },
  ][kind];
  return {
    ...base,
    tipX: base.tipX + a * 0.4,
    tipY: base.tipY + b,
    cornerX: base.cornerX + c,
    cornerY: base.cornerY + d,
    hook: base.hook + e * 0.4,
    hindX: base.hindX + f,
    hindY: base.hindY + g,
    tail: base.tail * (0.8 + h * 0.4),
  };
}

/** Right fore wing. The body is the vertical line x = 0. */
function traceFore(ctx: Ctx, w: Wings): void {
  ctx.beginPath();
  ctx.moveTo(0.03, -0.2);
  ctx.bezierCurveTo(w.tipX * 0.35, w.tipY * 0.95 - 0.12, w.tipX * 0.72, w.tipY * 1.12 - 0.06, w.tipX, w.tipY);
  ctx.quadraticCurveTo(w.tipX - w.hook * 0.6, (w.tipY + w.cornerY) / 2, w.cornerX, w.cornerY);
  ctx.bezierCurveTo(w.cornerX * 0.7, w.cornerY + 0.05, w.cornerX * 0.35, 0.1, 0.03, 0.08);
  ctx.closePath();
}

function traceHind(ctx: Ctx, w: Wings): void {
  ctx.beginPath();
  ctx.moveTo(0.03, -0.04);
  ctx.bezierCurveTo(w.hindX * 0.6, -0.08, w.hindX * 1.05, 0.02, w.hindX, w.hindY * 0.5);
  if (w.tail > 0.3) {
    ctx.bezierCurveTo(w.hindX * 0.95, w.hindY * 0.8, w.hindX * 0.62, w.hindY * 0.95, w.hindX * 0.66, w.hindY + w.tail * 0.55);
    ctx.quadraticCurveTo(w.hindX * 0.72, w.hindY + w.tail * 0.95, w.hindX * 0.5, w.hindY + w.tail * 0.86);
    ctx.bezierCurveTo(w.hindX * 0.4, w.hindY + w.tail * 0.4, w.hindX * 0.36, w.hindY * 0.95, 0.03, 0.34);
  } else if (w.scallops > 0) {
    const from = { x: w.hindX, y: w.hindY * 0.5 };
    const to = { x: 0.1, y: w.hindY * 0.92 };
    const at = (t: number, out: number): [number, number] => {
      const x = from.x + (to.x - from.x) * t;
      const y = from.y + (to.y - from.y) * t + Math.sin(t * Math.PI) * 0.2;
      return [x + out * 0.7, y + out];
    };
    for (let i = 0; i < w.scallops; i++) {
      ctx.quadraticCurveTo(...at((i + 0.5) / w.scallops, 0.085), ...at((i + 1) / w.scallops, 0));
    }
    ctx.lineTo(0.03, 0.34);
  } else {
    ctx.bezierCurveTo(w.hindX * 0.92, w.hindY * 1.02, w.hindX * 0.45, w.hindY * 1.12, 0.03, 0.4);
  }
  ctx.closePath();
}

function eyeSpot(ctx: Ctx, moth: Moth, x: number, y: number, r: number, outer: string, base: string): void {
  const rings: [number, string][] = [[1, outer], [0.7, base], [0.46, outer]];
  for (const [scale, color] of rings) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(x, y, r * scale, r * scale * 0.92, 0.3, 0, TAU);
    ctx.fill();
  }
  ctx.fillStyle = contrastingColor(outer, [moth.spot, moth.gap], 2);
  ctx.beginPath();
  ctx.arc(x - r * 0.14, y - r * 0.14, r * 0.14, 0, TAU);
  ctx.fill();
}

/** Curved band that runs from the front edge of a wing to its lower edge. */
function band(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, bow: number, teeth: number, tooth: number): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const zig = teeth > 0 ? (Math.abs(((t * teeth) % 1) - 0.5) - 0.25) * tooth : 0;
    const out = Math.sin(t * Math.PI) * bow + zig;
    ctx.lineTo(x0 + dx * t + dy * out, y0 + dy * t - dx * out);
  }
}

function drawHalf(ctx: Ctx, moth: Moth): void {
  const { wings: w, markDensity } = moth;
  const has = (mark: number) => moth.marks.indexOf(mark) < Math.round(markDensity * moth.marks.length);
  const veins = (points: readonly [number, number][], color: string) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.013;
    ctx.beginPath();
    for (const [x, y] of points) {
      ctx.moveTo(0.05, 0);
      ctx.quadraticCurveTo(x * 0.5, y * 0.35, x, y);
    }
    ctx.stroke();
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Hind wing.
  const hindMark = contrastingColor(moth.hind, [moth.mark, moth.spot, moth.gap], 1.7);
  traceHind(ctx, w);
  ctx.fillStyle = moth.hind;
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (has(0)) {
    ctx.strokeStyle = hindMark;
    ctx.lineWidth = 0.055;
    ctx.beginPath();
    ctx.ellipse(0, 0.02, w.hindX * 0.78, w.hindY * 0.72, 0, -0.2, 1.7);
    ctx.stroke();
  }
  if (has(1)) {
    ctx.fillStyle = hindMark;
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const angle = 0.12 + i * 0.27;
      const x = Math.cos(angle) * w.hindX * 0.88;
      const y = 0.03 + Math.sin(angle) * w.hindY * 0.86;
      ctx.moveTo(x + 0.028, y);
      ctx.arc(x, y, 0.028, 0, TAU);
    }
    ctx.fill();
  }
  veins([[w.hindX, 0.12], [w.hindX, w.hindY * 0.55], [w.hindX * 0.72, w.hindY * 1.05], [w.hindX * 0.4, w.hindY * 1.2]], moth.gap);
  ctx.restore();
  if (has(2)) eyeSpot(ctx, moth, w.hindX * 0.55, w.hindY * 0.42, 0.12, hindMark, moth.hind);

  // Fore wing on top, separated by a gap.
  const foreMark = contrastingColor(moth.fore, [moth.mark, moth.spot, moth.gap], 1.7);
  traceFore(ctx, w);
  ctx.strokeStyle = moth.gap;
  ctx.lineWidth = 0.05;
  ctx.stroke();
  ctx.fillStyle = moth.fore;
  ctx.fill();
  ctx.save();
  ctx.clip();
  const edgeAt = (t: number): [number, number, number, number] => [
    w.tipX * t,
    w.tipY * (0.35 + t * 0.95) - 0.16,
    w.cornerX * t,
    0.12 + w.cornerY * t,
  ];
  // A margin in the background colour would cut the wing tip off.
  const margin = has(3) && foreMark !== moth.gap;
  if (margin) {
    ctx.fillStyle = foreMark;
    ctx.beginPath();
    const [x0, y0, x1, y1] = edgeAt(0.88);
    band(ctx, x0, y0, x1, y1 + 0.06, 0.05, 7, 0.14);
    ctx.lineTo(1.4, 0.8);
    ctx.lineTo(1.4, -1.2);
    ctx.closePath();
    ctx.fill();
  }
  if (has(4)) {
    ctx.strokeStyle = foreMark;
    for (let i = 0; i < moth.bands; i++) {
      ctx.lineWidth = i === 0 ? 0.06 : 0.028;
      ctx.beginPath();
      const [x0, y0, x1, y1] = edgeAt(0.7 - i * 0.17);
      band(ctx, x0, y0, x1, y1 + 0.04, 0.09, i === 0 ? 0 : 6, 0.1);
      ctx.stroke();
    }
  }
  if (has(5)) {
    ctx.fillStyle = foreMark;
    ctx.beginPath();
    ctx.moveTo(0, -0.24);
    ctx.quadraticCurveTo(w.tipX * 0.34, w.tipY * 0.7, w.tipX * 0.3, 0.02);
    ctx.lineTo(0, 0.12);
    ctx.closePath();
    ctx.fill();
  }
  if (has(6)) {
    ctx.fillStyle = contrastingColor(margin ? foreMark : moth.fore, [moth.spot, moth.fore, moth.gap], 1.7);
    ctx.beginPath();
    for (let i = 0; i < 5; i++) {
      const t = 0.14 + i * 0.18;
      const x = (w.tipX + (w.cornerX - w.tipX) * t) * 0.93 - w.hook * 0.25 * Math.sin(t * Math.PI);
      const y = w.tipY + (w.cornerY - w.tipY) * t;
      ctx.moveTo(x + 0.024, y);
      ctx.arc(x, y, 0.024, 0, TAU);
    }
    ctx.fill();
  }
  veins(
    [0.08, 0.36, 0.64, 0.92].map((t): [number, number] => [w.tipX + (w.cornerX - w.tipX) * t, w.tipY + (w.cornerY - w.tipY) * t]),
    moth.gap,
  );
  ctx.restore();
  if (has(7)) {
    eyeSpot(ctx, moth, w.tipX * moth.eyeAt, (w.tipY + w.cornerY) * 0.5 * (moth.eyeAt + 0.25) - 0.02, 0.095, foreMark, moth.fore);
  }
}

/** Units: half the wing span is about 1. */
function drawMoth(ctx: Ctx, moth: Moth): void {
  for (const side of [1, -1]) {
    ctx.save();
    ctx.scale(side, 1);
    drawHalf(ctx, moth);
    // Antenna.
    ctx.strokeStyle = moth.line;
    ctx.lineCap = 'round';
    ctx.lineWidth = 0.022;
    ctx.beginPath();
    ctx.moveTo(0.03, -0.32);
    ctx.quadraticCurveTo(0.1, -0.52, 0.32, -0.66);
    if (moth.feathered) {
      for (let i = 1; i <= 7; i++) {
        const t = 0.2 + i * 0.1;
        const x = (1 - t) ** 2 * 0.03 + 2 * t * (1 - t) * 0.1 + t * t * 0.32;
        const y = -((1 - t) ** 2 * 0.32 + 2 * t * (1 - t) * 0.52 + t * t * 0.66);
        const comb = 0.085 * Math.sin(Math.PI * (0.15 + i * 0.1));
        ctx.moveTo(x, y);
        ctx.lineTo(x + comb * 0.2, y - comb);
        ctx.moveTo(x, y);
        ctx.lineTo(x + comb, y + comb * 0.25);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  // Furry body: abdomen, thorax, head.
  const wide = moth.bodyWidth;
  const stripe = contrastingColor(moth.body, [moth.spot, moth.mark, moth.gap], 1.7);
  const outline = (grow: number) => {
    ctx.beginPath();
    ctx.ellipse(0, 0.2, 0.085 * wide + grow, 0.32 + grow, 0, 0, TAU);
    ctx.ellipse(0, -0.14, 0.115 * wide + grow, 0.17 + grow, 0, 0, TAU);
    ctx.ellipse(0, -0.31, 0.07 * (0.6 + wide * 0.4) + grow, 0.06 + grow, 0, 0, TAU);
  };
  ctx.fillStyle = moth.gap;
  outline(0.025);
  ctx.fill();
  ctx.fillStyle = moth.body;
  outline(0);
  ctx.fill();
  ctx.strokeStyle = stripe;
  ctx.lineWidth = 0.028;
  ctx.beginPath();
  for (let i = 0; i < 4; i++) {
    const y = 0.13 + i * 0.09;
    const half = 0.085 * wide * Math.sqrt(1 - ((y - 0.2) / 0.32) ** 2) * 0.8;
    ctx.moveTo(-half, y);
    ctx.quadraticCurveTo(0, y + 0.03, half, y);
  }
  ctx.stroke();
}

function drawPin(ctx: Ctx, r: number, color: string, gap: string): void {
  ctx.fillStyle = gap;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.45, 0, TAU);
  ctx.fill();
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, TAU);
  ctx.fill();
  ctx.fillStyle = gap;
  ctx.beginPath();
  ctx.arc(-r * 0.32, -r * 0.35, r * 0.26, 0, TAU);
  ctx.fill();
}

/** Paper label with a line of illegible handwriting. */
function drawLabel(ctx: Ctx, rand: Rand, width: number, ink: string, paper: string): void {
  const random = forkRand(rand);
  const height = width * 0.36;
  ctx.fillStyle = paper;
  ctx.fillRect(-width / 2, 0, width, height);
  ctx.strokeStyle = ink;
  ctx.lineWidth = width * 0.022;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeRect(-width / 2, 0, width, height);
  ctx.beginPath();
  const start = -width * 0.36;
  ctx.moveTo(start, height * 0.4);
  for (let i = 1; i <= 14; i++) {
    const lift = i % 2 === 0 ? 0.42 : 0.3 - random() * 0.12;
    ctx.lineTo(start + (i / 14) * width * (0.5 + random() * 0.04), height * lift);
  }
  ctx.moveTo(start, height * 0.7);
  ctx.lineTo(start + width * (0.4 + random() * 0.3), height * 0.7);
  ctx.stroke();
}

// scheme-mode: semantic — bg + all fgColors from palette
export const mothSpecimenBoard: PatternGenerator = {
  name: 'moth-specimen-board',
  displayName: 'Moth Specimen Board',
  description:
    'Pinned moths in calm rows, each with its own symmetrical wings, eye spots, bands and feathered antennae above a small handwritten label. Insects, natural history museum.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const wingSpan = getParam(options, paramDefs, 'wingSpan');
    const markDensity = getParam(options, paramDefs, 'markDensity');
    const bodyWidth = getParam(options, paramDefs, 'bodyWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const scene = forkRand(rand);
    const seed = Math.floor(rand() * 4294967296);
    const ink = fgColors.reduce((a, b) => (contrastRatio(b, bg) > contrastRatio(a, bg) ? b : a));
    const colorShift = Math.floor(scene() * fgColors.length);
    const paper = lerpColor(bg, ink, 0.05);
    const seam = lerpColor(bg, ink, 0.22);

    // Three kinds of row, tall, medium and small, repeat down the board.
    const rowKinds = [
      { height: 0.46, cell: 0.475, span: 0.205 },
      { height: 0.23, cell: 0.25, span: 0.095 },
      { height: 0.335, cell: 0.345, span: 0.148 },
    ];
    const cycle = rowKinds.reduce((sum, row) => sum + row.height, 0);
    const shift = scene() * cycle;
    const reachX = width / 2 / unit;
    const reachY = height / 2 / unit;
    const cycles = Math.ceil(reachY / cycle) + 2;

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(unit, unit);
    for (let turn = -cycles; turn <= cycles; turn++) {
      let top = turn * cycle - shift;
      rowKinds.forEach((row, kind) => {
        const y = top;
        top += row.height;
        if (y > reachY || y + row.height < -reachY) return;
        // Seam between two strips of cork.
        ctx.strokeStyle = seam;
        ctx.lineWidth = 0.003;
        ctx.beginPath();
        ctx.moveTo(-reachX, y);
        ctx.lineTo(reachX, y);
        ctx.stroke();

        const rowIndex = turn * rowKinds.length + kind;
        const rowRandom = createRandom(seed ^ Math.imul(rowIndex + 4099, 73856093));
        const offset = rowRandom() * row.cell;
        const cols = Math.ceil(reachX / row.cell) + 2;
        for (let col = -cols; col <= cols; col++) {
          const random = createRandom(seed ^ Math.imul(rowIndex + 4099, 73856093) ^ Math.imul(col + 8209, 19349663));
          const x = col * row.cell + offset + (random() - 0.5) * row.cell * 0.04;
          if (x < -reachX - row.cell || x > reachX + row.cell) continue;
          const wings = wingsFor(random);
          const lean = (random() - 0.5) * 0.09;
          const color = (step: number) => fgColors[(((col * 3 + rowIndex * 2 + colorShift + step) % fgColors.length) + fgColors.length) % fgColors.length];
          const fore = color(0);
          const pairPick = random();
          const hind = pairPick < 0.45 ? fore : color(1);
          const mark = contrastingColor(fore, [color(2), color(4), ink, bg], 1.9);
          const marks = [0, 1, 2, 3, 4, 5, 6, 7]
            .map((id) => ({ id, order: random() }))
            .sort((a, b) => a.order - b.order)
            .map(({ id }) => id);
          const moth: Moth = {
            wings,
            fore,
            hind,
            mark,
            spot: contrastingColor(fore, [color(5), color(3), bg], 1.9),
            body: contrastingColor(fore, [ink, color(2), fore], 1.5),
            line: ink,
            gap: bg,
            bodyWidth,
            markDensity,
            marks,
            bands: 1 + Math.floor(random() * 3),
            eyeAt: 0.5 + random() * 0.14,
            feathered: random() < 0.7,
            rand: forkRand(random),
          };
          const tailRoom = wings.tail > 0.3 && kind !== 1 ? 0.78 : 1;
          ctx.save();
          ctx.translate(x, y + row.height * (kind === 1 ? 0.45 : 0.39));
          ctx.save();
          ctx.rotate(lean);
          const size = row.span * wingSpan * tailRoom;
          ctx.scale(size, size);
          drawMoth(ctx, moth);
          ctx.translate(0, -0.13);
          drawPin(ctx, 0.05, contrastingColor(moth.body, [color(3), color(1), bg], 1.6), bg);
          ctx.restore();
          ctx.translate(0, row.height * 0.43);
          if (kind !== 1) drawLabel(ctx, moth.rand, row.cell * 0.27, ink, paper);
          ctx.restore();
        }
      });
    }
    ctx.restore();
  },
};
