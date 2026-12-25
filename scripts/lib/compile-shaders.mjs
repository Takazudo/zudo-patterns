/**
 * Compiles and links WebGL2 fragment shaders in headless Chrome with its
 * software renderer. This is the compiler that browsers use, and it needs no
 * GPU, no native Node.js module and no browser driver.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const CHROME_PATHS = [
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

export const VERTEX_SHADER = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = (a_position + 1.0) * 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

/** Runs in the page. Its source text is copied there, so it uses nothing from outside. */
function compileAll({ vertexShader, shaders }) {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return { error: 'Chrome has no WebGL2' };
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexShader);
  const failures = [];
  for (const { name, source } of shaders) {
    const fragment = compile(gl.FRAGMENT_SHADER, source);
    const program = gl.createProgram();
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      failures.push({ name, log: gl.getShaderInfoLog(fragment) || gl.getProgramInfoLog(program) || 'no message' });
    }
    gl.deleteShader(fragment);
    gl.deleteProgram(program);
  }
  if (gl.isContextLost()) return { error: 'The WebGL2 context was lost' };
  return { compiled: shaders.length, failures };
}

function findChrome() {
  const chrome = process.env.CHROME_PATH ?? CHROME_PATHS.find((file) => existsSync(file));
  if (!chrome) throw new Error('Chrome was not found. Set CHROME_PATH to its program file.');
  return chrome;
}

/**
 * @param {Array<{ name: string, source: string }>} shaders complete fragment shaders
 * @returns {Array<{ name: string, log: string }>} the ones that do not compile and link
 */
export function compileShaders(shaders) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64');
  const page = `<!doctype html><meta charset="utf-8"><pre id="result"></pre><script>
const input = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob('${encode({ vertexShader: VERTEX_SHADER, shaders })}'), (c) => c.charCodeAt(0))));
let result;
try { result = (${compileAll})(input); } catch (error) { result = { error: String(error) }; }
const bytes = new TextEncoder().encode(JSON.stringify(result));
document.getElementById('result').textContent = 'RESULT:' + btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')) + ':END';
</script>`;
  const dir = mkdtempSync(path.join(tmpdir(), 'zudo-patterns-shaders-'));
  try {
    writeFileSync(path.join(dir, 'page.html'), page);
    const run = spawnSync(
      findChrome(),
      [
        '--headless=new',
        '--no-sandbox',
        '--use-gl=angle',
        '--use-angle=swiftshader',
        '--enable-unsafe-swiftshader',
        `--user-data-dir=${path.join(dir, 'profile')}`,
        '--dump-dom',
        `file://${path.join(dir, 'page.html')}`,
      ],
      { encoding: 'utf8', timeout: 600_000, maxBuffer: 256 * 1024 * 1024 },
    );
    const encoded = run.stdout?.match(/RESULT:([A-Za-z0-9+/=]+):END/)?.[1];
    if (!encoded) throw new Error(`Chrome gave no result (${run.error ?? `exit ${run.status}`}):\n${run.stderr?.slice(-2000)}`);
    const result = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    if (result.error) throw new Error(result.error);
    if (result.compiled !== shaders.length) throw new Error(`Chrome compiled ${result.compiled} of ${shaders.length} shaders`);
    return result.failures;
  } finally {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
