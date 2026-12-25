// =============================================================================
//   moire-spin — GPU port of packages/patterns/src/patterns/moire-spin.ts
// =============================================================================
//
//   Two line gratings whose directions differ by the motion `phase`. The
//   product of the two sine fields, thresholded, produces a beating moiré
//   interference texture: fg ink over bg. Motion enters ONLY as the rotation
//   angle of the second grating's direction vector, so the loop is seamless
//   (sawtooth phase 0→2π returns the directions to their start).
//
//   The loader prepends the standard lib chunks (precision, uniforms,
//   transform, hash, noise2d, fbm, palette); this file only references them.
//
//   CPU/GPU PARITY — KNOWN INTENTIONAL DELTAS:
//     1. Seed-randomized sliders (frequency) read their DEFAULT on the GPU,
//        whereas the CPU path seed-randomizes them. Per-seed variety on the
//        GPU comes from u_seed (seedAngle below). Same documented delta as
//        plasma/halftone/nami.

uniform float u_freq;          // grating spatial frequency
uniform float u_thickness;     // moiré line thickness / threshold [0..1]
uniform float u_baseAngle;     // base orientation of grating 1 (radians-ish) [0..1]
uniform float u_phase;         // already-modulated motion phase (neutral = 0)
uniform float u_granularity;   // zoom knob; larger = coarser

const float TWO_PI = 6.28318530717958647692;

void main() {
  vec2 fragCoord = patternFragCoord();
  vec2 c = u_resolution * 0.5;
  vec2 p = fragCoord - c;

  float k = (u_freq * 0.05) / u_granularity;
  float seedAngle = u_seed * TWO_PI;        // CPU mirror: rand() * 2π

  // Grating 1 fixed direction (base angle + per-seed offset).
  float a1 = u_baseAngle * TWO_PI + seedAngle;
  vec2 dir1 = vec2(cos(a1), sin(a1));
  // Grating 2 direction rotated by the motion phase → the moiré "spins".
  float a2 = a1 + u_phase;
  vec2 dir2 = vec2(cos(a2), sin(a2));

  float g1 = sin(dot(p, dir1) * k);
  float g2 = sin(dot(p, dir2) * k);

  // Multiply the two gratings → beating interference, then threshold to ink.
  float m = g1 * g2;                          // [-1, 1]
  float t = 0.5 + 0.5 * u_thickness;          // threshold raised by thickness
  float ink = step(t, abs(m));                // 1 where the beats reinforce

  vec3 bg = paletteRGB(0);
  // Tint the ink: pick an fg slot from the moiré sign so light/dark beats
  // alternate colours subtly.
  vec3 fg = paletteRGB(1 + int(step(0.0, m) * 3.0));
  outColor = vec4(mix(bg, fg, ink), 1.0);
}
