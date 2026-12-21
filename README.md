# Manim Demos for LearnHarness

Manim Demos brings short, carefully staged educational videos into [LearnHarness](https://github.com/amosblomqvist/learnharness). It makes mathematical ideas visible through moving graphs, vectors, geometric transformations, and explanatory diagrams inspired by the visual pedagogy of 3Blue1Brown.

![Example: a secant approaches the tangent on a parabola](docs/preview.png)

## Use in a lesson

1. Enable **Manim Demos** in **Settings → Community plugins**.
2. The plugin detects Python automatically and prefers an environment with Manim installed. The settings page has a **Render example animation** button for testing the installation without using a model.
3. In a teaching session, ask the teacher to animate a concept. For example, “Show how the secant becomes the tangent as two points converge, using Manim.”

The teacher dispatches the `manim_demo` tool when a staged animation helps an explanation. A background worker uses LearnHarness's existing **Demo builder** model setting to create a scene specification and render it locally. Once the MP4 has been checked for playable video, the lesson receives a player, chapter controls and a download link. Rendering itself uses the computer's CPU. The model calls follow the existing LearnHarness provider and background-work settings.

The built-in interactive `demo` and static `visual` tools remain available. Manim Demos specializes in rendered videos and chaptered visual presentations.

## Install Manim

The plugin requires LearnHarness 0.9.1 or later and Manim Community 0.22.1 in a local Python 3.12 environment. Install Manim with an isolated environment using the [official installation instructions](https://docs.manim.community/en/stable/installation.html).

On Windows, with [uv](https://docs.astral.sh/uv/) installed:

```powershell
uv venv --python 3.12 manim-env
uv pip install --python manim-env\Scripts\python.exe manim==0.22.1
```

On macOS/Linux:

```bash
uv venv --python 3.12 manim-env
uv pip install --python manim-env/bin/python manim==0.22.1
```

Open the plugin's settings. Python is detected from active virtual environments, PATH, registered Windows installations, the Python launcher, uv, and common virtual environment locations. If the correct environment is missing, enter its absolute Python executable path and select **Check and save**. Use **Render example animation** to verify local playback. The plugin also accepts an existing `python` or `python3` from the application's PATH. No LaTeX installation is required for its Unicode math labels.

The generated video and its editable JSON scene are saved under the plugin's own `data/renders/` directory, unless a developer uses a local build with a separate render directory. The background tasks and video references are recorded through the public LearnHarness plugin API.

The renderer accepts a bounded, declarative set of 2D Manim objects and animations. It runs the packaged Python renderer and uses a restricted arithmetic interpreter for function plots. Generated scene descriptions cannot execute arbitrary Python or shell commands. For details, see [scene format](src/scene-guide.md).

## Development

From a clone of this repository, create the environment, build and test:

```powershell
uv venv --python 3.12 .venv
uv pip install --python .venv\Scripts\python.exe -r requirements.txt
npm run build
npm test
npm run smoke
```

For development on macOS/Linux, use `.venv/bin/python` instead. `npm run build` makes a local build that points to the repository's `.venv` and `runtime/renders/`. After moving the project, rebuild it. To install into a specific LearnHarness profile:

```powershell
npm run install:local -- "<LearnHarness data directory>/plugins"
```

Refresh Community plugins and enable the new plugin. Restart LearnHarness after changing loaded plugin code. The bundled installer replaces only `dist/` and preserves sibling plugin data.

For a portable release, run `npm run build:release`, then `.venv/Scripts/python.exe scripts/package_release.py` (or `.venv/bin/python` on macOS/Linux). This produces a release ZIP with a root manifest and no development paths. The LearnHarness catalog independently reviews first-time listings.

## License

AGPL-3.0-only. Manim Community is distributed separately under its MIT license. This project is an independent community plugin.
