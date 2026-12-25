// =============================================================================
//   STANDARD UNIFORM CONTRACT for GPU pattern fragment shaders
// =============================================================================
//
//   Every pattern fragment shader in this project consumes the uniforms
//   declared below. The dispatcher (sub-task 1.6) and the runtime
//   (sub-task 1.2 / 1.3) bind these by name on every render. Pattern
//   authors MUST NOT redeclare them — just reference them.
//
//   u_resolution
//     Canvas size in PIXELS (already DPR-multiplied by useGpuCanvas).
//     If you need 0..1 normalized coords, prefer v_uv from the vertex
//     shader; only use u_resolution for aspect-correction or pixel-snap.
//
//   u_timeSec
//     Animation playhead in SECONDS. Monotonically increasing for live
//     playback; for export / capture-frame mode it is set explicitly to
//     `frameIndex / fps`. Use `mod(u_timeSec, period)` for loops.
//
//   u_seed
//     Float in [0, 1). Derived from the pattern's deterministic seed
//     (see packages/sdk/src/seeded-random.ts). Pass into hash21 / iqint1
//     to get a per-seed offset so that `seed -> same point cloud`. Mixing
//     u_seed into the time argument also gives per-seed animation phase.
//
//   u_palette[24]
//     8 colors x 3 channels (R, G, B), packed as flat float[24]. Indexing:
//     palette[i] = vec3(u_palette[i*3+0], u_palette[i*3+1], u_palette[i*3+2]).
//     Use the paletteRGB(int idx) helper from palette.glsl.
//
//     COLOR-SPACE POLICY: u_palette is sRGB (matches CPU patterns, which
//     read hex strings and treat them as sRGB). For visually-correct
//     gamma math (lighting, blending, multi-octave mixing where bands
//     would otherwise show), convert to linear with srgbToLinear() at
//     the start of the shader and back with linearToSrgb() before
//     outColor. For shaders that just paint flat colors, no conversion
//     is needed — output sRGB directly and you'll match the CPU pattern.
//
//   u_modActive
//     Param Modulation epic (pgen#2051, spec §7). Per-render-tick LAYER flag:
//     1.0 when this layer has an active param modulation, else 0.0. Computed
//     once per tick from `hasActiveModulation(...)` (NOT per pixel). Wave 5
//     reads it to GATE palette smoothing — when 0.0, output MUST stay the
//     hard-bucketed floor() that is byte-identical to the pre-epic static
//     render; when 1.0, the shader MAY interpolate between adjacent palette
//     buckets. Static (non-modulated) shaders simply ignore it. Bound on
//     every render by useGpuCanvas; the CPU path receives the boolean
//     equivalent.
//
//   v_uv
//     0..1 UV from the fullscreen-quad vertex shader. Origin at bottom-left
//     by GL convention, but pattern authors should treat it as
//     "pattern-space coords" without worrying about the flip — the vertex
//     shader (sub-task 1.2) is responsible for orienting the quad to match
//     CPU output.
//
//   outColor
//     Final fragment output. STRAIGHT (non-premultiplied) RGBA. The runtime
//     binds the WebGL2 default framebuffer with no alpha blending, so set
//     outColor = vec4(rgb, 1.0). (See UNIFORMS.md for the rationale.)
//
// =============================================================================

uniform vec2  u_resolution;
uniform float u_timeSec;
uniform float u_seed;
uniform float u_palette[24];
uniform float u_modActive;

in  vec2 v_uv;
out vec4 outColor;
