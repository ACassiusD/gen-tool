// Gallery and pipeline editor. Both use the same job records as Create.
const GALLERY_PAGE_SIZE = 24;
let studioJobs = [];
let galleryItems = [];
let gallerySelected = '';
let galleryLimit = GALLERY_PAGE_SIZE;
let gallerySignature = '';
let gallerySelecting = false;
const gallerySelection = new Set();
const galleryVideoObserver = new IntersectionObserver(entries => {
  for (const {target, isIntersecting} of entries) {
    if (!isIntersecting) continue;
    galleryVideoObserver.unobserve(target);
    target.src = target.dataset.src;
  }
}, {rootMargin: '160px'});

function element(tag, text, className) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

function galleryWorkflowNames(job) {
  const request = job.request || {};
  return [...new Set(['workflow', 'video_workflow', 'edit_workflow']
    .map(field => job.workflow_names?.[field] || workflowFor(request[field])?.name)
    .filter(Boolean).concat(Object.values(job.pipeline_records || {}).flatMap(step => step.workflows || [])))];
}

function galleryMedia(item, thumbnail = false) {
  const node = element(item.isVideo ? 'video' : 'img');
  if (item.isVideo) {
    node.preload = thumbnail ? 'auto' : 'metadata';
    node.controls = !thumbnail;
    node.muted = thumbnail;
    node.playsInline = true;
    if (thumbnail) {
      node.setAttribute('aria-hidden', 'true');
      node.dataset.src = item.url;
      node.addEventListener('loadeddata', () => {
        if (node.duration > 0.5 && node.currentTime === 0) node.currentTime = 0.25;
      }, {once: true});
      galleryVideoObserver.observe(node);
      return node;
    }
  } else {
    node.alt = thumbnail ? '' : item.alt;
    if (thumbnail) node.loading = 'lazy';
  }
  node.src = item.url;
  return node;
}

function renderGallery(force = false) {
  const media = $('galleryMedia').value;
  const mode = $('galleryMode').value;
  const query = $('gallerySearch').value.trim().toLowerCase();
  const terms = query ? query.split(/\s+/) : [];
  const oldest = $('gallerySort').value === 'old';
  const sorted = [...studioJobs].sort((a, b) => oldest ? a.created - b.created : b.created - a.created);
  galleryItems = sorted.flatMap(job => {
    if (mode && resultMode(job) !== mode) return [];
    const text = [job.request?.idea, resultModes[resultMode(job)], ...galleryWorkflowNames(job),
      ...resultPrompts(job).map(([, label, value]) => label + ' ' + value)].join(' ').toLowerCase();
    return (job.assets || []).flatMap((asset, index) => {
      const isVideo = /\.(mp4|webm|mov)$/i.test(asset.filename);
      const isImage = /\.(png|jpe?g|webp|bmp|gif)$/i.test(asset.filename);
      if (!(isVideo || isImage) || (media === 'video' && !isVideo) || (media === 'image' && !isImage)) return [];
      if (terms.length && !terms.every(word => (text + ' ' + asset.filename.toLowerCase()).includes(word))) return [];
      const output = job.pipeline_outputs?.find(item => item.asset === index);
      return [{key: `${job.id}:${index}`, job, asset, index, isVideo, url: resultMediaUrl(job.id, index),
        alt: job.request?.idea || asset.filename, label: output?.label || asset.pipeline_label || ''}];
    });
  });
  const displayed = galleryItems.slice(0, galleryLimit);
  if (!galleryItems.some(item => item.key === gallerySelected)) gallerySelected = '';
  const signature = JSON.stringify(displayed.map(({key, asset, job}) => [key, asset.filename, job.state,
    job.comfy_stages, job.pipeline_outputs, job.pipeline_records]));
  if (!force && signature === gallerySignature) return;
  gallerySignature = signature;
  galleryVideoObserver.disconnect();
  $('galleryGrid').replaceChildren(...displayed.map(item => {
    const card = element('button', undefined, 'gallery-card');
    card.type = 'button';
    card.dataset.key = item.key;
    card.setAttribute('aria-pressed', String(gallerySelecting ? gallerySelection.has(item.job.id) : item.key === gallerySelected));
    const preview = element('span', undefined, 'gallery-thumbnail');
    const node = galleryMedia(item, true);
    node.onerror = () => {
      node.hidden = true;
      preview.prepend(element('span', 'Preview unavailable', 'hint'));
    };
    preview.append(node);
    if (item.isVideo) preview.append(element('span', 'Video', 'gallery-video-badge'));
    const title = element('strong', item.label || item.asset.filename);
    const meta = element('small', resultModes[resultMode(item.job)] || 'Generated media');
    card.append(preview, title, meta);
    if (gallerySelecting) {
      if (['running', 'queued'].includes(item.job.state)) card.disabled = true;
      preview.append(element('span', gallerySelection.has(item.job.id) ? '✓' : '', 'gallery-selection-marker'));
      card.onclick = () => {
        if (gallerySelection.has(item.job.id)) gallerySelection.delete(item.job.id);
        else gallerySelection.add(item.job.id);
        renderGallery(true);
        [...$('galleryGrid').children].find(button => button.dataset.key === item.key)?.focus();
      };
    } else {
      card.onclick = () => selectGalleryItem(item.key, true);
      card.ondblclick = () => openLightbox(galleryItems, galleryItems.findIndex(value => value.key === item.key));
    }
    return card;
  }));
  const count = galleryItems.length;
  $('galleryCount').textContent = gallerySelecting ? `${gallerySelection.size} selected. Each selection includes all files from that generation.`
    : count ? (count === 1 ? '1 item' : `${count} items`)
    : query || mode || media !== 'all' ? 'No results match these filters.' : 'Generated images and videos will appear here.';
  $('galleryMore').hidden = count <= galleryLimit;
  $('galleryDeleteSelected').disabled = !gallerySelection.size;
  if (gallerySelecting) $('galleryInfo').hidden = true;
  else selectGalleryItem(gallerySelected);
}

