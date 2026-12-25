#!/usr/bin/env node
/**
 * GLSL forbidden-identifier guard — fails if any shader source declares an
 * identifier forbidden by OpenGL ES Shading Language 3.00 §3.8: a language
 * keyword, a future-reserved token, or the implementation-reserved `gl_`
 * prefix (variable / function-parameter / function name).
 *
 * ## Why this exists
 *
 * Pattern fragment shaders are assembled (lib chunks prepended) and compiled
 * LAZILY by the GPU runtime — only when a pattern is actually selected/rendered
 * in a real WebGL2 context. The vitest suite exercises the CPU `generate()`
 * path; it never compiles the GLSL, and CI's headless lane has no live WebGL2
 * compiler either. So a shader that declares `float half = …` (or `active`,
 * `input`, `output`, …) passes every gate and only explodes in the browser:
 *
 *     Failed to compile fragment shader "polka-pulse-grid":
 *     ERROR: 0:NNN: 'half' : Illegal use of reserved word
 *
 * That was a real, fleet-wide bug: 15 `.frag` files declared `float half` and
 * one declared `float active` — every one of them threw the instant the
 * randomizer landed on it. This guard turns "don't name a variable with a
 * reserved word" into a regression-proof, no-GPU-needed static invariant.
 *
 * ## What it checks
 *
 * Comments and preprocessor directives are stripped first. Then a lightweight
 * token scanner finds declaration names after built-in or custom types,
 * including later names in comma-separated declarations and struct names. It
 * does NOT flag legal qualifier/type syntax or forbidden words in comments and
 * preprocessor directives.
 *
 * ## Usage
 *
 *   node scripts/check-glsl-reserved-words.mjs
 *   # exit 0 = clean; exit 1 = violations
 */

import { readFileSync, readdirSync, existsSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, '..');

// Directories holding hand-written shader source (pattern .frag + lib chunks).
const SHADER_DIRS = [
  join(REPO_ROOT, 'packages', 'patterns', 'src', 'patterns'),
  join(REPO_ROOT, 'packages', 'sdk', 'src', 'glsl'),
];

const SHADER_EXT = /\.(frag|vert|glsl)(\.glsl)?$/;

// Complete normalized tables from Khronos GLSL ES 3.00 rev. 6 §3.8,
// pp. 24–26. The spec prints `volatile` twice; the future-reserved table below
// intentionally keeps its first occurrence only, giving 97 unique tokens.
const GLSL_ES_300_KEYWORD_LIST = [
  'const', 'uniform', 'layout', 'centroid', 'flat', 'smooth',
  'break', 'continue', 'do', 'for', 'while', 'switch', 'case', 'default',
  'if', 'else', 'in', 'out', 'inout', 'float', 'int', 'void', 'bool',
  'true', 'false', 'invariant', 'discard', 'return',
  'mat2', 'mat3', 'mat4', 'mat2x2', 'mat2x3', 'mat2x4',
  'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3', 'mat4x4',
  'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4',
  'bvec2', 'bvec3', 'bvec4', 'uint', 'uvec2', 'uvec3', 'uvec4',
  'lowp', 'mediump', 'highp', 'precision',
  'sampler2D', 'sampler3D', 'samplerCube', 'sampler2DShadow',
  'samplerCubeShadow', 'sampler2DArray', 'sampler2DArrayShadow',
  'isampler2D', 'isampler3D', 'isamplerCube', 'isampler2DArray',
  'usampler2D', 'usampler3D', 'usamplerCube', 'usampler2DArray', 'struct',
];

const GLSL_ES_300_RESERVED_FOR_FUTURE_LIST = [
  'attribute', 'varying', 'coherent', 'volatile', 'restrict', 'readonly',
  'writeonly', 'resource', 'atomic_uint', 'noperspective', 'patch', 'sample',
  'subroutine', 'common', 'partition', 'active', 'asm', 'class', 'union',
  'enum', 'typedef', 'template', 'this', 'goto', 'inline', 'noinline',
  'public', 'static', 'extern', 'external', 'interface', 'long', 'short',
  'double', 'half', 'fixed', 'unsigned', 'superp', 'input', 'output',
  'hvec2', 'hvec3', 'hvec4', 'dvec2', 'dvec3', 'dvec4',
  'fvec2', 'fvec3', 'fvec4', 'sampler3DRect', 'filter',
  'image1D', 'image2D', 'image3D', 'imageCube',
  'iimage1D', 'iimage2D', 'iimage3D', 'iimageCube',
  'uimage1D', 'uimage2D', 'uimage3D', 'uimageCube',
  'image1DArray', 'image2DArray', 'iimage1DArray', 'iimage2DArray',
  'uimage1DArray', 'uimage2DArray', 'imageBuffer', 'iimageBuffer',
  'uimageBuffer', 'sampler1D', 'sampler1DShadow', 'sampler1DArray',
  'sampler1DArrayShadow', 'isampler1D', 'isampler1DArray', 'usampler1D',
  'usampler1DArray', 'sampler2DRect', 'sampler2DRectShadow',
  'isampler2DRect', 'usampler2DRect', 'samplerBuffer', 'isamplerBuffer',
  'usamplerBuffer', 'sampler2DMS', 'isampler2DMS', 'usampler2DMS',
  'sampler2DMSArray', 'isampler2DMSArray', 'usampler2DMSArray',
  'sizeof', 'cast', 'namespace', 'using',
];

