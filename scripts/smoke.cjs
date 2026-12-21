const fs = require('node:fs/promises');
const path = require('node:path');
const { createRenderer } = require('../dist/backend.cjs');

(async () => {
  const config = require('../dist/runtime.json');
  const scene = await fs.readFile(path.join(__dirname, '../examples/derivative.json'), 'utf8');
  const renderer = createRenderer(config, path.join(__dirname, '../dist/renderer.py'));
  const result = await renderer.render(scene, 'local-smoke-test', new AbortController().signal);
  const chunk = await renderer.chunk({ renderId: result.renderId, index: 0 });
  if (!Buffer.from(chunk, 'base64').includes(Buffer.from('ftyp'))) throw new Error('Video header missing');
  console.log(JSON.stringify({ ...result, video: path.join(config.renders, result.renderId, 'animation.mp4') }, null, 2));
})().catch(error => { console.error(error); process.exitCode = 1; });
