import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  {
    type: 'slider',
    key: 'spokes',
    label: 'Spoke Count',
    min: 6,
    max: 24,
    step: 1,
    defaultValue: 12,
  },
  {
    type: 'slider',
    key: 'spokeLength',
    label: 'Spoke Length',
    min: 0.2,
    max: 0.9,
    step: 0.02,
    defaultValue: 0.55,
  },
  {
    type: 'slider',
    key: 'ballRadius',
    label: 'Tip Ball Size',
    min: 0.02,
    max: 0.16,
    step: 0.01,
    defaultValue: 0.07,
  },
  {
    type: 'slider',
    key: 'lengthJitter',
    label: 'Length Jitter',
    min: 0,
    max: 0.4,
    step: 0.02,
    defaultValue: 0.18,
    advanced: true,
  },
  granularityParam(),
];

/**
 * Atomic Starburst Clock — mid-century-modern "atomic age" wall-clock motif.
 *
 * A repeating grid of starbursts, each a hub of radiating tapered spokes
 * capped with small round balls — the iconic 1950s atomic sunburst clock.
 * Granularity scales the tile (and starburst) size. Distinct from Deco fan/
 * sunburst patterns: these are full 360° spoked stars with ball-tipped rays.
 */
// scheme-mode: semantic — bg + spokes/balls from fg pool
export const atomicStarburstClock: PatternGenerator = {
  name: 'atomic-starburst-clock',
  displayName: 'Atomic Starburst Clock',
  description:
    'Mid-century atomic-age starburst clocks: hubs of ball-tipped tapered rays radiating in a retro 1950s grid',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);

    const { fgColors } = setupPatternRender(ctx, options);

    const spokes = Math.round(getParam(options, paramDefs, 'spokes'));
    const spokeLength = getParam(options, paramDefs, 'spokeLength');
    const ballRadius = getParam(options, paramDefs, 'ballRadius');
    const lengthJitter = getParam(options, paramDefs, 'lengthJitter');
    const granularity = getParam(options, paramDefs, 'granularity');

    const baseTile = Math.max(width, height) / 3;
    const tile = baseTile / granularity;

    const cols = Math.ceil(width / tile) + 4;
    const rows = Math.ceil(height / tile) + 4;

    for (let row = -2; row < rows; row++) {
      for (let col = -2; col < cols; col++) {
        const cx = col * tile + tile / 2;
        const cy = row * tile + tile / 2;

        if (cx < -tile || cx > width + tile || cy < -tile || cy > height + tile) {
          // consume rand draws so the PRNG sequence stays stable across offscreen tiles
          rand();
          rand();
          continue;
        }

        const phase = rand() * Math.PI * 2;
        const colorPick = Math.floor(rand() * fgColors.length);
        const spokeColor = fgColors[colorPick % fgColors.length];
        const ballColor = fgColors[(colorPick + 2) % fgColors.length];
        const hubColor = fgColors[(colorPick + 4) % fgColors.length];

        const maxR = tile * spokeLength;
        const ballR = tile * ballRadius;

        // Draw tapered spokes as thin triangles, plus ball at the tip.
        for (let s = 0; s < spokes; s++) {
          const ang = phase + (s / spokes) * Math.PI * 2;
          const jitter = 1 - (rand() * lengthJitter);
          const r = maxR * jitter;
          const tipX = cx + Math.cos(ang) * r;
          const tipY = cy + Math.sin(ang) * r;

          // tapered triangle spoke (wide at hub, point at tip)
          const halfBase = tile * 0.025;
          const perpX = -Math.sin(ang) * halfBase;
          const perpY = Math.cos(ang) * halfBase;
          ctx.fillStyle = spokeColor;
          ctx.beginPath();
          ctx.moveTo(cx + perpX, cy + perpY);
          ctx.lineTo(cx - perpX, cy - perpY);
          ctx.lineTo(tipX, tipY);
          ctx.closePath();
          ctx.fill();

          // ball at tip
          ctx.fillStyle = ballColor;
          ctx.beginPath();
          ctx.arc(tipX, tipY, ballR, 0, Math.PI * 2);
          ctx.fill();
        }

        // central hub disc
        ctx.fillStyle = hubColor;
        ctx.beginPath();
        ctx.arc(cx, cy, ballR * 1.6, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  },
};
