// Inlines the page and the preview image into one Worker file: dist/worker.js
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const page = readFileSync('src/page.html', 'utf8');
const admin = readFileSync('src/admin.html', 'utf8');
const og = readFileSync('src/og.png').toString('base64');
let src = readFileSync('src/worker.js', 'utf8');
src = src.replace("/*__PAGE__*/''", JSON.stringify(page)).replace("/*__ADMIN__*/''", JSON.stringify(admin)).replace("/*__OG__*/''", JSON.stringify(og));
mkdirSync('dist', { recursive: true });
writeFileSync('dist/worker.js', src);
console.log('built dist/worker.js', (src.length / 1024).toFixed(0) + ' KB');
