import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  getParam,
  getStaticParamKeys,
  hexToRgb,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { contrastingColor, forkPlaces, withoutColor } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'creaseSize', label: 'Crease Size', min: 0.6, max: 1.7, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'depth', label: 'Depth (smoothed out to deep)', min: 0.4, max: 1, step: 0.05, defaultValue: 0.75 },
  { type: 'slider', key: 'print', label: 'Printed Stripes', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6 },
  granularityParam({ min: 0.6 }),
];

const smooth = (from: number, to: number, value: number) => {
  const t = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** How steep the sheet is at each pixel, and how much its colour has worn off along the folds. */
class Relief {
  readonly slopeX: Float32Array;
  readonly slopeY: Float32Array;
  readonly wear: Float32Array;
  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.slopeX = new Float32Array(width * height);
    this.slopeY = new Float32Array(width * height);
    this.wear = new Float32Array(width * height);
  }

  /** One fold between two points, in pixels. The sheet tilts the other way on its far side. */
  fold(x0: number, y0: number, x1: number, y1: number, reach: number, amount: number, line: number) {
    const length = Math.hypot(x1 - x0, y1 - y0);
    if (length < 1) return;
    const [tx, ty] = [(x1 - x0) / length, (y1 - y0) / length];
    const half = length / 2;
    const [cx, cy] = [(x0 + x1) / 2, (y0 + y1) / 2];
    const spanX = Math.abs(tx) * half + Math.abs(ty) * reach;
    const spanY = Math.abs(ty) * half + Math.abs(tx) * reach;
    if (cx + spanX < 0 || cx - spanX > this.width || cy + spanY < 0 || cy - spanY > this.height) return;
    const top = Math.max(0, Math.floor(cy - spanY));
    const bottom = Math.min(this.height - 1, Math.ceil(cy + spanY));
    for (let y = top; y <= bottom; y++) {
      const dy = y + 0.5 - cy;
      // The part of this row that lies inside the turned rectangle.
      let from = cx - spanX;
      let to = cx + spanX;
      if (Math.abs(tx) > 1e-4) {
        const a = cx + (-half - dy * ty) / tx;
        const b = cx + (half - dy * ty) / tx;
        from = Math.max(from, Math.min(a, b));
        to = Math.min(to, Math.max(a, b));
      }
      if (Math.abs(ty) > 1e-4) {
        const a = cx + (dy * tx - reach) / ty;
        const b = cx + (dy * tx + reach) / ty;
        from = Math.max(from, Math.min(a, b));
        to = Math.min(to, Math.max(a, b));
      }
      const first = Math.max(0, Math.floor(from));
      const last = Math.min(this.width - 1, Math.ceil(to));
      for (let x = first; x <= last; x++) {
        const dx = x + 0.5 - cx;
        const s = (dx * tx + dy * ty) / half;
        const d = dy * tx - dx * ty;
        const u = d / reach;
        if (s <= -1 || s >= 1 || u <= -1 || u >= 1) continue;
        const lengthwise = 1 - s * s * s * s;
        const fade = 1 - u * u;
        const side = d > 0.7 ? 1 : d < -0.7 ? -1 : d / 0.7;
        const tilt = amount * lengthwise * fade * fade * side;
        const at = y * this.width + x;
        this.slopeX[at] -= ty * tilt;
        this.slopeY[at] += tx * tilt;
        const near = Math.abs(d) / line;
        if (near < 1) this.wear[at] += (1 - near) * lengthwise * Math.abs(amount);
      }
    }
  }
}

/** Nets of folds: long ones that make the large facets, shorter ones that break some of them up. */
const NETS = [
  { cell: 0.29, keep: 0.85, amount: 0.52, reach: 0.55 },
  { cell: 0.125, keep: 0.6, amount: 0.44, reach: 0.5 },
  { cell: 0.05, keep: 0.32, amount: 0.28, reach: 0.55 },
] as const;

