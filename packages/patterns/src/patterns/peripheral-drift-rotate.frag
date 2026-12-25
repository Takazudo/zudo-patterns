// =============================================================================
//   peripheral-drift-rotate — grid of sawtooth micro-gradients whose orientation rotates
//   Batch 281 — optical-illusions +5 (animated)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `helpers2` chunk provides rot2() (used below).
//
//   Standard uniforms (from lib/uniforms.glsl): u_resolution, u_seed,
//   u_palette[24], v_uv, outColor, u_modActive. u_timeSec is available but MUST
//   NOT be used for motion.
//
//   NO TIME MATH — motion comes from host-resolved u_rotatePhase. The host
//   (use-gpu-canvas) runs resolveModulatedParams BEFORE buildUniforms, so
//   u_rotatePhase already holds the per-frame value.
//
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU output must match the CPU
//   generate() pixel-for-pixel (same projection, same hard step bucketing).
//
//   The peripheral-drift stimulus: each cell carries a 4-step sawtooth luminance
//   micro-gradient (dark → light). When the gradient orientation rotates, the
//   asymmetric luminance steps fool peripheral vision into seeing illusory drift.

// Cell size in pixels = baseCell / granularity (folded host-side).
uniform float u_cell;
// Number of luminance steps across the micro-gradient (kept as a float band count).
uniform float u_steps;
// Host-resolved rotation of the gradient orientation (radians). Neutral = 0 → static. NO time math.
uniform float u_rotatePhase;

void main() {
  vec2 fragCoord = patternFragCoord();

  vec2 cellId = floor(fragCoord / u_cell);
  vec2 local = fract(fragCoord / u_cell) - 0.5;   // [-0.5, 0.5] within cell

  // Per-cell base orientation: a coarse checker of two angles, plus the phase.
  float base = mod(cellId.x + cellId.y, 2.0) * 1.5707963;   // 0 or 90deg
  float ang = base + u_rotatePhase;

  // Project local coords onto the (rotated) gradient axis → sawtooth ramp.
  vec2 axis = vec2(cos(ang), sin(ang));
  float proj = dot(local, axis) + 0.5;            // 0..1 along the gradient
  float stepF = floor(proj * u_steps);            // discrete luminance step
  float bucketF = stepF;

  vec3 rgb;
  if (u_modActive == 0.0) {
    int bucket = int(mod(bucketF, float(PALETTE_SIZE)));
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    int i0 = int(mod(bucketF, float(PALETTE_SIZE)));
    int i1 = int(mod(bucketF + 1.0, float(PALETTE_SIZE)));
    i0 = clamp(i0, 0, PALETTE_SIZE - 1);
    i1 = clamp(i1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(proj * u_steps));
  }

  outColor = vec4(rgb, 1.0);
}
