// =============================================================================
//   nami — GPU port of packages/patterns/src/patterns/nami.ts
// =============================================================================
//
//   This file is the user-source half of the assembled fragment shader. The
//   shader loader (packages/sdk/src/glsl/assemble.ts) prepends the
//   standard lib chunks (precision, uniforms, hash, noise2d, fbm, palette)
//   so this file MUST NOT redeclare them — it just references the names.
//
//   Standard uniforms consumed (from lib/uniforms.glsl):
//     u_resolution, u_timeSec, u_seed, u_modActive, u_palette[24], v_uv, outColor
//
//   Pattern-specific uniforms below — bound JS-side by buildUniforms() in
//   nami.ts. See lib/uniforms.glsl + UNIFORMS.md for the contract.
//
//   PARAM MODULATION UNIFICATION (pgen#2054 batch 1)
//
//     This shader was unified from the former animated twin `nami-drift`.
//     The bespoke time math (linear scroll `(timeSec/DURATION_SEC) * period`
//     in each sub-renderer) has been DELETED. Motion now comes entirely from
//     the modulatable `scrollOffset` param — which the host resolves PER FRAME
//     and passes here as `u_scrollOffset`. The shader simply adds that
//     (already-modulated) offset to the fragment's x coordinate. A default
//     modulation preset (see nami.ts `defaultModulations`) drives this offset
//     with a sawtooth LFO, reproducing the old horizontal scroll.
//
//   CPU/GPU PARITY CONTRACT:
//
//     The host resolves static params and the cyclic foreground order before it
//     dispatches either renderer. Geometry, anchoring, occupied regions, and
//     palette buckets are therefore canonical across the CPU and GPU paths.
//
//     Allowed raster deltas are deliberately limited to implementation detail:
//
//     1. Nami-gashira retains independent CPU/GPU noise. Uneri uses the shared
//        value-noise field and two-pixel sampling lattice below (pgen#6418).
//
//     3. Nami-gashira foam / curl: Bezier curl strokes and foam dots at wave
//        crests cannot be replicated per-fragment. The GPU omits curl and foam.
//
//     4. Nami-gashira crest outline: The CPU draws a semi-transparent bg-colored
//        stroke. The GPU approximates this with a narrow band near the wave surface.
//
//     5. u_style as float: compared with < 0.5 / < 1.5 thresholds.
//
//     6. Canvas stroke anti-aliasing and GLSL smoothstep edges can differ by a
//        subpixel. They must not change the number or placement of arc families.

// Style selector — matches nami.ts param 'style':
//   ~ 0.0 = Seigaiha, ~ 1.0 = Nami-gashira, ~ 2.0 = Uneri
uniform float u_style;
uniform vec2 u_uneriNoiseOffset; // shared structural-param field origin (pgen#6418)

// Shared geometric params:
uniform float u_cellSize;         // cellSize slider (granularity control, pgen#2097)
uniform float u_density;          // density (integer, passed as float)
uniform float u_lineWidth;        // lineWidth
uniform float u_scrollOffset;     // horizontal scroll in pixels (already modulated host-side)
uniform float u_waveAmplitude;    // wave amplitude ratio relative to cellSize (pgen#2459)
uniform float u_wavelengthRatio;  // wavelength ratio relative to cellSize, Nami-gashira (pgen#2459)

const float TWO_PI = 6.28318530717958647692;

// ============================================================================
//   periodicNoise1D — GPU port of periodicNoise1D() in nami.ts
// ============================================================================
float periodicNoise1D(float x, float period, float radius, float cy) {
  float angle = TWO_PI * x / period;
  float nx = cos(angle) * radius;
  float ny = sin(angle) * radius + cy;
  return simplexNoise2D(vec2(nx, ny));
}