function selectGalleryItem(key, reveal = false) {
  gallerySelected = key;
  for (const button of $('galleryGrid').children) button.setAttribute('aria-pressed', String(button.dataset.key === key));
  const item = galleryItems.find(entry => entry.key === key);
  const info = $('galleryInfo');
  info.hidden = !item;
  if (!item) {
    info.replaceChildren();
    return;
  }
  const {job, asset, index, url, isVideo} = item;
  const previous = info.dataset.item === key ? info.querySelector('.job-prompts') : null;
  info.dataset.item = key;
  const header = element('div', undefined, 'gallery-preview-header');
  const date = new Date(job.created * 1000);
  const created = Number.isFinite(date.getTime()) ? resultDate.format(date) : '';
  const position = galleryItems.findIndex(entry => entry.key === key);
  const mode = resultModes[resultMode(job)] || (isVideo ? 'Video' : 'Image');
  const summary = element('div', undefined, 'gallery-preview-summary');
  summary.append(element('strong', mode));
  if (created) summary.append(element('span', created));
  if (item.label) summary.append(element('span', item.label));
  const controls = element('div', undefined, 'gallery-preview-controls');
  const close = resultButton('Close', () => selectGalleryItem(''));
  close.setAttribute('aria-label', 'Close result details');
  if (galleryItems.length > 1) {
    const previousItem = resultButton('‹', () => selectGalleryItem(galleryItems[position - 1].key));
    previousItem.setAttribute('aria-label', 'Previous media');
    previousItem.disabled = position === 0;
    const next = resultButton('›', () => selectGalleryItem(galleryItems[position + 1].key));
    next.setAttribute('aria-label', 'Next media');
    next.disabled = position === galleryItems.length - 1;
    controls.append(previousItem, next);
  }
  controls.append(close);
  header.append(summary, controls);
  const preview = galleryMedia(item);
  preview.classList.add('gallery-preview');
  const meta = element('dl', undefined, 'gallery-meta');
  const seed = (asset.pipeline_node && job.pipeline_records?.[asset.pipeline_node]?.seed) ?? job.seed ?? job.request?.seed;
  for (const [label, value] of [['File', asset.filename], ['Seed', typeof seed === 'number' ? seed : '']]) {
    if (value !== '' && value !== undefined) meta.append(element('dt', label), element('dd', value));
  }
  const actions = element('div', undefined, 'job-frame-toolbar');
  actions.append(resultButton('Full size', () => openLightbox(galleryItems, galleryItems.findIndex(entry => entry.key === key)), 'job-view'));
  const download = element('a', 'Download');
  download.href = url;
  download.download = asset.filename;
  actions.append(download);
  if (job.original_suffix) {
    actions.append(resultButton(isVideo ? 'View source image' : 'View original', () => openLightbox([
      {url: originalUrl(job.id), isVideo: false, alt: 'Original image', label: 'Original'}, item], 0)));
  }
  if (!isVideo && asset.kind === 'images') {
    const source = {job: job.id, asset: index};
    actions.append(resultButton('Revise', () => { openTab('create'); reviseResult(source, url); }),
      resultButton('Animate', () => animateResult(job, asset, index, url)),
      resultButton('Ask about this photo', () => askAboutResult(job, index, url)));
  }
  info.replaceChildren(header, preview, actions, meta);
  const prompts = renderResultPrompts(job, {open: previous?.open ?? false, tab: previous?.dataset.promptTab}, 'gallery');
  if (prompts) info.append(prompts);
  if (job.state !== 'running') {
    const management = element('div', undefined, 'job-frame-toolbar result-setup-actions');
    management.append(resultButton('Load setup', guarded(() => restoreResult(job))));
    management.append(resultButton('View inputs', () => openGenerationInputs(job)));
    if (job.comfy_stages?.length || job.prompt_id) management.append(resultButton('Open in ComfyUI', () => openResultWorkflow(job)));
    management.append(resultButton('Delete result', () => confirmDeleteResult(job), 'danger'));
    info.append(management);
  }
  if (reveal) header.scrollIntoView({block: 'start'});
}

$('galleryFolder').onclick = guarded(() => api('images-folder', {}));
$('gallerySelectResults').onclick = () => {
  gallerySelecting = !gallerySelecting;
  gallerySelection.clear();
  $('gallerySelectResults').setAttribute('aria-pressed', String(gallerySelecting));
  $('gallerySelectResults').textContent = gallerySelecting ? 'Done selecting' : 'Select results';
  $('galleryDeleteSelected').hidden = !gallerySelecting;
  renderGallery(true);
};
$('galleryDeleteSelected').onclick = () => {
  const selected = studioJobs.filter(job => gallerySelection.has(job.id));
  if (selected.length) confirmDeleteResults(selected, () => {
    gallerySelection.clear();
    renderGallery(true);
  });
};
for (const id of ['gallerySearch', 'galleryMedia', 'galleryMode', 'gallerySort']) {
  $(id).oninput = () => { galleryLimit = GALLERY_PAGE_SIZE; renderGallery(true); };
}
$('galleryMore').onclick = () => { galleryLimit += GALLERY_PAGE_SIZE; renderGallery(true); };
options($('galleryMode'), Object.entries(resultModes), 'All modes');

function receiveStudioJobs(jobs, changed) {
  studioJobs = jobs;
  if (typeof renderQueue === 'function') renderQueue(jobs);
  if (typeof renderComparison === 'function') renderComparison(jobs);
  if (changed && !$('gallery').hidden) renderGallery();
  if (!pipelineRunId) {
    const latest = jobs.filter(job => resultMode(job) === 'pipeline').sort((a, b) => b.created - a.created)[0];
    if (latest) pipelineRunId = latest.id;
  }
  if (pipelineRunId) renderPipelineRun(jobs.find(job => job.id === pipelineRunId));
  $('runPipeline').disabled = !Object.keys(pipelineTypes).length || pipelineSubmitting;
}

function onStudioTab(tab) {
  if (tab === 'gallery') renderGallery(true);
  if (tab === 'pipelines') {
    loadPipelineLibrary().catch(error => pipelineStatus(error.message, true));
    refreshPipelineModels();
    refreshPipelineInspector();
  }
}

let pipelineTypes = {};
let pipelineLibrary = {};
let pipelineLibraryRequest;
let pipelineId = '';
let pipelineSelected = '';
let pipelinePending = null;
let pipelineDragPoint = null;
let pipelineZoom = 1;
let pipelineRunId = '';
let pipelineSubmitting = false;
let pipelineRunSignature = '';
let pipelineStoredState = '';
let pipelineImageSource = '';
let pipelineWorkflowSnapshots = {};
let pipelineSavedImages = new Set();
const pipelineFiles = new Map();
const pipelineUndo = [];
const pipelineRedo = [];
const emptyGraph = () => ({version: 1, name: 'New pipeline', nodes: [], edges: []});
let pipelineGraph = emptyGraph();

function pipelineStatus(message, error = false) {
  const status = $('pipelineStatus');
  status.textContent = message;
  status.dataset.state = error ? 'error' : 'info';
}

function loadPipelineLibrary() {
  if (!pipelineLibraryRequest) {
    pipelineLibraryRequest = api('pipelines').then(({types, graphs}) => {
      pipelineTypes = types;
      pipelineLibrary = graphs;
      options($('pipelineNodeType'), Object.entries(types).map(([id, node]) => [id, node.label]), 'Choose a node');
      refreshPipelineLibrary();
      $('addPipelineNode').disabled = $('savePipeline').disabled = $('pipelineExample').disabled =
        $('pipelineVisionExample').disabled = false;
      $('runPipeline').disabled = pipelineSubmitting;
      renderPipeline();
    }).catch(error => {
      pipelineLibraryRequest = null;
      throw error;
    });
  }
  return pipelineLibraryRequest;
}

