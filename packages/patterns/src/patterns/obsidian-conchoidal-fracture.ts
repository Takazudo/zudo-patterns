import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, withAlpha, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'fractureCount',
    label: 'Fracture Count',
    min: 3,
    max: 24,
    step: 1,
    defaultValue: 9,
  },
  {
    type: 'slider',
    key: 'ringCount',
    label: 'Shell Rings',
    min: 3,
    max: 14,
    step: 1,
    defaultValue: 7,
  },
  {
    type: 'slider',
    key: 'rippleStrength',
    label: 'Ripple Strength',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'glint',
    label: 'Rim Glint',
    min: 0,
    max: 1,
    step: 0.05,
    defaultValue: 0.6,
  },
  granularityParam(),
];

/**
 * Obsidian Conchoidal Fracture — volcanic glass cracked into shell-shaped scoops.
 *
 * Obsidian (and other amorphous glasses) break with a "conchoidal" fracture:
 * smooth, curved, shell-like concavities radiating in concentric ripple ridges
 * from each impact point. Scattered impact origins each emit a stack of nested
 * arcs (the ripples), drawn back-to-front with translucent dark glass fills and
 * bright lightened rim glints catching the light along each ridge.
 */
// scheme-mode: semantic — bg + dark glass fills + bright rim glints from fg pool
export const obsidianConchoidalFracture: PatternGenerator = {
  name: 'obsidian-conchoidal-fracture',
  displayName: 'Obsidian Conchoidal Fracture',
  description:
    'Volcanic glass split into glossy shell-shaped scoops, each impact rippling out nested curved ridges with bright rim glints catching the light off the dark vitreous fracture.',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { bg, fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const baseCount = getParam(options, paramDefs, 'fractureCount');
    const ringCount = getParam(options, paramDefs, 'ringCount');
    const rippleStrength = getParam(options, paramDefs, 'rippleStrength');
    const glint = getParam(options, paramDefs, 'glint');

    // Count-based granularity: more, smaller fractures as granularity rises.
    const fractureCount = Math.max(3, Math.floor(baseCount * granularity * granularity));
    const minDim = Math.min(width, height);
    const baseRadius = (minDim / 2.2) / granularity;

    // Pre-build all impact records first (consume rand() unconditionally), then
    // sort back-to-front by radius so larger scoops sit behind smaller ones.
    type Impact = {
      x: number;
      y: number;
      radius: number;
      angle: number;
      sweep: number;
      fill: string;
      ridge: string;
    };
    const impacts: Impact[] = [];
    for (let i = 0; i < fractureCount; i++) {
      const x = rand() * width;
      const y = rand() * height;
      const radius = baseRadius * (0.45 + rand() * 0.9);
      const angle = rand() * Math.PI * 2;
      // Conchoidal scoops are partial shells, not full disks.
      const sweep = Math.PI * (0.8 + rand() * 0.9);
      const fill = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      const ridge = fgColors[Math.floor(rand() * fgColors.length) % fgColors.length];
      impacts.push({ x, y, radius, angle, sweep, fill, ridge });
    }
    impacts.sort((a, b) => b.radius - a.radius);

    for (const im of impacts) {
      const { x, y, radius, angle, sweep, fill, ridge } = im;
      // The scoop body: a translucent dark glass wedge so overlaps deepen.
      const glassFill = darken(fill, 0.25);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.arc(x, y, radius, angle - sweep / 2, angle + sweep / 2);
      ctx.closePath();
      ctx.fillStyle = withAlpha(glassFill, 0.78);
      ctx.fill();

      // Concentric shell ripple ridges from the impact point outward.
      for (let r = 1; r <= ringCount; r++) {
        const t = r / ringCount;
        const rr = radius * t;
        // Ripples are slightly eccentric — squeeze the sweep as they near the rim.
        const ridgeSweep = sweep * (1 - rippleStrength * 0.35 * t);
        ctx.beginPath();
        ctx.arc(x, y, rr, angle - ridgeSweep / 2, angle + ridgeSweep / 2);
        const lineW = Math.max(0.5, (radius / ringCount) * 0.18);
        ctx.lineWidth = lineW;
        // Outer ridges catch more light (the glint), inner ones stay shadowed.
        const lit = glint * t;
        ctx.strokeStyle = withAlpha(lighten(ridge, lit), 0.35 + 0.45 * t);
        ctx.stroke();
      }

      // Bright rim glint arc on the leading edge of the shell.
      ctx.beginPath();
      ctx.arc(x, y, radius * 0.98, angle - sweep / 2, angle - sweep / 2 + sweep * 0.4);
      ctx.lineWidth = Math.max(0.6, radius * 0.02);
      ctx.strokeStyle = withAlpha(lighten(ridge, glint), 0.5 + 0.45 * glint);
      ctx.stroke();
    }

    // Faint vitreous sheen over the whole slab to unify the glass surface.
    ctx.fillStyle = withAlpha(lighten(bg, 0.15), 0.04);
    ctx.fillRect(0, 0, width, height);
  },
};
