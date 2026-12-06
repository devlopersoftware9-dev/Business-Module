// Builds apps-script/Index.html (one file to paste into Apps Script) from styles + client code.
import { readFileSync, writeFileSync } from 'node:fs';
const css = readFileSync('apps-script/src/styles.css', 'utf8');
const js = readFileSync('apps-script/src/client.js', 'utf8');
const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${css}
</style>
</head>
<body>
<div id="app"></div>
<div id="toast" class="toast hidden"></div>
<script>
${js.replace(/<\/script/gi, '<\\/script')}
</script>
</body>
</html>
`;
writeFileSync('apps-script/Index.html', html);
console.log('apps-script/Index.html written', html.length, 'chars');