// ============================================================================
//   SEIGAIHA (style 0)
// ============================================================================
vec4 renderSeigaiha(vec2 fragCoord) {
  vec3 bg = paletteRGB(0);

  float diameter = max(2.0, u_cellSize * 2.0);
  float rowHeight = u_cellSize;
  int   density   = int(u_density);

  // Apply scroll offset: shift x forward so pattern appears to scroll left.
  float fx = fragCoord.x + u_scrollOffset;

  // pgen#2221: patternFragCoord() now returns TOP-origin pixel coords (the shared
  // V-stage flip lives in transform.glsl), matching the CPU convention. The
  // former manual `u_resolution.y - fragCoord.y` (DELTA #9) is now redundant —
  // keeping it would double-flip nami. Consume fragCoord.y directly.
  float fy = fragCoord.y;

  // Anchor the Seigaiha grid about the canvas CENTER — see pattern-spec §"Granularity Root Point".
  // Mirrors centeredGridOrigin(width, height, rowHeight) on the CPU.
  float cxC = u_resolution.x * 0.5;
  float cyC = u_resolution.y * 0.5;
  // pgen#6756: GLSL round may tie to even. Match Math.round at 200 / 80
  // or the row parity flips and shifts the staggered arcs by half a tile.
  float ox = cxC - floor(cxC / rowHeight + 0.5) * rowHeight;
  float oy = cyC - floor(cyC / rowHeight + 0.5) * rowHeight;

  // Adjust fragment coords for phase centering.
  float fyAdj = fy - oy;

  // Determine the arc row (bug-fix pgen#1467: row + 1 to get arc sweeping into strip above).
  float rowF = fyAdj / rowHeight;
  int   row  = int(floor(rowF)) + 1;

  // Brick offset: even rows start at ox, odd rows start at ox + cellSize.
  float xOff = (mod(float(row), 2.0) == 0.0) ? ox : (ox + u_cellSize);

  // Column of the nearest arc center. `floor` selected the center to the left
  // for the entire interval and discarded the right half once dx > cellSize,
  // producing the sparse quarter-arc/blank-cell failure from pgen#4737.
  float colF = (fx - xOff) / diameter;
  int   col  = int(round(colF));

  float cx_center = float(col) * diameter + xOff;
  float cy_center = float(row) * rowHeight + oy;

  float dx = fx - cx_center;
  float dy = fy - cy_center;
  float dist = length(vec2(dx, dy));

  // Only upper half of each circle is drawn.
  if (dy > 0.0) {
    return vec4(bg, 1.0);
  }

  const int FG_COUNT = 7;

  // Canvas draws `density` thin concentric strokes, in ascending radius order.
  // Composite the same strokes here instead of filling the annulus between
  // successive radii. Iterating all rings also preserves Canvas draw order when
  // a large lineWidth makes adjacent strokes overlap.
  vec3 result = bg;
  float halfLineWidth = u_lineWidth * 0.5;
  for (int i = 1; i <= 12; i++) {
    if (i > density) break;
    float radius = u_cellSize * (float(i) / float(density));
    float strokeDistance = abs(dist - radius);
    float coverage = 1.0 - smoothstep(
      max(0.0, halfLineWidth - 0.5),
      halfLineWidth + 0.5,
      strokeDistance
    );

    // CPU mirror colorIndex: (row * cols + col + (i - 1)) % N.
    int cols_approx = int(ceil(u_resolution.x / diameter)) + 2;
    int ringIdx = i - 1;
    int colorIndex = ((row * cols_approx + col + ringIdx) % FG_COUNT + FG_COUNT) % FG_COUNT;
    result = mix(result, paletteRGB(colorIndex + 1), coverage);
  }
  return vec4(result, 1.0);
}

// ============================================================================
//   NAMI-GASHIRA (style 1)
// ============================================================================
vec4 renderNamiGashira(vec2 fragCoord) {
  vec3 bg = paletteRGB(0);

  float amplitude  = u_cellSize * u_waveAmplitude;
  float period     = max(2.0, u_cellSize * u_wavelengthRatio);
  float baseFreq   = TWO_PI / period;
  int   layerCount = max(2, int(u_density));

  // Apply scroll offset.
  float fx = fragCoord.x + u_scrollOffset;

  // pgen#2221: top-origin fragCoord (see site 1) — drop the redundant manual flip.
  float fy = fragCoord.y;

  vec3 result = bg;

  const float NOISE_RADIUS = 1.5;
  const int   MAX_LAYERS   = 12;
  const int   FG_COUNT     = 7;

  // CPU paints back/top layers first and front/bottom layers last. Keep that
  // order: the reverse loop made layer 0 overwrite every later color below its
  // crest, breaking both occupied bands and short-palette bucketing.
  for (int layerIndex = 0; layerIndex < MAX_LAYERS; layerIndex++) {
    if (layerIndex >= layerCount) continue;

    float t     = (float(layerIndex) + 0.5) / float(layerCount);
    float baseY = u_resolution.y * (0.05 + t * 0.85);

    float layerSeed = float(layerIndex) * 13.7 + u_seed * 1000.0;
    float phase     = hash11(layerSeed) * TWO_PI;
    float noiseCy   = hash11(layerSeed + 100.0) * 500.0;

    float noiseVal = periodicNoise1D(fx, period, NOISE_RADIUS, noiseCy);
    float waveY    = baseY + amplitude * (1.0 + noiseVal * 0.25) * sin(fx * baseFreq + phase);

    int colorIndex  = layerIndex % FG_COUNT;
    vec3 layerColor = paletteRGB(colorIndex + 1);

    if (fy >= waveY) {
      result = layerColor;
    }

    float halfLineWidth = u_lineWidth * 0.5;
    if (abs(fy - waveY) < halfLineWidth) {
      result = mix(result, bg, 0.35);
    }
  }

  return vec4(result, 1.0);
}

