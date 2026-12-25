// =============================================================================
//   cafe-wall-shear — sliding café-wall illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Standard lib chunks are
//   prepended by the loader (precision, uniforms, transform, hash, noise2d, fbm,
//   palette, helpers2) — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_shearPhase. Neutral = 0 →
//   static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel.

uniform float u_shearPhase;  // already-modulated per-row slide (brick units)
uniform float u_rows;        // rows * granularity (vertical brick scale)
uniform float u_mortar;      // mortar band thickness (0..0.4)

vec3 brickColor(vec2 p) {
  float rowF = p.y * u_rows;
  float rowIdx = floor(rowF);
  float rowFrac = rowF - rowIdx;
  float rowParity = mod(rowIdx, 2.0);
  float rowShift = (rowParity < 1.0 ? 0.0 : 0.5) + u_shearPhase;

  float brickF = p.x * u_rows + rowShift;
  float brickIdx = floor(brickF);
  float brickParity = mod(brickIdx, 2.0);

  bool inMortar = rowFrac < u_mortar * 0.5 || rowFrac > 1.0 - u_mortar * 0.5;

  if (inMortar) return paletteRGB(7);
  return brickParity < 1.0 ? paletteRGB(1) : paletteRGB(2);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard café-wall, must match CPU generate() exactly.
    rgb = brickColor(p);
  } else {
    // Animated branch — same hard brickwork; motion is carried by u_shearPhase.
    rgb = brickColor(p);
  }

  outColor = vec4(rgb, 1.0);
}