export const GLSL_ES_300_KEYWORDS = new Set(GLSL_ES_300_KEYWORD_LIST);
export const GLSL_ES_300_RESERVED_FOR_FUTURE = new Set(
  GLSL_ES_300_RESERVED_FOR_FUTURE_LIST,
);
export const GLSL_ES_300_FORBIDDEN_IDENTIFIERS = new Set([
  ...GLSL_ES_300_KEYWORDS,
  ...GLSL_ES_300_RESERVED_FOR_FUTURE,
]);

// Load-time count gates make a dropped/duplicated table entry fail every CLI,
// CI, and b4push invocation instead of silently reopening a lexical blind spot.
if (
  GLSL_ES_300_KEYWORD_LIST.length !== 73 ||
  GLSL_ES_300_KEYWORDS.size !== 73 ||
  GLSL_ES_300_RESERVED_FOR_FUTURE_LIST.length !== 97 ||
  GLSL_ES_300_RESERVED_FOR_FUTURE.size !== 97 ||
  GLSL_ES_300_FORBIDDEN_IDENTIFIERS.size !== 170
) {
  throw new Error(
    'GLSL ES 3.00 §3.8 table drift: expected 73 keywords + 97 future-reserved = 170 forbidden identifiers',
  );
}

// GLSL type keywords a declaration / parameter can start with. Custom type
// names are handled separately by the token scanner.
const TYPE_KEYWORDS = new Set([
  'void', 'bool', 'int', 'uint', 'float', 'double',
  'vec2', 'vec3', 'vec4',
  'bvec2', 'bvec3', 'bvec4',
  'ivec2', 'ivec3', 'ivec4',
  'uvec2', 'uvec3', 'uvec4',
  'mat2', 'mat3', 'mat4',
  'mat2x2', 'mat2x3', 'mat2x4',
  'mat3x2', 'mat3x3', 'mat3x4',
  'mat4x2', 'mat4x3', 'mat4x4',
  'sampler2D', 'sampler3D', 'samplerCube', 'sampler2DShadow',
  'samplerCubeShadow', 'sampler2DArray', 'sampler2DArrayShadow',
  'isampler2D', 'isampler3D', 'isamplerCube', 'isampler2DArray',
  'usampler2D', 'usampler3D', 'usamplerCube', 'usampler2DArray',
]);

const INTERFACE_BLOCK_STORAGE_QUALIFIERS = new Set([
  'in', 'out', 'uniform',
]);

const IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const TOKEN_RE = /[A-Za-z_][A-Za-z0-9_]*|[^\s]/g;

/** Strip GLSL block and line comments, preserving newlines for line numbers. */
export function stripGlslComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/\/\/[^\n]*/g, '');
}

/** Strip `#` directives (including continuations), preserving line numbers. */
export function stripGlslPreprocessorDirectives(src) {
  let continuation = false;
  return src
    .split('\n')
    .map((line) => {
      const isDirective = continuation || /^[ \t]*#/.test(line);
      if (!isDirective) return line;

      continuation = /\\[ \t]*\r?$/.test(line);
      return ' '.repeat(line.length);
    })
    .join('\n');
}

/** Tokenize only the syntax needed to recognize declarations and nesting. */
function tokenizeGlsl(src) {
  const tokens = [];
  const parenStack = [];
  const bracketStack = [];
  const braceStack = [];
  let line = 1;
  let nextNewline = src.indexOf('\n');
  let match;

  TOKEN_RE.lastIndex = 0;
  while ((match = TOKEN_RE.exec(src)) !== null) {
    while (nextNewline !== -1 && nextNewline < match.index) {
      line += 1;
      nextNewline = src.indexOf('\n', nextNewline + 1);
    }

    const value = match[0];
    const token = {
      value,
      index: match.index,
      line,
      parenDepth: parenStack.length,
      bracketDepth: bracketStack.length,
      braceDepth: braceStack.length,
      enclosingParens: [...parenStack],
      pairedBraceTokenIndex: undefined,
    };
    const tokenIndex = tokens.push(token) - 1;

    if (value === '(') parenStack.push(tokenIndex);
    else if (value === ')') parenStack.pop();
    else if (value === '[') bracketStack.push(tokenIndex);
    else if (value === ']') bracketStack.pop();
    else if (value === '{') braceStack.push(tokenIndex);
    else if (value === '}') {
      const openingBraceTokenIndex = braceStack.pop();
      if (openingBraceTokenIndex !== undefined) {
        tokens[openingBraceTokenIndex].pairedBraceTokenIndex = tokenIndex;
        token.pairedBraceTokenIndex = openingBraceTokenIndex;
      }
    }
  }

  return tokens;
}