function refreshPipelineLibrary() {
  const graphs = Object.entries(pipelineLibrary).sort(([, a], [, b]) => a.name.localeCompare(b.name));
  options($('savedPipeline'), graphs.map(([id, graph]) => [id, graph.name]), 'Choose a saved pipeline');
  $('savedPipeline').value = pipelineId;
}

function snapshotPipeline() {
  return {graph: structuredClone(pipelineGraph), selected: pipelineSelected};
}

function rememberPipeline(previous = snapshotPipeline()) {
  pipelineUndo.push(previous);
  if (pipelineUndo.length > 50) pipelineUndo.shift();
  pipelineRedo.length = 0;
  updatePipelineHistory();
}

function updatePipelineHistory() {
  $('pipelineUndo').disabled = !pipelineUndo.length;
  $('pipelineRedo').disabled = !pipelineRedo.length;
}

function changePipelineHistory(source, destination) {
  if (!source.length) return;
  destination.push(snapshotPipeline());
  const previous = source.pop();
  pipelineGraph = previous.graph;
  pipelineSelected = previous.selected;
  pipelinePending = null;
  $('pipelineName').value = pipelineGraph.name;
  renderPipeline();
  updatePipelineHistory();
}

function canReplacePipeline() {
  return pipelineStoredState === JSON.stringify(pipelineGraph)
    || (!pipelineGraph.nodes.length && pipelineGraph.name === 'New pipeline')
    || confirm('Replace the current pipeline? Unsaved edits will be lost.');
}

function setPipeline(graph, id = '', source = '', inputs = [], workflowSnapshots = {}) {
  pipelineGraph = structuredClone(graph);
  pipelineId = id;
  pipelineStoredState = JSON.stringify(graph);
  pipelineSelected = '';
  pipelinePending = null;
  pipelineFiles.clear();
  pipelineImageSource = source;
  pipelineWorkflowSnapshots = workflowSnapshots;
  pipelineSavedImages = new Set(inputs);
  pipelineUndo.length = pipelineRedo.length = 0;
  $('pipelineName').value = graph.name;
  refreshPipelineLibrary();
  renderPipeline();
  updatePipelineHistory();
  fitPipeline();
}

async function loadPipelineResult(job, restored) {
  if (!canReplacePipeline()) return;
  openTab('pipelines');
  await loadPipelineLibrary();
  restorePromptPresets(restored.request);
  setPipeline(restored.request.graph, '', job, restored.pipeline_inputs, restored.profiles);
  pipelineRunId = job;
  renderPipelineRun(studioJobs.find(item => item.id === job));
  pipelineStatus(restored.legacy
    ? 'This older result uses your current ComfyUI workflows where saved versions are unavailable.'
    : Object.keys(pipelineWorkflowSnapshots).length
      ? 'Using the ComfyUI workflows saved with this result. Save and Export use your workflow library references.'
      : 'Setup loaded from the result.');
}

$('newPipeline').onclick = () => {
  if (!canReplacePipeline()) return;
  setPipeline(emptyGraph());
  pipelineStatus('Choose a node type to start a new pipeline.');
  $('pipelineName').focus();
};
$('pipelineExample').onclick = () => {
  const profiles = Object.entries(config?.workflows || {});
  const first = kind => profiles.find(([, profile]) => profile.kind === kind)?.[0] || '';
  setPipeline({version: 1, name: 'From idea to video', nodes: [
    {id: 'idea', type: 'text', label: 'Image idea', text: 'A paper lantern above a quiet garden at dusk', x: 32, y: 80},
    {id: 'still', type: 'image', workflow: first('image'), x: 268, y: 80},
    {id: 'motion', type: 'video', video_workflow: first('video'), text: 'The lantern sways gently in the breeze', x: 504, y: 80},
    {id: 'final', type: 'output', label: 'Final video', x: 740, y: 80},
  ], edges: [
    {from: 'idea', out: 'text', to: 'still', in: 'text'},
    {from: 'still', out: 'image', to: 'motion', in: 'image'},
    {from: 'motion', out: 'video', to: 'final', in: 'value'},
  ]});
  selectPipelineNode('still');
  pipelineStatus('Example loaded. Check the image and video workflow selections before running.');
};
$('pipelineVisionExample').onclick = () => {
  setPipeline({version: 1, name: 'Two descriptions to video', nodes: [
    {id: 'source', type: 'image_input', x: 30, y: 180},
    {id: 'first', type: 'describe', label: 'Vision A', x: 265, y: 48},
    {id: 'second', type: 'describe', label: 'Vision B', x: 265, y: 300},
    {id: 'merge', type: 'combine', x: 504, y: 180},
    {id: 'motion', type: 'video', x: 750, y: 178},
  ], edges: [
    {from: 'source', out: 'image', to: 'first', in: 'image'},
    {from: 'source', out: 'image', to: 'second', in: 'image'},
    {from: 'first', out: 'text', to: 'merge', in: 'text_a'},
    {from: 'second', out: 'text', to: 'merge', in: 'text_b'},
    {from: 'source', out: 'notes', to: 'merge', in: 'notes'},
    {from: 'merge', out: 'text', to: 'motion', in: 'description'},
    {from: 'source', out: 'image', to: 'motion', in: 'image'},
  ]});
  selectPipelineNode('source');
  pipelineStatus('Choose an image and add any must-keep details. Then select your models and video workflow.');
};
$('savedPipeline').onchange = () => {
  const id = $('savedPipeline').value;
  if (!id || !canReplacePipeline()) {
    $('savedPipeline').value = pipelineId;
    return;
  }
  setPipeline(pipelineLibrary[id], id);
  pipelineStatus('Pipeline loaded.');
};
$('pipelineName').onchange = () => {
  rememberPipeline();
  pipelineGraph.name = $('pipelineName').value;
};
function pipelineAction(button, action) {
  button.onclick = async () => {
    button.disabled = true;
    try {
      await action();
    } catch (error) {
      pipelineStatus(error.message, true);
    } finally {
      button.disabled = false;
    }
  };
}
function pipelineRecipe() {
  const graph = structuredClone(pipelineGraph);
  for (const node of graph.nodes) {
    for (const field of ['workflow', 'video_workflow', 'edit_workflow']) {
      const archived = pipelineWorkflowSnapshots[node[field]];
      if (archived) node[field] = archived.workflow_id;
    }
  }
  return graph;
}

