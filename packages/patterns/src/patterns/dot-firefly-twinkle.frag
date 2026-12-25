// =============================================================================
//   dot-firefly-twinkle — scattered dot field twinkling out of phase (animated)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_twinklePhase.
//
//   CPU/GPU PARITY is STRUCTURAL: CPU uses a sine hash, GPU uses highp hash22()
//   + folds u_seed. The u_modActive == 0.0 static branch holds each dot at its
//   wavePhase=0 brightness (matches CPU static frame).
//
//   Uniform list MUST match buildUniforms() in dot-firefly-twinkle.ts 1:1.

uniform float u_gridDim;       // dots per shorter side = round(BASE * granularity)
uniform float u_dotRadius;     // dot radius as fraction of lattice cell
uniform float u_dimFloor;      // minimum brightness floor
uniform float u_twinkleDepth;  // twinkle contrast amount
uniform float u_twinklePhase;  // host-resolved twinkle phase, neutral = 0

const float DFT_TWO_PI = 6.28318530717958647692;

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
      vec2 hPos = hash22(seedCell);
      vec2 hAttr = hash22(seedCell + vec2(17.3, 4.1));

      vec2 dotPos = (cell2 + hPos) * cell;
      vec2 d = fragCoord - dotPos;
      float dist = length(d) / dotPx;
      if (dist < 1.0) {
        float offset = hAttr.x * DFT_TWO_PI;
        float wave;
        if (u_modActive == 0.0) {
          // Static branch — twinklePhase=0 brightness (matches CPU static frame).
          wave = (cos(offset) + 1.0) * 0.5;
        } else {
          wave = (cos(u_twinklePhase + offset) + 1.0) * 0.5;
        }
        float bright = u_dimFloor + (1.0 - u_dimFloor) *
          (1.0 - u_twinkleDepth + u_twinkleDepth * wave);
        int ci = int(hAttr.y * 7.0) + 1;
        ci = clamp(ci, 1, PALETTE_SIZE - 1);
        vec3 fg = paletteRGB(ci);
        float disc = 1.0 - dist * dist;
        float lit = disc * bright;
        rgb = mix(bg, fg, lit);
      }
    }
  }

  outColor = vec4(rgb, 1.0);
}
