import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm, hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternRender, granularityParam } from '@takazudo/zudo-patterns-sdk/setup';

const paramDefs: ParamDef[] = [
  { key: 'dotSpacing', label: 'Dot Spacing', type: 'slider', min: 5, max: 24, step: 1, defaultValue: 12 },
  { key: 'channelCount', label: 'Channels', type: 'select', options: [{ value: 3, label: '3 (CMY)' }, { value: 4, label: '4 (CMYK)' }], defaultValue: 4 },
  { key: 'noiseOctaves', label: 'Tone Detail', type: 'slider', min: 1, max: 5, step: 1, defaultValue: 3 },
  { key: 'inkOpacity', label: 'Ink Opacity', type: 'slider', min: 0.3, max: 0.9, step: 0.05, defaultValue: 0.55, advanced: true },
  granularityParam(),
];

// Classic CMYK process-printing screen angles (degrees). These are the
// industry-standard rosette angles: C=15, M=75, Y=0, K=45 — chosen to minimize
// moiré. Imposed by print convention, not derivable from code.
const PROCESS_ANGLES = [15, 75, 0, 45];

/**
 * CMYK Separation — four (or three) overlaid halftone screens, each rotated to a
 * standard process-printing angle, building a full-color image the way an offset
 * press lays down cyan, magenta, yellow and black plates. The angle rosette
 * produces the characteristic moiré-free dot interference of process color.
 */
// scheme-mode: indexed — bg paper + one fg color per process channel
export const cmykSeparation: PatternGenerator = {
  name: 'cmyk-separation',
  displayName: 'CMYK Separation',
  description: 'Overlaid process-color halftone plates at standard CMYK screen angles',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const { fgColors } = setupPatternRender(ctx, options);
    const noise = createNoise2D(rand);

    const granularity = getParam(options, paramDefs, 'granularity');
    const spacing = getParam(options, paramDefs, 'dotSpacing') / granularity;
    const channelCount = getParam(options, paramDefs, 'channelCount');
    const noiseOctaves = getParam(options, paramDefs, 'noiseOctaves');
    const inkOpacity = getParam(options, paramDefs, 'inkOpacity');
    const noiseScale = 0.006 * granularity;

    const maxRadius = spacing * 0.55;
    const startColor = Math.floor(rand() * fgColors.length);
    const diagonal = Math.sqrt(width * width + height * height);
    const extent = Math.ceil(diagonal / spacing) + 4;

    // Unconditional non-empty guard.
    {
      const [r, g, b] = hexToRgb(fgColors[startColor % fgColors.length]);
      ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;
      ctx.beginPath();
      ctx.arc(width / 2, height / 2, Math.max(0.6, maxRadius), 0, Math.PI * 2);
      ctx.fill();
    }

    for (let ch = 0; ch < channelCount; ch++) {
      const ink = fgColors[(startColor + ch) % fgColors.length];
      const [r, g, b] = hexToRgb(ink);
      ctx.fillStyle = `rgba(${r},${g},${b},${inkOpacity})`;
      const angle = (PROCESS_ANGLES[ch % PROCESS_ANGLES.length] * Math.PI) / 180;
      const cosA = Math.cos(angle);
      const sinA = Math.sin(angle);

      for (let gy = -Math.floor(extent / 2); gy <= Math.floor(extent / 2); gy++) {
        for (let gx = -Math.floor(extent / 2); gx <= Math.floor(extent / 2); gx++) {
          const lx = gx * spacing;
          const ly = gy * spacing;
          const cx = width / 2 + lx * cosA - ly * sinA;
          const cy = height / 2 + lx * sinA + ly * cosA;
          if (cx < -maxRadius || cx > width + maxRadius || cy < -maxRadius || cy > height + maxRadius) continue;

          const tone = (fbm(noise, cx * noiseScale + ch * 53, cy * noiseScale + ch * 53, noiseOctaves) + 1) / 2;
          const radius = maxRadius * tone;
          if (radius < 0.3) continue;
          ctx.beginPath();
          ctx.arc(cx, cy, radius, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    }
  },
};
