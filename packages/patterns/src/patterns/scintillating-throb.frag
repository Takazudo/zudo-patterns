// =============================================================================
//   scintillating-throb — scintillating-grid pulse illusion (animated)
//   Optical Illusions family, batch basic-172 (epic pgen#2958, sub pgen#2984)
// =============================================================================
//
//   User-source half of the assembled fragment shader. Lib chunks are prepended
//   by the loader — DO NOT redeclare. patternFragCoord() = pixel-space.
//
//   NO TIME MATH — motion comes from host-resolved u_pulsePhase. Neutral = 0 →
//   static output matching CPU generate(). When u_modActive == 0.0 the GPU
//   output must match CPU generate() pixel-for-pixel.

uniform float u_pulsePhase;  // already-modulated dot throb (turns)
uniform float u_cells;       // cells * granularity (grid density)
uniform float u_barWidth;    // grid bar thickness (0..0.5)
uniform float u_dotSize;     // base intersection-dot diameter (0..0.45)

const float ST_TWO_PI = 6.28318530717958647692;

vec3 gridColor(vec2 p) {
  float throb = 1.0 + 0.5 * sin(u_pulsePhase * ST_TWO_PI);
  float dotR = u_dotSize * 0.5 * throb;
  float halfBar = u_barWidth * 0.5;

  float gx = p.x * u_cells;
  float gy = p.y * u_cells;
  float fx = gx - floor(gx) - 0.5;
  float fy = gy - floor(gy) - 0.5;

  bool onBar = abs(fx) > 0.5 - halfBar || abs(fy) > 0.5 - halfBar;
  float cornerDist = length(vec2(abs(fx) - 0.5, abs(fy) - 0.5));
  bool onDot = cornerDist < dotR;

  if (onDot) return paletteRGB(4);
  if (onBar) return paletteRGB(6);
  return paletteRGB(0);
}

void main() {
  vec2 fragCoord = patternFragCoord();
  float shortEdge = min(u_resolution.x, u_resolution.y);
  vec2 p = (fragCoord - u_resolution * 0.5) / shortEdge;

  vec3 rgb;
  if (u_modActive == 0.0) {
    // Static branch — hard grid, must match CPU generate() exactly.
    rgb = gridColor(p);
  } else {
    // Animated branch — same hard grid; motion carried by u_pulsePhase throb.
    rgb = gridColor(p);
  }

  outColor = vec4(rgb, 1.0);
}
