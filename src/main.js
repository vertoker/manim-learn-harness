function element(document, tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderId(tool) {
  return tool.output?.renderId ?? tool.output?.result?.renderId;
}

function button(document, text, handler) {
  const node = element(document, 'button', text, 'rounded-md border px-3 py-1.5 text-xs hover:bg-muted');
  node.type = 'button';
  node.addEventListener('click', handler);
  return node;
}

async function loadVideo(ctx, id, signal, progress) {
  const meta = await ctx.call('media_info', { renderId: id });
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!Number.isInteger(meta.chunks) || meta.chunks < 1 || meta.chunks > 64) throw new Error('Invalid video metadata');
  const parts = [];
  for (let index = 0; index < meta.chunks; index++) {
    const encoded = await ctx.call('media_chunk', { renderId: id, index });
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const bytes = Uint8Array.from(atob(encoded), character => character.charCodeAt(0));
    parts.push(bytes);
    progress(index + 1, meta.chunks);
  }
  const blob = new Blob(parts, { type: 'video/mp4' });
  if (blob.size !== meta.bytes) throw new Error('Video download was incomplete');
  return { meta, blob };
}

function mountPlayer(ctx, container, tool) {
  const doc = container.ownerDocument;
  const id = renderId(tool);
  const title = typeof tool.input?.title === 'string' ? tool.input.title : 'Manim animation';
  const notes = tool.output?.notes ?? tool.output?.result?.notes;
  const card = element(doc, 'section', '', 'space-y-3 rounded-xl border bg-card p-3 text-card-foreground');
  const heading = element(doc, 'h4', title, 'text-sm font-semibold');
  const status = element(doc, 'p', 'Loading animation…', 'text-xs text-muted-foreground');
  status.setAttribute('role', 'status');
  card.append(heading, status);
  container.append(card);
  let url;
  let player;
  const cleanup = () => {
    if (player) { player.pause(); player.removeAttribute('src'); player.load(); }
    if (url) URL.revokeObjectURL(url);
    container.replaceChildren();
  };
  loadVideo(ctx, id, tool.signal, (done, total) => { status.textContent = `Loading animation… ${Math.round(done / total * 100)}%`; })
    .then(({ meta, blob }) => {
      if (tool.signal.aborted) return;
      url = URL.createObjectURL(blob);
      player = element(doc, 'video', '', 'w-full rounded-lg bg-black');
      player.src = url;
      player.controls = true;
      player.preload = 'metadata';
      player.playsInline = true;
      player.setAttribute('aria-label', title);
      player.style.aspectRatio = '16 / 9';
      player.addEventListener('error', () => { status.textContent = 'The video could not be played. Try downloading the MP4.'; });
      const chapters = Array.isArray(meta.chapters) ? meta.chapters : [];
      const controls = element(doc, 'div', '', 'flex flex-wrap items-center gap-2');
      let pauseAt = null;
      const select = element(doc, 'select', '', 'max-w-full flex-1 rounded-md border bg-background px-2 py-1.5 text-xs');
      select.setAttribute('aria-label', 'Animation chapter');
      chapters.forEach((chapter, index) => {
        const option = element(doc, 'option', chapter.label);
        option.value = String(index);
        select.append(option);
      });
      function currentChapter() {
        let current = 0;
        chapters.forEach((chapter, index) => { if (chapter.time <= player.currentTime + 0.05) current = index; });
        return current;
      }
      function seek(index, playChapter = false) {
        const chapter = chapters[index];
        if (!chapter) return;
        player.pause();
        pauseAt = playChapter ? chapters[index + 1]?.time ?? meta.duration : null;
        player.currentTime = chapter.time;
        select.value = String(index);
        if (playChapter) player.play().catch(() => { pauseAt = null; });
      }
      select.addEventListener('change', () => seek(Number(select.value)));
      player.addEventListener('timeupdate', () => {
        if (pauseAt !== null && player.currentTime >= pauseAt - 0.05) { player.pause(); pauseAt = null; }
        select.value = String(currentChapter());
      });
      if (chapters.length > 1) {
        controls.append(button(doc, '‹', () => seek(Math.max(0, currentChapter() - 1))), select,
          button(doc, '›', () => seek(Math.min(chapters.length - 1, currentChapter() + 1))),
          button(doc, 'Play chapter', () => seek(Number(select.value), true)));
      }
      const download = element(doc, 'a', 'Download MP4', 'rounded-md border px-3 py-1.5 text-xs hover:bg-muted');
      download.href = url;
      download.download = `${title.replace(/[\\/:*?"<>|]/g, '_').slice(0, 100)}.mp4`;
      controls.append(download);
      status.textContent = `Manim · ${Math.round(meta.duration)} s · 720p`;
      card.append(player, controls);
      if (typeof notes === 'string' && notes.trim()) card.append(element(doc, 'p', notes, 'text-sm leading-relaxed'));
    }).catch(error => {
      if (!tool.signal.aborted) {
        status.textContent = `Animation unavailable: ${error.message}`;
        status.setAttribute('role', 'alert');
      }
    });
  return cleanup;
}