function isIdentifierToken(token) {
  return Boolean(token && IDENTIFIER_RE.test(token.value));
}

function isForbiddenIdentifier(ident) {
  return GLSL_ES_300_FORBIDDEN_IDENTIFIERS.has(ident) || ident.startsWith('gl_');
}

function isPossibleDeclarationType(token) {
  if (!isIdentifierToken(token)) return false;
  if (TYPE_KEYWORDS.has(token.value)) return true;

  // Two adjacent ordinary identifiers are the unambiguous custom-type/name
  // shape in GLSL. Excluding language tokens here is what keeps legal forms
  // such as `centroid in vec2 interpolant` from treating qualifiers as types.
  return !isForbiddenIdentifier(token.value);
}

function hasSameNesting(a, b) {
  return (
    a.parenDepth === b.parenDepth &&
    a.bracketDepth === b.bracketDepth &&
    a.braceDepth === b.braceDepth
  );
}

/**
 * Recognize the `{ ... }` body of a struct or GLSL ES 3.00 interface block.
 * The returned tag is undefined for an anonymous struct. Other braces (function
 * and control-flow bodies) are deliberately excluded from this bounded pass.
 */
function findDeclarationBody(tokens, openingBraceTokenIndex) {
  const openingBrace = tokens[openingBraceTokenIndex];
  if (
    openingBrace?.value !== '{' ||
    openingBrace.pairedBraceTokenIndex === undefined
  ) {
    return undefined;
  }

  const possibleTag = tokens[openingBraceTokenIndex - 1];
  if (
    possibleTag?.value === 'struct' &&
    hasSameNesting(possibleTag, openingBrace)
  ) {
    return { openingBrace, tag: undefined };
  }

  if (
    !isIdentifierToken(possibleTag) ||
    !hasSameNesting(possibleTag, openingBrace)
  ) {
    return undefined;
  }

  const tokenBeforeTag = tokens[openingBraceTokenIndex - 2];
  if (
    tokenBeforeTag?.value === 'struct' &&
    hasSameNesting(tokenBeforeTag, openingBrace)
  ) {
    return { openingBrace, tag: possibleTag };
  }

  // Interface-block headers may include layout/interpolation qualifiers. Walk
  // only the current declaration header, stopping at the prior statement/body.
  for (let i = openingBraceTokenIndex - 2; i >= 0; i -= 1) {
    const token = tokens[i];
    if (token.braceDepth < openingBrace.braceDepth) break;
    if (
      token.value === '}' &&
      token.braceDepth === openingBrace.braceDepth + 1
    ) {
      break;
    }
    if (!hasSameNesting(token, openingBrace)) continue;
    if ([';', '{', '}'].includes(token.value)) break;
    if (INTERFACE_BLOCK_STORAGE_QUALIFIERS.has(token.value)) {
      return { openingBrace, tag: possibleTag };
    }
  }

  return undefined;
}

/**
 * Pure scanner used by both the CLI and its regression test. Returning a
 * structured list (rather than printing here) keeps comments, legal prefixes,
 * and future fixtures testable without touching the filesystem or process.
 */
