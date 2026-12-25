import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam(),
  {
    key: 'turns',
    label: 'Spiral Turns',
    type: 'slider',
    min: 2,
    max: 6,
    step: 0.5,
    defaultValue: 4,
  },
  {
    key: 'tightness',
    label: 'Spiral Tightness',
    type: 'slider',
    min: 0.1,
    max: 0.4,
    step: 0.01,
    defaultValue: 0.22,
  },
  {
    key: 'ribbonWidth',
    label: 'Ribbon Width',
    type: 'slider',
    min: 0.06,
    max: 0.3,
    step: 0.01,
    defaultValue: 0.16,
  },
  colorOffsetParam(),
];

/**
 * Seashell Spiral — a grid of logarithmic (equiangular) spirals, each drawn as
 * a tapering ribbon that widens outward like a nautilus / snail shell, with a
 * lighter highlight edge tracing the outer whorl.
 */
// scheme-mode: semantic — bg + spiral ribbons from fg pool
export const seashellSpiral: PatternGenerator = {
  name: 'seashell-spiral',
  displayName: 'Seashell Spiral',
  description:
    'A grid of coiling spirals that widen as they wind outward, like rows of nautilus seashells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { width, height } = options;
    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const turns = getParam(options, paramDefs, 'turns');
    const tightness = getParam(options, paramDefs, 'tightness');
    const ribbonWidth = getParam(options, paramDefs, 'ribbonWidth');
    const colorOffset = Math.round(getParam(options, paramDefs, 'colorOffset'));

    const cell = (Math.min(width, height) / 4) * granularity;
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxR = cell * 0.45;
    const totalAngle = turns * Math.PI * 2;
    const steps = Math.max(40, Math.round(turns * 24));
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let r = -2; r < rows; r++) {
      for (let c = -2; c < cols; c++) {
        // Consume rand() unconditionally for PRNG stability.
        const colorIdxRaw = Math.floor(rand() * fgColors.length);
        const colorIdx = (colorIdxRaw + colorOffset) % fgColors.length;
        const phase = rand() * Math.PI * 2;
        const handed = rand() < 0.5 ? 1 : -1;

        const cx = c * cell + cell / 2;
        const cy = r * cell + cell / 2;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx];
        // b controls how fast the log-spiral grows; normalise to fit maxR.
        const b = tightness;
        const a = maxR / Math.exp(b * totalAngle);

        const px: number[] = [];
        const py: number[] = [];
        for (let s = 0; s <= steps; s++) {
          const ang = (s / steps) * totalAngle;
          const rad = a * Math.exp(b * ang);
          const wa = handed * ang + phase;
          px.push(cx + Math.cos(wa) * rad);
          py.push(cy + Math.sin(wa) * rad);
        }

        // Body ribbon: stroke widening with radius via segment passes.
        ctx.strokeStyle = color;
        for (let s = 1; s < px.length; s++) {
          const t = s / px.length;
          ctx.lineWidth = Math.max(0.6, maxR * ribbonWidth * t);
          ctx.beginPath();
          ctx.moveTo(px[s - 1], py[s - 1]);
          ctx.lineTo(px[s], py[s]);
          ctx.stroke();
        }

        // Highlight edge on the outer whorl.
        ctx.strokeStyle = withAlpha(lighten(color, 0.4), 0.8);
        ctx.lineWidth = Math.max(0.4, maxR * 0.03);
        ctx.beginPath();
        for (let s = Math.floor(px.length * 0.55); s < px.length; s++) {
          if (s === Math.floor(px.length * 0.55)) ctx.moveTo(px[s], py[s]);
          else ctx.lineTo(px[s], py[s]);
        }
        ctx.stroke();
      }
    }
  },
};
