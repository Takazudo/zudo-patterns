# Writing an animated pattern

A new animated pattern is three files in `packages/patterns/src/patterns`:

- `<slug>.ts`, the pattern with its canvas version
- `<slug>.frag`, the shader
- `__tests__/<slug>-animated.test.ts`

Start from the example below, and look at a recent test of an animated pattern for the third file. The rules are in [animated-pattern-contract.md](animated-pattern-contract.md).

## The pattern file

```ts
const paramDefs: ParamDef[] = [
  { type: 'slider', key: 'stripeWidth', label: 'Stripe Width', min: 20, max: 300, step: 10, defaultValue: 80 },
  { type: 'slider', key: 'phase', label: 'Phase', min: -8, max: 8, step: 0.01, defaultValue: 0 },
  granularityParam(),
];

export const slidingStripes: PatternGenerator = {
  name: 'sliding-stripes',
  displayName: 'Sliding Stripes',
  description: 'Stripes that move to the left',
  paramDefs,
  defaultModulations: {
    phase: {
      paramKey: 'phase',
      enabled: true,
      sources: [{ kind: 'lfo', waveform: 'sawtooth', rate: 1, phase: 0 }],
      depths: [4],
    },
  },
  animatable: { defaultDurationMs: 4000, defaultFps: 30, loopable: true },
  // Estimated
  perfScore: { reference: { isolated_p75_ms: 0.4, composite_4_p75_ms: 0.8 }, tier: 'low' },
  gpu: {
    loadFragSource: () => import('./sliding-stripes.frag?raw').then((module) => module.default),
    programName: 'sliding-stripes',
    buildUniforms(options) {
      const granularity = getParam(options, paramDefs, 'granularity');
      return {
        u_stripeWidth: getParam(options, paramDefs, 'stripeWidth') / granularity,
        u_phase: getParam(options, paramDefs, 'phase'),
      };
    },
  },
  generate(ctx, options) {
    // the same picture on the canvas, also with stripeWidth / granularity
  },
};
```

- The **phase** control carries the motion. Its default is 0 and its range is symmetric, `min === -max`. That shape tells the SDK not to randomize it, so every seed starts at rest.
- A sawtooth runs from −depth to +depth, so it moves by `2 * depth` in one loop. The phase counts stripes here, not pixels, so the move is always 8 stripes, one full cycle of the 8 colours, whatever width the seed chose. For a sine, any depth loops.
- `buildUniforms()` reads values with `getParam()`. It does not call `randomizeDefaults()`: the app has put the settings of the seed into `options.params` already, and `rand` is empty there.
- `generate()` of a pattern with a shader usually reads its controls the same way, so both versions see the same values.

## The shader file

The app puts the shader library in front of your file. Do not declare these again:

| Name | What it is |
|---|---|
| `u_resolution` | size in pixels |
| `u_seed` | a number from 0 to 1 for the seed |
| `paletteRGB(i)`, `PALETTE_SIZE` | the 8 colours, sRGB |
| `u_modActive` | 1.0 while something moves, 0.0 for the still picture |
| `patternFragCoord()` | the pixel position, origin at the top left as on a canvas, with the user's move, turn and crop |
| `outColor` | write `vec4(rgb, 1.0)` here |
| `hash11`, `hash21`, `hash22`, `hash33` | random numbers from a position |
| `simplexNoise2D`, `fbm`, `valueNoise`, `curlNoise`, `voronoiF1F2` | noise and cells |
| `toPolar`, `fromPolar`, `smin`, `hsv2rgb`, `rgb2hsv`, `srgbToLinear`, `linearToSrgb` | helpers |

```glsl
// No u_timeSec here: the app works out u_phase for every frame.
uniform float u_stripeWidth;
uniform float u_phase;

void main() {
  float f = patternFragCoord().x / u_stripeWidth + u_phase;
  int a = int(mod(floor(f), float(PALETTE_SIZE)));
  vec3 rgb = paletteRGB(a);
  if (u_modActive != 0.0) {
    int b = int(mod(floor(f) + 1.0, float(PALETTE_SIZE)));
    rgb = mix(rgb, paletteRGB(b), smoothstep(0.98, 1.0, fract(f)));
  }
  outColor = vec4(rgb, 1.0);
}
```

- Use `patternFragCoord()`, not `v_uv * u_resolution`. `v_uv` starts at the bottom left.
- Do not calculate with `u_timeSec`. The app has worked out the moving value before the shader runs. Say so in a comment as above: a guard looks for `timeSec` or `frameIndex` in every animated pattern.
- Declare the uniforms in the order in which `buildUniforms()` returns them. Each one in the file must be returned, or it is silently 0.
- One pass only. There is no second texture to draw into.
- For hashes and noise that match on the canvas side, use `@takazudo/zudo-patterns-sdk/gpu-parity`. `createNoise2D` of the SDK gives other numbers than `simplexNoise2D`.
- GLSL reserves more words than you expect, such as `sample`, `patch`, `filter` and `active`. A guard finds them.

## The test file

1. `defaultModulations` moves the phase control, whose default is 0, with a whole `rate`.
2. The shader declares the phase uniform, has a `u_modActive == 0.0` or `!= 0.0` branch, and does not use `u_timeSec` outside comments.
3. `generate()` draws something at 1280×600 and at 400×400.
4. Granularity 1 and 2 give different pictures.
5. The picture at the end of the loop equals the first one.

## Look at it

`pnpm lab <slug>` shows the canvas version and the shader version. `pnpm build && pnpm check:shaders` compiles all shaders as CI does.
