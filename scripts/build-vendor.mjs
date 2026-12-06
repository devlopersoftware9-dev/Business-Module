// Bundles Firebase SDK + copies PDF/Excel libraries into public/vendor so the
// app has no build step at deploy time and works offline as a PWA.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('public/vendor', { recursive: true });
await build({ entryPoints: ['scripts/firebase-entry.js'], bundle: true, format: 'esm', minify: true, outfile: 'public/vendor/firebase.js', target: 'es2020' });
copyFileSync('node_modules/jspdf/dist/jspdf.umd.min.js', 'public/vendor/jspdf.umd.min.js');
copyFileSync('node_modules/jspdf-autotable/dist/jspdf.plugin.autotable.min.js', 'public/vendor/jspdf.plugin.autotable.min.js');
copyFileSync('node_modules/exceljs/dist/exceljs.min.js', 'public/vendor/exceljs.min.js');
console.log('vendor built');
