// =============================================================================
//   dot-ring-breath — concentric dot rings breathing from center (animated)
//   Dots & Spots family, animated batch basic-143 (pgen#2940)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, helpers2, palette) are
//   prepended — DO NOT redeclare. `transform` provides patternFragCoord().
//
//   Standard uniforms: u_resolution, u_seed, u_palette[24], v_uv, outColor,
//     u_modActive. u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_breathePhase.
//
//   CPU/GPU PARITY: deterministic polar math (no hash) + same ring/angle bands.
//   The u_modActive == 0.0 static branch evaluates at breathePhase=0.
//
//   Uniform list MUST match buildUniforms() in dot-ring-breath.ts 1:1.

uniform float u_ringCount;     // rings in half-diagonal = round(BASE * granularity)
uniform float u_dotsPerRing;   // angular dot slots on the outermost ring
uniform float u_dotSize;       // dot size as fraction of ring spacing
uniform float u_breatheAmount; // breathing amplitude
uniform float u_breathePhase;  // host-resolved breathe phase, neutral = 0

const float DRB_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 center = u_resolution * 0.5;

  vec2 d = fragCoord - center;
  float radius = length(d);
  float angle = atan(d.y, d.x) / DRB_TWO_PI + 0.5;

  float maxR = length(center);
  float ringSpacing = maxR / u_ringCount;

  float breathe;
  if (u_modActive == 0.0) {
    // Static branch — breathePhase=0 (matches CPU static frame).
    breathe = 1.0 + u_breatheAmount;
  } else {
    breathe = 1.0 + u_breatheAmount * cos(u_breathePhase);
  }

  float ringPos = radius / (ringSpacing * breathe);
  float ringIdx = floor(ringPos + 0.5);
  float ringDelta = abs(ringPos - ringIdx);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;

  if (ringIdx >= 1.0 && ringDelta < u_dotSize) {
    float slots = max(3.0, floor(u_dotsPerRing * (ringIdx / u_ringCount) + 0.5));
    float slotPos = angle * slots;
    float slotDelta = abs(slotPos - floor(slotPos + 0.5));
    if (slotDelta < u_dotSize) {
      float radial = 1.0 - ringDelta / u_dotSize;
      float angular = 1.0 - slotDelta / u_dotSize;
      float fade = 1.0 - ringIdx / (u_ringCount + 1.0);
      float lit = radial * angular * fade;
      int ci = int(mod(ringIdx * 7.0, float(PALETTE_SIZE - 1))) + 1;
      ci = clamp(ci, 1, PALETTE_SIZE - 1);
      vec3 fg = paletteRGB(ci);
      rgb = mix(bg, fg, lit);
    }
  }

  outColor = vec4(rgb, 1.0);
}
