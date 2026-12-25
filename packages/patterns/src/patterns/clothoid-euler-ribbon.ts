import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Clothoid (Euler spiral): curvature grows linearly with arc length, so the
  // double-spiral tightens at both ends. curlRate sets how fast curvature ramps.
  { type: 'slider', key: 'curlRate', label: 'Curl Rate', min: 0.5, max: 4, step: 0.1, defaultValue: 1.6 },
  // Arc-length extent (how far along the spiral to draw).
  { type: 'slider', key: 'extent', label: 'Extent', min: 2, max: 7, step: 0.25, defaultValue: 4 },
  // Parallel ribbon strands, each offset to thicken into a ribbon.
  { type: 'slider', key: 'strands', label: 'Strands', min: 1, max: 7, step: 1, defaultValue: 4 },
  { type: 'slider', key: 'lineWidth', label: 'Line Width', min: 0.6, max: 4, step: 0.1, defaultValue: 1.5 },
  // granularity (pgen#2095, B-type) scales the spiral size about the center.
  granularityParam({ label: 'Scale' }),
  colorOffsetParam(),
  { type: 'slider', key: 'baseOpacity', label: 'Base Opacity', min: 0.2, max: 1, step: 0.05, defaultValue: 0.6, advanced: true },
];

/**
 * Clothoid Euler ribbon — the Cornu/Euler spiral (curvature ∝ arc length) drawn as
 * several parallel offset strands, forming a ribbon that coils tighter at each end.
 * Integrates the Fresnel-style spiral numerically along arc length.
 */
// scheme-mode: semantic — bg + clothoid strands from fg pool
export const clothoidEulerRibbon: PatternGenerator = {
  name: 'clothoid-euler-ribbon',
  displayName: 'Clothoid Euler Ribbon',
  description: 'A Cornu/Euler spiral drawn as parallel strands coiling at both ends',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const curlRate = getParam(options, paramDefs, 'curlRate');
    const extent = getParam(options, paramDefs, 'extent');
    const strands = getParam(options, paramDefs, 'strands');
    const lineWidth = getParam(options, paramDefs, 'lineWidth');
    const scale = getParam(options, paramDefs, 'granularity');
    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const baseOpacity = getParam(options, paramDefs, 'baseOpacity');

    const cx = width / 2;
    const cy = height / 2;

    const area = width * height;
    const steps = Math.max(400, Math.min(4000, Math.floor(area / 14)));
    const ds = (2 * extent) / steps; // parameter runs symmetric [-extent, extent]

    // First integrate the unit clothoid to measure its bounding extent, then scale.
    let maxAbs = 1e-6;
    {
      let x = 0;
      let y = 0;
      let s = -extent;
      for (let i = 0; i <= steps; i++) {
        const theta = curlRate * s * s * Math.sign(s);
        x += Math.cos(theta) * ds;
        y += Math.sin(theta) * ds;
        maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y));
        s += ds;
      }
    }
    const norm = ((Math.min(width, height) / 2) * 0.9 * scale) / maxAbs;
    const strandGap = ((Math.min(width, height)) * 0.012) * scale;

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = Math.max(0.6, lineWidth * Math.sqrt(scale));

    for (let st = 0; st < strands; st++) {
      const off = (st - (strands - 1) / 2) * strandGap;
      const color = fgColors[(st + colorOffset) % fgColors.length];
      const alpha = Math.min(1, baseOpacity + rand() * 0.3);
      ctx.strokeStyle = withAlpha(color, alpha);
      ctx.beginPath();
      let x = 0;
      let y = 0;
      let s = -extent;
      for (let i = 0; i <= steps; i++) {
        const theta = curlRate * s * s * Math.sign(s);
        x += Math.cos(theta) * ds;
        y += Math.sin(theta) * ds;
        // Offset perpendicular to the tangent to make the ribbon strands.
        const nx = -Math.sin(theta);
        const ny = Math.cos(theta);
        const px = cx + x * norm + nx * off;
        const py = cy + y * norm + ny * off;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
        s += ds;
      }
      ctx.stroke();
    }
  },
};
