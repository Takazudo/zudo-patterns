// =============================================================================
//   temperature-shift-wash — drifting warm/cool temperature wash (animated)
//   Foundations Basics Wave 1, batch basic-141 (epic pgen#2934)
// =============================================================================
//
//   User-source half. Lib chunks are prepended — DO NOT redeclare.
//   patternFragCoord() gives pixel-space coords after the pattern-param transform.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_shiftPhase.
//   CPU/GPU PARITY: when u_modActive == 0.0 the GPU matches CPU generate() —
//   same tilted ramp, same bounded sigmoid blend, same warm/cool palette mix.

uniform float u_shiftPhase;   // host-resolved boundary position (neutral 0 = static)
uniform float u_spread;       // softness of the warm/cool transition
uniform float u_rampTilt;     // ramp tilt in turns
uniform float u_granularity;  // B-type zoom — folds into the ramp scale

const float TSW_TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();

  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  float ang = u_rampTilt * TSW_TWO_PI;
  vec2 axis = vec2(cos(ang), sin(ang));
  float boundary = 0.6 * sin(u_shiftPhase * TSW_TWO_PI);

  float proj = dot(p, axis) * u_granularity;
  float z = (proj - boundary) / u_spread;
  // 0.5 + 0.5*z/(1+|z|) — smooth bounded ramp, mirrors the CPU sigmoid.
  float blend = 0.5 + 0.5 * (z / (1.0 + abs(z)));

  vec3 cool = paletteRGB(6);
  vec3 warm = paletteRGB(4);

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — same warm/cool mix the CPU generate() computes.
    rgb = mix(cool, warm, blend);
  } else {
    // Animated branch — identical mix (motion carried by u_shiftPhase).
    rgb = mix(cool, warm, blend);
  }

  outColor = vec4(rgb, 1.0);
}