export function findForbiddenIdentifierViolations(source, file = '<inline>') {
  const violationTokens = [];
  const sourceLines = source.split('\n');
  const stripped = stripGlslPreprocessorDirectives(stripGlslComments(source));
  const tokens = tokenizeGlsl(stripped);
  const recordedTokenIndexes = new Set();

  const recordViolation = (token) => {
    if (
      recordedTokenIndexes.has(token.index) ||
      !isForbiddenIdentifier(token.value)
    ) {
      return;
    }

    recordedTokenIndexes.add(token.index);
    violationTokens.push(token);
  };

  // Struct and interface-block declarators sit after a complete `{ ... }`
  // body, so the ordinary adjacent type/name scan cannot reach them. Pair the
  // braces first, then inspect only the bounded declarator list ending at this
  // declaration's semicolon. This also avoids treating function bodies as
  // declaration bodies or commas inside initializers as new declarators.
  for (let i = 0; i < tokens.length; i += 1) {
    const declarationBody = findDeclarationBody(tokens, i);
    if (!declarationBody) continue;

    if (declarationBody.tag) recordViolation(declarationBody.tag);

    let expectsDeclarator = true;
    for (
      let j = declarationBody.openingBrace.pairedBraceTokenIndex + 1;
      j < tokens.length;
      j += 1
    ) {
      const token = tokens[j];
      if (
        token.parenDepth < declarationBody.openingBrace.parenDepth ||
        token.bracketDepth < declarationBody.openingBrace.bracketDepth ||
        token.braceDepth < declarationBody.openingBrace.braceDepth
      ) {
        break;
      }
      if (!hasSameNesting(declarationBody.openingBrace, token)) continue;
      if (token.value === ';') break;
      if (['{', '}', ')'].includes(token.value)) break;

      if (expectsDeclarator) {
        if (!isIdentifierToken(token)) break;
        recordViolation(token);
        expectsDeclarator = false;
      } else if (token.value === ',') {
        expectsDeclarator = true;
      }
    }
  }

  // A declaration-shaped `type name (` opens a function parameter list. A
  // comma at that nesting level starts the next independently typed parameter,
  // not another declarator belonging to the current parameter.
  const functionParameterOpeners = new Set();
  for (let i = 0; i < tokens.length - 2; i += 1) {
    const type = tokens[i];
    const name = tokens[i + 1];
    const openParen = tokens[i + 2];
    if (
      isPossibleDeclarationType(type) &&
      isIdentifierToken(name) &&
      openParen.value === '(' &&
      hasSameNesting(type, name) &&
      hasSameNesting(name, openParen)
    ) {
      functionParameterOpeners.add(i + 2);
    }
  }

  for (let i = 0; i < tokens.length - 1; i += 1) {
    const type = tokens[i];
    const name = tokens[i + 1];

    // Struct tags are declaration names even though `struct` is not itself a
    // type followed directly by a declarator.
    if (type.value === 'struct' && isIdentifierToken(name)) {
      recordViolation(name);
    }

    if (
      !isPossibleDeclarationType(type) ||
      !isIdentifierToken(name) ||
      !hasSameNesting(type, name)
    ) {
      continue;
    }

    recordViolation(name);

    const isFunctionParameter = name.enclosingParens.some((openIndex) =>
      functionParameterOpeners.has(openIndex),
    );

    // Continue through this declaration at the name's nesting level. Commas
    // inside constructors, calls, array subscripts, or initializer blocks are
    // deeper and therefore ignored.
    for (let j = i + 2; j < tokens.length; j += 1) {
      const token = tokens[j];
      if (
        token.parenDepth < name.parenDepth ||
        token.bracketDepth < name.bracketDepth ||
        token.braceDepth < name.braceDepth
      ) {
        break;
      }
      if (!hasSameNesting(name, token)) continue;

      if ([';', '{', '}', ')'].includes(token.value)) break;
      if (token.value !== ',') continue;
      if (isFunctionParameter) break;

      const nextDeclarator = tokens[j + 1];
      if (
        isIdentifierToken(nextDeclarator) &&
        hasSameNesting(name, nextDeclarator)
      ) {
        recordViolation(nextDeclarator);
      }
    }
  }

  return violationTokens
    .sort((a, b) => a.index - b.index)
    .map((token) => ({
      file,
      line: token.line,
      ident: token.value,
      text: sourceLines[token.line - 1]?.trim() ?? '',
    }));
}

/** Recursively collect shader source files under a directory. */
function collectShaderFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      out.push(...collectShaderFiles(full));
    } else if (SHADER_EXT.test(name)) {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const violations = [];
  for (const dir of SHADER_DIRS) {
    for (const file of collectShaderFiles(dir)) {
      violations.push(...findForbiddenIdentifierViolations(
        readFileSync(file, 'utf8'),
        relative(REPO_ROOT, file),
      ));
    }
  }

  if (violations.length === 0) {
    console.log('glsl-reserved-words: scanned shader sources, 0 violations');
    return 0;
  }

  console.error(
    `glsl-reserved-words: ${violations.length} violation${violations.length === 1 ? '' : 's'} ` +
      '(GLSL ES 3.00 forbidden token used as an identifier — will fail shader compilation)',
  );
  for (const v of violations) {
    console.error(`\n  ${v.file}:${v.line}  forbidden identifier '${v.ident}'`);
    console.error(`    ${v.text}`);
  }
  console.error(
    '\nRename the offending identifier (e.g. `half` → `halfCell`, `active` → `isActive`).',
  );
  return 1;
}

if (process.argv[1] && resolve(process.argv[1]) === __filename) {
  process.exitCode = main();
}
