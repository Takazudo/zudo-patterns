---
title: Animation and shaders
description: Match the loop, controls and palette across Canvas 2D and WebGL2.
---

## Play one loop

The collection's [animation contract](https://github.com/Takazudo/zudo-patterns/blob/main/docs/animated-pattern-contract.md) sets `animatable` to a 4000 ms default duration, 30 fps and `loopable: true`. At these settings render frames 0 through 119 with `frameIndex` and `timeSec = frameIndex / 30`. Compare frame 120 with frame 0 to check the seam. Leave the duplicate endpoint out of playback.

Recreate the seed stream each frame. Keep positions stable and move a control. Some older patterns read `timeSec` directly. Omit time and modulation for the still picture.

## Modulate a slider

The host evaluates `defaultModulations` each frame and passes the result through `params`. Use a slider key for both the record entry and its `paramKey`. For example, give a phase slider a symmetric range and default 0 so `getStaticParamKeys` keeps it centred across seeds.

```ts
defaultModulations: {
  phase: {
    paramKey: 'phase', enabled: true,
    sources: [{ kind: 'lfo', waveform: 'sine', rate: 1, phase: 0 }],
    depths: [4],
  },
},
```

The SDK resolves each slider in two stages.

1. [`evaluateParamAtTime`](https://github.com/Takazudo/zudo-patterns/blob/main/packages/sdk/src/param-modulation.ts) adds each source value times its depth to the resting value and clamps the sum to the slider range. This calculation preserves fractional values.
2. `resolveModulatedParams` applies the [slider profile](https://github.com/Takazudo/zudo-patterns/blob/main/packages/sdk/src/modulation-profile.ts). It snaps `stepped` and `structural` values to the nearest step measured from `min`. A `smooth` value stays continuous unless the host includes the key in `steppedParams`. A `granularity` profile stays continuous even with that override.

For example, one eighth of the way through the loop, the sine above adds about 2.828427. With a centre of zero and enough range, a smooth phase slider keeps that value. A structural column count or stepped angle with unit steps and an integer minimum resolves to 3.

Combine up to three sources. Choose an oscillator (`lfo`), looping noise (`noise`), an attack/release envelope (`arEnv`) or a one-shot rise (`ramp`). A ramp waits at the base, rises along a cubic Bézier curve, holds at the top and snaps back to the base. Its `delay`, `ramp` and `stay` are fractions of the loop. Optional `steps` divide the rise into stages before the slider profile is applied.

Check abrupt resets for visible jumps. Use integer oscillator cycles per loop. A sawtooth at depth 4 jumps by 8 units, so the picture must repeat over that distance. Avoid default granularity motion because it can require a full CPU redraw.

## Cost and fallback

Set `perfScore.reference` with isolated and four-layer 75th percentile times in milliseconds (`isolated_p75_ms`, `composite_4_p75_ms`). Mark estimates. The isolated value sets `tier` to low below 5, medium from 5 to below 12 and high from 12. These estimates help hosts limit layers. Measure playback on your target device.

Every generator has a Canvas 2D implementation, including when WebGL2 is unavailable. New animated entries also provide `gpu`. Match `programName` to the slug and dynamically import the fragment shader in `loadFragSource`. In `buildUniforms(options)`, use `getParam` on the host's resolved controls, including granularity. Do not randomize again.

## Shader inputs

Use the supplied `patternFragCoord()` for top-left coordinates. The host binds pixel resolution, seconds and normalized seed through `u_resolution`, `u_timeSec` and `u_seed`. Read eight sRGB slots via `paletteRGB(i)`. Replay the foreground shuffle for cyclic patterns, including the noise setup if `cyclicReplay` is `noise2d`. Write opaque colour to `outColor`.

At `u_modActive == 0.0`, match the still canvas with discrete colour boundaries. Allow small rounding differences and document unavoidable discrepancies in the shader. Compare the layout and vary every control on both paths.

[Modulation sources](https://github.com/Takazudo/zudo-patterns/blob/main/docs/param-modulation.md) · [Shader example](https://github.com/Takazudo/zudo-patterns/blob/main/docs/animated-glsl-pattern-authoring.md) · [Uniform contract](https://github.com/Takazudo/zudo-patterns/blob/main/packages/sdk/src/glsl/UNIFORMS.md)

[Return to the pattern viewer](https://zudo-patterns.zudolab.dev/)
