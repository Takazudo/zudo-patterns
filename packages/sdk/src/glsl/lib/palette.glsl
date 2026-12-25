// =============================================================================
//   Palette helpers + sRGB <-> linear conversion
// =============================================================================
//
//   The 8-color palette (1 background + 7 foreground) is uploaded as a flat
//   float[24] uniform u_palette (declared in uniforms.glsl). Each color
//   occupies three consecutive floats: u_palette[i*3+0..i*3+2] = (R, G, B)
//   in [0, 1].
//
//   COLOR-SPACE POLICY (the contract every GPU pattern relies on):
//
//     u_palette is sRGB.
//
//     Why: the CPU pattern pipeline reads colors from hex strings ("#a1b2c3")
//     and uses them directly as canvas fillStyle / pixel writes. <canvas>
//     treats those bytes as sRGB. To match the visual output of CPU patterns
//     pixel-for-pixel-ish, the GPU side must keep the same convention.
//
//     - Shaders that paint flat colors (or simple lerps in palette space)
//       can use paletteRGB() directly and write outColor = vec4(rgb, 1.0).
//       No conversion needed. This is the common fast path.
//
//     - Shaders that do gamma-correct math (lighting, multi-octave
//       blending, where doing it wrong shows visible bands or muddy mid-
//       tones) should:
//           vec3 a = srgbToLinear(paletteRGB(0));
//           vec3 b = srgbToLinear(paletteRGB(1));
//           vec3 mixed = mix(a, b, t);          // linear-space mix
//           outColor = vec4(linearToSrgb(mixed), 1.0);
//
//     - Output (`outColor`) is always sRGB because the runtime binds the
//       default WebGL2 framebuffer (no SRGB8 attachment), and that buffer
//       is composited as-is by the browser. Treating the framebuffer as
//       sRGB matches what <canvas> does on the CPU side.
//
//   Requires uniforms.glsl included before this file.
//
//   API:
//     vec3 paletteRGB(int idx)         -- returns sRGB color at idx (0..7).
//                                        Wraps modulo 8 if idx is out of range.
//     vec3 srgbToLinear(vec3 c)        -- IEC 61966-2-1 inverse companding.
//     vec3 linearToSrgb(vec3 c)        -- IEC 61966-2-1 forward companding.
//
// =============================================================================

const int PALETTE_SIZE = 8;

vec3 paletteRGB(int idx) {
  // Wrap on out-of-range so a stray index doesn't read past the end of the
  // uniform array (some drivers UB on out-of-bounds reads). `%` of negative
  // ints is undefined in GLSL, so we add the size before reducing.
  int i = ((idx % PALETTE_SIZE) + PALETTE_SIZE) % PALETTE_SIZE;
  int base = i * 3;
  return vec3(u_palette[base], u_palette[base + 1], u_palette[base + 2]);
}

// IEC 61966-2-1 / sRGB EOTF (inverse). Per-channel piecewise.
// Threshold 0.04045 and the (x + 0.055) / 1.055 ^ 2.4 branch are the standard
// values; the linear toe is x / 12.92.
vec3 srgbToLinear(vec3 c) {
  bvec3 cutoff = lessThanEqual(c, vec3(0.04045));
  vec3 lo = c / 12.92;
  vec3 hi = pow((c + 0.055) / 1.055, vec3(2.4));
  return mix(hi, lo, vec3(cutoff));
}

// Forward sRGB OETF. Inverse of srgbToLinear.
vec3 linearToSrgb(vec3 c) {
  bvec3 cutoff = lessThanEqual(c, vec3(0.0031308));
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(cutoff));
}
