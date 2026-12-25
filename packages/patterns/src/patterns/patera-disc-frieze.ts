import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'discSize',
    label: 'Disc Size',
    type: 'slider',
    min: 28,
    max: 96,
    step: 2,
    defaultValue: 52,
  },
  {
    // Number of radiating petals carved around each patera rosette.
    key: 'petalCount',
    label: 'Petals per Disc',
    type: 'slider',
    min: 6,
    max: 20,
    step: 1,
    defaultValue: 12,
  },
  {
    // Count of concentric incised rings framing the rosette.
    key: 'ringCount',
    label: 'Concentric Rings',
    type: 'slider',
    min: 1,
    max: 4,
    step: 1,
    defaultValue: 2,
  },
  {
    // Brick-style horizontal offset of alternate rows (0 = aligned grid).
    key: 'rowStagger',
    label: 'Row Stagger',
    type: 'slider',
    min: 0,
    max: 0.5,
    step: 0.05,
    defaultValue: 0.5,
  },
  granularityParam(),
];

/**
 * Patera Disc Frieze — a running field of circular patera medallions, the round
 * carved relief discs of classical architecture. Each disc has a domed boss,
 * radiating petals, and concentric incised rings, laid in a staggered band
 * like rosettes studding a coffered cornice.
 */
// scheme-mode: semantic — bg + disc/petal/ring colors from fg pool
export const pateraDiscFrieze: PatternGenerator = {
  name: 'patera-disc-frieze',
  displayName: 'Patera Disc Frieze',
  description:
    'Staggered band of circular patera medallions — round carved relief discs with a domed central boss, radiating petals, and concentric incised rings, studding the field like rosettes on a coffered classical cornice.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const petalCount = Math.max(6, Math.round(getParam(options, paramDefs, 'petalCount')));
    const ringCount = Math.max(1, Math.round(getParam(options, paramDefs, 'ringCount')));
    const rowStagger = getParam(options, paramDefs, 'rowStagger');
    const cell = Math.max(12, getParam(options, paramDefs, 'discSize') / granularity);

    // Per-seed palette rotation (consumed unconditionally for PRNG stability).
    const rot = Math.floor(rand() * fgColors.length);
    const pick = (i: number) => fgColors[(rot + i) % fgColors.length];
    const petalColor = pick(0);
    const ringColor = pick(1);
    const bossColor = pick(2);

    const radius = cell * 0.46;

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    for (let row = -2; row < rows; row++) {
      const stagger = (row & 1) === 1 ? rowStagger * cell : 0;
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox + stagger;
        const cy = row * cell + cell / 2 + oy;
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // Radiating petals — wedge triangles from the boss out to the rim.
        ctx.fillStyle = petalColor;
        for (let p = 0; p < petalCount; p++) {
          const a0 = (p / petalCount) * Math.PI * 2;
          const a1 = ((p + 0.5) / petalCount) * Math.PI * 2;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a0) * radius, cy + Math.sin(a0) * radius);
          ctx.lineTo(cx + Math.cos(a1) * radius, cy + Math.sin(a1) * radius);
          ctx.closePath();
          ctx.fill();
        }

        // Concentric incised rings framing the rosette.
        ctx.lineWidth = Math.max(1, radius * 0.06);
        ctx.strokeStyle = ringColor;
        for (let r = 0; r < ringCount; r++) {
          const rr = radius * (1 - r * 0.16);
          ctx.beginPath();
          ctx.arc(cx, cy, rr, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Domed central boss.
        ctx.fillStyle = bossColor;
        ctx.beginPath();
        ctx.arc(cx, cy, radius * 0.26, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
