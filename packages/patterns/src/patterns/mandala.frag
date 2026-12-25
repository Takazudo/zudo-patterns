// =============================================================================
//   mandala — blooming radial mandala (GLSL Animated Patterns pgen#2544)
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord();
//   `helpers2` provides rot2()/toPolar() (not strictly required here, available).
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_bloomPhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_bloomPhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output must match
//     the CPU generate() output. Both paths use the same hard motif > 0.5
//     thresholding into a palette bucket — no mix() in the static branch.
//
//   Pattern-specific uniforms (bound JS-side by buildUniforms() in mandala.ts).
//   Uniform list MUST match the return value of buildUniforms() in the .ts.

// N-fold radial symmetry — number of repeated wedges (granularity folded in).
uniform float u_symmetry;

// Number of concentric rings the radius is banded into (granularity folded in).
uniform float u_rings;

// Already-modulated bloom phase (resolveModulatedParams ran host-side).
// Neutral = 0 → static output matching CPU generate() at bloomPhase=0. Scales
// the petal motifs (bloom) and slowly rotates the mandala. NO time math.
uniform float u_bloomPhase;

const float MANDALA_TWO_PI = 6.28318530717958647692;

// Wrap an angle into a single N-fold wedge, mirrored about the wedge centre so
// petals are bilaterally symmetric. Mirrors the CPU wrapWedge() exactly.
float wrapWedge(float angle, float wedge) {
  float a = mod(angle, MANDALA_TWO_PI);   // mod() result is >= 0 for positive divisor
  float w = mod(a, wedge);
  return abs(w - wedge * 0.5);
}

void main() {
  // patternFragCoord() (lib/transform.glsl) returns pixel-space coordinates
  // after applying the layer's pattern-param transform.
  vec2 fragCoord = patternFragCoord();

  // Centre + radius normalisation — mirrors CPU generate().
  vec2 center = u_resolution * 0.5;
  float minDim = min(u_resolution.x, u_resolution.y);
  float maxR = minDim * 0.48;

  vec2 d = fragCoord - center;
  float radius = length(d);
  // Slow rotation: bloomPhase turns the whole mandala gently.
  float rot = u_bloomPhase * 0.15;
  float angle = atan(d.y, d.x) + rot;

  float wedge = MANDALA_TWO_PI / max(1.0, u_symmetry);
  // Bloom scale: motifs grow/shrink with sin(bloomPhase). At bloomPhase=0 → 1.
  float bloom = 1.0 + 0.35 * sin(u_bloomPhase);

  float rNorm = radius / maxR;

  // Default to background (bucket 0).
  int bucket = 0;
  float motif = 0.0;
  float ringFloat = 0.0;

  if (rNorm <= 1.0) {
    float ringF = rNorm * u_rings;
    float ringIdx = floor(ringF);
    ringFloat = ringIdx;
    float ringFrac = ringF - ringIdx;

    float wedgeCoord = wrapWedge(angle, wedge);
    float aNorm = wedgeCoord / (wedge * 0.5 + 1e-6);

    float petalRadial = 1.0 - abs(ringFrac - 0.5) * 2.0; // 0 at edges, 1 mid
    float petalAngular = 1.0 - aNorm;                    // 1 at wedge centre
    motif = petalRadial * petalAngular * bloom;

    if (motif > 0.5) {
      // Foreground petal — color cycles per ring through palette[1..7].
      // Use integer modulo (not float mod()) so this byte-matches the CPU
      // `ringIdx % (PALETTE_SIZE-1)`: floor()→ringIdx is integer-valued, but
      // GLSL mod() returns a float that int() truncation could nudge below an
      // integer boundary (e.g. mod(6.0,7.0)=5.9999997 → 5). int() first.
      int ringI = int(ringFloat);
      int period = PALETTE_SIZE - 1;
      bucket = (ringI - period * (ringI / period)) + 1;
    }
  }

  // §6 u_modActive gate: static output uses the hard motif > 0.5 threshold
  // (byte-stable vs CPU); modulated output may soften the petal edge with a
  // smooth mix toward the petal color for less aliasing during animation.
  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard bucket, must match CPU generate() exactly.
    bucket = clamp(bucket, 0, PALETTE_SIZE - 1);
    rgb = paletteRGB(bucket);
  } else {
    // Animated branch — smooth the petal edge for a softer bloom. Outside the
    // disc stays background; inside, blend bg→petal color across the threshold.
    vec3 bg = paletteRGB(0);
    if (rNorm > 1.0) {
      rgb = bg;
    } else {
      int ringI = int(ringFloat);
      int period = PALETTE_SIZE - 1;
      int petalColor = (ringI - period * (ringI / period)) + 1;
      petalColor = clamp(petalColor, 0, PALETTE_SIZE - 1);
      float edge = smoothstep(0.4, 0.6, motif);
      rgb = mix(bg, paletteRGB(petalColor), edge);
    }
  }

  outColor = vec4(rgb, 1.0);
}
