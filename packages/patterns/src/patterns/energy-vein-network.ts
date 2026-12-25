import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import {
  getParam,
  randomizeDefaults,
  createNoise2D,
  withAlpha,
} from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of energy veins branching out from the center.
  {
    type: 'slider',
    key: 'veins',
    label: 'Veins',
    min: 4,
    max: 20,
    step: 1,
    defaultValue: 10,
  },
  // Wander strength — how strongly noise bends each vein.
  {
    type: 'slider',
    key: 'wander',
    label: 'Wander',
    min: 0,
    max: 1.5,
    step: 0.05,
    defaultValue: 0.6,
  },
  // Glow width of each vein stroke in px.
  {
    type: 'slider',
    key: 'glow',
    label: 'Glow Width',
    min: 1,
    max: 8,
    step: 0.5,
    defaultValue: 3,
  },
  // B-type granularity — folds into vein reach (length).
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
 * Energy Vein Network (static) — glowing branching energy filaments.
 *
 * Veins grow outward from the canvas center, each stepping along an angle that
 * is continuously bent by a noise field, drawn as a multi-pass additive glow
 * stroke (wide faint underlay + bright thin core). Shuffled fg colors over a
 * dark bg. Granularity scales vein reach. Step counts are bounded per vein, so
 * total work is far below width*height.
 */
// scheme-mode: semantic — vein colors from fg pool over dark bg
export const energyVeinNetwork: PatternGenerator = {
  name: 'energy-vein-network',
  displayName: 'Energy Vein Network',
  description: 'Glowing energy filaments branching outward in a neural-web glow',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const veins = getParam(options, paramDefs, 'veins');
    const wander = getParam(options, paramDefs, 'wander');
    const glow = getParam(options, paramDefs, 'glow');
    const granularity = getParam(options, paramDefs, 'granularity');

    const noise = createNoise2D(rand);
    const cx = width / 2;
    const cy = height / 2;
    const minDim = Math.min(width, height);
    const reach = minDim * 0.7 * granularity;
    const stepLen = Math.max(3, minDim / 60);
    const steps = Math.max(4, Math.ceil(reach / stepLen));

    ctx.globalCompositeOperation = 'lighter';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let v = 0; v < veins; v++) {
      // Per-vein start angle, noise seed offset, color — unconditional draws.
      const startAngle = rand() * Math.PI * 2;
      const nseed = rand() * 100;
      const color = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];

      // Build the vein path by integrating a noise-bent angle.
      const pts: [number, number][] = [[cx, cy]];
      let x = cx;
      let y = cy;
      let angle = startAngle;
      for (let s = 0; s < steps; s++) {
        const n = noise(nseed + s * 0.18, nseed * 0.5);
        angle += n * wander * 0.6;
        x += Math.cos(angle) * stepLen;
        y += Math.sin(angle) * stepLen;
        pts.push([x, y]);
      }

      const drawStroke = (lw: number, alpha: number) => {
        ctx.lineWidth = lw;
        ctx.strokeStyle = withAlpha(color, alpha);
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let p = 1; p < pts.length; p++) ctx.lineTo(pts[p][0], pts[p][1]);
        ctx.stroke();
      };
      // Wide faint glow underlay, then bright thin core.
      drawStroke(glow * 2.2, 0.12);
      drawStroke(glow, 0.28);
      drawStroke(Math.max(0.5, glow * 0.35), 0.7);
    }
    ctx.globalCompositeOperation = 'source-over';
  },
};
