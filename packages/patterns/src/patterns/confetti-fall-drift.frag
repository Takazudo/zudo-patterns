// =============================================================================
//   confetti-fall-drift — confetti dots cascading downward (animated)
//   Dots & Spots family, animated batch basic-143 (pgen#2940)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord();
//   `hash` provides hash22().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_fallPhase.
//
//   CPU/GPU PARITY is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed.
//   The u_modActive == 0.0 static branch holds confetti at fallPhase=0.
//
//   Uniform list MUST match buildUniforms() in confetti-fall-drift.ts 1:1.

uniform float u_gridDim;     // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;   // dot radius as fraction of lattice cell
uniform float u_swayAmount;  // horizontal sway amplitude (fraction of cell)
uniform float u_speedSpread; // spread of per-dot fall speed
uniform float u_fallPhase;   // host-resolved fall phase, neutral = 0

const float CFD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;
  float dotPx = u_dotRadius * cell;

  vec2 baseCell = floor(fragCoord / cell);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell2 = baseCell + vec2(float(i), float(j));
      vec2 seedCell = cell2 + vec2(u_seed * 1234.5, u_seed * 5678.9);
      vec2 hA = hash22(seedCell);
      vec2 hB = hash22(seedCell + vec2(17.3, 4.1));

      float hx = hA.x;
      float ho = hA.y;
      float hs = hB.x;
      float hc = hB.y;

      float speed = 1.0 + u_speedSpread * (hs - 0.5) * 2.0;

      float frac;
      if (u_modActive == 0.0) {
        // Static branch — fallPhase=0 descent (matches CPU static frame).
        frac = fract(hx);
      } else {
        frac = fract(fract(u_fallPhase * speed + hx) + 1.0);
      }

      float dotX = (cell2.x + 0.5 + cos((frac + ho) * CFD_TWO_PI) * u_swayAmount) * cell;
      float dotY = (cell2.y + frac) * cell;
      vec2 d = fragCoord - vec2(dotX, dotY);
      float dist = length(d) / dotPx;
      if (dist < 1.0) {
        int ci = int(hc * 7.0) + 1;
        ci = clamp(ci, 1, PALETTE_SIZE - 1);
        vec3 fg = paletteRGB(ci);
        float disc = 1.0 - dist * dist;
        rgb = mix(bg, fg, disc);
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
