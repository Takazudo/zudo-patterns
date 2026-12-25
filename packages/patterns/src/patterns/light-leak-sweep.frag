// =============================================================================
//   light-leak-sweep — drifting light-leak streak (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_sweepPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same base gradient, same tilted streak falloff, same palette blend.

uniform float u_sweepPhase;   // host-resolved leak position (neutral 0 = static)
uniform float u_leakWidth;    // streak width
uniform float u_leakTilt;     // streak tilt in turns
uniform float u_granularity;  // B-type zoom — folds into the base-gradient scale

const float LLS_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float ang = u_leakTilt * LLS_TWO_PI;
  vec2 axis = vec2(cos(ang), sin(ang));
  float center = 0.7 * sin(u_sweepPhase * LLS_TWO_PI);

  // Vertical-ish base gradient, granularity folded into its scale.
  float grad = 0.5 + 0.5 * (p.y * u_granularity);
  float gc = clamp(grad, 0.0, 1.0);

  float proj = dot(p, axis);
  float dist = proj - center;
  float n = dist / u_leakWidth;
  float leak = 1.0 / (1.0 + n * n);

  vec3 base = mix(paletteRGB(1), paletteRGB(2), gc);
  vec3 highlight = paletteRGB(4);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same base+leak blend the CPU generate() computes.
    rgb = mix(base, highlight, leak);
  } else {
    // Animated branch — identical blend (motion carried by u_sweepPhase).
    rgb = mix(base, highlight, leak);
  }

  outColor = vec4(rgb, 1.0);
}
