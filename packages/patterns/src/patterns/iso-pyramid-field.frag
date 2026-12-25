// =============================================================================
//   iso-pyramid-field — isometric pyramids pulsing in height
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_wavePhase.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU mirrors CPU generate(): same per-cell sine
//     height wave, same painter's order (front-most cell by row+col wins). Static
//     branch picks a hard face shade; animated branch may soften with mix().
//
//   ISO TECHNIQUE:
//     patternFragCoord() → iso grid space via the inverse 2:1 transform. A small
//     bounded set of front neighbour cells is tested for left / right triangular
//     face + apex-highlight coverage; the front-most hit (max row+col) wins.

uniform float u_divisions;
// Pre-granularity division count — anchors the granularity zoom about the canvas
// center on the iso DEPTH axis (see "Granularity Root Point" in main()). At
// granularity=1, u_divisions == u_baseDivisions and the recenter term vanishes
// (identity-at-1, byte-matches CPU generate()).
uniform float u_baseDivisions;
uniform float u_waveFreq;
uniform float u_waveAmp;
uniform float u_wavePhase;

float cellHeight(vec2 cell) {
  float wave = 0.5 + 0.5 * sin((cell.x + cell.y) * u_waveFreq + u_wavePhase);
  return 1.0 + u_waveAmp * wave;
}

int cellColorIndex(vec2 cell) {
  float k = cell.x * 7.0 + cell.y * 13.0;
  int m = int(mod(k, 7.0));
  m = clamp(m, 0, 6);
  return m + 1;
}

// Signed area sign of point p w.r.t. directed edge a→b. >0 left, <0 right.
float edgeSign(vec2 p, vec2 a, vec2 b) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

// Point-in-triangle via consistent winding (allows either orientation).
bool inTri(vec2 p, vec2 a, vec2 b, vec2 c) {
  float d1 = edgeSign(p, a, b);
  float d2 = edgeSign(p, b, c);
  float d3 = edgeSign(p, c, a);
  bool hasNeg = (d1 < 0.0) || (d2 < 0.0) || (d3 < 0.0);
  bool hasPos = (d1 > 0.0) || (d2 > 0.0) || (d3 > 0.0);
  return !(hasNeg && hasPos);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float maxDim = max(u_resolution.x, u_resolution.y);
  float divisions = max(2.0, u_divisions);
  float tw = maxDim / divisions;
  float halfW = tw;
  float halfH = tw * 0.5;
  float cubeH = tw;

  float maxH = 1.0 + u_waveAmp;
  float originX = u_resolution.x * 0.5 - halfW;

  // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
  // Mirror of centeredCoord() in generators/_setup.ts (depth baseScale =
  // 2·u_baseDivisions, normalised by maxDim). At the canvas centre (uv−c)=0, so
  // the centered depth coord reduces to the anchor wyCenter; the grid depth b
  // differs from it by the constant 2·maxH (off-screen top origin):
  //   originY = centerY − (wyCenter + 2·maxH) · halfH
  // At granularity=1, u_divisions == u_baseDivisions → originY = −cubeH·maxH.
  float baseScaleDepth = 2.0 * u_baseDivisions;
  float cY = (0.5 * u_resolution.y) / maxDim;
  float wyCenter = cY * baseScaleDepth;
  float bCenter = wyCenter + 2.0 * maxH;
  float originY = u_resolution.y * 0.5 - bCenter * halfH;

  float a = (fragCoord.x - originX) / halfW;
  float b = (fragCoord.y - originY) / halfH;
  float c0 = (a + b) * 0.5;
  float r0 = (b - a) * 0.5;
  float cc = floor(c0);
  float cr = floor(r0);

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

    float h = cellHeight(cell);
    float sx = originX + (cell.x - cell.y) * halfW;
    float baseY = originY + (cell.x + cell.y) * halfH;
    float apexY = baseY - h * cubeH;

    // Pyramid silhouette corners (screen space).
    vec2 apex  = vec2(sx, apexY);
    vec2 left  = vec2(sx - halfW, baseY);
    vec2 front = vec2(sx, baseY + halfH);
    vec2 right = vec2(sx + halfW, baseY);

    int face = -1; // 0=top highlight, 1=left, 2=right
    if (inTri(fragCoord, apex, left, front)) face = 1;
    else if (inTri(fragCoord, apex, front, right)) face = 2;

    if (face >= 0) {
      // Apex highlight triangle near the top (lightest).
      float hy = apexY + (baseY + halfH - apexY) * 0.32;
      vec2 hl = vec2(sx - halfW * 0.32, hy);
      vec2 hr = vec2(sx + halfW * 0.32, hy);
      bool topHi = inTri(fragCoord, apex, hl, hr);

      vec3 base = paletteRGB(cellColorIndex(cell));
      vec3 col;
      if (topHi)         col = mix(base, vec3(1.0), 0.28); // top — lightest
      else if (face == 1) col = base;                       // left — mid
      else                col = base * (1.0 - 0.45);        // right — darkest

      if (u_modActive == 0.0) {
        // Static branch — hard face shade (mirrors CPU generate()).
        rgb = col;
      } else {
        // Animated branch — slightly soften the left/right ridge seam.
        float seam = clamp(1.0 - abs(fragCoord.x - sx) / (halfW * 0.25), 0.0, 1.0);
        vec3 ridge = mix(base, vec3(1.0), 0.12);
        rgb = topHi ? col : mix(col, ridge, seam * 0.3);
      }
      bestDepth = depth;
      hit = true;
    }
  }

  if (!hit) rgb = bg;
  outColor = vec4(rgb, 1.0);
}
