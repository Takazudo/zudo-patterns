import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, centeredGridOrigin } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'gridDivisions',
    label: 'Medallion Count',
    min: 3,
    max: 16,
    step: 1,
    defaultValue: 7,
  },
  {
    // Number of scalloped lobes per foil — 8 = classic octofoil, lower = quatrefoil-ish.
    type: 'slider',
    key: 'lobes',
    label: 'Foil Lobes',
    min: 4,
    max: 16,
    step: 1,
    defaultValue: 8,
  },
  {
    // Lobe protrusion: fraction of cell radius the scallops bulge outward.
    type: 'slider',
    key: 'lobeDepth',
    label: 'Lobe Depth',
    min: 0.1,
    max: 0.6,
    step: 0.02,
    defaultValue: 0.34,
  },
  {
    // Inner concentric ring radius as a fraction of the foil core.
    type: 'slider',
    key: 'coreRing',
    label: 'Core Ring',
    min: 0,
    max: 0.7,
    step: 0.05,
    defaultValue: 0.45,
  },
  granularityParam(),
];

/**
 * Octofoil Medallion Grid — a lattice of overlapping eight-lobed scalloped
 * medallions (octofoils) whose curved petals interlock with neighbours to form
 * a continuous curvilinear net. Unlike star-polygon rosettes, every contour is
 * built from circular arcs, giving the soft foliated geometry of carved Mughal
 * jali screens and Andalusian sebka-foil panels. Each medallion carries a
 * concentric core ring drawn in a contrasting palette colour.
 */
// scheme-mode: semantic — bg + foil/core/ring colors from fg pool
export const octofoilMedallionGrid: PatternGenerator = {
  name: 'octofoil-medallion-grid',
  displayName: 'Octofoil Medallion Grid',
  description:
    'Interlocking lattice of eight-lobed scalloped foil medallions built from circular arcs, evoking carved jali screen foliation with contrasting concentric core rings.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const gridDivisions = getParam(options, paramDefs, 'gridDivisions');
    const lobes = Math.max(3, Math.round(getParam(options, paramDefs, 'lobes')));
    const lobeDepth = getParam(options, paramDefs, 'lobeDepth');
    const coreRing = getParam(options, paramDefs, 'coreRing');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = Math.max(width, height) / gridDivisions / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);

    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    // Foils on staggered (offset) rows interlock — the classic foliated net.
    const radius = cell * (0.5 + lobeDepth);

    const drawFoil = (cx: number, cy: number, fillColor: string): void => {
      ctx.beginPath();
      const steps = lobes * 12;
      for (let s = 0; s <= steps; s++) {
        const a = (s / steps) * Math.PI * 2;
        // Scalloped radius: base circle modulated by a cosine wave (one crest per lobe).
        const r = cell * 0.5 + cell * lobeDepth * (0.5 + 0.5 * Math.cos(a * lobes));
        const px = cx + Math.cos(a) * r;
        const py = cy + Math.sin(a) * r;
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.fillStyle = fillColor;
      ctx.fill();
    };

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        // Stagger every other row by half a cell for an interlocked foil net.
        const stagger = row % 2 === 0 ? 0 : cell * 0.5;
        const cx = col * cell + ox + stagger + cell * 0.5;
        const cy = row * cell + oy + cell * 0.5;

        if (
          cx < -radius ||
          cx > width + radius ||
          cy < -radius ||
          cy > height + radius
        )
          continue;

        // Color pick — consume rand() unconditionally for PRNG stability.
        const pick = Math.floor(rand() * fgColors.length);
        const foilColor = fgColors[pick % fgColors.length];
        const coreColor = fgColors[(pick + 2) % fgColors.length];
        const ringColor = fgColors[(pick + 4) % fgColors.length];

        drawFoil(cx, cy, foilColor);

        // Solid core disc in a contrasting color.
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.32, 0, Math.PI * 2);
        ctx.fillStyle = coreColor;
        ctx.fill();

        // Concentric core ring (skipped when coreRing === 0).
        if (coreRing > 0) {
          ctx.beginPath();
          ctx.arc(cx, cy, cell * 0.32 * coreRing, 0, Math.PI * 2);
          ctx.fillStyle = withAlpha(ringColor, 0.85);
          ctx.fill();
        }
      }
    }

    // Faint connective hairline lattice tying the medallion centers together.
    ctx.strokeStyle = withAlpha(bg, 0.25);
    ctx.lineWidth = Math.max(0.5, cell * 0.02);
    ctx.stroke();
  },
};
