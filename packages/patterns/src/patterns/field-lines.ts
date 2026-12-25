import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'poleSpacing',
    label: 'Pole Spacing',
    min: 30,
    max: 150,
    step: 5,
    defaultValue: 70,
  },
  {
    type: 'slider',
    key: 'linesPerPole',
    label: 'Lines per Pole',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    type: 'slider',
    key: 'stepCount',
    label: 'Steps per Line',
    min: 30,
    max: 300,
    step: 10,
    defaultValue: 120,
  },
  {
    type: 'slider',
    key: 'lineWidth',
    label: 'Line Width',
    min: 0.3,
    max: 2.5,
    step: 0.1,
    defaultValue: 0.7,
  },
  {
    type: 'slider',
    key: 'granularity',
    label: 'Granularity',
    min: 0.2,
    max: 5,
    step: 0.05,
    defaultValue: 1,
    granularity: true,
  },
];


/**
 * Traces the field lines leaving the positive pole at the origin of an
 * unbounded checkerboard of ±1 poles with the given spacing; each line is a
 * flat [x0, y0, x1, y1, …] polyline relative to that pole.
 *
 * The checkerboard's far field cancels, so the field is summed over a local
 * window of poles with a smooth radial cutoff, and a line stops at a sink, at
 * a reversal, or after stepCount steps. Summing every pole on the canvas for
 * every line of every pole made dense grids O(poles²·steps) (pgen#6622).
 */
function traceTemplateLines(
  spacing: number,
  lineCount: number,
  stepCount: number,
  dt: number,
  sinkR2: number,
): number[][] {
  const cutInner = spacing * 2;
  const cutOuter = spacing * 3;
  const cutInner2 = cutInner * cutInner;
  const cutOuter2 = cutOuter * cutOuter;
  const cutSpan = cutOuter - cutInner;
  const reach = Math.ceil(cutOuter / spacing);
  const lines: number[][] = [];

  for (let li = 0; li < lineCount; li++) {
    const angle = (li / lineCount) * Math.PI * 2;
    let x = Math.cos(angle) * spacing * 0.08;
    let y = Math.sin(angle) * spacing * 0.08;
    const line = [x, y];
    let prevUx = 0;
    let prevUy = 0;

    for (let s = 0; s < stepCount; s++) {
      const cc = Math.round(x / spacing);
      const cr = Math.round(y / spacing);
      let ex = 0;
      let ey = 0;
      let sinkX = NaN;
      let sinkY = NaN;
      for (let pr = cr - reach; pr <= cr + reach; pr++) {
        const dy = y - pr * spacing;
        for (let pc = cc - reach; pc <= cc + reach; pc++) {
          const dx = x - pc * spacing;
          const d2 = dx * dx + dy * dy;
          if (d2 >= cutOuter2) continue;
          const charge = ((pr + pc) & 1) === 0 ? 1 : -1;
          if (charge < 0 && d2 < sinkR2) {
            sinkX = x - dx;
            sinkY = y - dy;
          }
          let f = charge / (d2 + 0.01);
          if (d2 > cutInner2) {
            const t = (Math.sqrt(d2) - cutInner) / cutSpan;
            f *= 1 - t * t * (3 - 2 * t);
          }
          ex += f * dx;
          ey += f * dy;
        }
      }
      if (!Number.isNaN(sinkX)) {
        line.push(sinkX, sinkY);
        break;
      }
      const mag = Math.sqrt(ex * ex + ey * ey);
      if (mag < 1e-6) break;
      const ux = ex / mag;
      const uy = ey / mag;
      // A reversal means the line overshot a field null (the saddle at a cell
      // centre) and would only bounce in place for the remaining steps.
      if (ux * prevUx + uy * prevUy < -0.5) break;
      prevUx = ux;
      prevUy = uy;
      x += ux * dt;
      y += uy * dt;
      line.push(x, y);
    }
    lines.push(simplifyPolyline(line, 0.15));
  }
  return lines;
}

/**
 * Ramer–Douglas–Peucker on a flat [x0, y0, x1, y1, …] polyline. The template
 * is stamped onto every pole, so dropping sub-pixel-collinear vertices once
 * cuts the stroked segment count for the whole canvas.
 */