export function activate(ctx) {
  ctx.registerToolRenderer({
    toolName: 'manim_demo', backgroundPresentation: 'plain',
    mount(container, tool) {
      if (tool.state === 'output-available' && renderId(tool)) return mountPlayer(ctx, container, tool);
      if (!tool.background) {
        // The native host supplies its job status for uncustomized tools. This
        // compact acknowledgement is durable and does not claim completion.
        const text = tool.state === 'output-error' ? tool.errorText || 'Manim dispatch failed' : tool.state === 'output-available' ? 'Manim demo dispatched' : 'Preparing Manim demo…';
        container.append(element(container.ownerDocument, 'p', text, 'text-xs text-muted-foreground'));
      } else {
        container.append(element(container.ownerDocument, 'p', tool.errorText || 'Manim animation unavailable', 'text-sm text-muted-foreground'));
      }
      return () => container.replaceChildren();
    },
  });
  ctx.registerSettings((container, signal) => {
    const doc = container.ownerDocument;
    const content = element(doc, 'div', '', 'space-y-3 text-sm');
    content.append(element(doc, 'p', 'Manim Demos adds a background animation tool to the teacher. Ask for an animated explanation or chaptered visual presentation in any teaching session. It uses the configured Demo builder model.'));
    const status = element(doc, 'p', 'Checking local renderer…', 'text-muted-foreground');
    status.setAttribute('role', 'status');
    const install = element(doc, 'p', 'Install Manim Community in a Python 3.12 virtual environment (pip install manim==0.22.1), then enter that environment’s Python executable.', 'text-xs text-muted-foreground');
    const label = element(doc, 'label', 'Python executable', 'block text-xs font-medium');
    const executable = element(doc, 'input', '', 'w-full rounded-md border bg-background p-2 text-sm');
    executable.type = 'text';
    executable.placeholder = 'C:\\path\\to\\.venv\\Scripts\\python.exe';
    executable.disabled = true;
    label.append(executable);
    const save = button(doc, 'Check and save', async () => {
      save.disabled = true;
      status.textContent = 'Checking Manim…';
      try {
        const result = await ctx.call('configure_python', { python: executable.value });
        if (signal.aborted) return;
        status.textContent = `Manim ${result.version} ready.`;
        previewButton.disabled = false;
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      } finally { save.disabled = false; }
    });
    save.disabled = true;
    content.append(install, label, save, status);
    const preview = element(doc, 'div');
    let disposePreview;
    const previewButton = button(doc, 'Render sample animation', async () => {
      previewButton.disabled = true;
      status.textContent = 'Rendering sample animation…';
      disposePreview?.();
      try {
        const result = await ctx.call('preview');
        if (signal.aborted) return;
        disposePreview = mountPlayer(ctx, preview, { input: { title: 'Derivative as a limit' }, output: result, signal });
        status.textContent = 'Sample rendered successfully.';
      } catch (error) {
        if (!signal.aborted) status.textContent = `Sample failed: ${error.message}`;
      } finally { previewButton.disabled = false; }
    });
    previewButton.disabled = true;
    content.append(previewButton, preview);
    container.append(content);
    ctx.call('status').then(data => {
      if (signal.aborted) return;
      executable.value = data.python;
      executable.disabled = false;
      save.disabled = false;
      status.textContent = data.version ? `Manim ${data.version} ready.` : data.error;
      previewButton.disabled = !data.version;
      content.append(element(doc, 'p', `Animation files: ${data.renders}`, 'break-all text-xs text-muted-foreground'));
    }).catch(error => { if (!signal.aborted) status.textContent = error.message; });
    return () => { disposePreview?.(); container.replaceChildren(); };
  });
}
