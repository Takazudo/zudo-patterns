// =============================================================================
//   orbit-cluster-swirl — dots orbiting lattice cluster centers (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_orbitPhase.
//
//   CPU/GPU PARITY is STRUCTURAL: CPU sine hash, GPU highp hash22() + u_seed.
//   The u_modActive == 0.0 static branch holds satellites at orbitPhase=0.
//
//   Uniform list MUST match buildUniforms() in orbit-cluster-swirl.ts 1:1.

uniform float u_gridDim;        // clusters per shorter side = round(BASE * granularity)
uniform float u_dotRadius;      // satellite dot radius as fraction of cell
uniform float u_orbitRadius;    // orbit radius as fraction of cell
uniform float u_coreBrightness; // cluster core dot brightness
uniform float u_orbitPhase;     // host-resolved orbit phase, neutral = 0

const float OCS_TWO_PI = 6.28318530717958647692;
const int OCS_SATELLITES = 5;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);

  float cell = minDim / u_gridDim;
  float dotPx = u_dotRadius * cell;
  float orbitPx = u_orbitRadius * cell;

  vec2 baseCell = floor(fragCoord / cell);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  for (int cj = -1; cj <= 1; cj++) {
    for (int ci = -1; ci <= 1; ci++) {
      vec2 cell2 = baseCell + vec2(float(ci), float(cj));
      vec2 seedCell = cell2 + vec2(u_seed * 1234.5, u_seed * 5678.9);
      vec2 hA = hash22(seedCell);
      float ho = hA.x;
      float hc = hA.y;
      float spin = hash22(seedCell + vec2(11.7, 3.3)).x > 0.5 ? 1.0 : -1.0;

      vec2 center = (cell2 + 0.5) * cell;
      float cdist = length(fragCoord - center) / dotPx;

      int colorIdx = int(hc * 7.0) + 1;
      colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);
      vec3 fg = paletteRGB(colorIdx);

      if (cdist < 1.0) {
        float disc = (1.0 - cdist * cdist) * u_coreBrightness;
        rgb = mix(bg, fg, disc);
      }

      for (int s = 0; s < OCS_SATELLITES; s++) {
        float base = (float(s) / float(OCS_SATELLITES)) * OCS_TWO_PI + ho * OCS_TWO_PI;
        float ang;
        if (u_modActive == 0.0) {
          // Static branch — orbitPhase=0 (matches CPU static frame).
          ang = base;
        } else {
          ang = base + spin * u_orbitPhase;
        }
        vec2 sp = center + vec2(cos(ang), sin(ang)) * orbitPx;
        float sdist = length(fragCoord - sp) / dotPx;
        if (sdist < 1.0) {
          float disc = 1.0 - sdist * sdist;
          rgb = mix(bg, fg, disc);
        }
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
