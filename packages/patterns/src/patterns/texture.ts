import type { ParamDef, PatternGenerator, PatternOptions } from '@takazudo/zudo-patterns-sdk';
import { getParam } from '@takazudo/zudo-patterns-sdk';
import { createNoise2D, fbm } from '@takazudo/zudo-patterns-sdk';
import { hexToRgb } from '@takazudo/zudo-patterns-sdk';
import { randomizeDefaults } from '@takazudo/zudo-patterns-sdk';
import { setupPatternColors } from '@takazudo/zudo-patterns-sdk/setup';

// Modulation audit (pgen#2185/pgen#2190): all sliders modulatable (expose-all).
// Profiles via heuristic — intensity → stepped (int), scale → stepped (int; A-type
// granularity LABEL but no `granularity` flag, so NOT 'granularity').
// textureType (select) is not a slider → never modulatable.
const paramDefs: ParamDef[] = [
  {
    type: 'select',
    key: 'textureType',
    label: 'Texture Type',
    options: [
      { value: 0, label: 'Noise' },
      { value: 1, label: 'Paper' },
      { value: 2, label: 'Fabric' },
    ],
    defaultValue: 0,
  },
  { type: 'slider', key: 'intensity', label: 'Intensity', min: 5, max: 80, step: 5, defaultValue: 25 },
  { type: 'slider', key: 'scale', label: 'Scale (Granularity)', min: 1, max: 10, step: 1, defaultValue: 3 },
  // Exposed hidden params (pgen#2461): tint strength and fabric weave angle.
  // Tint/blend strength caps per variant (Noise 0.3, Paper 0.2, Fabric 0.25) — exposed as
  // a unified slider that scales the per-variant blend multiplier. seedRandomize:false keeps default.
  { type: 'slider', key: 'tintStrength', label: 'Tint Strength', min: 0, max: 1, step: 0.05, defaultValue: 1, advanced: true },
  // Fabric weave angle (degrees, Fabric variant only). In the original code angle1 = rand()*PI
  // was drawn once per render. Exposing it as a seedRandomized slider (range 0..180 deg).
  { type: 'slider', key: 'weaveAngle', label: 'Weave Angle', min: 0, max: 180, step: 5, defaultValue: 0, advanced: true },
];

/**
 * Texture — subtle noise-based texture patterns.
 * Three variants: Noise (raw grain), Paper (warm low-frequency), Fabric (directional cross-hatch).
 */
