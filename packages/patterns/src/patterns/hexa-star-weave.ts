import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { withAlpha, lighten } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  granularityParam({ label: 'Weave Granularity' }),
  {
    key: 'bandWidth',
    label: 'Band Width',
    type: 'slider',
    min: 0.06,
    max: 0.2,
    step: 0.01,
    defaultValue: 0.11,
  },
  {
    key: 'colorCount',
    label: 'Band Colors',
    type: 'select',
    options: [
      { value: 2, label: '2 colors' },
      { value: 3, label: '3 colors' },
    ],
    defaultValue: 2,
    advanced: true,
  },
];

/**
 * Hexa Star Weave — six-point star woven lattice.
 * Two overlapping triangles per cell form a Star-of-David hexagram; the three
 * band directions weave over-under at each crossing for a basketwork lattice.
 */
// scheme-mode: semantic — bg + woven band colors from fg pool
export const hexaStarWeave: PatternGenerator = {
  name: 'hexa-star-weave',
  displayName: 'Hexa Star Weave',
  description: 'Six-point star woven lattice with over-under interlaced bands',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const bandWidthFactor = getParam(options, paramDefs, 'bandWidth');
    const colorCount = Math.round(getParam(options, paramDefs, 'colorCount'));

    const cell = Math.max(width, height) / 7 / granularity;
    const bandW = cell * bandWidthFactor;
    const colors = fgColors.slice(0, Math.max(2, colorCount));

    // Anchor the star lattice about the canvas CENTER — see pattern-spec §"Granularity
    // Root Point". Square cell (X-pitch = Y-pitch = cell) → one call. At granularity=1
    // the offsets vanish (identity-at-1).
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    ctx.lineCap = 'round';

    interface Seg {
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      color: string;
      over: number;
    }
    const segs: Seg[] = [];

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + cell / 2 + ox;
        const cy = row * cell + cell / 2 + oy;

        const colorBase = Math.floor(rand() * colors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        const r = cell * 0.55;
        // Six hexagram edges as woven bands; alternate over/under.
        const verts: { x: number; y: number }[] = [];
        for (let i = 0; i < 6; i++) {
          const ang = (Math.PI * i) / 3 - Math.PI / 2;
          verts.push({ x: cx + Math.cos(ang) * r, y: cy + Math.sin(ang) * r });
        }
        // Two interlocking triangles (0,2,4) and (1,3,5).
        const tris = [
          [0, 2, 4],
          [1, 3, 5],
        ];
        for (let t = 0; t < tris.length; t++) {
          const tri = tris[t];
          for (let e = 0; e < 3; e++) {
            const a = verts[tri[e]];
            const b = verts[tri[(e + 1) % 3]];
            segs.push({
              x1: a.x,
              y1: a.y,
              x2: b.x,
              y2: b.y,
              color: colors[(colorBase + t) % colors.length],
              over: (e + t) % 2,
            });
          }
        }
      }
    }

    const draw = (s: Seg) => {
      ctx.strokeStyle = s.color;
      ctx.lineWidth = bandW;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
      ctx.strokeStyle = withAlpha(lighten(s.color, 0.35), 0.45);
      ctx.lineWidth = bandW * 0.3;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    };

    for (const s of segs.filter((s) => s.over === 0)) draw(s);
    for (const s of segs.filter((s) => s.over === 1)) {
      ctx.strokeStyle = bg;
      ctx.lineWidth = bandW + 3;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
      draw(s);
    }
  },
};
