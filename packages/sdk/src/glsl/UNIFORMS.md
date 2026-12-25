# GPU pattern shader — uniform contract

> Authoritative source for the standard uniforms every GPU pattern shader
> in this project consumes. Keep in sync with `lib/uniforms.glsl`. If you
> change one, change the other.

## Standard uniforms (always bound)

| Uniform        | Type         | Meaning                                                                |
| -------------- | ------------ | ---------------------------------------------------------------------- |
| `u_resolution` | `vec2`       | Canvas size in **pixels** (already DPR-multiplied by `useGpuCanvas`).  |
| `u_timeSec`    | `float`      | Animation playhead in **seconds**.                                     |
| `u_seed`       | `float`      | Deterministic seed in `[0, 1)`. Mix into `hash21` / `iqint1` inputs.   |
| `u_palette`    | `float[24]`  | 8 colors × 3 channels (R, G, B), in **sRGB**, indexed via `paletteRGB(int)`. |
| `u_modActive`  | `float`      | Param Modulation (pgen#2051): `1.0` when this layer has an active modulation, else `0.0`. Per-render-tick layer flag. Wave 5 gates palette smoothing on it; when `0.0` output stays byte-identical to the static render. Static shaders ignore it. |

The vertex shader (provided by `packages/gpu-runtime`) outputs:

| Varying | Type   | Meaning                                                                 |
| ------- | ------ | ----------------------------------------------------------------------- |
| `v_uv`  | `vec2` | `0..1` UV across the fullscreen quad. Use this for pattern-space coords. |

The fragment shader writes:

| Output     | Type   | Meaning                                                              |
| ---------- | ------ | -------------------------------------------------------------------- |
| `outColor` | `vec4` | Final color. **Straight (non-premultiplied) RGBA**, sRGB, alpha 1.0. |

## Color-space policy — sRGB

`u_palette` is **sRGB**. `outColor` is **sRGB**. The choice is deliberate:

- The CPU pattern pipeline reads colors from hex strings (`"#a1b2c3"`) and
  treats them as sRGB when writing to a `<canvas>`. The GPU pipeline
  preserves that convention so visual output matches the CPU baseline
  pattern-for-pattern, palette-for-palette.
- The runtime binds the WebGL2 default framebuffer (no `SRGB8_ALPHA8`
  attachment), and the browser composites the canvas as sRGB. Matching
  `outColor` to that convention yields the same on-screen pixels as
  Canvas2D for any flat-color pattern.

### When to convert to linear

Only when the math the shader does is gamma-sensitive — i.e. the wrong
result would be visible to the eye:

- Lighting / lit shapes
- Multi-octave noise blending where bands or mid-tone muddiness appear
- Bloom / glow / additive accumulation
- Mixing more than two palette entries with `mix()` and the result looks
  too dark in the middle

In those cases the canonical pattern is:

```glsl
vec3 a = srgbToLinear(paletteRGB(0));
vec3 b = srgbToLinear(paletteRGB(1));
vec3 mixed = mix(a, b, t);          // do the math in linear space
outColor = vec4(linearToSrgb(mixed), 1.0);
```

For a flat-color shader (a tile pattern, a stripe pattern, anything that
just `outColor = vec4(paletteRGB(idx), 1.0)`), no conversion is needed.

## Output alpha policy — straight

`outColor.a` is always `1.0` for opaque patterns. Straight (not
premultiplied) RGBA. The runtime does **not** enable `gl.BLEND`, so this
is academic for now — but documenting it locks the convention so adding
transparent overlays later doesn't silently re-interpret existing
patterns.

## Adding a new uniform

If a pattern needs a uniform beyond this standard set, declare it in the
pattern's own `.frag` file (after the lib chunks) and bind it from the
dispatcher / runtime. Do **not** add to `lib/uniforms.glsl` unless the
uniform is genuinely universal — that file is the contract every future
pattern depends on, and bloating it breaks compile time and the WebGL2
uniform-count budget.