pipelineAction($('savePipeline'), async () => {
  const editing = pipelineGraph;
  const submitted = JSON.stringify(editing);
  const {id, graph} = await api('pipelines', {id: pipelineId, graph: pipelineRecipe()});
  pipelineLibrary[id] = graph;
  if (editing === pipelineGraph) {
    pipelineId = id;
    pipelineStoredState = submitted;
  }
  refreshPipelineLibrary();
  pipelineStatus('Pipeline saved. Select images again when you load it from the library.');
});
$('importPipeline').onclick = () => {
  if (canReplacePipeline()) openFileImport('pipeline');
};
$('pipelineFile').onchange = async () => {
  const file = $('pipelineFile').files[0];
  $('pipelineFile').value = '';
  if (!file) return;
  $('fileImportStatus').textContent = `Reading ${file.name}…`;
  $('chooseImportFile').disabled = true;
  try {
    if (file.size > 1024 * 1024) throw Error('Choose a pipeline JSON file under 1 MB.');
    const graph = await api('pipeline-validate', {graph: JSON.parse((await file.text()).replace(/^\uFEFF/, ''))});
    if (!fileImportActive('pipeline')) return;
    setPipeline(graph);
    $('fileImportDialog').close();
    pipelineStatus('Pipeline imported. Choose any required images and check the workflow selections.');
  } catch (error) {
    if (fileImportActive('pipeline')) $('fileImportStatus').textContent = 'Could not import pipeline. ' + error.message;
  } finally {
    $('chooseImportFile').disabled = false;
  }
};
$('exportPipeline').onclick = () => {
  const blob = new Blob([JSON.stringify(pipelineRecipe(), null, 2)], {type: 'application/json'});
  const url = URL.createObjectURL(blob);
  const anchor = element('a');
  anchor.href = url;
  anchor.download = (pipelineGraph.name.trim().replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60) || 'gentool') + '.pipeline.json';
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

function pipelineNode(id) {
  return pipelineGraph.nodes.find(node => node.id === id);
}

function pipelineNodeLabel(node) {
  return node.label || pipelineTypes[node.type]?.label || node.type;
}

function spotForNode() {
  const view = $('pipelineViewport');
  const baseX = Math.round(view.scrollLeft / pipelineZoom) + 24;
  const baseY = Math.round(view.scrollTop / pipelineZoom) + 24;
  const columns = Math.max(1, Math.floor((view.clientWidth / pipelineZoom - 24) / 230));
  for (let position = 0; position < 240; position++) {
    const x = Math.min(19000, baseX + (position % columns) * 230);
    const y = Math.min(19000, baseY + Math.floor(position / columns) * 250);
    if (!pipelineGraph.nodes.some(node => Math.abs(node.x - x) < 215 && Math.abs(node.y - y) < 238)) return {x, y};
  }
  return {x: 24, y: 24};
}

function addPipelineNode(type, copy) {
  if (!pipelineTypes[type]) {
    pipelineStatus('Choose a node type first.', true);
    $('pipelineNodeType').focus();
    return;
  }
  if (pipelineGraph.nodes.length >= 40) {
    pipelineStatus('This pipeline already has 40 nodes.', true);
    return;
  }
  rememberPipeline();
  const id = crypto.randomUUID().replaceAll('-', '');
  const node = {...copy, ...spotForNode(), id, type};
  pipelineGraph.nodes.push(node);
  pipelineSelected = id;
  renderPipeline();
  pipelineCard(id)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  pipelineStatus(`${pipelineNodeLabel(node)} added.`);
}
$('addPipelineNode').onclick = () => addPipelineNode($('pipelineNodeType').value);
$('pipelineUndo').onclick = () => changePipelineHistory(pipelineUndo, pipelineRedo);
$('pipelineRedo').onclick = () => changePipelineHistory(pipelineRedo, pipelineUndo);

function removePipelineNode(id) {
  rememberPipeline();
  pipelineGraph.nodes = pipelineGraph.nodes.filter(node => node.id !== id);
  pipelineGraph.edges = pipelineGraph.edges.filter(edge => edge.from !== id && edge.to !== id);
  if (pipelinePending?.id === id) pipelinePending = null;
  pipelineSelected = '';
  renderPipeline();
  pipelineStatus('Node removed. Use Undo to bring it back.');
}

function portButton(node, name, type, direction) {
  const button = element('button', undefined, `pipeline-port ${direction}`);
  button.type = 'button';
  button.dataset.port = name;
  button.dataset.type = type;
  button.title = `${pipelineNodeLabel(node)} · ${name} ${direction} (${type})`;
  button.setAttribute('aria-label', button.title);
  const label = {text: 'Text', image: 'Image', video: 'Video', prompt: 'Image prompt', motion: 'Video prompt',
    value: 'Result', text_a: 'Description A', text_b: 'Description B', description: 'Scene description',
    notes: 'Must-keep details'}[name];
  const dot = element('span', undefined, 'port-dot');
  dot.setAttribute('aria-hidden', 'true');
  button.append(dot, element('span', label));
  let suppressClick = false;
  button.onclick = () => {
    if (suppressClick) return;
    selectPipelineNode(node.id);
    if (direction === 'output') {
      pipelinePending = pipelinePending?.id === node.id && pipelinePending.port === name ? null : {id: node.id, port: name, type};
      markPipelinePorts();
      pipelineStatus(pipelinePending ? `Selected ${label}. Choose a compatible input or press Esc to cancel.` : 'Connection cancelled.');
    } else {
      connectPipelinePort(node.id, name, type);
    }
  };
  if (direction === 'output') {
    let start;
    button.onpointerdown = event => {
      if (event.button !== 0) return;
      start = {x: event.clientX, y: event.clientY, id: event.pointerId};
      button.setPointerCapture(event.pointerId);
    };
    button.onpointermove = event => {
      if (start?.id !== event.pointerId) return;
      if (!suppressClick && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 6) return;
      if (!suppressClick) {
        suppressClick = true;
        pipelinePending = {id: node.id, port: name, type};
        selectPipelineNode(node.id);
        markPipelinePorts();
      }
      pipelineDragPoint = {x: event.clientX, y: event.clientY};
      drawPipelineLines();
    };
    button.onpointerup = event => {
      if (!suppressClick) return;
      pipelineDragPoint = null;
      const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.pipeline-port.input');
      if (target) {
        const targetId = target.closest('[data-node]').dataset.node;
        selectPipelineNode(targetId);
        connectPipelinePort(targetId, target.dataset.port, target.dataset.type);
      } else {
        pipelineStatus('Choose a compatible input to finish the connection.');
        drawPipelineLines();
      }
    };
    button.onlostpointercapture = () => {
      start = null;
      pipelineDragPoint = null;
      drawPipelineLines();
      setTimeout(() => { suppressClick = false; }, 0);
    };
  }
  return button;
}

