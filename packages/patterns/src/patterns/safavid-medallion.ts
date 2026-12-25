import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, wrapIndex, colorOffsetParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    key: 'cellSize',
    label: 'Medallion Size (Granularity)',
    type: 'slider',
    min: 2,
    max: 8,
    step: 1,
    defaultValue: 4,
  },
  {
    key: 'lobes',
    label: 'Medallion Lobes',
    type: 'slider',
    min: 8,
    max: 20,
    step: 2,
    defaultValue: 16,
  },
  {
    key: 'lineWidth',
    label: 'Line Width',
    type: 'slider',
    min: 0.5,
    max: 3,
    step: 0.25,
    defaultValue: 1.25,
  },
  colorOffsetParam(),
];

/**
 * Safavid medallion — the lobed central cartouche (toranj) of a Safavid Persian
 * carpet, repeated as a field of scalloped medallions. Each cell holds a
 * many-lobed (cloud-collar) outline with pendant finials top and bottom and a
 * smaller filled inner medallion, with corner quarter-medallions (lacheh)
 * stitched in so the field reads as an offset carpet ground.
 */
// scheme-mode: semantic — bg fill + lobed medallion outline + inner fill + corner lacheh cycled from fg pool
export const safavidMedallion: PatternGenerator = {
  name: 'safavid-medallion',
  displayName: 'Safavid Medallion',
  description: 'The lobed toranj medallion of a Safavid Persian carpet — a scalloped cloud-collar cartouche with pendant finials and a filled inner core, repeated with quarter-medallion corners into a carpet ground.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const cell = Math.max(width, height) / getParam(options, paramDefs, 'cellSize');
    const lobes = Math.round(getParam(options, paramDefs, 'lobes'));
    const lw = getParam(options, paramDefs, 'lineWidth') * Math.max(0.5, cell * 0.018);

    const colorOffset = getParam(options, paramDefs, 'colorOffset');
    const pick = (i: number): string => fgColors[wrapIndex(i + colorOffset, fgColors.length)];

    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const { ox } = centeredGridOrigin(width, height, cell);
    const { oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 2;
    const rows = Math.ceil(height / cell) + 2;

    const R = cell * 0.42;

    // Scalloped (cloud-collar) medallion: radius modulated by a cosine so the
    // outline reads as a ring of soft lobes.
    const lobed = (cx: number, cy: number, base: number, amp: number): void => {
      const steps = lobes * 6;
      ctx.beginPath();
      for (let k = 0; k <= steps; k++) {
        const a = (2 * Math.PI * k) / steps - Math.PI / 2;
        const rr = base + amp * Math.cos(lobes * a);
        const px = cx + rr * Math.cos(a);
        const py = cy + rr * Math.sin(a);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
    };

    let idx = 0;
    for (let row = -1; row < rows; row++) {
      for (let col = -1; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;

        // Outer lobed cartouche.
        ctx.strokeStyle = pick(idx);
        lobed(cx, cy, R, R * 0.16);
        ctx.stroke();

        // Pendant finials top and bottom.
        ctx.strokeStyle = pick(idx + 1);
        for (const dir of [-1, 1]) {
          ctx.beginPath();
          ctx.moveTo(cx, cy + dir * R * 0.95);
          ctx.lineTo(cx, cy + dir * R * 1.35);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(cx, cy + dir * R * 1.42, R * 0.1, 0, Math.PI * 2);
          ctx.stroke();
        }

        // Filled inner medallion.
        ctx.fillStyle = pick(idx + 2);
        lobed(cx, cy, R * 0.5, R * 0.1);
        ctx.fill();

        // Corner quarter-medallions (lacheh) anchored at the cell corners.
        ctx.strokeStyle = pick(idx + 3);
        for (const sx of [-1, 1]) {
          for (const sy of [-1, 1]) {
            const qx = cx + sx * cell * 0.5;
            const qy = cy + sy * cell * 0.5;
            ctx.beginPath();
            ctx.arc(qx, qy, R * 0.3, 0, Math.PI * 2);
            ctx.stroke();
          }
        }
        idx++;
      }
    }
  },
};
