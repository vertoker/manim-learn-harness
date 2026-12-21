const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
fs.mkdirSync(dist, { recursive: true });
for (const name of ['manifest.json', 'backend.cjs', 'python-runtime.cjs', 'main.js', 'renderer.py', 'scene-guide.md']) {
  fs.copyFileSync(path.join(root, 'src', name), path.join(dist, name));
}
fs.copyFileSync(path.join(root, 'examples', 'derivative.json'), path.join(dist, 'preview.json'));
const python = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
const config = {
  python: path.join(root, '.venv', ...python),
  renders: path.join(root, 'runtime', 'renders'),
};
const local = process.argv.includes('--local');
if (local && !fs.existsSync(config.python)) throw new Error('Create the Manim virtual environment before building.');
fs.writeFileSync(path.join(dist, 'runtime.json'), JSON.stringify(local ? config : {}, null, 2));
console.log(`Built ${dist}`);
