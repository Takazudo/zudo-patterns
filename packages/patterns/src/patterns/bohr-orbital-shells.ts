import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { withAlpha } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, centeredGridOrigin, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'atomDivisions', label: 'Atom Divisions', min: 1, max: 6, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'shells', label: 'Shell Count', min: 1, max: 5, step: 1, defaultValue: 3 },
  { type: 'slider', key: 'electronSize', label: 'Electron Size', min: 0.02, max: 0.1, step: 0.01, defaultValue: 0.05 },
  { type: 'slider', key: 'orbitWidth', label: 'Orbit Width', min: 0.5, max: 3, step: 0.25, defaultValue: 1 },
  granularityParam(),
];

/**
 * Bohr Orbital Shells — Bohr-model atoms with a nucleus and concentric electron shells.
 *
 * Each cell hosts an atom: a filled nucleus, concentric orbit rings, and electrons
 * placed on each shell at seed-rotated angles.
 */
// scheme-mode: semantic — bg + nucleus/orbits/electrons from fg pool
export const bohrOrbitalShells: PatternGenerator = {
  name: 'bohr-orbital-shells',
  displayName: 'Bohr Orbital Shells',
  description: 'Bohr-model atoms with nucleus and concentric electron shells',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);

    const atomDivisions = getParam(options, paramDefs, 'atomDivisions');
    const shells = getParam(options, paramDefs, 'shells');
    const electronSize = getParam(options, paramDefs, 'electronSize');
    const orbitWidth = getParam(options, paramDefs, 'orbitWidth');
    const granularity = getParam(options, paramDefs, 'granularity');

    const cell = (Math.max(width, height) / atomDivisions) / granularity;
    const { ox, oy } = centeredGridOrigin(width, height, cell);
    const cols = Math.ceil(width / cell) + 4;
    const rows = Math.ceil(height / cell) + 4;

    const maxR = cell * 0.45;
    const eR = cell * electronSize;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * cell + ox + cell / 2;
        const cy = row * cell + oy + cell / 2;
        const rot = rand() * Math.PI * 2;
        const colorRot = Math.floor(rand() * fgColors.length);
        if (cx < -cell || cx > width + cell || cy < -cell || cy > height + cell) continue;

        // orbit rings
        ctx.lineWidth = orbitWidth;
        for (let s = 1; s <= shells; s++) {
          const r = (maxR * s) / shells;
          ctx.strokeStyle = withAlpha(fgColors[(colorRot + s) % fgColors.length], 0.55);
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.stroke();
        }

        // electrons on each shell (electron count grows with shell index)
        for (let s = 1; s <= shells; s++) {
          const r = (maxR * s) / shells;
          const count = s + 1;
          const eColor = fgColors[(colorRot + s + 1) % fgColors.length];
          ctx.fillStyle = eColor;
          for (let e = 0; e < count; e++) {
            const a = rot + (e / count) * Math.PI * 2 + s * 0.5;
            const ex = cx + Math.cos(a) * r;
            const ey = cy + Math.sin(a) * r;
            ctx.beginPath();
            ctx.arc(ex, ey, eR, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        // nucleus on top
        ctx.fillStyle = fgColors[colorRot % fgColors.length];
        ctx.beginPath();
        ctx.arc(cx, cy, maxR * 0.22, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
