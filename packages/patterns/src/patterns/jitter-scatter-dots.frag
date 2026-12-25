// =============================================================================
//   jitter-scatter-dots — scattered dots shivering on Lissajous paths (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_jitterPhase.
//
//   CPU/GPU PARITY is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed.
//   The u_modActive == 0.0 static branch holds dots at jitterPhase=0.
//
//   Uniform list MUST match buildUniforms() in jitter-scatter-dots.ts 1:1.

uniform float u_gridDim;      // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;    // dot radius as fraction of cell
uniform float u_jitterAmount; // jitter amplitude as fraction of cell
uniform float u_freqSpread;   // max per-dot Lissajous frequency multiplier
uniform float u_jitterPhase;  // host-resolved jitter phase, neutral = 0

const float JSD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;
  float dotPx = u_dotRadius * cell;
  float jitterPx = u_jitterAmount * cell;

  vec2 baseCell = floor(fragCoord / cell);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  for (int j = -1; j <= 1; j++) {
    for (int i = -1; i <= 1; i++) {
      vec2 cell2 = baseCell + vec2(float(i), float(j));
      vec2 seedCell = cell2 + vec2(u_seed * 1234.5, u_seed * 5678.9);
      vec2 hPos = hash22(seedCell);
      vec2 hAttr = hash22(seedCell + vec2(17.3, 4.1));
      vec2 hFreq = hash22(seedCell + vec2(31.1, 12.7));

      float ho = hAttr.x;
      float hc = hAttr.y;
      float fx = 1.0 + floor(hFreq.x * u_freqSpread);
      float fy = 1.0 + floor(hFreq.y * u_freqSpread);

      vec2 home = (cell2 + hPos) * cell;
      vec2 jitter;
      if (u_modActive == 0.0) {
        // Static branch — jitterPhase=0 (matches CPU static frame).
        jitter = vec2(cos(ho * JSD_TWO_PI), sin(ho * JSD_TWO_PI)) * jitterPx;
      } else {
        jitter = vec2(
          cos(u_jitterPhase * fx + ho * JSD_TWO_PI),
          sin(u_jitterPhase * fy + ho * JSD_TWO_PI)
        ) * jitterPx;
      }
      vec2 dotPos = home + jitter;
      float dist = length(fragCoord - dotPos) / dotPx;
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
