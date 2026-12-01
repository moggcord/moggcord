'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function rebuild(clientRoot, extensionRoot) {
  clientRoot = path.resolve(clientRoot);
  const client = JSON.parse(fs.readFileSync(path.join(clientRoot, 'package.json'), 'utf8'));
  if (client.name !== 'moggcord') throw new Error('Choose the extracted Moggcord client source folder.');
  const editorPath = path.join(clientRoot, 'browser/monacoWin.html');
  const originalEditor = fs.readFileSync(editorPath);
  try {
    fs.copyFileSync(path.join(extensionRoot, 'quickcss.html'), editorPath);
    execFileSync(process.execPath, ['scripts/build/buildWeb.mjs', '--standalone', '--disable-updater', '--skip-extension'], { cwd: clientRoot, stdio: 'inherit' });
  } finally { fs.writeFileSync(editorPath, originalEditor); }
  fs.mkdirSync(path.join(extensionRoot, 'dist'), { recursive: true });
  for (const [source, target] of [['extension.js', 'moggcord.js'], ['extension.css', 'moggcord.css'], ['extension.js.map', 'extension.js.map'], ['extension.css.map', 'extension.css.map'], ['extension.js.LEGAL.txt', 'extension.js.LEGAL.txt']]) {
    fs.copyFileSync(path.join(clientRoot, 'dist/browser', source), path.join(extensionRoot, 'dist', target));
  }
  const rendererPath = path.join(extensionRoot, 'dist/moggcord.js');
  const renderer = fs.readFileSync(rendererPath, 'utf8');
  fs.writeFileSync(rendererPath, '"use strict";if (/^\\/(?:app|channels)(?:\\/|$)/.test(location.pathname)) {' + renderer + '\n}\n');
  fs.cpSync(path.join(clientRoot, 'dist/browser/vendor'), path.join(extensionRoot, 'vendor'), { recursive: true });
  fs.copyFileSync(path.join(clientRoot, 'node_modules/monaco-editor/LICENSE'), path.join(extensionRoot, 'vendor/monaco/LICENSE.txt'));
  fs.copyFileSync(path.join(clientRoot, 'LICENSE'), path.join(extensionRoot, 'LICENSE.txt'));
  const manifestPath = path.join(extensionRoot, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const revision = manifest.version.split('.')[3] || '0';
  manifest.version = `${client.version}.${revision}`;
  manifest.version_name = `${client.version} (Web ${revision})`;
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  return manifest.version;
}

if (require.main === module) {
  try {
    const clientRoot = process.argv[2] || path.resolve(__dirname, '..', '..');
    if (!fs.existsSync(path.join(clientRoot, 'package.json'))) throw new Error('Usage: node rebuild.cjs /path/to/moggcord-source');
    const version = rebuild(clientRoot, __dirname);
    console.log(`Moggcord Web ${version} rebuilt. Reload the extension and Discord Web.`);
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { rebuild };
