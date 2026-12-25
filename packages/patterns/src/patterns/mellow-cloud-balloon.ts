import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, colorOffsetParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  // Diameter of the cloud body before granularity.
  { type: 'slider', key: 'bodySize', label: 'Body Size', min: 70, max: 210, step: 4, defaultValue: 120 },
  // Number of soft scallop bumps around the cloud body.
  { type: 'slider', key: 'scallops', label: 'Scallops', min: 8, max: 18, step: 1, defaultValue: 12 },
  // Length of the spiky tail as a fraction of the body radius.
  { type: 'slider', key: 'tailLength', label: 'Tail Length', min: 0.3, max: 1.0, step: 0.05, defaultValue: 0.6 },
  colorOffsetParam(),
  // Granularity divides the body size: higher = smaller, denser balloons.
  granularityParam({ label: 'Balloon Density' }),
];

/**
 * Mellow Cloud Balloon — a soft scalloped cloud body fitted with a single short
 * SPIKY tail (the gentle/mellow-voice manga balloon: cloud-soft outline, but a
 * pointer that still aims at a speaker). Body interior is left OPEN (bg) with a
 * colored rim; the spiky tail is a solid colored triangle off one edge.
 */
// scheme-mode: semantic — bg interior body, fg rim + solid spiky tail
export const mellowCloudBalloon: PatternGenerator = {
  name: 'mellow-cloud-balloon',
  displayName: 'Mellow Cloud Balloon',
  description: 'Soft scalloped cloud body with a single short spiky pointer tail',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bodySize = getParam(options, paramDefs, 'bodySize') / granularity;
    const scallops = Math.round(getParam(options, paramDefs, 'scallops'));
    const tailLength = getParam(options, paramDefs, 'tailLength');
    const colorOffset = Math.floor(getParam(options, paramDefs, 'colorOffset'));

    const r = bodySize / 2;
    const tail = r * tailLength;
    const cell = Math.max(26, (r + tail) * 1.5);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const bump = r * 0.16;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const jx = (rand() - 0.5) * cell * 0.4;
        const jy = (rand() - 0.5) * cell * 0.4;
        const phase = rand() * Math.PI * 2;
        const colorIdx = (Math.floor(rand() * fgColors.length) + colorOffset) % fgColors.length;
        const tailDir = rand() * Math.PI * 2;

        const cx = col * cell + cell / 2 + jx;
        const cy = row * cell + cell / 2 + jy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const color = fgColors[colorIdx];
        const td = Math.cos(tailDir);
        const te = Math.sin(tailDir);

        // Spiky tail FIRST (drawn behind the body rim): a narrow solid triangle.
        const baseA = tailDir;
        const spread = 0.22;
        const bx1 = cx + Math.cos(baseA - spread) * r;
        const by1 = cy + Math.sin(baseA - spread) * r;
        const bx2 = cx + Math.cos(baseA + spread) * r;
        const by2 = cy + Math.sin(baseA + spread) * r;
        const tipX = cx + td * (r + tail);
        const tipY = cy + te * (r + tail);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(bx1, by1);
        ctx.lineTo(tipX, tipY);
        ctx.lineTo(bx2, by2);
        ctx.closePath();
        ctx.fill();

        // Scalloped cloud body: bumped rim, open bg interior, colored stroke.
        ctx.beginPath();
        for (let p = 0; p <= scallops; p++) {
          const a = phase + (p / scallops) * Math.PI * 2;
          const px = cx + Math.cos(a) * r;
          const py = cy + Math.sin(a) * r;
          const am = phase + ((p - 0.5) / scallops) * Math.PI * 2;
          const mx = cx + Math.cos(am) * (r + bump);
          const my = cy + Math.sin(am) * (r + bump);
          if (p === 0) ctx.moveTo(px, py);
          else ctx.quadraticCurveTo(mx, my, px, py);
        }
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.lineWidth = Math.max(1, r * 0.08);
        ctx.lineJoin = 'round';
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    }
  },
};
