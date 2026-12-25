// =============================================================================
//   iso-stepped-terraces — quantized iso terraces marching like contour rings
//   Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   prepends standard lib chunks (precision, uniforms, transform, hash, noise2d,
//   fbm, palette, helpers2) — DO NOT redeclare. The `transform` chunk provides
//   patternFragCoord().
//
//   Standard uniforms (from lib/uniforms.glsl, listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_stepPhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU mirrors CPU generate(): same quantized
//     radial terrace height, same painter's order (front-most cell by row+col
//     wins). Static branch picks a hard face shade; animated branch may soften.
//
//   ISO TECHNIQUE:
//     patternFragCoord() → iso lattice via the inverse 2:1 transform. A small
//     bounded set of front neighbour cells is tested for top/left/right face
//     coverage given each cell's quantized terrace height; front-most hit wins.

uniform float u_divisions;
// Pre-granularity division count — anchors the granularity zoom about the canvas
// center on the iso DEPTH axis (see "Granularity Root Point" in main()). At
// granularity=1, u_divisions == u_baseDivisions and the recenter term vanishes
// (identity-at-1, byte-matches CPU generate()).
uniform float u_baseDivisions;
// Terrace step count + max terrace height — structural sliders (seedRandomize:
// false, integer-valued so floor()/mod() parity holds). Defaults 5.0 / 4.0
// reproduce the old TERRACE_STEPS / MAX_TERRACE consts.
uniform float u_terraceSteps;
uniform float u_maxTerrace;
uniform float u_ringScale;
uniform float u_stepPhase;

// Quantized radial terrace height (mirrors CPU terraceHeight()).
float terraceHeight(vec2 cell, vec2 gc) {
  vec2 d = cell - gc;
  float dist = length(d);
  float field = dist * 0.12 * u_ringScale;
  float stepped = floor((field - u_stepPhase) * u_terraceSteps);
  float period = 2.0 * u_maxTerrace;
  float folded = abs(mod(mod(stepped, period) + period, period) - u_maxTerrace);
  return clamp(u_maxTerrace - folded, 0.0, u_maxTerrace);
}

int cellColorIndex(float terrace) {
  int m = int(mod(terrace, 7.0));
  m = clamp(m, 0, 6);
  return m + 1;
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float maxDim = max(u_resolution.x, u_resolution.y);
  float divisions = max(2.0, u_divisions);
  float tw = maxDim / divisions;
  float halfW = tw;
  float halfH = tw * 0.5;
  float cubeH = tw;

  float originX = u_resolution.x * 0.5 - halfW;

  // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
  // Mirror of centeredCoord() in generators/_setup.ts (depth baseScale =
  // 2·u_baseDivisions, normalised by maxDim). At the canvas centre (uv−c)=0, so
  // the centered depth coord reduces to the anchor wyCenter; the grid depth b
  // differs from it by the constant 2·maxTerrace (off-screen top origin):
  //   originY = centerY − (wyCenter + 2·maxTerrace) · halfH
  // At granularity=1, u_divisions == u_baseDivisions → originY = −cubeH·maxTerrace.
  // The ring centre gc below is re-derived from this origin → granularity-invariant.
  float baseScaleDepth = 2.0 * u_baseDivisions;
  float cY = (0.5 * u_resolution.y) / maxDim;
  float wyCenter = cY * baseScaleDepth;
  float bCenter = wyCenter + 2.0 * u_maxTerrace;
  float originY = u_resolution.y * 0.5 - bCenter * halfH;

  // Ring centre in grid space, from the canvas centre via the ground inverse.
  float ca = (u_resolution.x * 0.5 - originX) / halfW;
  float cb = (u_resolution.y * 0.5 - originY) / halfH;
  vec2 gc = vec2((ca + cb) * 0.5, (cb - ca) * 0.5);

  float a = (fragCoord.x - originX) / halfW;
  float b = (fragCoord.y - originY) / halfH;
  float cc = floor((a + b) * 0.5);
  float cr = floor((b - a) * 0.5);

  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;
  bool hit = false;
  float bestDepth = -1e9;

  const int N = 6;
  vec2 offs[6];
  offs[0] = vec2(-1.0, -1.0);
  offs[1] = vec2( 0.0, -1.0);
  offs[2] = vec2(-1.0,  0.0);
  offs[3] = vec2( 0.0,  0.0);
  offs[4] = vec2( 1.0,  0.0);
  offs[5] = vec2( 0.0,  1.0);

  for (int i = 0; i < N; i++) {
    vec2 cell = vec2(cc, cr) + offs[i];
    float depth = cell.x + cell.y;
    if (depth <= bestDepth) continue;

    float terrace = terraceHeight(cell, gc);
    float riseH = terrace * cubeH;
    float sx = originX + (cell.x - cell.y) * halfW;
    float baseY = originY + (cell.x + cell.y) * halfH;
    float topY = baseY - riseH;

    float lx = fragCoord.x - sx;
    float ly = fragCoord.y - topY;

    float rhomb = abs(lx) / halfW + abs(ly) / halfH;
    int face = -1; // 0=top, 1=left, 2=right
    if (rhomb <= 1.0) {
      face = 0;
    } else if (riseH > 0.0 && ly >= 0.0) {
      if (lx >= -halfW && lx <= 0.0) {
        float edge = halfH * (1.0 - (-lx) / halfW);
        if (ly >= edge && ly <= edge + riseH) face = 1;
      } else if (lx > 0.0 && lx <= halfW) {
        float edge = halfH * (1.0 - lx / halfW);
        if (ly >= edge && ly <= edge + riseH) face = 2;
      }
    }

    if (face >= 0) {
      vec3 base = paletteRGB(cellColorIndex(terrace));
      vec3 col;
      if (face == 0)      col = mix(base, vec3(1.0), 0.28); // top — lightest
      else if (face == 1) col = base;                        // left — mid
      else                col = base * (1.0 - 0.45);         // right — darkest

      if (u_modActive == 0.0) {
        // Static branch — hard face shade (mirrors CPU generate()).
        rgb = col;
      } else {
        // Animated branch — soften the top-rhombus rim as terraces march.
        float edgeSoft = clamp(1.0 - abs(rhomb - 1.0) * 4.0, 0.0, 1.0);
        vec3 top = mix(base, vec3(1.0), 0.28);
        rgb = (face == 0) ? col : mix(col, top, edgeSoft * 0.25);
      }
      bestDepth = depth;
      hit = true;
    }
  }

  if (!hit) rgb = bg;
  outColor = vec4(rgb, 1.0);
}