// ============================================================================
//   UNERI (style 2)
// ============================================================================
// Float-order twins of resolveUneriLine()/sampleUneriLine() in nami.ts.
float uneriAmplitudeNoise(vec2 p) {
  float sum = 0.0;
  float amplitude = 0.5;
  float frequency = 1.0;
  for (int octave = 0; octave < 4; octave++) {
    sum += amplitude * valueNoise(p * frequency);
    frequency *= 2.0;
    amplitude *= 0.5;
  }
  return sum / 0.9375;
}

float uneriY(float x, float baseY, float amplitude, float frequency, float phase) {
  float noise = valueNoise(vec2(x * 0.0025, baseY * 0.005) + u_uneriNoiseOffset);
  float perturbation = (noise * 2.0 - 1.0) * 1.8;
  return baseY + amplitude * sin(x * frequency + phase + perturbation);
}

vec4 renderUneri(vec2 fragCoord) {
  vec3 result = paletteRGB(0);
  float baseAmplitude = u_cellSize * u_waveAmplitude;
  float lineSpacing = u_cellSize / u_density;
  int numLines = int(ceil(u_resolution.y / lineSpacing)) + 2;
  float fx = fragCoord.x + u_scrollOffset;
  float fy = fragCoord.y;
  float cyC = u_resolution.y * 0.5;
  float oyU = cyC - floor(cyC / lineSpacing + 0.5) * lineSpacing;
  const int FG_COUNT = 7;
  int bandSize = max(1, int(floor(float(numLines) / float(FG_COUNT * 2) + 0.5)));

  // Maximum amplitude / spacing <= waveAmplitude(1) * density(12).
  // The remaining four neighbors cover max stroke radius + AA at the minimum
  // spacing (20 / 12). This bound is independent of canvas height.
  int centerI = int(round((fy + lineSpacing - oyU) / lineSpacing));
  const int LINE_RADIUS = 16;
  for (int offset = -LINE_RADIUS; offset <= LINE_RADIUS; offset++) {
    int i = centerI + offset;
    if (i < 0 || i >= numLines) continue;
    float baseY = float(i) * lineSpacing - lineSpacing + oyU;
    if (abs(fy - baseY) > baseAmplitude + u_lineWidth * 0.5 + 1.0) continue;

    float amplitudeNoise = uneriAmplitudeNoise(vec2(float(i) * 0.17, 0.0) + u_uneriNoiseOffset);
    float amplitude = baseAmplitude * (0.65 + 0.35 * amplitudeNoise);
    float frequencyNoise = valueNoise(vec2(float(i) * 0.11, 1.0) + u_uneriNoiseOffset) * 2.0 - 1.0;
    float frequency = (2.0 / u_cellSize) * (0.85 + 0.15 * frequencyNoise);
    float phase = (valueNoise(vec2(0.0, float(i) * 0.13) + u_uneriNoiseOffset) * 2.0 - 1.0) * TWO_PI;

    // Canvas strokes a two-pixel world-space polyline with round joins.
    // A fragment can see at most 2px stroke radius + 0.5px AA: five adjacent
    // segments cover that horizontal reach even next to a sample boundary.
    float sampleX = floor(fx / 2.0) * 2.0 - 4.0;
    vec2 a = vec2(sampleX, uneriY(sampleX, baseY, amplitude, frequency, phase));
    float distance = 1e9;
    for (int segment = 0; segment < 5; segment++) {
      float nextX = sampleX + float(segment + 1) * 2.0;
      vec2 b = vec2(nextX, uneriY(nextX, baseY, amplitude, frequency, phase));
      vec2 ab = b - a;
      float t = clamp(dot(vec2(fx, fy) - a, ab) / dot(ab, ab), 0.0, 1.0);
      distance = min(distance, length(vec2(fx, fy) - (a + t * ab)));
      a = b;
    }
    float depthT = clamp(baseY / u_resolution.y, 0.0, 1.0);
    float halfLineWidth = u_lineWidth * (0.6 + 0.4 * depthT) * 0.5;
    // Integrate a one-pixel edge footprint, retaining both the outer fringe
    // and fractional coverage for subpixel-width lines.
    float coverage = clamp(halfLineWidth + 0.5 - distance, 0.0, 1.0)
      - clamp(0.5 - halfLineWidth - distance, 0.0, 1.0);
    float alpha = (0.55 + 0.45 * depthT) * coverage;
    int colorIndex = (i / bandSize) % FG_COUNT;
    // Ascending indices are the Canvas stroke order, including intersections.
    result = mix(result, paletteRGB(colorIndex + 1), alpha);
  }
  return vec4(result, 1.0);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  if (u_style < 0.5) {
    outColor = renderSeigaiha(fragCoord);
  } else if (u_style < 1.5) {
    outColor = renderNamiGashira(fragCoord);
  } else {
    outColor = renderUneri(fragCoord);
  }
}
