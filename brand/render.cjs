const fs = require('node:fs');
const path = require('node:path');
const { Resvg } = require('@resvg/resvg-js');
const sharp = require('sharp');

const dist = path.join(__dirname, 'dist');
const read = name => fs.readFileSync(path.join(__dirname, 'source', name + '.svg'), 'utf8');
const inner = name => read(name).trim().replace(/^<svg[^>]*>\s*|\s*<\/svg>$/g, '');
const save = (name, data) => fs.writeFileSync(path.join(dist, name), data);
const mark = inner('mark');
const word = inner('wordmark');
const edge = inner('edge');

function svg(width, height, content) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">
  ${content}
</svg>\n`;
}

function lockup(fill) {
  return svg(320, 64, `<g fill="${fill}">
    <g transform="translate(4 4) scale(3.5)">${mark}</g>
    <g transform="translate(78 43) scale(.625)">${word}</g>
  </g>`);
}

const card = svg(1200, 630, `<rect width="1200" height="630" fill="#191b1d"/>
  ${edge}
  <g transform="translate(1200 630) rotate(180)">${edge}</g>
  <g fill="white">
    <g transform="translate(480 125) scale(15)">${mark}</g>
    <g transform="translate(410.093 470.454)">${word}</g>
  </g>`);

async function png(name, source, width, background) {
  const raster = new Resvg(source, {
    fitTo: { mode: 'width', value: width * 3 },
    font: { loadSystemFonts: false },
  }).render();
  const bytes = await sharp(raster.asPng()).flatten({ background }).resize(width)
    .png({ compressionLevel: 9 }).toBuffer();
  save(name, bytes);
}

async function render() {
  fs.mkdirSync(dist, { recursive: true });
  save('mark.svg', read('mark'));
  save('lockup.svg', lockup('#191b1d'));
  save('lockup-white.svg', lockup('#fff'));
  save('favicon.svg', svg(16, 16, `<style>
    svg { fill: #111 }
    @media (prefers-color-scheme: dark) { svg { fill: #fff } }
  </style>
  ${mark}`));
  for (const size of [16, 32]) {
    await png(`favicon-${size}x${size}.png`, svg(16, 16, mark), size, '#fff');
  }
  await png('social-card.png', card, 1200, '#191b1d');
}

render().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