function connectPipelinePort(id, port, type) {
  if (!pipelinePending) {
    pipelineStatus('Choose an output port first.');
    return;
  }
  const source = pipelinePending;
  if (!(type === source.type || type === 'any')) {
    pipelineStatus(`This input needs ${type}; the selected output is ${source.type}.`, true);
    return;
  }
  const edges = pipelineGraph.edges.filter(edge => !(edge.to === id && edge.in === port));
  const visit = [id];
  const visited = new Set();
  while (visit.length) {
    const key = visit.pop();
    if (key === source.id) {
      pipelineStatus('That connection would create a loop.', true);
      return;
    }
    if (visited.has(key)) continue;
    visited.add(key);
    visit.push(...edges.filter(edge => edge.from === key).map(edge => edge.to));
  }
  if (edges.length >= 100) {
    pipelineStatus('This pipeline already has 100 connections.', true);
    return;
  }
  rememberPipeline();
  pipelineGraph.edges = [...edges, {from: source.id, out: source.port, to: id, in: port}];
  pipelinePending = null;
  renderPipeline();
  pipelineCard(id)?.querySelector(`.input[data-port="${port}"]`)?.focus();
  pipelineStatus('Nodes connected.');
}

function markPipelinePorts() {
  for (const card of $('pipelineNodes').children) {
    for (const button of card.querySelectorAll('.pipeline-port')) {
      const output = button.classList.contains('output');
      const id = card.dataset.node;
      const port = button.dataset.port;
      button.classList.toggle('linked', pipelineGraph.edges.some(edge => output
        ? edge.from === id && edge.out === port : edge.to === id && edge.in === port));
      const picked = output && pipelinePending?.id === id && pipelinePending.port === port;
      if (output) button.setAttribute('aria-pressed', String(picked));
      button.classList.toggle('compatible', Boolean(!output && pipelinePending && pipelinePending.id !== id
        && (button.dataset.type === 'any' || button.dataset.type === pipelinePending.type)));
    }
  }
}

function pipelineCard(id) {
  return $('pipelineNodes').querySelector(`[data-node="${id}"]`);
}

function pipelineWorkflowFor(id) {
  return pipelineWorkflowSnapshots[id] || workflowFor(id);
}

function pipelineModelRows(node) {
  const profiles = config?.model_profiles || {};
  const selection = (field, workflow) => selectedModelFor(field, node, pipelineWorkflowFor(workflow));
  const name = id => id ? profiles[id]?.name || 'Unavailable LLM profile' : connectedLlmName();
  const row = (label, field, workflow) => [label, name(selection(field, workflow))];
  const motion = (workflow, label) => {
    const vision = selection('vision_model', workflow);
    const text = selection('text_model', workflow);
    return [vision ? label + ' vision' : text ? label + ' text' : label, name(vision || text)];
  };
  if (node.model_profile && (!node.manual || !['image', 'video', 'edit'].includes(node.type))) {
    return [['LLM profile', name(node.model_profile)]];
  }
  switch (node.type) {
    case 'describe': return [row('Vision', 'vision_model')];
    case 'combine': return [row('Text', 'text_model')];
    case 'recreate': {
      const workflow = node.recreate_method === 'reference' ? node.edit_workflow : node.workflow;
      if (!node.vision_model && !node.text_model && pipelineWorkflowFor(workflow)?.model_profile) {
        return [['LLM profile', name(pipelineWorkflowFor(workflow).model_profile)]];
      }
      return [row('Vision', 'vision_model', workflow), row('Text', 'text_model', workflow)];
    }
    case 'image': return node.manual ? [] : [row('Text', 'text_model', node.workflow)];
    case 'video': return node.manual ? [] : [motion(node.video_workflow, 'Motion')];
    case 'edit': return node.manual ? [] : [motion(node.edit_workflow, 'Revision')];
    case 'chain': return [...(node.manual ? [] : [row('Still', 'text_model', node.workflow)]),
      motion(node.video_workflow, 'Motion')];
    default: return [];
  }
}

function showPipelineModels(card, node) {
  const container = card.querySelector('.node-models');
  const rows = pipelineModelRows(node);
  container.hidden = !rows.length;
  container.replaceChildren(...rows.map(([role, profile]) => {
    const line = element('span', `${role} · ${profile}`);
    line.title = line.textContent;
    return line;
  }));
}

function refreshPipelineModels() {
  for (const node of pipelineGraph.nodes) {
    const card = pipelineCard(node.id);
    if (card) showPipelineModels(card, node);
  }
  sizePipelineCanvas();
}

