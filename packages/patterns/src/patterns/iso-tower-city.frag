// =============================================================================
//   iso-tower-city — isometric skyline of towers with cycling window lights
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
//   NO TIME MATH IN THIS SHADER — motion comes from host-resolved u_cyclePhase.
//     Geometry (tower heights) is static; only WINDOW-LIGHT brightness cycles.
//
//   CPU/GPU PARITY:
//     When u_modActive == 0.0 the GPU mirrors CPU generate(): same seeded tower
//     heights, same painter's order (front-most cell by row+col wins), windows at
//     the cyclePhase=0 lit state. Static branch uses hard face/window shades;
//     animated branch may add a soft glow halo.
//
//   ISO TECHNIQUE:
//     patternFragCoord() → iso lattice via the inverse 2:1 transform. A small
//     bounded set of front neighbour cells is tested for top/left/right face
//     coverage given each tower's height; front-most hit wins. The hit face's
//     window grid lights are then evaluated and folded onto the face shade.

uniform float u_divisions;
// Max tower height in cube units — structural slider (seedRandomize:false,
// integer-valued so floor(h * maxTower) parity holds). Default 6.0 reproduces
// the old MAX_TOWER const.
uniform float u_maxTower;
uniform float u_lightIntensity;
uniform float u_cyclePhase;

const float TOWER_TWO_PI = 6.28318530717958647692;

// Cheap integer-ish hash → [0,1) (mirrors CPU hash2()).
float hash2(float a, float b) {
  float s = sin(a * 127.1 + b * 311.7) * 43758.5453;
  return fract(s);
}

// Deterministic per-cell tower height in [1, maxTower] (mirrors CPU).
float towerHeight(vec2 cell) {
  float h = hash2(cell.x, cell.y);
  return 1.0 + floor(h * u_maxTower);
}

int cellColorIndex(vec2 cell) {
  float k = cell.x * 7.0 + cell.y * 13.0;
  int m = int(mod(k, 7.0));
  m = clamp(m, 0, 6);
  return m + 1;
}

// Lit level (0..1) of the window cell (wx,wy) on a tower face (mirrors CPU
// windowLit()): a per-window phase offset twinkles with u_cyclePhase.
float windowLit(vec2 cell, float wx, float wy) {
  float wh = hash2(cell.x * 13.0 + wx * 3.1, cell.y * 7.0 + wy * 5.7) * TOWER_TWO_PI;
  return 0.5 + 0.5 * sin(u_cyclePhase + wh);
}

void main() {
  vec2 fragCoord = patternFragCoord();

  float divisions = max(2.0, u_divisions);
  float tw = max(u_resolution.x, u_resolution.y) / divisions;
  float halfW = tw;
  float halfH = tw * 0.5;
  float cubeH = tw;

  float originX = u_resolution.x * 0.5 - halfW;
  float originY = -cubeH * u_maxTower;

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

    float tower = towerHeight(cell);
    float riseH = tower * cubeH;
    float sx = originX + (cell.x - cell.y) * halfW;
    float baseY = originY + (cell.x + cell.y) * halfH;
    float topY = baseY - riseH;

    float lx = fragCoord.x - sx;
    float ly = fragCoord.y - topY;

    float rhomb = abs(lx) / halfW + abs(ly) / halfH;
    int face = -1; // 0=top, 1=left, 2=right
    // u (0..1 across face) and vfloor (height in cube units) for the window grid.
    float u = 0.0;
    float vfloor = 0.0;
    if (rhomb <= 1.0) {
      face = 0;
    } else if (ly >= 0.0) {
      if (lx >= -halfW && lx <= 0.0) {
        float edge = halfH * (1.0 - (-lx) / halfW);
        if (ly >= edge && ly <= edge + riseH) {
          face = 1;
          u = (lx + halfW) / halfW;       // 0 at outer-left, 1 at centre
          vfloor = (ly - edge) / cubeH;   // height up the face in cube units
        }
      } else if (lx > 0.0 && lx <= halfW) {
        float edge = halfH * (1.0 - lx / halfW);
        if (ly >= edge && ly <= edge + riseH) {
          face = 2;
          u = lx / halfW;                 // 0 at centre, 1 at outer-right
          vfloor = (ly - edge) / cubeH;
        }
      }
    }

    if (face >= 0) {
      vec3 base = paletteRGB(cellColorIndex(cell));
      vec3 faceCol;
      if (face == 0)      faceCol = mix(base, vec3(1.0), 0.28); // top — lightest
      else if (face == 1) faceCol = base;                       // left — mid
      else                faceCol = base * (1.0 - 0.45);        // right — darkest

      vec3 col = faceCol;
      // Window grid on the vertical faces: 2 columns per face, 1 row per floor.
      if (face != 0) {
        float wx = floor(u * 2.0);          // window column index 0..1
        float wy = floor(vfloor);           // floor index
        // Window cell-local coords (0..1) — carve a small lit pane in the middle.
        float fx = fract(u * 2.0);
        float fy = fract(vfloor);
        bool pane = fx > 0.25 && fx < 0.75 && fy > 0.25 && fy < 0.7;
        if (pane) {
          float wxo = (face == 2) ? wx + 2.0 : wx; // distinct hashes per face
          float lit = windowLit(cell, wxo, wy);
          col = mix(faceCol, vec3(1.0), u_lightIntensity * lit);
        }
      }

      if (u_modActive == 0.0) {
        // Static branch — hard face/window shade (mirrors CPU generate()).
        rgb = col;
      } else {
        // Animated branch — add a faint glow halo around lit panes for twinkle.
        if (face != 0) {
          float fx = fract(u * 2.0);
          float fy = fract(vfloor);
          float halo = clamp(1.0 - (abs(fx - 0.5) + abs(fy - 0.475)) * 2.0, 0.0, 1.0);
          float wxo = (face == 2) ? floor(u * 2.0) + 2.0 : floor(u * 2.0);
          float lit = windowLit(cell, wxo, floor(vfloor));
          col = mix(col, mix(col, vec3(1.0), 0.4), halo * lit * u_lightIntensity * 0.5);
        }
        rgb = col;
      }
      bestDepth = depth;
      hit = true;
    }
  }

  if (!hit) rgb = bg;
  outColor = vec4(rgb, 1.0);
}