// scheme-mode: semantic — bg + texture vein colors from fg pool
export const texture: PatternGenerator = {
  name: 'texture',
  displayName: 'Texture',
  description: 'Subtle noise-based textures — noise grain, paper, or fabric',
  paramDefs,

  generate(ctx: CanvasRenderingContext2D, options: PatternOptions): void {
    const { width, height, rand, colorScheme } = options;
    options = randomizeDefaults(options, paramDefs, rand);
    const noise = createNoise2D(rand);

    const textureType = getParam(options, paramDefs, 'textureType');
    const intensity = getParam(options, paramDefs, 'intensity');
    const scale = getParam(options, paramDefs, 'scale');
    const tintStrength = getParam(options, paramDefs, 'tintStrength');
    // weaveAngle is seedRandomized (rand() consumed in randomizeDefaults); convert to radians.
    const weaveAngleDeg = getParam(options, paramDefs, 'weaveAngle');

    const { bg, fgColors } = setupPatternColors(options);
    const parsedBg = hexToRgb(bg);
    const parsedFg = fgColors.length > 0 ? fgColors.map((c) => hexToRgb(c)) : [parsedBg];


    const imageData = ctx.createImageData(width, height);
    const data = imageData.data;
    const noiseScale = (scale * 0.003);
    // Granularity Root Point (A-type `scale` slider): anchor the noise sample
    // scale about the canvas center instead of the top-left. baseNoiseScale is
    // the scale at the slider's default (3); each variant's effective scale is a
    // fixed multiple of noiseScale, so its base is the same multiple of
    // baseNoiseScale, and the recenter `(coord − c)*s + c*sBase` is a no-op when
    // scale == its default. cx/cy are the canvas center.
    const baseNoiseScale = 3 * 0.003;
    const gcx = width / 2;
    const gcy = height / 2;

    // Adaptive step for performance on large canvases
    const step = Math.max(1, Math.round(Math.min(width, height) / 1200));

    const clamp = (v: number) => Math.max(0, Math.min(255, v));

    // Write a pixel block (step x step) at (px, py) with given RGB
    const writeBlock = (px: number, py: number, r: number, g: number, b: number) => {
      for (let dy = 0; dy < step && py + dy < height; dy++) {
        for (let dx = 0; dx < step && px + dx < width; dx++) {
          const idx = ((py + dy) * width + (px + dx)) * 4;
          data[idx] = r;
          data[idx + 1] = g;
          data[idx + 2] = b;
          data[idx + 3] = 255;
        }
      }
    };

    // Blend bg toward a fg color by amount + blend factor
    const blendColor = (fg: [number, number, number], amount: number, blend: number): [number, number, number] => [
      clamp(parsedBg[0] + amount + (fg[0] - parsedBg[0]) * blend),
      clamp(parsedBg[1] + amount + (fg[1] - parsedBg[1]) * blend),
      clamp(parsedBg[2] + amount + (fg[2] - parsedBg[2]) * blend),
    ];

    if (textureType === 0) {
      // Noise: raw grain texture
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          const n = fbm(
            noise,
            (x - gcx) * noiseScale + gcx * baseNoiseScale,
            (y - gcy) * noiseScale + gcy * baseNoiseScale,
            4,
            2,
            0.5,
          );
          const [r, g, b] = blendColor(parsedFg[0], n * intensity, (n + 1) / 2 * 0.3 * tintStrength);
          writeBlock(x, y, r, g, b);
        }
      }
    } else if (textureType === 1) {
      // Paper: low-frequency noise with warm color tinting
      const paperScale = noiseScale * 0.5;
      const paperBase = baseNoiseScale * 0.5;
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          const n1 = fbm(
            noise,
            (x - gcx) * paperScale + gcx * paperBase,
            (y - gcy) * paperScale + gcy * paperBase,
            3,
            2,
            0.6,
          );
          const n2 = fbm(
            noise,
            (x - gcx) * paperScale * 3 + gcx * paperBase * 3 + 100,
            (y - gcy) * paperScale * 3 + gcy * paperBase * 3 + 100,
            2,
            2,
            0.5,
          );
          const combined = n1 * 0.7 + n2 * 0.3;
          const [r, g, b] = blendColor(parsedFg[0], combined * intensity, (n1 + 1) / 2 * 0.2 * tintStrength);
          writeBlock(x, y, r, g, b);
        }
      }
    } else {
      // Fabric: directional noise with cross-hatching effect
      // weaveAngle is the seedRandomized param (0..180 deg). The original used rand()*PI;
      // now the param value (already set by randomizeDefaults) drives angle1.
      const fabricScale = noiseScale * 0.8;
      const fabricBase = baseNoiseScale * 0.8;
      const angle1 = (weaveAngleDeg * Math.PI) / 180;
      // angle2 deviates from perpendicular by a small seeded jitter (original: (rand()-0.5)*0.3).
      const angle2 = angle1 + Math.PI / 2 + (rand() - 0.5) * 0.3;
      const cos1 = Math.cos(angle1);
      const sin1 = Math.sin(angle1);
      const cos2 = Math.cos(angle2);
      const sin2 = Math.sin(angle2);

      // Center the projected sample axes too (Granularity Root Point): recenter
      // each projection about the projected canvas center before the scale fold.
      const projC1 = gcx * cos1 + gcy * sin1;
      const projC2 = gcx * cos2 + gcy * sin2;
      for (let y = 0; y < height; y += step) {
        for (let x = 0; x < width; x += step) {
          const proj1 = x * cos1 + y * sin1;
          const proj2 = x * cos2 + y * sin2;
          const n1 = fbm(
            noise,
            (proj1 - projC1) * fabricScale + projC1 * fabricBase,
            (y - gcy) * fabricScale * 0.2 + gcy * fabricBase * 0.2,
            3,
            2,
            0.5,
          );
          const n2 = fbm(
            noise,
            (x - gcx) * fabricScale * 0.2 + gcx * fabricBase * 0.2,
            (proj2 - projC2) * fabricScale + projC2 * fabricBase,
            3,
            2,
            0.5,
          );
          const combined = (n1 + n2) * 0.5;
          const colorIdx = (n1 - n2 + 1) / 2 > 0.5 ? 0 : Math.min(1, parsedFg.length - 1);
          const [r, g, b] = blendColor(parsedFg[colorIdx], combined * intensity, Math.abs(combined) * 0.25 * tintStrength);
          writeBlock(x, y, r, g, b);
        }
      }
    }

    ctx.putImageData(imageData, 0, 0);
  },
};
