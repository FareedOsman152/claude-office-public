// Regenerates assets/icon.svg and assets/icon.png from the shared spark shape.
// Run: node tools/make-icon.mjs   (PNG needs ImageMagick's `convert`)
import { writeFileSync } from 'fs';
import { execFileSync } from 'child_process';
import { SPARK, sparkSvgPath } from '../renderer/spark.js';

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<rect x="16" y="16" width="480" height="480" rx="110" fill="#F4EDE2"/>
<path d="${sparkSvgPath(SPARK, 200, 256, 256)}" fill="#D97757"/>
</svg>
`;
const dir = new URL('../assets/', import.meta.url).pathname;
writeFileSync(dir + 'icon.svg', svg);
execFileSync('convert', ['-background', 'none', '-density', '200', dir + 'icon.svg', '-resize', '512x512', dir + 'icon.png']);
console.log('icon written');
