import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'pinnae',
    label: 'Pinnae Per Frond',
    type: 'slider',
    min: 6,
    max: 22,
    step: 1,
    defaultValue: 14,
  },
  {
    key: 'curl',
    label: 'Crozier Curl',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.1,
    defaultValue: 1.6,
  },
  {
    key: 'jitter',
    label: 'Placement Jitter',
    type: 'slider',
    min: 0,
    max: 0.6,
    step: 0.05,
    defaultValue: 0.25,
  },
  colorOffsetParam(),
];

/**
 * Fern Frond Spiral — scattered young fern fronds, each a logarithmic-spiral
 * "fiddlehead" rachis with pinnae (leaflets) sprouting along its length, shorter
 * toward the tightly-coiled crozier tip. Drawn back-to-front so nearer fronds
 * overlap farther ones.
 */
// scheme-mode: semantic — bg + frond rachis and pinnae from fg pool
export const fernFrondSpiral: PatternGenerator = {
  name: 'fern-frond-spiral',
  displayName: 'Fern Frond Spiral',
  description: 'Coiled fiddlehead fern fronds with pinnae along a spiral rachis',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const pinnae = Math.round(getParam(options, paramDefs, 'pinnae'));
    const curl = getParam(options, paramDefs, 'curl');
    const jitter = getParam(options, paramDefs, 'jitter');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 3) / granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const frondLen = cell * 0.62;

    ctx.lineCap = 'round';

    // Collect fronds first, draw back-to-front (sorted by base y).
    type Frond = { x: number; y: number; rot: number; color: string };
    const fronds: Frond[] = [];
    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        const jx = (rand() * 2 - 1) * jitter * cell;
        const jy = (rand() * 2 - 1) * jitter * cell;
        const rot = rand() * Math.PI * 2;
        const cIdx = Math.floor(rand() * fgColors.length);
        const x = c * cell + cell / 2 + jx;
        const y = r * cell + cell / 2 + jy;
        if (x < -cell || x > width + cell || y < -cell || y > height + cell) continue;
        fronds.push({ x, y, rot, color: fgColors[(cIdx + colorOffset) % fgColors.length] });
      }
    }
    fronds.sort((a, b) => a.y - b.y);

    const steps = 60;
    for (const f of fronds) {
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.rotate(f.rot);

      // Logarithmic spiral rachis points.
      const pts: { x: number; y: number; a: number }[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const a = t * Math.PI * curl;
        const radius = frondLen * t;
        pts.push({ x: Math.cos(a) * radius, y: Math.sin(a) * radius, a });
      }

      // Rachis stroke.
      ctx.strokeStyle = f.color;
      ctx.lineWidth = Math.max(0.8, cell * 0.02);
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (const p of pts) ctx.lineTo(p.x, p.y);
      ctx.stroke();

      // Pinnae leaflets — shorter toward the coiled tip.
      ctx.strokeStyle = lighten(f.color, 0.2);
      ctx.lineWidth = Math.max(0.5, cell * 0.012);
      for (let v = 0; v < pinnae; v++) {
        const t = v / pinnae;
        const idx = Math.floor(t * steps);
        const p = pts[idx];
        const leaf = frondLen * 0.14 * (1 - t * 0.8);
        for (const dir of [-1, 1]) {
          const na = p.a + dir * 1.1;
          ctx.beginPath();
          ctx.moveTo(p.x, p.y);
          ctx.lineTo(p.x + Math.cos(na) * leaf, p.y + Math.sin(na) * leaf);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  },
};