// scheme-mode: semantic — one foreground colour is the sheet, others and bg are printed on it
export const crumpledPaperFolds: PatternGenerator = {
  name: 'crumpled-paper-folds',
  displayName: 'Crumpled Paper Folds',
  description:
    'A coloured sheet of paper that was crumpled into a ball and smoothed out again: sharp random creases, large and small facets in light and shade, printed stripes that jump at every fold. Wrinkled, creased, texture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const creaseSize = getParam(options, paramDefs, 'creaseSize');
    const depth = getParam(options, paramDefs, 'depth');
    const print = getParam(options, paramDefs, 'print');
    const granularity = getParam(options, paramDefs, 'granularity');

    const unit = Math.min(width, height) / granularity;
    const place = forkPlaces(rand);
    const layout = place(0);
    const byLight = [bg, ...fgColors].sort((a, b) => contrastRatio(b, '#000000') - contrastRatio(a, '#000000'));
    const light = lighten(byLight[0], 0.6);
    const dark = byLight[byLight.length - 1];

    // Very dark paper hides its own creases, so take it only when there is nothing else.
    const papers = fgColors.filter((color) => contrastRatio(color, '#000000') >= 2.4 && contrastRatio(color, bg) >= 1.3);
    const paper = (papers.length > 0 ? papers : fgColors)[0];
    const inks = withoutColor(fgColors, paper).filter((color) => contrastRatio(color, paper) >= 1.4);

    const relief = new Relief(width, height);
    NETS.forEach(({ cell, keep, amount, reach }, net) => {
      const size = cell * creaseSize;
      const rows = Math.ceil(height / 2 / unit / size) + 2;
      const cols = Math.ceil(width / 2 / unit / size) + 2;
      const corner = (col: number, row: number) => {
        const random = place(1, net, col, row);
        return {
          x: width / 2 + (col + 0.5 + (random() - 0.5) * 0.95) * size * unit,
          y: height / 2 + (row + 0.5 + (random() - 0.5) * 0.95) * size * unit,
        };
      };
      for (let row = -rows; row <= rows; row++) {
        for (let col = -cols; col <= cols; col++) {
          const from = corner(col, row);
          const random = place(2, net, col, row);
          const lean = random() < 0.5 ? 1 : -1;
          for (const [dx, dy, share] of [[1, 0, 1], [0, 1, 1], [lean, 1, 0.6]]) {
            const chance = random();
            const strength = (0.35 + random() * 0.65) * (random() < 0.5 ? 1 : -1);
            const overshoot = random() * 0.35;
            if (chance > keep * share) continue;
            const to = corner(col + dx, row + dy);
            const [ex, ey] = [(to.x - from.x) * overshoot, (to.y - from.y) * overshoot];
            relief.fold(from.x - ex, from.y - ey, to.x + ex, to.y + ey, size * reach * unit, amount * strength, Math.max(1.1, 0.0045 * unit));
          }
        }
      }
    });

    // The print: a repeating set of stripes, one wide and up to three narrow ones.
    const angle = layout() * Math.PI;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const period = 0.5 + layout() * 0.3;
    const phase = layout();
    const more = Math.floor(layout() * 3);
    // Every third sheet or so has a windowpane check of thin lines instead.
    const crossed = layout() < 0.35;
    const count = crossed ? 2 : 2 + more;
    const stripes = Array.from({ length: count }, (_, i) => {
      const color = inks.length > 0 ? inks[i % inks.length] : contrastingColor(paper, [bg, dark], 1.4);
      const pale = i === 1 && contrastRatio(bg, paper) >= 1.4 ? bg : color;
      return { at: (i + 0.5 + (layout() - 0.5) * 0.35) / count, half: (i === 0 ? (crossed ? 0.045 : 0.095) : 0.014 + layout() * 0.03) * (0.4 + print), color: hexToRgb(pale) };
    });

    const image = ctx.getImageData(0, 0, width, height);
    const { data } = image;
    const base = hexToRgb(paper);
    const lit = hexToRgb(lerpColor(paper, light, 0.9));
    const shaded = hexToRgb(lerpColor(dark, '#000000', 0.35));
    const relieved = 0.35 + depth * 0.95;
    const jump = 0.022;
    const pixel = 0.7 / unit / period;
    const directions = crossed ? 2 : 1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const at = y * width + x;
        const sx = relief.slopeX[at] * relieved;
        const sy = relief.slopeY[at] * relieved;
        const px = (x + 0.5 - width / 2) / unit + sx * jump;
        const py = (y + 0.5 - height / 2) / unit + sy * jump;
        let [r, g, b] = base;
        for (let direction = 0; direction < directions; direction++) {
          let along = (direction === 0 ? py * cos - px * sin : px * cos + py * sin) / period + phase;
          along -= Math.floor(along);
          for (const { at: middle, half, color } of stripes) {
            const off = Math.abs(along - middle);
            const cover = 1 - smooth(half - pixel, half + pixel, Math.min(off, 1 - off));
            if (cover <= 0) continue;
            r += (color[0] - r) * cover;
            g += (color[1] - g) * cover;
            b += (color[2] - b) * cover;
          }
        }
        // Light from the upper left, over a sheet that is flat where the slope is zero.
        const facing = (sx * 0.62 + sy * 0.78) / Math.sqrt(1 + (sx * sx + sy * sy) * 0.6);
        const worn = Math.min(0.75, relief.wear[at] * 1.1 * depth);
        const up = Math.min(0.72, Math.max(0, facing) * 0.95);
        const down = Math.min(0.72, Math.max(0, -facing) * 0.95);
        const gain = up + worn * (1 - up) * 0.55;
        const i = at * 4;
        r += (lit[0] - r) * gain;
        g += (lit[1] - g) * gain;
        b += (lit[2] - b) * gain;
        data[i] = r + (shaded[0] - r) * down;
        data[i + 1] = g + (shaded[1] - g) * down;
        data[i + 2] = b + (shaded[2] - b) * down;
        data[i + 3] = 255;
      }
    }
    ctx.putImageData(image, 0, 0);
  },
};
