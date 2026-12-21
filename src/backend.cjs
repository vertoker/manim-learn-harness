const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');

const TOOL = 'manim_demo';
const MAX_VIDEO_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 512 * 1024;
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const textResult = (text, details, isError = false) => ({
  content: [{ type: 'text', text }], details, isError,
});

function checkPython(python, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(python, ['-c', 'import manim; print(manim.__version__)'], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    child.stdout.on('data', data => { output = (output + data.toString('utf8')).slice(-200); });
    child.stderr.resume();
    const abort = () => child.kill();
    const timer = setTimeout(abort, 10000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
    child.once('error', () => { clean(); reject(new Error('Python could not be started. Configure a Python executable with Manim installed.')); });
    child.once('close', code => {
      clean();
      if (code !== 0 || !output.trim()) reject(new Error('Manim is unavailable in this Python environment. Install Manim and select its Python executable.'));
      else if (signal.aborted) reject(new Error('Manim check cancelled'));
      else resolve(output.trim());
    });
  });
}

function runRenderer(python, script, directory, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const child = spawn(python, [script, directory], {
      cwd: directory, windowsHide: true,
      env: { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let tail = '';
    let stopReason;
    const collect = chunk => { tail = (tail + chunk.toString('utf8')).slice(-7000); };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const stop = reason => {
      stopReason ??= reason;
      child.kill();
    };
    const abort = () => stop('Manim render cancelled');
    const timer = setTimeout(() => stop('Manim render exceeded 150 seconds'), 150000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    const clean = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); };
    child.once('error', error => { clean(); reject(error); });
    child.once('close', code => {
      clean();
      if (stopReason) reject(new Error(stopReason));
      else if (code !== 0) reject(new Error(`Manim render failed. ${tail.trim().slice(-3000)}`));
      else resolve();
    });
  });
}

function createRenderer(config, script) {
  const root = path.resolve(config.renders);
  function artifactDirectory(id) {
    if (typeof id !== 'string' || !idPattern.test(id)) throw new Error('Invalid Manim render ID');
    return path.join(root, id);
  }
  async function metadata(id) {
    const directory = artifactDirectory(id);
    const result = JSON.parse(await fs.readFile(path.join(directory, 'metadata.json'), 'utf8'));
    if (result.renderId !== id || !Number.isInteger(result.bytes) || result.bytes <= 0 || result.bytes > MAX_VIDEO_BYTES) {
      throw new Error('Invalid Manim render metadata');
    }
    const stat = await fs.stat(path.join(directory, 'animation.mp4'));
    if (!stat.isFile() || stat.size !== result.bytes) throw new Error('Manim video is missing or incomplete');
    return result;
  }
  return {
    async render(sceneJson, taskId, signal) {
      signal.throwIfAborted();
      if (typeof sceneJson !== 'string' || sceneJson.length > 30000) throw new Error('Scene JSON must be at most 30,000 characters');
      const scene = JSON.parse(sceneJson);
      const id = randomUUID();
      const directory = artifactDirectory(id);
      await fs.mkdir(root, { recursive: true });
      await fs.mkdir(directory);
      try {
        await fs.writeFile(path.join(directory, 'scene.json'), JSON.stringify(scene, null, 2));
        await runRenderer(config.python, script, directory, signal);
        signal.throwIfAborted();
        const info = JSON.parse(await fs.readFile(path.join(directory, 'render-info.json'), 'utf8'));
        const stat = await fs.stat(path.join(directory, 'animation.mp4'));
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_VIDEO_BYTES) throw new Error('Manim video is empty or exceeds 32 MiB');
        const result = { ...info, renderId: id, taskId, bytes: stat.size };
        await fs.writeFile(path.join(directory, 'metadata.json'), JSON.stringify(result));
        signal.throwIfAborted();
        return result;
      } catch (error) {
        await fs.rm(directory, { recursive: true, force: true });
        throw error;
      }
    },
    metadata,
    async chunk({ renderId, index }) {
      if (!Number.isSafeInteger(index) || index < 0) throw new Error('Invalid media chunk index');
      const meta = await metadata(renderId);
      const offset = index * CHUNK_BYTES;
      if (offset >= meta.bytes) throw new Error('Media chunk out of range');
      const file = await fs.open(path.join(artifactDirectory(renderId), 'animation.mp4'), 'r');
      try {
        const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, meta.bytes - offset));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, offset);
        if (bytesRead !== buffer.length) throw new Error('Incomplete video chunk');
        return buffer.toString('base64');
      } finally { await file.close(); }
    },
  };
}

