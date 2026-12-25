# Animated pattern contract

An animated pattern follows [pattern-spec.md](pattern-spec.md) and adds the rules below. How to write one is in [animated-glsl-pattern-authoring.md](animated-glsl-pattern-authoring.md).

## The extra fields

| Field | Rule |
|---|---|
| `animatable` | Required. `defaultDurationMs` (4000), `defaultFps` (30), `loopable` (true) |
| `perfScore` | Required. An estimate of the cost, see below |
| `defaultModulations` | Moves one or more controls over time, see [param-modulation.md](param-modulation.md) |
| `gpu` | The shader version. A new animated pattern has one |
| `generate()` | Always required. It draws the still picture and is used where WebGL2 is missing |

`gpu` has three parts:

- `loadFragSource` loads the `.frag` file with a dynamic import, so shaders stay out of the main bundle
- `programName` equals `name`
- `buildUniforms(options)` returns the pattern's own uniforms

## Motion

- Motion comes from a control that `defaultModulations` moves, or from `timeSec` in older patterns. It never comes from drawing more random numbers: shapes and positions are the same in every frame.
- Without `timeSec` and without modulation, the pattern draws its still picture.
- With `loopable: true`, the picture at the end of the duration equals the first one. Everything that moves goes through a whole number of cycles, or scrolls by a whole number of tiles.

## Both versions show the same pattern

- Same seed, colours and controls give the same pattern on the canvas and in the shader. Small differences from rounding are fine, a different arrangement is not.
- Every control works in both. A new control needs a uniform in the same change.
- Granularity is used in `generate()` and in `buildUniforms()`. A guard checks that both mention it.
- The still branch of the shader, `u_modActive == 0.0`, uses the same steps as `generate()`: hard colour borders with `floor()`, no blending.
- Where a difference cannot be avoided, a comment in the head of the `.frag` file names it.

## perfScore

```ts
// Estimated
perfScore: { reference: { isolated_p75_ms: 1.5, composite_4_p75_ms: 3 }, tier: 'low' },
```

| Tier | `isolated_p75_ms` | Typical shader |
|---|---|---|
| `low` | under 5 | waves, grids, plain arithmetic |
| `medium` | 5 to under 12 | layered noise with 4 to 6 octaves, one Voronoi pass, one warp |
| `high` | 12 and more | long loops, several Voronoi passes, 8 or more octaves |

The tier must fit the number. An app uses it to decide how many animated layers it shows at once, so do not guess too low.

## What is checked

- the registry refuses a shader without `generate()`, an animated pattern without `perfScore`, and a second pattern with the same name
- `pnpm guards` checks granularity, controls and motion in the source, and reserved words in shaders
- `pnpm check:shaders` compiles every shader with WebGL2, after `pnpm build`
- the tests compare controls with uniforms and draw every pattern at two sizes