function renderPipeline() {
  $('pipelineEmpty').hidden = Boolean(pipelineGraph.nodes.length);
  const nodes = pipelineGraph.nodes.map(node => {
    const type = pipelineTypes[node.type];
    const card = element('article', undefined, 'pipeline-node');
    card.dataset.node = node.id;
    card.style.left = node.x + 'px';
    card.style.top = node.y + 'px';
    const head = element('button', pipelineNodeLabel(node), 'node-heading');
    head.type = 'button';
    head.title = 'Select or drag this node. Use arrow keys to move it.';
    head.onclick = () => selectPipelineNode(node.id);
    head.onkeydown = event => {
      const shifts = {ArrowLeft: [-16, 0], ArrowRight: [16, 0], ArrowUp: [0, -16], ArrowDown: [0, 16]};
      if (!Object.hasOwn(shifts, event.key) || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      rememberPipeline();
      const [dx, dy] = shifts[event.key];
      movePipelineNode(node, card, node.x + dx, node.y + dy);
      sizePipelineCanvas();
    };
    dragPipelineNode(head, node, card);
    card.append(head);
    if (node.label && node.label !== type.label) card.append(element('small', type.label, 'node-type'));
    card.append(element('div', undefined, 'node-models'));
    showPipelineModels(card, node);
    const inputs = element('div', undefined, 'node-ports');
    for (const [name, dtype] of Object.entries(type.inputs)) inputs.append(portButton(node, name, dtype, 'input'));
    const outputs = element('div', undefined, 'node-ports');
    for (const [name, dtype] of Object.entries(type.outputs)) outputs.append(portButton(node, name, dtype, 'output'));
    card.append(inputs, outputs);
    return card;
  });
  $('pipelineNodes').replaceChildren(...nodes);
  markPipelinePorts();
  markPipelineRunNode();
  for (const card of nodes) card.classList.toggle('selected', card.dataset.node === pipelineSelected);
  refreshPipelineInspector();
  sizePipelineCanvas();
}

function selectPipelineNode(id) {
  if (pipelineSelected === id) return;
  pipelineSelected = id;
  for (const card of $('pipelineNodes').children) card.classList.toggle('selected', card.dataset.node === id);
  refreshPipelineInspector();
}

function refreshPipelineInspector() {
  const panel = $('pipelineInspector');
  const node = pipelineNode(pipelineSelected);
  panel.replaceChildren(element('h2', node ? pipelineNodeLabel(node) : 'Node settings'));
  if (!node) {
    panel.append(element('p', 'Select a node to configure it.', 'hint'));
    return;
  }
  function field(label, key, control, value, parse = el => el.value, rebuild = false) {
    const wrapper = element('label', label);
    if (control.type === 'checkbox') {
      wrapper.classList.add('check');
      control.checked = value;
      wrapper.prepend(control);
    } else {
      control.value = value ?? '';
      wrapper.append(control);
    }
    control.onchange = () => {
      const updated = parse(control);
      if (updated === undefined) return;
      rememberPipeline();
      node[key] = updated;
      if (rebuild) {
        renderPipeline();
        $('pipelineInspector').querySelector(`[data-field="${key}"]`)?.focus();
      }
    };
    control.dataset.field = key;
    panel.append(wrapper);
    return control;
  }
  function textField(label, key, rows, placeholder = '') {
    const control = element('textarea');
    control.rows = rows;
    control.maxLength = 20000;
    control.placeholder = placeholder;
    return field(label, key, control, node[key]);
  }
  function mustKeepDetails() {
    const notes = textField('Must-keep details (optional)', 'notes', 3,
      'e.g. The person on the left is seated. Keep the window in frame.');
    notes.maxLength = 4000;
    return notes;
  }
  function selectField(label, key, values, selected, rebuild = false) {
    const control = element('select');
    options(control, values);
    return field(label, key, control, selected, el => el.value, rebuild);
  }
  function checkField(label, key, value) {
    const control = element('input');
    control.type = 'checkbox';
    field(label, key, control, value, el => el.checked);
  }
  function workflowField(label, key, kind) {
    const choices = Object.entries(config?.workflows || {}).filter(([, profile]) => profile.kind === kind)
      .map(([id, profile]) => [id, profile.name]);
    for (const [id, profile] of Object.entries(pipelineWorkflowSnapshots)) {
      if (profile.kind === kind) choices.push([id, `${profile.name} (from result)`]);
    }
    if (node[key] && !choices.some(([id]) => id === node[key])) choices.unshift([node[key], 'Unavailable workflow']);
    selectField(label, key, [['', 'Choose a workflow'], ...choices], node[key], true);
    if (!choices.length) panel.append(resultButton('Add a ComfyUI workflow', () => addWorkflow(kind)));
  }
  const name = element('input');
  name.maxLength = 100;
  name.placeholder = pipelineTypes[node.type].label;
  field('Node label', 'label', name, node.label, el => el.value.trim(), true);
  const kind = node.type;
  if (kind === 'image_input') {
    const wrapper = element('label', 'Input image');
    const input = element('input');
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    wrapper.append(input);
    panel.append(wrapper);
    const description = pipelineFiles.get(node.id)?.name || (pipelineSavedImages.has(node.id) ? 'Using the image saved with the result.' : 'PNG, JPEG, or WebP, up to 10 MB.');
    panel.append(element('p', description, 'hint'));
    input.onchange = () => {
      const file = input.files[0];
      if (!file) return;
      if (file.size > 10 * 1024 * 1024) {
        input.value = '';
        pipelineStatus('This image is larger than 10 MB.', true);
        return;
      }
      pipelineFiles.set(node.id, file);
      pipelineSavedImages.delete(node.id);
      refreshPipelineInspector();
    };
    if (pipelineFiles.has(node.id) || pipelineSavedImages.has(node.id)) {
      panel.append(resultButton('Clear image', () => {
        pipelineFiles.delete(node.id);
        pipelineSavedImages.delete(node.id);
        refreshPipelineInspector();
      }));
    }
    mustKeepDetails();
    if (!pipelineGraph.edges.some(edge => edge.from === node.id && edge.out === 'notes')) {
      panel.append(element('p', 'Connect Must-keep details to Combine descriptions to include these notes.', 'hint'));
    }
  }
  if (kind === 'text') textField('Text', 'text', 5, 'Enter an idea, model prompt, or motion direction');
  if (kind === 'combine') {
    const rules = textField('Consolidation rules', 'rules', 5, 'e.g. Keep the subject and setting, and mention uncertain details once');
    rules.maxLength = 12000;
    if (pipelineGraph.edges.some(edge => edge.to === node.id && edge.in === 'notes')) {
      panel.append(element('p', 'Connected must-keep details take priority over either description.', 'hint'));
    } else {
      mustKeepDetails();
    }
  }
  if (kind === 'describe' || kind === 'recreate') {
    checkField('Describe as a real-world scene', 'realistic_description', Boolean(node.realistic_description));
  }
  if (kind === 'recreate') {
    selectField('Recreation method', 'recreate_method', [['text', 'Text to image'], ['reference', 'Image to image']],
      node.recreate_method || 'text', true);
  }
  const reference = kind === 'recreate' && node.recreate_method === 'reference';
  const renders = ['image', 'chain', 'video', 'edit', 'recreate'].includes(kind);
  if (renders || kind === 'combine' || kind === 'describe') {
    const picker = element('div');
    panel.append(picker);
    const roles = kind === 'describe' ? ['vision_model'] : ['combine', 'image'].includes(kind) ? ['text_model'] : modelRoles;
    const workflowKeys = {
      chain: ['workflow', 'video_workflow'], image: ['workflow'], video: ['video_workflow'],
      edit: ['edit_workflow'], recreate: [reference ? 'edit_workflow' : 'workflow'],
    };
    const workflows = (workflowKeys[kind] || []).map(key => pipelineWorkflowFor(node[key]));
    renderModelPicker(picker, node, roles, defaultLlmLabel(workflows, roles),
      refreshPipelineModels, () => rememberPipeline());
  }
  if (kind === 'image' || kind === 'chain' || (kind === 'recreate' && !reference)) workflowField('ComfyUI image workflow', 'workflow', 'image');
  if (kind === 'video' || kind === 'chain') workflowField('ComfyUI video workflow', 'video_workflow', 'video');
  if (kind === 'edit' || reference) workflowField('ComfyUI image-to-image workflow', 'edit_workflow', 'edit');
  if (renders && kind !== 'recreate') {
    const manual = element('select');
    options(manual, [['llm', 'Write prompt with LLM'], ['manual', 'Use text as model prompt']]);
    field(kind === 'chain' ? 'Image prompt handling' : 'Prompt handling', 'manual', manual,
      node.manual ? 'manual' : 'llm', el => el.value === 'manual', true);
    const linked = pipelineGraph.edges.some(edge => edge.to === node.id && edge.in === 'text');
    const text = textField(kind === 'edit' ? 'What should change?' : kind === 'video' ? 'Motion text' : 'Idea or prompt',
      'text', 3, linked ? 'Using the connected text' : 'Type here or connect a text port');
    text.disabled = linked;
  }
  if (renders) {
    const advanced = element('details', undefined, 'compact-options');
    advanced.append(element('summary', 'Prompt and seed options'));
    const first = panel.childElementCount;
    if (node.manual) textField('Negative prompt', 'negative', 2);
    else if (kind !== 'edit') checkField('Ask LLM for a negative prompt', 'use_negative', node.use_negative !== false);
    if (!node.manual && !['edit', 'video'].includes(kind)) textField('Image prompt instructions', 'image_instructions', 2);
    if (kind === 'chain' || (kind === 'video' && !node.manual)) textField('Video prompt instructions', 'video_instructions', 2);
    const seed = element('input');
    seed.type = 'number';
    seed.min = '0';
    seed.max = '4294967295';
    seed.placeholder = 'Random';
    field('Seed', 'seed', seed, node.seed, el => {
      if (!el.reportValidity()) return undefined;
      return el.value === '' ? null : Number(el.value);
    });
    advanced.append(...Array.from(panel.children).slice(first));
    panel.append(advanced);
  }
  const attached = pipelineGraph.edges.filter(edge => edge.to === node.id || edge.from === node.id);
  if (attached.length) {
    const connections = element('details', undefined, 'compact-options');
    connections.append(element('summary', `Connections (${attached.length})`));
    for (const edge of attached) {
      const from = pipelineNodeLabel(pipelineNode(edge.from));
      const to = pipelineNodeLabel(pipelineNode(edge.to));
      const row = element('div', undefined, 'node-connection');
      const label = `${from} · ${edge.out} → ${to} · ${edge.in}`;
      const remove = resultButton('Disconnect', () => {
        rememberPipeline();
        pipelineGraph.edges = pipelineGraph.edges.filter(item => item !== edge);
        renderPipeline();
        pipelineStatus('Connection removed.');
      });
      remove.setAttribute('aria-label', 'Disconnect ' + label);
      row.append(element('span', label, 'hint'), remove);
      connections.append(row);
    }
    panel.append(connections);
  }
  const actions = element('div', undefined, 'form-actions');
  actions.append(resultButton('Duplicate', () => addPipelineNode(kind, node)),
    resultButton('Remove node', () => removePipelineNode(node.id), 'danger'));
  panel.append(actions);
}

function movePipelineNode(node, card, x, y) {
  node.x = Math.round(Math.min(19000, Math.max(0, x)));
  node.y = Math.round(Math.min(19000, Math.max(0, y)));
  card.style.left = node.x + 'px';
  card.style.top = node.y + 'px';
  drawPipelineLines();
}

function dragPipelineNode(handle, node, card) {
  let start;
  handle.onpointerdown = event => {
    if (event.button !== 0) return;
    start = {pointer: event.pointerId, x: event.clientX, y: event.clientY, nodeX: node.x, nodeY: node.y};
    handle.setPointerCapture(event.pointerId);
    selectPipelineNode(node.id);
  };
  handle.onpointermove = event => {
    if (!start || event.pointerId !== start.pointer) return;
    const dx = (event.clientX - start.x) / pipelineZoom;
    const dy = (event.clientY - start.y) / pipelineZoom;
    if (!start.before && Math.hypot(dx, dy) < 4) return;
    start.before ??= snapshotPipeline();
    movePipelineNode(node, card, start.nodeX + dx, start.nodeY + dy);
  };
  const finish = () => {
    if (start?.before && (node.x !== start.nodeX || node.y !== start.nodeY)) rememberPipeline(start.before);
    start = undefined;
    sizePipelineCanvas();
  };
  handle.onlostpointercapture = finish;
}

function sizePipelineCanvas() {
  const view = $('pipelineViewport');
  const canvas = $('pipelineCanvas');
  const width = Math.max(view.clientWidth / pipelineZoom, 960, ...pipelineGraph.nodes.map(node => node.x + 260));
  const height = Math.max(view.clientHeight / pipelineZoom, 620, ...pipelineGraph.nodes.map(node => node.y + 260));
  canvas.style.width = width + 'px';
  canvas.style.height = height + 'px';
  canvas.style.transform = `scale(${pipelineZoom})`;
  $('pipelineScrollSize').style.width = Math.ceil(width * pipelineZoom) + 'px';
  $('pipelineScrollSize').style.height = Math.ceil(height * pipelineZoom) + 'px';
  $('pipelineZoom').textContent = Math.round(pipelineZoom * 100) + '%';
  drawPipelineLines();
}

function drawPipelineLines() {
  if ($('pipelines').hidden) return;
  const svg = $('pipelineLines');
  const origin = $('pipelineCanvas').getBoundingClientRect();
  const paths = [];
  const position = rect => [(rect.left + rect.width / 2 - origin.left) / pipelineZoom,
    (rect.top + rect.height / 2 - origin.top) / pipelineZoom];
  function wire(source, [x2, y2], pending = false) {
    const [x1, y1] = position(source.querySelector('.port-dot').getBoundingClientRect());
    const curve = Math.max(42, Math.abs(x1 - x2) / 2);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`);
    path.dataset.type = source.dataset.type;
    if (pending) path.setAttribute('stroke-dasharray', '6 4');
    paths.push(path);
  }
  for (const edge of pipelineGraph.edges) {
    const source = pipelineCard(edge.from)?.querySelector(`.output[data-port="${edge.out}"]`);
    const target = pipelineCard(edge.to)?.querySelector(`.input[data-port="${edge.in}"]`);
    if (!source || !target) continue;
    wire(source, position(target.querySelector('.port-dot').getBoundingClientRect()));
  }
  if (pipelineDragPoint && pipelinePending) {
    const source = pipelineCard(pipelinePending.id)?.querySelector(`.output[data-port="${pipelinePending.port}"]`);
    if (source) wire(source, [(pipelineDragPoint.x - origin.left) / pipelineZoom,
      (pipelineDragPoint.y - origin.top) / pipelineZoom], true);
  }
  svg.replaceChildren(...paths);
}

function setPipelineZoom(zoom) {
  pipelineZoom = Math.min(1.6, Math.max(.35, zoom));
  sizePipelineCanvas();
}
function fitPipeline() {
  const view = $('pipelineViewport');
  if (!pipelineGraph.nodes.length) {
    setPipelineZoom(1);
    view.scrollTo(0, 0);
    return;
  }
  const left = Math.min(...pipelineGraph.nodes.map(node => node.x));
  const top = Math.min(...pipelineGraph.nodes.map(node => node.y));
  const right = Math.max(...pipelineGraph.nodes.map(node => node.x + (pipelineCard(node.id)?.offsetWidth || 200)));
  const bottom = Math.max(...pipelineGraph.nodes.map(node => node.y + (pipelineCard(node.id)?.offsetHeight || 200)));
  setPipelineZoom(Math.min(1, (view.clientWidth - 40) / (right - left), (view.clientHeight - 40) / (bottom - top)));
  view.scrollTo(left * pipelineZoom - 20, top * pipelineZoom - 20);
}
$('pipelineZoomOut').onclick = () => setPipelineZoom(pipelineZoom - .15);
$('pipelineZoomIn').onclick = () => setPipelineZoom(pipelineZoom + .15);
$('pipelineFit').onclick = fitPipeline;
let pipelinePan;
$('pipelineViewport').onpointerdown = event => {
  if (event.button !== 0 || event.pointerType === 'touch' || event.target.closest('.pipeline-node, button')) return;
  const view = $('pipelineViewport');
  pipelinePan = {id: event.pointerId, x: event.clientX, y: event.clientY, left: view.scrollLeft, top: view.scrollTop};
  view.setPointerCapture(event.pointerId);
};
$('pipelineViewport').onpointermove = event => {
  if (pipelinePan?.id !== event.pointerId) return;
  $('pipelineViewport').scrollTo(pipelinePan.left + pipelinePan.x - event.clientX, pipelinePan.top + pipelinePan.y - event.clientY);
};
$('pipelineViewport').onlostpointercapture = () => { pipelinePan = null; };
new ResizeObserver(() => { if (!$('pipelines').hidden) sizePipelineCanvas(); }).observe($('pipelineViewport'));

$('pipelines').addEventListener('keydown', event => {
  if (event.key === 'Escape' && pipelinePending) {
    pipelinePending = null;
    pipelineDragPoint = null;
    markPipelinePorts();
    drawPipelineLines();
    pipelineStatus('Connection cancelled.');
  }
  if (event.target.matches('input, textarea, select')) return;
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && (key === 'z' || key === 'y')) {
    event.preventDefault();
    if (key === 'y' || event.shiftKey) $('pipelineRedo').click();
    else $('pipelineUndo').click();
  }
  if (event.key === 'Delete' && pipelineSelected && event.target.closest('#pipelineViewport')) {
    event.preventDefault();
    removePipelineNode(pipelineSelected);
    $('pipelineViewport').focus();
  }
});

function markPipelineRunNode(job = studioJobs.find(item => item.id === pipelineRunId)) {
  const active = job?.state === 'running' ? job.active_node : null;
  for (const card of $('pipelineNodes').children) card.classList.toggle('running', card.dataset.node === active);
}

function renderPipelineRun(job) {
  $('pipelineRunStatus').hidden = !job;
  markPipelineRunNode(job);
  if (!job) return;
  $('pipelineRunInputs').onclick = () => openGenerationInputs(job);
  const running = job.state === 'running';
  const cancel = $('cancelPipelineRun');
  cancel.hidden = !running;
  cancel.disabled = Boolean(job.cancel_requested);
  cancel.onclick = running ? queueAction(job, 'cancel') : null;
  const succeeded = job.state === 'complete';
  const count = job.pipeline_total || 0;
  const name = job.pipeline_records?.[job.active_node]?.label;
  const stage = running && count ? `Step ${job.pipeline_step} of ${count} · ${name && name !== job.message ? name + ' · ' : ''}${job.message}` : job.message;
  const message = $('pipelineRunMessage');
  const status = job.cancel_requested ? 'Cancelling generation…' : stage;
  if (message.textContent !== status) message.textContent = status;
  message.dataset.state = job.state;
  $('pipelineRunBar').hidden = !running && !succeeded;
  $('pipelineRunBar').classList.toggle('stage-bar', running);
  $('pipelineRunBar').firstElementChild.style.width = (succeeded ? 100 : count ? 100 * (job.pipeline_step - 1) / count : 0) + '%';
  const live = $('pipelineLiveText');
  live.hidden = !job.live_text;
  displayStream(live, job.live_text || '', job.state !== 'running');
  $('pipelineViewResults').hidden = !(job.assets?.length);
  const signature = JSON.stringify([job.id, job.pipeline_outputs, job.pipeline_records]);
  if (pipelineRunSignature === signature) return;
  pipelineRunSignature = signature;
  const output = $('pipelineRunOutputs');
  const prior = output.querySelector('.job-prompts');
  const prompts = renderResultPrompts(job, {open: prior?.open ?? true, tab: prior?.dataset.promptTab}, 'pipeline');
  output.replaceChildren();
  for (const item of job.pipeline_outputs || []) {
    if (item.asset !== undefined) {
      output.append(resultButton(item.label, () => openPipelineGallery(job.id, item.asset)));
    } else if (item.input) {
      output.append(resultButton(item.label, () => openLightbox([{
        url: `/api/pipeline-image/${job.id}/${item.input}`, isVideo: false, alt: item.label, label: item.label
      }], 0)));
    }
  }
  if (prompts) output.append(prompts);
}

function openPipelineGallery(jobId, index = 0) {
  $('galleryMode').value = 'pipeline';
  $('galleryMedia').value = 'all';
  $('gallerySearch').value = '';
  gallerySelected = `${jobId}:${index}`;
  openTab('gallery');
  const position = galleryItems.findIndex(item => item.key === gallerySelected);
  if (position >= galleryLimit) {
    galleryLimit = Math.ceil((position + 1) / GALLERY_PAGE_SIZE) * GALLERY_PAGE_SIZE;
    renderGallery(true);
  }
  if (gallerySelected) selectGalleryItem(gallerySelected, true);
}
$('pipelineViewResults').onclick = () => openPipelineGallery(pipelineRunId);

$('runPipeline').onclick = async () => {
  if (pipelineSubmitting) return;
  pipelineSubmitting = true;
  $('runPipeline').disabled = true;
  try {
    const graph = structuredClone(pipelineGraph);
    const connectedImages = new Set(graph.edges.filter(edge => edge.out === 'image').map(edge => edge.from));
    const files = graph.nodes.filter(node => node.type === 'image_input' && connectedImages.has(node.id) && pipelineFiles.has(node.id))
      .map(node => [node.id, pipelineFiles.get(node.id)]);
    if (files.reduce((total, [, file]) => total + file.size, 0) > 45 * 1024 * 1024) {
      throw Error('The selected images are too large together. Keep the total under 45 MB.');
    }
    const images = Object.fromEntries(await Promise.all(files.map(async ([id, file]) => [id, await referenceData(file)])));
    pipelineStatus('Checking pipeline setup…');
    const {id} = await api('pipeline-run', {graph, images, image_source: pipelineImageSource,
      saved_images: graph.nodes.filter(node => connectedImages.has(node.id) && pipelineSavedImages.has(node.id)).map(node => node.id)});
    pipelineRunId = id;
    pipelineStatus('Pipeline queued. Follow each step below the canvas.');
    await poll();
  } catch (error) {
    pipelineStatus(error.message, true);
  } finally {
    pipelineSubmitting = false;
    $('runPipeline').disabled = false;
  }
};
