import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'sides',
    label: 'Polygon Sides',
    type: 'slider',
    min: 3,
    max: 8,
    step: 1,
    defaultValue: 6,
  },
  {
    key: 'lineWeight',
    label: 'Line Weight',
    type: 'slider',
    min: 0.02,
    max: 0.15,
    step: 0.01,
    defaultValue: 0.05,
    advanced: true,
  },
  // Pattern Granularity Refactor (pgen#2095, B-type): scales cell size.
  granularityParam(),
];

// scheme-mode: minimal-2
export const polygonsInContact: PatternGenerator = {
  name: 'polygons-in-contact',
  displayName: 'Polygons in Contact',
  description: 'The hidden construction grid of Islamic design — touching regular polygons whose contact points seed the radiating star lines of the finished ornament.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const sides = Math.max(3, Math.round(getParam(options, paramDefs, 'sides')));
    const lineWeight = getParam(options, paramDefs, 'lineWeight');

    const cell = Math.max(6, (Math.min(width, height) * 0.22) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const r = cell * 0.5;
    ctx.strokeStyle = fgColors[0];
    ctx.lineWidth = Math.max(1, cell * lineWeight);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    void bg;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        if (cx < -cell * 1.5 || cx > width + cell * 1.5 || cy < -cell * 1.5 || cy > height + cell * 1.5) {
          continue;
        }

        // Draw regular polygon
        ctx.beginPath();
        for (let i = 0; i < sides; i++) {
          const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(angle) * r;
          const py = cy + Math.sin(angle) * r;
          if (i === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fillStyle = bg;
        ctx.fill();
        ctx.stroke();

        // Draw star lines from center to contact points (vertices)
        for (let i = 0; i < sides; i++) {
          const angle = (i / sides) * Math.PI * 2 - Math.PI / 2;
          const px = cx + Math.cos(angle) * r;
          const py = cy + Math.sin(angle) * r;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(px, py);
          ctx.stroke();
        }
      }
    }
  },
};
