import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Number of balloons per unit area at granularity 1.
  { type: 'slider', key: 'density', label: 'Balloon Density', min: 4, max: 18, step: 1, defaultValue: 9 },
  // Base balloon size in px.
  { type: 'slider', key: 'balloonSize', label: 'Balloon Size', min: 18, max: 58, step: 1, defaultValue: 34 },
  // Spread of sizes across the collage (0 = uniform, 1 = very mixed).
  { type: 'slider', key: 'sizeVariance', label: 'Size Variance', min: 0, max: 1, step: 0.05, defaultValue: 0.7 },
  colorOffsetParam(),
  // Count-based pattern: granularity multiplies the balloon count by g².
  granularityParam({ label: 'Balloon Density (Granularity)' }),
];

/**
 * Comic Balloon Collage — an assorted jumble of speech-bubble shapes (round,
 * oval, spiky shout, scalloped thought, plain pill) each with a little pointer
 * tail, arranged as a loose overlapping collage. Mixed shapes, sizes and tilts
 * give a busy comic-page feel while still reading as discrete balloons.
 */
// scheme-mode: semantic — bg + fg-colored filled balloon shapes
export const comicBalloonCollage: PatternGenerator = {
  name: 'comic-balloon-collage',
  displayName: 'Comic Balloon Collage',
  description: 'Loose collage of assorted comic speech-balloon shapes with tails',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const density = getParam(options, paramDefs, 'density');
    const balloonSize = getParam(options, paramDefs, 'balloonSize');
    const sizeVariance = getParam(options, paramDefs, 'sizeVariance');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const minDim = Math.min(width, height);
    const base = (density * (width + 4) * (height + 4)) / (minDim * minDim);
    const count = Math.max(4, Math.floor(base * granularity * granularity));
    const size = balloonSize / granularity;

    type Balloon = { x: number; y: number; r: number; rot: number; kind: number; color: string };
    const balloons: Balloon[] = [];
    for (let i = 0; i < count; i++) {
      const x = rand() * (width + 4) - 2;
      const y = rand() * (height + 4) - 2;
      const v = rand();
      const rot = (rand() - 0.5) * 0.7;
      const kind = Math.floor(rand() * 5); // 0 round, 1 oval, 2 spiky, 3 scallop, 4 pill
      const colorPick = Math.floor(rand() * fgColors.length);
      const r = size * (0.55 + v * (0.5 + sizeVariance));
      const color = fgColors[(colorPick + colorOffset) % fgColors.length];
      balloons.push({ x, y, r, rot, kind, color });
    }

    // Painter's order: large behind, small in front for legible overlap.
    balloons.sort((a, b) => b.r - a.r);

    ctx.lineJoin = 'round';

    const drawTail = (r: number) => {
      // Small downward pointer tail under the balloon body.
      ctx.moveTo(-r * 0.18, r * 0.7);
      ctx.lineTo(0, r * 1.15);
      ctx.lineTo(r * 0.18, r * 0.7);
    };

    for (const b of balloons) {
      if (b.r <= 1) continue;
      ctx.fillStyle = b.color;
      ctx.save();
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      ctx.beginPath();
      switch (b.kind) {
        case 0: // round
          ctx.arc(0, 0, b.r * 0.7, 0, Math.PI * 2);
          drawTail(b.r * 0.7);
          break;
        case 1: // oval
          ctx.ellipse(0, 0, b.r * 0.85, b.r * 0.58, 0, 0, Math.PI * 2);
          drawTail(b.r * 0.58);
          break;
        case 2: { // spiky shout
          const pts = 11;
          const inner = b.r * 0.45;
          for (let k = 0; k < pts * 2; k++) {
            const a = (k * Math.PI) / pts;
            const rr = k % 2 === 0 ? b.r * 0.72 : inner;
            const px = Math.cos(a) * rr;
            const py = Math.sin(a) * rr;
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          break;
        }
        case 3: { // scalloped thought cloud
          const lobes = 9;
          const bodyR = b.r * 0.58;
          const lobeR = b.r * 0.2;
          for (let k = 0; k < lobes; k++) {
            const a = (k * Math.PI * 2) / lobes;
            const lx = Math.cos(a) * bodyR;
            const ly = Math.sin(a) * bodyR;
            ctx.moveTo(lx + lobeR, ly);
            ctx.arc(lx, ly, lobeR, 0, Math.PI * 2);
          }
          break;
        }
        default: { // rounded pill
          const w = b.r * 0.85;
          const h = b.r * 0.5;
          const rad = h * 0.7;
          ctx.moveTo(-w + rad, -h);
          ctx.lineTo(w - rad, -h);
          ctx.arc(w - rad, 0, rad, -Math.PI / 2, Math.PI / 2);
          ctx.lineTo(-w + rad, h);
          ctx.arc(-w + rad, 0, rad, Math.PI / 2, -Math.PI / 2);
          drawTail(h);
          break;
        }
      }
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  },
};
