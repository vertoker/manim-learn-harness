const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const exec = promisify(execFile);
const windows = process.platform === 'win32';
const executablePattern = /^python(?:\d+(?:\.\d+)*t?)?(?:\.exe)?$/i;
const probeScript = `import json, sys
info = {'python': sys.executable, 'pythonVersion': sys.version.split()[0], 'version': None}
try:
    import manim, av, manimpango, numpy
    info['version'] = str(manim.__version__)
except Exception:
    pass
print('MANIM_PYTHON_INFO=' + json.dumps(info))`;

function uniquePaths(paths) {
  const seen = new Set();
  return paths.filter(candidate => {
    if (typeof candidate !== 'string' || !candidate.trim()) return false;
    const key = windows ? candidate.toLowerCase() : candidate;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function environmentPythons(root) {
  if (!root) return [];
  return windows
    ? [path.join(root, 'Scripts', 'python.exe'), path.join(root, 'python.exe')]
    : [path.join(root, 'bin', 'python'), path.join(root, 'bin', 'python3')];
}

async function children(root, predicate = () => true) {
  if (!root) return [];
  try {
    const entries = await fs.readdir(root, { withFileTypes: true });
    return entries.filter(entry => (entry.isDirectory() || entry.isSymbolicLink()) && predicate(entry.name))
      .slice(0, 40).map(entry => path.join(root, entry.name));
  } catch { return []; }
}

async function existingExecutable(candidate) {
  // Windows Store's zero-byte execution aliases can launch an installer rather than Python.
  if (windows && /[\\/]Microsoft[\\/]WindowsApps[\\/]/i.test(candidate)) return false;
  try {
    const stat = await fs.stat(candidate);
    return stat.isFile() && stat.size > 0;
  } catch { return false; }
}

async function commandOnPath(name, extra = []) {
  const directories = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = [...extra, ...directories.map(directory => path.join(directory.replace(/^"|"$/g, ''), name))];
  for (const candidate of uniquePaths(candidates)) {
    if (path.isAbsolute(candidate) && await existingExecutable(candidate)) return candidate;
  }
  return null;
}

async function runDiscoveryCommand(command, args, signal) {
  if (!command) return '';
  try {
    const { stdout } = await exec(command, args, { windowsHide: true, signal, timeout: 5000, maxBuffer: 128 * 1024 });
    return stdout;
  } catch {
    signal.throwIfAborted();
    return '';
  }
}

function pathsFromListing(listing) {
  return listing.split(/\r?\n/).flatMap(line => {
    const match = windows
      ? line.match(/([A-Za-z]:[\\/].*?[\\/]python(?:\d+(?:\.\d+)*t?)?\.exe)\s*$/i)
      : line.match(/(\/.*?\/python(?:\d+(?:\.\d+)*t?)?)\s*$/);
    return match ? [match[1].trim()] : [];
  });
}

async function discoverPython(signal) {
  signal.throwIfAborted();
  const env = process.env;
  const home = os.homedir();
  const active = [env.VIRTUAL_ENV, env.CONDA_PREFIX].flatMap(environmentPythons);
  const pathDirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
  const names = windows ? ['python.exe', 'python3.exe'] : ['python3', 'python', 'python3.12', 'python3.13'];
  const fromPath = pathDirs.flatMap(directory => names.map(name => path.join(directory.replace(/^"|"$/g, ''), name)));
  const uv = await commandOnPath(windows ? 'uv.exe' : 'uv', [path.join(home, '.local', 'bin', windows ? 'uv.exe' : 'uv')]);
  const py = windows ? await commandOnPath('py.exe', env.SystemRoot ? [path.join(env.SystemRoot, 'py.exe')] : []) : null;
  const reg = windows && env.SystemRoot ? path.join(env.SystemRoot, 'System32', 'reg.exe') : null;

  const [launcher, uvList, uvTools, ...registry] = await Promise.all([
    runDiscoveryCommand(py, ['-0p'], signal),
    runDiscoveryCommand(uv, ['python', 'list', '--only-installed'], signal),
    runDiscoveryCommand(uv, ['tool', 'dir'], signal),
    ...['HKCU\\SOFTWARE\\Python', 'HKLM\\SOFTWARE\\Python', 'HKLM\\SOFTWARE\\WOW6432Node\\Python'].map(key =>
      runDiscoveryCommand(reg, ['query', key, '/s', '/v', 'ExecutablePath'], signal)),
  ]);

  const toolEnvironments = [
    uvTools.trim() && path.join(uvTools.trim(), 'manim'),
    env.PIPX_HOME && path.join(env.PIPX_HOME, 'venvs', 'manim'),
    path.join(home, '.local', 'share', 'pipx', 'venvs', 'manim'),
    path.join(home, '.local', 'pipx', 'venvs', 'manim'),
    path.join(home, 'pipx', 'venvs', 'manim'),
    path.join(home, 'manim-env'), path.join(home, 'manimations', '.venv'),
  ].flatMap(environmentPythons);

  const condaRoots = [path.join(home, '.conda', 'envs'), ...['anaconda3', 'miniconda3', 'miniforge3'].map(name => path.join(home, name, 'envs'))];
  const virtualRoots = [path.join(home, '.virtualenvs'), path.join(home, 'venvs'), path.join(home, 'Envs'), ...condaRoots];
  const virtualEnvironments = (await Promise.all(virtualRoots.map(root => children(root)))).flat(1).flatMap(environmentPythons);
  const installationRoots = windows ? [
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Python'),
    env.ProgramFiles, env['ProgramFiles(x86)'], env.SystemDrive && `${env.SystemDrive}\\`,
  ] : ['/usr', '/usr/local', '/opt', '/opt/homebrew'];
  const installed = (await Promise.all(installationRoots.map(root => children(root, name => /^python(?:[\d ._-]|$)/i.test(name))))).flat(1).flatMap(environmentPythons);
  const basePython = ['/usr/local', '/usr', '/opt/homebrew'].flatMap(environmentPythons);
  const candidates = uniquePaths([
    ...active, ...toolEnvironments, ...fromPath, ...pathsFromListing(launcher),
    ...virtualEnvironments, ...registry.flatMap(pathsFromListing), ...pathsFromListing(uvList), ...installed, ...(!windows ? basePython : []),
  ]).filter(candidate => path.isAbsolute(candidate) && executablePattern.test(path.basename(candidate)));
  const present = await Promise.all(candidates.map(async candidate => await existingExecutable(candidate) ? candidate : null));
  signal.throwIfAborted();
  return present.filter(Boolean);
}

async function probePython(python, signal) {
  if (!python || signal.aborted) { signal.throwIfAborted(); return null; }
  const command = path.isAbsolute(python) ? python : await commandOnPath(windows ? `${python}.exe` : python);
  if (!command || !await existingExecutable(command)) return null;
  try {
    const { stdout } = await exec(command, ['-c', probeScript], {
      cwd: __dirname, windowsHide: true, signal, timeout: 10000, maxBuffer: 256 * 1024,
      env: { ...process.env, PYTHONSAFEPATH: '1' },
    });
    const line = stdout.split(/\r?\n/).find(entry => entry.startsWith('MANIM_PYTHON_INFO='));
    if (!line) return null;
    const result = JSON.parse(line.slice('MANIM_PYTHON_INFO='.length));
    if (typeof result.python !== 'string' || !path.isAbsolute(result.python) || typeof result.pythonVersion !== 'string') return null;
    const executable = await existingExecutable(result.python) ? result.python : command;
    return { python: executable, pythonVersion: result.pythonVersion, version: typeof result.version === 'string' ? result.version : null };
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

async function selectPython(preferred, signal, { discover = discoverPython, probe = probePython } = {}) {
  signal.throwIfAborted();
  const hints = uniquePaths(preferred);
  let preferredDetected = null;
  for (const candidate of hints) {
    const result = await probe(candidate, signal);
    if (result?.version) return result;
    preferredDetected ??= result;
  }
  const candidates = uniquePaths([...hints, ...await discover(signal)]).slice(hints.length, hints.length + 36);
  const detected = [];
  for (let index = 0; index < candidates.length; index += 4) {
    const results = await Promise.all(candidates.slice(index, index + 4).map(candidate => probe(candidate, signal)));
    const ready = results.find(result => result?.version);
    if (ready) return ready;
    detected.push(...results.filter(Boolean));
  }
  // The documented installation uses Python 3.12; prefer it when a user needs to install Manim.
  return preferredDetected ?? detected.find(result => result.pythonVersion.startsWith('3.12.'))
    ?? detected.find(result => /^3\.(11|13|14)\./.test(result.pythonVersion)) ?? detected[0] ?? null;
}

function normalizePython(value) {
  const python = typeof value === 'string' ? value.trim().replace(/^"|"$/g, '') : '';
  if (python.length > 1024 || !(python === 'python' || python === 'python3' || path.isAbsolute(python))) {
    throw new Error('Enter the absolute path to the Python executable.');
  }
  if (path.isAbsolute(python) && !executablePattern.test(path.basename(python))) {
    throw new Error('Select a Python executable.');
  }
  return python;
}

module.exports = { discoverPython, probePython, selectPython, normalizePython };
