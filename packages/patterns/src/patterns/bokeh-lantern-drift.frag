// =============================================================================
//   bokeh-lantern-drift — drifting defocused lantern discs (animated)
//   Foundations family, animated batch basic-141 (pgen#2936)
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_driftPhase.
//
//   CPU/GPU PARITY is STRUCTURAL (not bit-exact): CPU uses a sine hash, GPU uses
//   highp iqint1 hash22() + folds the runtime u_seed. The u_modActive == 0.0
//   static branch holds each lantern at home position (matches CPU static frame
//   at u_driftPhase=0).
//
//   Uniform list MUST match buildUniforms() in bokeh-lantern-drift.ts 1:1.

uniform float u_gridDim;      // lanterns per side = round(BASE * granularity)
uniform float u_baseGridDim;  // pre-granularity grid dim, for center anchor
uniform float u_discRadius;   // disc radius in min-dim uv units, / granularity
uniform float u_rimBoost;     // rim brightness boost (defocus look)
uniform float u_swayAmount;   // horizontal sway in min-dim uv units, / granularity
uniform float u_driftPhase;   // host-resolved drift phase, neutral = 0

const float BLD_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  float minDim = min(u_resolution.x, u_resolution.y);
  vec2 uv = fragCoord / u_resolution;
  vec2 aspect = u_resolution / minDim;
  vec2 p = uv * aspect;

  float radius = u_discRadius;
  float sway = u_swayAmount;

  vec3 bg = paletteRGB(0);
  vec3 acc = vec3(0.0);

  // Granularity root point — anchor the lattice about the canvas center.
  vec2 gridAnchor = vec2(0.5 * u_baseGridDim);
  vec2 gridP = (uv - 0.5) * u_gridDim + gridAnchor;
  vec2 baseCell = floor(gridP);

  // Slow upward drift (mirrors CPU): one fractional loop of canvas height.
  float driftY = -fract(u_driftPhase / BLD_TWO_PI) * 0.3 * aspect.y;

  for (int j = -2; j <= 2; j++) {
    for (int i = -2; i <= 2; i++) {
      vec2 cell = baseCell + vec2(float(i), float(j));
      vec2 seedCell = cell + vec2(u_seed * 1234.5, u_seed * 5678.9);
      vec2 hPos = hash22(seedCell);
      vec2 hAttr = hash22(seedCell + vec2(17.3, 4.1));

      vec2 homeUV = (cell + hPos - gridAnchor) / u_gridDim + 0.5;
      vec2 home = homeUV * aspect;

      float offset = hAttr.x * BLD_TWO_PI;
      int colorIdx = int(hAttr.y * 7.0) + 1;
      colorIdx = clamp(colorIdx, 1, PALETTE_SIZE - 1);
      vec3 fg = paletteRGB(colorIdx);

      vec2 pos;
      if (u_modActive == 0.0) {
        // Static branch — lantern at home position (matches CPU static frame).
        pos = home;
      } else {
        // Animated branch — slow upward drift + gentle horizontal sway.
        float ph = u_driftPhase + offset;
        pos = home + vec2(cos(ph) * sway, driftY);
      }

      vec2 d = p - pos;
      float dist = length(d) / radius;
      if (dist < 1.0) {
        float body = 1.0 - dist * dist;
        float rim = pow(dist, 4.0) * u_rimBoost;
        float glow = max(0.0, body + rim) * 0.6;
        acc += fg * glow;
      }
    }
  }

  vec3 rgb = min(bg + acc, vec3(1.0));
  outColor = vec4(rgb, 1.0);
}
