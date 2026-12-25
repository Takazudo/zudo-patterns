import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  contrastRatio,
  darken,
  getParam,
  getStaticParamKeys,
  lerpColor,
  lighten,
  randomizeDefaults,
} from '@takazudo/zudo-patterns-sdk';
import { forkRand, type Point } from '@takazudo/zudo-patterns-sdk/illustration';
import { granularityParam, setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'facetSize', label: 'Facet Size', min: 0.7, max: 1.5, step: 0.05, defaultValue: 1 },
  { type: 'slider', key: 'foldDepth', label: 'Fold Depth', min: 0.35, max: 1, step: 0.05, defaultValue: 0.65 },
  { type: 'slider', key: 'wave', label: 'Sheet Wave', min: 0.1, max: 1, step: 0.05, defaultValue: 0.55 },
  granularityParam({ min: 0.6 }),
];

const TAU = Math.PI * 2;
/** How far the sheet is tipped away from the viewer. */
const TIP = 0.55;

interface Vertex extends Point {
  /** Height above the table, for the light. */
  z: number;
  /** Place on the page. */
  px: number;
  py: number;
}

// scheme-mode: semantic — bg and foreground colours as broad fields printed on one folded sheet
export const miuraFoldSheet: PatternGenerator = {
  name: 'miura-fold-sheet',
  displayName: 'Miura Fold Sheet',
  description:
    'A large sheet of paper in the Miura map fold: sharp zigzag creases and parallelogram facets in light and shade, packed tight in one part and opening out in another. Origami tessellation relief.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand, getStaticParamKeys(paramDefs));
    const { bg, fgColors } = setupPatternRender(ctx, options);
    const facetSize = getParam(options, paramDefs, 'facetSize');
    const foldDepth = getParam(options, paramDefs, 'foldDepth');
    const wave = getParam(options, paramDefs, 'wave');
    const granularity = getParam(options, paramDefs, 'granularity');
    const setting = forkRand(rand);

    const unit = Math.min(width, height) / granularity;
    const turn = (setting() - 0.5) * 0.7 + (setting() < 0.4 ? Math.PI / 2 : 0);
    const phases = Array.from({ length: 9 }, () => setting() * TAU);
    const reach = Math.hypot(width, height) / 2 / unit + 0.35;

    // The angle of the folds changes slowly, so one part of the sheet is packed tighter.
    const swell = (t: number, a: number, b: number) => 0.5 + 0.34 * Math.sin(t * 1.7 + a) + 0.16 * Math.sin(t * 3.9 + b);
    const zigzag = (x: number) => 0.32 + (0.35 + 0.65 * foldDepth) * (0.2 + 0.72 * swell(x, phases[0], phases[1]));
    const pleat = (y: number) => 0.16 + foldDepth * (0.25 + 0.95 * swell(y, phases[2], phases[3]));
    const [side, depth] = [0.15 * facetSize, 0.165 * facetSize];

    /** Fold lines outwards from the middle: their place, and how far every second one is shifted. */
    const march = (limit: number, length: number, angle: (at: number) => number) => {
      const lines = new Map<number, { at: number; shift: number }>();
      for (const direction of [1, -1]) {
        let at = 0;
        for (let i = 0; Math.abs(at) < limit; i++) {
          const a = angle(at);
          lines.set(i * direction, { at, shift: i % 2 ? length * Math.sin(a) : 0 });
          at += direction * length * Math.cos(a);
        }
      }
      return lines;
    };
    const columns = march(reach, side, zigzag);
    const rows = march(reach / Math.cos(TIP), depth, pleat);

    const vertices = new Map<number, Vertex>();
    const key = (i: number, j: number) => (i + 4096) * 8192 + j + 4096;
    for (const [i, column] of columns) {
      for (const [j, row] of rows) {
        const x0 = column.at;
        const y0 = row.at + column.shift;
        const x = x0 + 0.07 * wave * Math.sin(y0 * 2.1 + phases[4]);
        const y = y0 + 0.16 * wave * Math.sin(x0 * 1.9 + phases[5]);
        const z = row.shift + wave * (0.13 * Math.sin(x0 * 2.3 + y0 * 1.2 + phases[6]) + 0.08 * Math.sin(y0 * 2.9 - x0 * 0.8 + phases[7]));
        vertices.set(key(i, j), { x, y, z, px: x, py: y * Math.cos(TIP) - z * Math.sin(TIP) });
      }
    }

    const pool = [...new Set(fgColors)].filter((color) => contrastRatio(color, bg) >= 1.25);
    const colors = pool.length > 1 ? [bg, ...pool] : [pool[0] ?? fgColors[0], lerpColor(pool[0] ?? fgColors[0], bg, 0.55)];
    const fieldTurn = phases[8];
    /** Broad fields of colour that sweep over many facets. */
    const colorAt = (x: number, y: number) => {
      const along = x * Math.cos(fieldTurn) + y * Math.sin(fieldTurn);
      const across = y * Math.cos(fieldTurn) - x * Math.sin(fieldTurn);
      const i = Math.floor(along * 1.7 + 0.45 * Math.sin(across * 2.4 + phases[1]) + 0.5);
      return colors[((i % colors.length) + colors.length) % colors.length];
    };

    // Light from the upper left of the picture, whichever way the sheet is turned.
    const lamp = -Math.PI / 2 - 0.62 - turn;
    const light = { x: Math.cos(lamp) * 0.74, y: Math.sin(lamp) * 0.74, z: 0.67 };
    const shade = (color: string, k: number) => {
      const dark = contrastRatio(color, '#000000') < 2.6;
      const pale = contrastRatio(color, '#ffffff') < 1.3;
      if (k > 0) return lighten(color, Math.min(1, k) * (dark ? 0.36 : 0.46));
      return darken(color, 1 - Math.min(1, -k) * (pale ? 0.42 : 0.56));
    };

    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate(turn);
    ctx.scale(unit, unit);
    ctx.lineJoin = 'round';

    const order = [...rows.keys()].sort((a, b) => a - b);
    const across = [...columns.keys()].sort((a, b) => a - b);
    const [halfX, halfY] = [
      (Math.abs(width * Math.cos(turn)) + Math.abs(height * Math.sin(turn))) / 2 / unit + 0.02,
      (Math.abs(width * Math.sin(turn)) + Math.abs(height * Math.cos(turn))) / 2 / unit + 0.02,
    ];
    // Far rows first: a steep facet may stand in front of the one behind it.
    for (const j of order) {
      for (const i of across) {
        const a = vertices.get(key(i, j));
        const b = vertices.get(key(i + 1, j));
        const c = vertices.get(key(i + 1, j + 1));
        const d = vertices.get(key(i, j + 1));
        if (!a || !b || !c || !d) continue;
        if (Math.max(a.px, b.px, c.px, d.px) < -halfX || Math.min(a.px, b.px, c.px, d.px) > halfX) continue;
        if (Math.max(a.py, b.py, c.py, d.py) < -halfY || Math.min(a.py, b.py, c.py, d.py) > halfY) continue;
        const [ux, uy, uz] = [c.x - a.x, c.y - a.y, c.z - a.z];
        const [vx, vy, vz] = [d.x - b.x, d.y - b.y, d.z - b.z];
        const [nx, ny, nz] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
        const size = Math.hypot(nx, ny, nz) || 1;
        const facing = (nx * light.x + ny * light.y + nz * light.z) / size;
        const tone = (facing - light.z) * 1.55;
        const color = colorAt((a.x + c.x) / 2, (a.y + c.y) / 2);
        // Row lines are ridges and valleys in turn. Less light reaches the valley.
        const [ridge, valley] = j % 2 ? [[a, b], [d, c]] : [[d, c], [a, b]];
        const paint = ctx.createLinearGradient(
          (ridge[0].px + ridge[1].px) / 2,
          (ridge[0].py + ridge[1].py) / 2,
          (valley[0].px + valley[1].px) / 2,
          (valley[0].py + valley[1].py) / 2,
        );
        paint.addColorStop(0, shade(color, tone + 0.08));
        paint.addColorStop(1, shade(color, tone - 0.16));
        ctx.beginPath();
        ctx.moveTo(a.px, a.py);
        ctx.lineTo(b.px, b.py);
        ctx.lineTo(c.px, c.py);
        ctx.lineTo(d.px, d.py);
        ctx.closePath();
        ctx.fillStyle = paint;
        ctx.fill();
        ctx.strokeStyle = paint;
        ctx.lineWidth = 0.7 / unit;
        ctx.stroke();
        // The upper edge of the facet is a crease: worn pale on a ridge, dark in a valley.
        ctx.beginPath();
        ctx.moveTo(a.px, a.py);
        ctx.lineTo(b.px, b.py);
        ctx.strokeStyle = shade(color, j % 2 ? 0.95 : -0.75);
        ctx.lineWidth = j % 2 ? 0.0034 : 0.0024;
        ctx.stroke();
      }
    }
    ctx.restore();
  },
};
