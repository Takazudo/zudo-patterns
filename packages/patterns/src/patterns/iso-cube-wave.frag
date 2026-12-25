// =============================================================================
//   iso-cube-wave — isometric cube grid on a travelling sine height wave
//   Batch 32 (iso extruded fields) — sub pgen#2641 of epic pgen#2637
// =============================================================================
//
//   User-source half of the assembled fragment shader. The shader loader
//   (packages/sdk/src/glsl/assemble.ts) prepends standard lib chunks
//   (precision, uniforms, transform, hash, noise2d, fbm, palette, helpers2) —
//   DO NOT redeclare. The `transform` chunk provides patternFragCoord().
//
//   Standard uniforms available (from lib/uniforms.glsl — listed for reference):
//     u_resolution, u_seed, u_palette[24], v_uv, outColor, u_modActive.
//     u_timeSec is available but MUST NOT be used for motion.
//
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_wavePhase.
//     The host (use-gpu-canvas) runs resolveModulatedParams BEFORE calling
//     buildUniforms, so u_wavePhase already holds the per-frame value.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 (no active modulation), the GPU output mirrors the
//     CPU generate() output: same per-cell sine height wave, same painter's
//     order (front-most cell by row+col wins). The static branch picks a hard
//     face shade; the animated branch may soften face edges with mix().
//
//   ISO TECHNIQUE:
//     patternFragCoord() is mapped into iso grid space via the inverse 2:1
//     transform. A small bounded set of front neighbour cells (the candidate
//     and a few toward the viewer) is tested for top / left / right face
//     coverage given each cell's height; the front-most hit (max row+col) wins.

// Grid divisions across the long edge = gridDensity * granularity.
uniform float u_divisions;

// Pre-granularity division count (u_divisions BEFORE * granularity). Used ONLY
// to anchor the granularity zoom about the canvas center on the iso DEPTH axis
// — see the "Granularity Root Point" block in main(). At granularity=1,
// u_divisions == u_baseDivisions and the recenter term vanishes (identity-at-1,
// byte-matches CPU generate()).
uniform float u_baseDivisions;

// Travelling-wave spatial frequency (radians per diagonal cell). Structural
// slider (seedRandomize:false). Default 0.6 reproduces the old sin() coefficient.
uniform float u_waveFreq;

// Wave amplitude — crest height in cube-height units.
uniform float u_waveAmp;

// Already-modulated travelling-wave phase (radians). Neutral = 0 → static
// output. The shader contains NO time math.
uniform float u_wavePhase;

// Per-cell travelling sine height wave (dir = (1,1) diagonal). Mirrors the CPU
// generate() height formula term-for-term.
float cellHeight(vec2 cell) {
  float wave = 0.5 + 0.5 * sin((cell.x + cell.y) * u_waveFreq + u_wavePhase);
  return 1.0 + u_waveAmp * wave;
}

