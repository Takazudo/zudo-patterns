import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'orbitCount',
    label: 'Orbit Count',
    min: 2,
    max: 10,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'orbitGap',
    label: 'Orbit Gap',
    min: 20,
    max: 120,
    step: 4,
    defaultValue: 48,
  },
  {
    type: 'slider',
    key: 'satellitesPerOrbit',
    label: 'Satellites Per Orbit',
    min: 1,
    max: 12,
    step: 1,
    defaultValue: 4,
  },
  granularityParam(),
];

/**
 * Orbit ring cluster — a central cluster of concentric orbit rings, each a thin
 * ring outline carrying a number of satellite dots spaced around it like planets
 * on orbital tracks. Radial, center-rooted.
 */
// scheme-mode: semantic — bg + orbit track and satellite colors from fg pool
export const orbitRingCluster: PatternGenerator = {
  name: 'orbit-ring-cluster',
  displayName: 'Orbit Ring Cluster',
  description: 'Concentric orbit tracks carrying spaced satellite dots around a center',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const granularity = getParam(options, paramDefs, 'granularity');
    const orbitCount = Math.max(2, Math.round(getParam(options, paramDefs, 'orbitCount')));
    const orbitGap = getParam(options, paramDefs, 'orbitGap') / granularity;
    const satellitesPerOrbit = Math.max(1, Math.round(getParam(options, paramDefs, 'satellitesPerOrbit')));

    const cx = width / 2;
    const cy = height / 2;
    ctx.lineWidth = Math.max(1, orbitGap * 0.04);

    for (let i = 1; i <= orbitCount; i++) {
      const radius = i * orbitGap;
      const trackPick = Math.floor(rand() * fgColors.length);
      const satPick = Math.floor(rand() * fgColors.length);
      const phase = rand() * Math.PI * 2;

      // Orbit track outline.
      ctx.strokeStyle = fgColors[trackPick % fgColors.length];
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();

      // Satellite dots around the track.
      const satR = Math.max(2, orbitGap * 0.16);
      ctx.fillStyle = fgColors[satPick % fgColors.length];
      for (let k = 0; k < satellitesPerOrbit; k++) {
        const a = phase + (k / satellitesPerOrbit) * Math.PI * 2;
        const sx = cx + Math.cos(a) * radius;
        const sy = cy + Math.sin(a) * radius;
        ctx.beginPath();
        ctx.arc(sx, sy, satR, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