exports.activate = async ctx => {
  const local = JSON.parse(await fs.readFile(path.join(ctx.directory, 'runtime.json'), 'utf8'));
  const settingsFile = path.join(ctx.dataDirectory, 'manim-settings.json');
  const settings = await fs.readFile(settingsFile, 'utf8').then(JSON.parse).catch(error => {
    if (error.code === 'ENOENT') return {};
    throw error;
  });
  const config = {
    python: settings.python || local.python || (process.platform === 'win32' ? 'python' : 'python3'),
    renders: local.renders || path.join(ctx.dataDirectory, 'renders'),
  };
  const guide = await fs.readFile(path.join(ctx.directory, 'scene-guide.md'), 'utf8');
  const renderer = createRenderer(config, path.join(ctx.directory, 'renderer.py'));
  ctx.workers.register({
    id: 'manim-animation',
    instructions: guide,
    resultSchema: {
      type: 'object', additionalProperties: false, required: ['renderId', 'notes'],
      properties: { renderId: { type: 'string' }, notes: { type: 'string', minLength: 1, maxLength: 700 } },
    },
    tools: worker => [{
      name: 'render_manim_scene', label: 'Render and verify Manim animation',
      description: 'Render the complete declarative JSON scene, verify video playback and obtain the render ID.',
      parameters: { type: 'object', additionalProperties: false, required: ['scene_json'], properties: { scene_json: { type: 'string', minLength: 2, maxLength: 30000 } } },
      async execute(_callId, input, signal) {
        const combined = AbortSignal.any([ctx.signal, worker.signal, ...(signal ? [signal] : [])]);
        try {
          const meta = await renderer.render(input.scene_json, worker.taskId, combined);
          return textResult(`PASSED: verified ${meta.duration.toFixed(1)} second Manim video. Submit renderId ${meta.renderId} with teaching notes.`, { renderId: meta.renderId, duration: meta.duration });
        } catch (error) {
          if (combined.aborted) throw error;
          return textResult(`Render failed: ${error.message}. Correct the scene JSON and render again.`, {}, true);
        }
      },
    }],
    async validateResult(result, worker) {
      const meta = await renderer.metadata(result.renderId);
      if (meta.taskId !== worker.taskId) throw new Error('Submit a successful render ID belonging to this task.');
      if (!result.notes.trim()) throw new Error('Provide a short teaching cue.');
    },
  });
  ctx.registerInstructions({
    agents: ['teacher'],
    text: 'Manim Demos is available alongside the native demo and visual tools. Use manim_demo when a mathematical, scientific, algorithmic, or geometric concept benefits from a carefully staged animated visual explanation (moving shapes, graphs, vectors, transformations, evolving systems, step-by-step formulas). It is especially useful for a 3Blue1Brown-inspired educational animation or chaptered visual presentation. Dispatch it proactively when animation teaches a concept, or at the learner’s request. Provide a standalone brief with exact mathematics, initial/final states, semantic colors, labels in learner language, visual sequence and the insight to notice. Keep the lesson moving while the background animation is built. When the verified artifact arrives, teach from its visible objects and chapters. Use the existing demo tool for learner-controlled simulations or parameter sliders. A dispatch acknowledgement is not proof of a successful render.',
  });
  ctx.registerTools({
    agents: ['teacher'],
    create: context => [ctx.createBackgroundTool(context, {
      name: TOOL, label: 'Manim Demos', workerId: 'manim-animation',
      description: 'Dispatch a Manim animated visual explanation or a chaptered, step-by-step presentation in the lesson. The renderer is tested before delivery. Use for dynamic geometric/mathematical/scientific explanations.',
      parameters: {
        type: 'object', additionalProperties: false, required: ['title', 'brief'],
        properties: { title: { type: 'string', minLength: 1, maxLength: 120 }, brief: { type: 'string', minLength: 20, maxLength: 10000 } },
      },
      async prepare(input) {
        const catalog = await ctx.inference.catalog();
        const pin = catalog.rolePins.demoBuilder;
        if (!pin) throw new Error('Set the Demo builder model in LearnHarness model settings to render Manim Demos.');
        await checkPython(config.python, ctx.signal);
        return {
          input, prompt: `Title: ${input.title}\nStandalone visual brief:\n${input.brief}\nBuild and verify a Manim scene, then submit the verified ID and teaching notes.`,
          model: { ...pin.model, ...(pin.thinkingLevel ? { thinkingLevel: pin.thinkingLevel } : {}) },
          maxTurns: 8, timeoutMs: 480000,
        };
      },
      format(outcome) {
        return outcome.status === 'succeeded'
          ? { text: `Manim animation rendered and verified. ${outcome.result.notes}`, data: outcome.result }
          : { text: `Manim animation ${outcome.status}: ${outcome.error.message}` };
      },
    })],
  });
  ctx.handle('media_info', async input => {
    const meta = await renderer.metadata(input?.renderId);
    const { taskId, ...publicMeta } = meta;
    return { ...publicMeta, chunks: Math.ceil(meta.bytes / CHUNK_BYTES) };
  });
  ctx.handle('media_chunk', input => renderer.chunk(input ?? {}));
  ctx.handle('status', async () => {
    let version = null;
    let error = null;
    try { version = await checkPython(config.python, ctx.signal); }
    catch (failure) { error = failure.message; }
    return { python: config.python, renders: config.renders, version, error };
  });
  ctx.handle('configure_python', async input => {
    const python = typeof input?.python === 'string' ? input.python.trim() : '';
    if (python.length > 1024 || !(python === 'python' || python === 'python3' || path.isAbsolute(python))) {
      throw new Error('Enter an absolute Python executable path (or python/python3 from PATH).');
    }
    if (path.isAbsolute(python) && !/^python(?:[0-9.]+)?(?:\.exe)?$/i.test(path.basename(python))) {
      throw new Error('Select a Python executable.');
    }
    const version = await checkPython(python, ctx.signal);
    ctx.signal.throwIfAborted();
    await fs.mkdir(ctx.dataDirectory, { recursive: true });
    const pending = `${settingsFile}.${randomUUID()}.tmp`;
    try {
      await fs.writeFile(pending, JSON.stringify({ python }, null, 2));
      ctx.signal.throwIfAborted();
      await fs.rename(pending, settingsFile);
    } finally { await fs.rm(pending, { force: true }); }
    config.python = python;
    return { version };
  });
  ctx.handle('preview', async () => {
    const sample = await fs.readFile(path.join(ctx.directory, 'preview.json'), 'utf8');
    const meta = await renderer.render(sample, 'settings-preview', ctx.signal);
    return { renderId: meta.renderId, notes: 'The secant approaches the tangent as the two points converge.' };
  });
};

exports.createRenderer = createRenderer;
