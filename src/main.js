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

function nativeVideo(doc, blob, title) {
  const url = URL.createObjectURL(blob);
  const player = element(doc, 'video', '', 'w-full rounded-lg bg-black');
  player.src = url;
  player.controls = true;
  player.preload = 'metadata';
  player.playsInline = true;
  player.setAttribute('aria-label', title);
  player.style.aspectRatio = '16 / 9';
  return {
    player, url,
    dispose() { player.pause(); player.removeAttribute('src'); player.load(); URL.revokeObjectURL(url); },
  };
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
  let video;
  let player;
  const cleanup = () => {
    video?.dispose();
    container.replaceChildren();
  };
  loadVideo(ctx, id, tool.signal, (done, total) => { status.textContent = `Loading animation… ${Math.round(done / total * 100)}%`; })
    .then(({ meta, blob }) => {
      if (tool.signal.aborted) return;
      video = nativeVideo(doc, blob, title);
      player = video.player;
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
      download.href = video.url;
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
    const status = element(doc, 'p', 'Finding Python…', 'text-xs text-muted-foreground');
    status.setAttribute('role', 'status');
    const label = element(doc, 'label', 'Python executable', 'block space-y-1 text-xs font-medium');
    const row = element(doc, 'div', '', 'flex items-center gap-2');
    const executable = element(doc, 'input', '', 'min-w-0 flex-1 rounded-md border bg-background p-2 text-sm');
    executable.type = 'text';
    executable.id = 'manim-python-executable';
    label.htmlFor = executable.id;
    executable.placeholder = 'Path to Python executable';
    executable.setAttribute('aria-label', 'Python executable');
    executable.spellcheck = false;
    let selectedPath = '';
    let ready = false;
    let busy = true;
    let video;
    function updateControls() {
      executable.disabled = busy;
      save.disabled = busy || !executable.value.trim();
      previewButton.disabled = busy || !ready || executable.value.trim() !== selectedPath;
    }
    function showRuntime(result) {
      selectedPath = result.python;
      executable.value = selectedPath;
      ready = Boolean(result.version);
      status.textContent = ready ? `Manim ${result.version} ready.` : result.error;
    }
    function clearVideo() {
      video?.dispose();
      video = null;
      preview.replaceChildren();
    }
    const save = button(doc, 'Check and save', async () => {
      busy = true;
      updateControls();
      status.textContent = 'Checking Python…';
      try {
        const result = await ctx.call('configure_python', { python: executable.value });
        if (signal.aborted) return;
        showRuntime(result);
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      } finally { busy = false; if (!signal.aborted) updateControls(); }
    });
    row.append(executable, save);
    content.append(label, row, status);
    const preview = element(doc, 'div');
    const previewButton = button(doc, 'Render example animation', async () => {
      busy = true;
      updateControls();
      status.textContent = 'Rendering example…';
      clearVideo();
      try {
        const result = await ctx.call('preview');
        if (signal.aborted) return;
        const { blob } = await loadVideo(ctx, result.renderId, signal, (done, total) => {
          status.textContent = `Loading video… ${Math.round(done / total * 100)}%`;
        });
        if (signal.aborted) return;
        video = nativeVideo(doc, blob, 'Manim example animation');
        video.player.addEventListener('error', () => { if (!signal.aborted) status.textContent = 'Example video could not be played.'; });
        preview.append(video.player);
        status.textContent = 'Example rendered successfully.';
      } catch (error) {
        if (!signal.aborted) status.textContent = `Example failed: ${error.message}`;
      } finally { busy = false; if (!signal.aborted) updateControls(); }
    });
    content.append(previewButton, preview);
    container.append(content);
    executable.addEventListener('input', updateControls);
    updateControls();
    ctx.call('status').then(result => {
      if (signal.aborted) return;
      showRuntime(result);
    }).catch(error => { if (!signal.aborted) status.textContent = error.message; })
      .finally(() => { busy = false; if (!signal.aborted) updateControls(); });
    return () => { clearVideo(); container.replaceChildren(); };
  });
}
