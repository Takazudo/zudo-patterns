import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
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
  {
    type: 'slider',
    key: 'bandWidth',
    label: 'Band Width',
    min: 0.04,
    max: 0.18,
    step: 0.01,
    defaultValue: 0.09,
  },
  {
    type: 'slider',
    key: 'rosettePetals',
    label: 'Rosette Petals',
    min: 4,
    max: 12,
    step: 1,
    defaultValue: 8,
  },
];

// scheme-mode: semantic
export const byzantineRoundel: PatternGenerator = {
  name: 'byzantine-roundel',
  displayName: 'Byzantine Interlace Roundel',
  description:
    'Byzantine mosaic roundels of interlaced bands framing a central rosette, guilloche borders looping into medallions like a church floor or manuscript carpet page.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);
    void bg;

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidthFrac = getParam(options, paramDefs, 'bandWidth');
    const rosettePetals = Math.round(getParam(options, paramDefs, 'rosettePetals'));

    const cell = Math.max(20, (Math.max(width, height) / 3.5) / granularity);
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const pick = (i: number): string => fgColors[wrapIndex(i, fgColors.length)];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell * 2 || cx > width + cell * 2) continue;
        if (cy < -cell * 2 || cy > height + cell * 2) continue;

        const colorIdx = Math.floor(rand() * fgColors.length);
        const r = cell * 0.46;
        // A wider band would leave no room for the rosette, and a negative radius throws.
        const bw = Math.min(r * bandWidthFrac * 8, r * 0.96);

        // Outer guilloche ring — interlaced double band
        const bandColor1 = pick(colorIdx);
        const bandColor2 = pick(colorIdx + 2);
        const outerR = r;
        const innerR = r - bw;

        // Draw outer filled ring
        ctx.beginPath();
        ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2, true);
        ctx.fillStyle = bandColor1;
        ctx.fill();

        // Interlace pattern: alternating arcs creating over/under weave
        const segments = Math.max(4, Math.floor(rosettePetals * 1.5));
        const midR = (outerR + innerR) / 2;
        for (let s = 0; s < segments; s++) {
          const a0 = (s / segments) * Math.PI * 2;
          const a1 = ((s + 0.5) / segments) * Math.PI * 2;
          const a2 = ((s + 1) / segments) * Math.PI * 2;

          // Over pass
          ctx.beginPath();
          ctx.arc(cx, cy, midR + bw * 0.15, a0, a1);
          ctx.strokeStyle = bandColor2;
          ctx.lineWidth = bw * 0.55;
          ctx.stroke();

          // Under pass (slightly inward)
          ctx.beginPath();
          ctx.arc(cx, cy, midR - bw * 0.15, a1, a2);
          ctx.strokeStyle = bandColor1;
          ctx.lineWidth = bw * 0.55;
          ctx.stroke();
        }

        // Inner circle fill
        ctx.beginPath();
        ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
        ctx.fillStyle = pick(colorIdx + 1);
        ctx.fill();

        // Central rosette
        const roseR = innerR * 0.72;
        const roseColor = pick(colorIdx + 3);
        const petalColor = pick(colorIdx + 4);
        const petals = rosettePetals;

        for (let p = 0; p < petals; p++) {
          const angle = (p / petals) * Math.PI * 2;
          const nextAngle = ((p + 1) / petals) * Math.PI * 2;
          const midAngle = (angle + nextAngle) / 2;
          const petalTip = roseR * 0.9;
          const petalW = roseR * 0.35;

          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.bezierCurveTo(
            cx + Math.cos(angle) * petalW,
            cy + Math.sin(angle) * petalW,
            cx + Math.cos(midAngle) * petalTip,
            cy + Math.sin(midAngle) * petalTip,
            cx + Math.cos(nextAngle) * petalW,
            cy + Math.sin(nextAngle) * petalW,
          );
          ctx.closePath();
          ctx.fillStyle = p % 2 === 0 ? roseColor : petalColor;
          ctx.fill();
        }

        // Central disc
        ctx.beginPath();
        ctx.arc(cx, cy, innerR * 0.18, 0, Math.PI * 2);
        ctx.fillStyle = pick(colorIdx + 5);
        ctx.fill();
      }
    }
  },
};