// Deterministic palette index for a cell (mirrors CPU: (c*7 + r*13) % len).
int cellColorIndex(vec2 cell) {
  // 7 foreground colours: palette indices 1..7.
  float k = cell.x * 7.0 + cell.y * 13.0;
  int m = int(mod(k, 7.0));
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

  float maxH = 1.0 + u_waveAmp;
  float originX = u_resolution.x * 0.5 - halfW;

  // ── Granularity Root Point — anchor the iso lattice about the canvas CENTER ──
  // The x origin is already center-anchored. The DEPTH origin is rooted at the
  // off-screen top (−cubeH·maxH), so granularity would zoom the field out of the
  // top. Re-root the depth origin so the canvas-centre pixel maps to the same
  // grid depth coordinate at every granularity. MUST mirror centeredCoord() in
  // generators/_setup.ts float-for-float (depth baseScale = 2·u_baseDivisions,
  // normalised by maxDim). At the canvas centre (uv−c)=0, so the centered depth
  // coord reduces to the anchor term c·baseScale; the grid depth b differs from
  // it by the constant 2·maxH (the off-screen top origin):
  //   originY = centerY − (wyCenter + 2·maxH) · halfH
  // At granularity=1, u_divisions == u_baseDivisions and originY collapses to
  // −cubeH·maxH exactly (identity-at-1, byte-matches CPU generate()).
  float baseScaleDepth = 2.0 * u_baseDivisions;
  float cY = (0.5 * u_resolution.y) / maxDim;   // canvas-center (depth) in uv space
  float wyCenter = cY * baseScaleDepth;
  float bCenter = wyCenter + 2.0 * maxH;
  float originY = u_resolution.y * 0.5 - bCenter * halfH;

  // Candidate cell from the GROUND inverse transform (height = 0 plane):
  //   (c - r) = (sx - originX) / halfW
  //   (c + r) = (sy - originY) / halfH
  float a = (fragCoord.x - originX) / halfW; // c - r
  float b = (fragCoord.y - originY) / halfH; // c + r (ground)
  float c0 = (a + b) * 0.5;
  float r0 = (b - a) * 0.5;
  float cc = floor(c0);
  float cr = floor(r0);

  // Bounded neighbour scan toward the viewer (front = larger row+col). We test
  // the candidate plus cells in front so a taller front cube can occlude the
  // ground cell the pixel maps to. Keep the loop small (≤ 6 cells) for cost.
  vec3 bg = paletteRGB(0);
  vec3 rgb = bg;
  bool hit = false;
  float bestDepth = -1e9; // painter depth = row + col of the winning cell

  // Offsets ordered back→front; we keep the front-most covering hit.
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
    if (depth <= bestDepth) continue; // already have a more-front hit

    float h = cellHeight(cell);
    float riseH = h * cubeH;
    // Screen position of this cell's top-face centre.
    float sx = originX + (cell.x - cell.y) * halfW;
    float baseY = originY + (cell.x + cell.y) * halfH;
    float topY = baseY - riseH;

    // Local coords relative to the top-face centre.
    float lx = fragCoord.x - sx;
    float ly = fragCoord.y - topY;

    // Manhattan rhombus test for the TOP face: |lx|/halfW + |ly|/halfH <= 1.
    float rhomb = abs(lx) / halfW + abs(ly) / halfH;

    int face = -1; // 0=top, 1=left, 2=right
    if (rhomb <= 1.0) {
      face = 0;
    } else if (ly >= 0.0 && ly <= riseH + halfH) {
      // Below the top rhombus: left or right vertical face. The face edge slopes
      // by halfH per halfW. Left face: lx in [-halfW, 0]; right: [0, halfW].
      if (lx >= -halfW && lx <= 0.0) {
        // Left face top edge at this column: ly must be below the rhombus edge.
        float edge = halfH * (1.0 - (-lx) / halfW); // top boundary of left face
        if (ly >= edge && ly <= edge + riseH) face = 1;
      } else if (lx > 0.0 && lx <= halfW) {
        float edge = halfH * (1.0 - lx / halfW); // top boundary of right face
        if (ly >= edge && ly <= edge + riseH) face = 2;
      }
    }

    if (face >= 0) {
      vec3 base = paletteRGB(cellColorIndex(cell));
      vec3 col;
      if (face == 0) {
        col = mix(base, vec3(1.0), 0.28); // top — lightest
      } else if (face == 1) {
        col = base;                        // left — mid
      } else {
        col = base * (1.0 - 0.45);         // right — darkest
      }

      if (u_modActive == 0.0) {
        // Static branch — hard face shade (mirrors CPU generate()).
        rgb = col;
      } else {
        // Animated branch — soften the face edges a touch to reduce shimmer on
        // the moving silhouette. Blend toward the top shade near the rhombus rim.
        float edgeSoft = clamp(1.0 - abs(rhomb - 1.0) * 4.0, 0.0, 1.0);
        vec3 topShade = mix(base, vec3(1.0), 0.28);
        rgb = (face == 0) ? col : mix(col, topShade, edgeSoft * 0.25);
      }
      bestDepth = depth;
      hit = true;
    }
  }

  if (!hit) rgb = bg;
  outColor = vec4(rgb, 1.0);
}
