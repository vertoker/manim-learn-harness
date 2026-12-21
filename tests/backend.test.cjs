const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { activate, createRenderer } = require('../dist/backend.cjs');
const config = require('../dist/runtime.json');
const script = path.resolve(__dirname, '../dist/renderer.py');

test('registers a native teacher background tool and uses the Demo builder model', async t => {
  const contributions = {};
  const controller = new AbortController();
  const parent = path.resolve(__dirname, '../runtime');
  await fs.mkdir(parent, { recursive: true });
  const dataDirectory = await fs.mkdtemp(path.join(parent, 'context-'));
  t.after(() => fs.rm(dataDirectory, { recursive: true, force: true }));
  await activate({
    directory: path.dirname(script), dataDirectory, signal: controller.signal,
    workers: { register: definition => { contributions.worker = definition; } },
    registerInstructions: value => { contributions.instructions = value; },
    registerTools: value => { contributions.tools = value; },
    createBackgroundTool: (_context, definition) => definition,
    inference: { catalog: async () => ({ rolePins: { demoBuilder: { model: { provider: 'example', id: 'demo-model' }, thinkingLevel: 'low' } } }) },
    handle: (name, handler) => { contributions[name] = handler; },
  });
  assert.deepEqual(contributions.tools.agents, ['teacher']);
  assert.match(contributions.instructions.text, /manim_demo/);
  const [tool] = contributions.tools.create({ chatId: 'test-chat', agent: 'teacher' });
  assert.equal(tool.name, 'manim_demo');
  assert.equal(tool.workerId, contributions.worker.id);
  const [workerTool] = contributions.worker.tools({ taskId: 'test-worker', signal: controller.signal });
  assert.equal(workerTool.name, 'render_manim_scene');
  assert.equal(typeof workerTool.execute, 'function');
  assert.deepEqual(workerTool.parameters.required, ['scene_json']);
  const input = { title: 'Vector', brief: 'Visualize adding two vectors on a grid.' };
  const prepared = await tool.prepare(input);
  assert.deepEqual(prepared.model, { provider: 'example', id: 'demo-model', thinkingLevel: 'low' });
  assert.match(prepared.prompt, /adding two vectors/);
  const formatted = tool.format({ status: 'succeeded', result: { renderId: 'render', notes: 'Look at the resultant.' } });
  assert.equal(formatted.data.renderId, 'render');
  assert.equal(typeof contributions.preview, 'function');
  const status = await contributions.status();
  assert.equal(status.version, '0.22.1');
  await contributions.configure_python({ python: config.python });
  const saved = JSON.parse(await fs.readFile(path.join(dataDirectory, 'manim-settings.json'), 'utf8'));
  assert.equal(saved.python, config.python);
});

test('generates, verifies, and serves a real video without touching LearnHarness data', async t => {
  const parent = path.resolve(__dirname, '../runtime');
  await fs.mkdir(parent, { recursive: true });
  const renders = await fs.mkdtemp(path.join(parent, 'test-'));
  t.after(() => fs.rm(renders, { recursive: true, force: true }));
  const renderer = createRenderer({ ...config, renders }, script);
  const plan = JSON.stringify({
    objects: { vector: { type: 'arrow', start: [0, 0], end: [2, 1], color: 'blue' },
      label: { type: 'text', text: 'Вектор', at: [0, 2], size: 40 } },
    steps: [{ chapter: 'Вектор', duration: 0.6, actions: [{ op: 'draw', id: 'vector' }, { op: 'show', id: 'label' }] },
      { chapter: 'Поворот', duration: 0.6, actions: [{ op: 'rotate', id: 'vector', angle: 90, about: [0, 0] }] }],
  });
  const result = await renderer.render(plan, 'test-task', new AbortController().signal);
  assert.equal(result.taskId, 'test-task');
  assert.equal(result.chapters.length, 2);
  assert.equal(result.width, 1280);
  assert.ok(result.duration >= 1);
  const saved = await renderer.metadata(result.renderId);
  assert.equal(saved.bytes, result.bytes);
  const data = Buffer.from(await renderer.chunk({ renderId: result.renderId, index: 0 }), 'base64');
  assert.ok(data.includes(Buffer.from('ftyp')));
  await assert.rejects(renderer.metadata('../secret'), /Invalid Manim render ID/);
  await assert.rejects(renderer.chunk({ renderId: result.renderId, index: -1 }), /Invalid media chunk index/);
  await assert.rejects(renderer.render(plan, 'cancelled', AbortSignal.abort()), /aborted/i);
  const invalid = JSON.stringify({
    objects: { axes: { type: 'axes', x_range: [-2, 2, 1], y_range: [-2, 2, 1] },
      plot: { type: 'plot', axes: 'axes', expression: '__import__("os")', x_range: [-1, 1] } },
    steps: [{ duration: 1, actions: [{ op: 'draw', id: 'plot' }] }],
  });
  await assert.rejects(renderer.render(invalid, 'invalid', new AbortController().signal), /Unsupported plot expression/);
  assert.deepEqual(await fs.readdir(renders), [result.renderId]);
});
