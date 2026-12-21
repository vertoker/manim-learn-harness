const assert = require('node:assert/strict');
const test = require('node:test');
const { selectPython, probePython, normalizePython } = require('../dist/python-runtime.cjs');
const config = require('../dist/runtime.json');

const signal = new AbortController().signal;

test('prefers a configured Manim environment without searching other installations', async () => {
  const result = await selectPython(['configured'], signal, {
    discover: () => { throw new Error('Unnecessary search'); },
    probe: async python => ({ python, pythonVersion: '3.12.13', version: '0.22.1' }),
  });
  assert.equal(result.python, 'configured');
});

test('selects a discovered Manim Python even if an earlier interpreter lacks Manim', async () => {
  const probed = [];
  const result = await selectPython(['missing', 'system'], signal, {
    discover: async () => ['system', 'virtualenv', 'other'],
    probe: async python => {
      probed.push(python);
      if (python === 'missing') return null;
      return { python, pythonVersion: '3.12.13', version: python === 'virtualenv' ? '0.22.1' : null };
    },
  });
  assert.equal(result.python, 'virtualenv');
  assert.equal(probed.filter(python => python === 'system').length, 1);
});

test('reports an installed Python without Manim and allows manual fallback', async () => {
  const python = { python: 'system', pythonVersion: '3.12.13', version: null };
  assert.deepEqual(await selectPython([], signal, {
    discover: async () => ['system'], probe: async () => python,
  }), python);
  assert.equal(await selectPython([], signal, { discover: async () => [], probe: async () => null }), null);
});

test('prefers the recommended Python version when none have Manim yet', async () => {
  const result = await selectPython([], signal, {
    discover: async () => ['3.15.2', '3.10.11', '3.12.13'],
    probe: async version => ({ python: version, pythonVersion: version, version: null }),
  });
  assert.equal(result.pythonVersion, '3.12.13');
});

test('probes the development Python and resolves its actual executable', async () => {
  const result = await probePython(normalizePython(`"${config.python}"`), signal);
  assert.equal(result.version, '0.22.1');
  assert.match(result.pythonVersion, /^3\.12\./);
  assert.throws(() => normalizePython('not-a-python-command'), /absolute path/);
});
