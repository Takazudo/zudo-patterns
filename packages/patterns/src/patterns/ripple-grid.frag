// =============================================================================
//   ripple-grid — interfering ripple emitters on a regular lattice
//   GLSL Animated Patterns epic pgen#2522
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette) — DO NOT redeclare.
//   The `transform` chunk provides patternFragCoord() for pixel-space coordinates.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor
//     u_modActive (0.0/1.0 — gates palette smoothing, see §6 of authoring guide)
//   u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER.
//     Motion comes entirely from the host-resolved u_ripplePhase uniform.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_ripplePhase already holds the per-frame value.
//     Never reference u_timeSec for motion.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation) the GPU output matches the
//     CPU generate() output. Both paths place emitters on the SAME regular
//     GRID_DIM x GRID_DIM lattice (cell centres), sum sin(dist*freq - phase),
//     normalize the same way, and hard-bucket via floor() — no mix() in the
//     static branch. (The CPU path block-fills with an adaptive step, so exact
//     per-pixel parity holds at step=1 — i.e. canvases up to ~1800px, which
//     covers the contract sizes and OGP; larger sizes match the wave-interference
//     house convention.)
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   ripple-grid.ts. Uniform list MUST match the return value of buildUniforms().

// Maximum emitter-grid dimension supported by this shader. The total emitter
// count is MAX_GRID_DIM^2, so this bounds the inner loop at compile time.
// Must be >= the GRID_DIM constant in ripple-grid.ts (4 → 16 emitters).
const int MAX_GRID_DIM = 4;

// Emitter-grid dimension (emitters per axis), bound as float; converted to int
// on use. Always an integer in [1, MAX_GRID_DIM].
uniform float u_gridDim;

// Effective ripple frequency after granularity fold (= rippleFreq * granularity).
uniform float u_rippleFreq;

// Already-modulated global ripple phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at ripplePhase=0. The
// shader contains NO time math.
uniform float u_ripplePhase;

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform (translate/rotate/
  // skew/crop). Use this rather than v_uv * u_resolution for correct transform.
  vec2 fragCoord = patternFragCoord();

  int gridDim = int(u_gridDim);
  // Guard against a degenerate 0 dimension (silently-zero uniform).
  if (gridDim < 1) gridDim = 1;
  float gridDimF = float(gridDim);

  // Sum each emitter's expanding concentric ripple. Emitters sit at the centre
  // of each cell on a regular gridDim x gridDim lattice — mirrors the CPU loop:
  //   ex = ((gx + 0.5) / gridDim) * width
  //   ey = ((gy + 0.5) / gridDim) * height
  //   sum += sin(dist * rippleFreq - ripplePhase)
  float sum = 0.0;
  float emitterCount = 0.0;

  for (int gy = 0; gy < MAX_GRID_DIM; gy++) {
    if (gy >= gridDim) break;
    for (int gx = 0; gx < MAX_GRID_DIM; gx++) {
      if (gx >= gridDim) break;

      float ex = ((float(gx) + 0.5) / gridDimF) * u_resolution.x;
      float ey = ((float(gy) + 0.5) / gridDimF) * u_resolution.y;

      float dx = fragCoord.x - ex;
      float dy = fragCoord.y - ey;
      float dist = sqrt(dx * dx + dy * dy);

      sum += sin(dist * u_rippleFreq - u_ripplePhase);
      emitterCount += 1.0;
    }
  }

  // Normalize the summed amplitude to [0, 1] — mirrors CPU:
  // (sum / emitterCount + 1) / 2.
  float normalized = emitterCount > 0.0
      ? (sum / emitterCount + 1.0) * 0.5
      : 0.5;

  // Map to palette index — 8 colors (indices 0..7).
  // §6 u_modActive gate: static output uses hard floor() (byte-stable vs CPU);
  // modulated output may interpolate between adjacent palette buckets for a
  // smoother shimmer.
  float f = normalized * float(PALETTE_SIZE - 1);
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    int colorIdx = clamp(int(floor(f)), 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(colorIdx);
  } else {
    // Animated branch — smooth mix between adjacent palette buckets.
    int i0 = clamp(int(floor(f)), 0, PALETTE_SIZE - 1);
    int i1 = clamp(i0 + 1, 0, PALETTE_SIZE - 1);
    rgb = mix(paletteRGB(i0), paletteRGB(i1), fract(f));
  }

  outColor = vec4(rgb, 1.0);
}