function simplifyPolyline(points: number[], tolerance: number): number[] {
  const count = points.length / 2;
  if (count <= 2) return points;
  const keep = new Uint8Array(count);
  keep[0] = 1;
  keep[count - 1] = 1;
  const stack: number[] = [0, count - 1];
  const tol2 = tolerance * tolerance;
  while (stack.length > 0) {
    const last = stack.pop()!;
    const first = stack.pop()!;
    const ax = points[first * 2];
    const ay = points[first * 2 + 1];
    const bx = points[last * 2] - ax;
    const by = points[last * 2 + 1] - ay;
    const len2 = bx * bx + by * by;
    let maxD2 = 0;
    let maxIndex = -1;
    for (let i = first + 1; i < last; i++) {
      const px = points[i * 2] - ax;
      const py = points[i * 2 + 1] - ay;
      let d2: number;
      if (len2 === 0) {
        d2 = px * px + py * py;
      } else {
        const cross = px * by - py * bx;
        d2 = (cross * cross) / len2;
      }
      if (d2 > maxD2) {
        maxD2 = d2;
        maxIndex = i;
      }
    }
    if (maxIndex >= 0 && maxD2 > tol2) {
      keep[maxIndex] = 1;
      stack.push(first, maxIndex, maxIndex, last);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    if (keep[i]) out.push(points[i * 2], points[i * 2 + 1]);
  }
  return out;
}

/**
 * Lattice Field Lines — magnetic-style field lines looping between alternating poles.
 * Smooth curves arc from plus to minus charges in a textbook dipole diagram.
 */
// scheme-mode: minimal-2
export const fieldLines: PatternGenerator = {
  name: 'field-lines',
  displayName: 'Lattice Field Lines',
  description: 'Magnetic-style field lines looping between a grid of alternating poles, smooth curves arcing from plus to minus charges in a textbook dipole diagram.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    // Consume rand unconditionally for field offset
    const offX = rand() * 20 - 10;
    const offY = rand() * 20 - 10;

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'poleSpacing') / granularity;
    const linesPerPole = Math.floor(getParam(options, paramDefs, 'linesPerPole'));
    const stepCount = Math.floor(getParam(options, paramDefs, 'stepCount'));
    const lineWidth = getParam(options, paramDefs, 'lineWidth');

    const dt = 1.5;
    // A step of dt can jump over a smaller sink radius and then orbit the sink
    // for the rest of stepCount, so the capture radius is at least one step.
    const sinkR2 = Math.max(spacing * 0.08, dt) ** 2;
    // Past this many lines per pole, neighbouring lines (arc gap ≈
    // π·spacing/n half-way to the sink) are closer than two stroke widths and
    // merge into a fill, so more lines only add cost on dense grids.
    const lineCount = Math.min(
      linesPerPole,
      Math.max(4, Math.floor((Math.PI * spacing) / (2 * Math.max(lineWidth, 1.5)))),
    );
    const template = traceTemplateLines(spacing, lineCount, stepCount, dt, sinkR2);

    // Grid of alternating poles: pole (col,row) sits at
    // (col*spacing + spacing/2 + offX, row*spacing + spacing/2 + offY), charge
    // +1 when (col+row) is even. Every positive pole sees the same lattice, so
    // its field lines are the template translated onto it.
    const cols = Math.ceil(width / spacing) + 2;
    const rows = Math.ceil(height / spacing) + 2;
    const originX = spacing / 2 + offX;
    const originY = spacing / 2 + offY;

    const color = fgColors[0];
    ctx.strokeStyle = withAlpha(color, 0.65);
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';

    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        if ((row + col) % 2 !== 0) continue;
        const poleX = col * spacing + originX;
        const poleY = row * spacing + originY;
        if (poleX < -spacing * 2 || poleX > width + spacing * 2 ||
            poleY < -spacing * 2 || poleY > height + spacing * 2) continue;

        ctx.beginPath();
        for (const line of template) {
          ctx.moveTo(poleX + line[0], poleY + line[1]);
          for (let i = 2; i < line.length; i += 2) {
            ctx.lineTo(poleX + line[i], poleY + line[i + 1]);
          }
        }
        ctx.stroke();
      }
    }
  },
};
