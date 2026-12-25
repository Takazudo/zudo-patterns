import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam, randomizeDefaults, lerpColor, lighten, darken } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam, loopPhase } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'elevationBands',
    label: 'Elevation Bands',
    min: 3,
    max: 9,
    step: 1,
    defaultValue: 5,
  },
  {
    type: 'slider',
    key: 'reliefStrength',
    label: 'Relief Strength',
    min: 1,
    max: 6,
    step: 1,
    defaultValue: 3,
  },
  granularityParam({ label: 'Terrain Scale' }),
];

/**
 * hillshade-orbit — an fbm terrain rendered as tinted elevation bands, with a
 * hillshade highlight that orbits the scene: each cell is brightened or
 * darkened by how its local slope aligns with a circling light direction.
 *
 * Motion: the light vector `(cos phase, sin phase)` completes one full orbit
 * over the 4s loop, so the lit faces rotate around the terrain and
 * frame 0 ≡ frame 4s (seamless).
 */
// scheme-mode: indexed — elevation chooses the band tint, hillshade lightens/darkens it
export const hillshadeOrbit: PatternGenerator = {
  name: 'hillshade-orbit',
  displayName: 'Hillshade Orbit',
  description: 'Tinted elevation bands of a noise terrain with a hillshade highlight that orbits the scene, rolling light and shadow around every ridge',
  paramDefs,

  animatable: {
    defaultDurationMs: 4000,
    defaultFps: 30,
    loopable: true,
  },

  // Estimated until C2 audit re-runs.
  perfScore: {
    reference: { isolated_p75_ms: 2, composite_4_p75_ms: 4 },
    tier: 'low',
  },

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { bg, fgColors } = setupPatternRender(ctx, options);

    const { width, height } = options;
    const elevationBands = Math.round(getParam(options, paramDefs, 'elevationBands'));
    const reliefStrength = Math.round(getParam(options, paramDefs, 'reliefStrength'));
    const granularity = getParam(options, paramDefs, 'granularity');

    const palette = fgColors.length > 0 ? fgColors : [bg];
    const noise = createNoise2D(rand);
    const ox = rand() * 1000;
    const oy = rand() * 1000;

    const phase = loopPhase(options.timeSec, 4, 1);
    const lx = Math.cos(phase);
    const ly = Math.sin(phase);

    const baseScale = 0.012;
    const noiseScale = baseScale * granularity;
    const cx = width / 2;
    const cy = height / 2;
    const step = Math.max(2, Math.round(4 / granularity));

    const elev = (x: number, y: number): number =>
      fbm(
        noise,
        (x - cx + ox) * noiseScale + cx * baseScale,
        (y - cy + oy) * noiseScale + cy * baseScale,
        4,
      );

    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const h = elev(x, y);
        const u = (h + 1) / 2;
        const band = Math.min(elevationBands - 1, Math.floor(u * elevationBands));
        const frac = u * elevationBands - band;
        const base = lerpColor(
          palette[band % palette.length],
          palette[(band + 1) % palette.length],
          frac,
        );
        // Finite-difference slope, shaded by alignment with the orbiting light.
        const gx = elev(x + step, y) - h;
        const gy = elev(x, y + step) - h;
        const shade = Math.tanh((gx * lx + gy * ly) * reliefStrength * 40);
        ctx.fillStyle = shade >= 0 ? lighten(base, shade * 0.5) : darken(base, -shade * 0.5);
        ctx.fillRect(x, y, step, step);
      }
    }
  },
};
