const comparisonRows = [{workflow: '', seed: ''}, {workflow: '', seed: ''}];
let comparisonGroup = '';
let queueSignature = '';
let comparisonSignature = '';
const loraDrafts = new Map();
const modelDrafts = new Map();
const resolutionDrafts = new Map();
const workflowDrafts = [['lora_overrides', loraDrafts], ['model_overrides', modelDrafts],
  ['resolution_overrides', resolutionDrafts]];
const workflowFields = {workflow: 'imageWorkflow', video_workflow: 'videoWorkflow', edit_workflow: 'editWorkflow'};

function stateLabel(job) {
  if (job.cancel_requested) return 'Cancelling…';
  return {queued: 'Waiting', running: 'Running', complete: 'Complete', error: 'Failed', cancelled: 'Cancelled'}[job.state] || job.state;
}

function queueAction(job, action) {
  return async function () {
    this.disabled = true;
    try {
      await api('queue', {job: job.id, action});
      await poll();
    } catch (error) {
      this.disabled = false;
      notice(error.message, 'error');
    }
  };
}

function renderQueue(jobs) {
  const waiting = jobs.filter(job => job.state === 'queued');
  $('queueCount').textContent = waiting.length;
  $('queueCount').hidden = !waiting.length;
  if ($('queue').hidden) return;
  const signature = JSON.stringify(jobs.map(job => [job.id, job.state, job.message, job.can_retry, job.cancel_requested]));
  if (signature === queueSignature) return;
  queueSignature = signature;
  const order = {running: 0, queued: 1, error: 2, complete: 3, cancelled: 3};
  const ordered = [...jobs].sort((a, b) => order[a.state] - order[b.state] ||
    (a.state === 'queued' ? a.created - b.created : b.created - a.created));
  $('queueResults').replaceChildren(...(ordered.length ? ordered.map(job => {
    const card = element('article', undefined, 'panel queue-row');
    const text = element('div');
    const title = job.workflow_names?.workflow || job.workflow_names?.video_workflow ||
      job.workflow_names?.edit_workflow || resultModes[resultMode(job)];
    text.append(element('h2', title), element('p', job.request?.idea || job.message, 'queue-idea'));
    if (job.state === 'error' || job.state === 'running') text.append(element('p', job.message, 'hint'));
    const actions = element('div', undefined, 'row queue-actions');
    const status = element('span', stateLabel(job), 'queue-status');
    status.dataset.state = job.state;
    actions.append(status);
    if (job.state === 'queued') actions.append(resultButton('Remove', queueAction(job, 'remove')));
    if (job.state === 'running') {
      const cancel = resultButton('Cancel generation', queueAction(job, 'cancel'));
      cancel.disabled = Boolean(job.cancel_requested);
      actions.append(cancel);
    }
    if (job.state === 'error') actions.append(job.can_retry ? resultButton('Retry', queueAction(job, 'retry'))
      : resultButton('Load setup', guarded(() => restoreResult(job))));
    if (job.state === 'complete') {
      actions.append(resultButton('View result', () => {
        if (job.assets?.length) openJobGallery(job);
        else if (resultMode(job) === 'pipeline') restoreResult(job).catch(error => notice(error.message, 'error'));
        else openTab('create');
      }));
    }
    card.append(text, actions);
    return card;
  }) : [element('p', 'Generations you submit will appear here.', 'hint')]));
}

function openJobGallery(job) {
  $('galleryMode').value = '';
  $('galleryMedia').value = 'all';
  $('gallerySearch').value = '';
  const index = job.assets.findIndex(asset => /\.(mp4|webm|mov|png|jpe?g|webp|bmp|gif)$/i.test(asset.filename));
  if (index < 0) return openTab('create');
  const key = `${job.id}:${index}`;
  gallerySelected = key;
  openTab('gallery');
  selectGalleryItem(key, true);
}

function renderComparisonForm() {
  const workflows = Object.entries(config?.workflows || {}).filter(([, profile]) => profile.kind === 'image');
  const byPrompt = $('compareType').value === 'prompt';
  const seedMode = byPrompt ? 'shared' : $('compareSeedMode').value;
  $('compareSeedMode').closest('label').hidden = byPrompt;
  $('compareExactPrompt').closest('label').hidden = byPrompt;
  $('comparePromptPreset').hidden = !byPrompt && $('compareExactPrompt').checked;
  $('comparePromptWorkflowField').hidden = $('comparePromptHelp').hidden = !byPrompt;
  $('compareAdd').hidden = byPrompt;
  $('comparePromptWorkflow').required = byPrompt;
  options($('comparePromptWorkflow'), workflows.map(([id, profile]) => [id, profile.name]), 'Choose a workflow');
  if (!$('comparePromptWorkflow').value && workflows.length === 1) $('comparePromptWorkflow').value = workflows[0][0];
  $('compareSharedSeedField').hidden = seedMode !== 'shared';
  $('compareSharedSeed').disabled = seedMode !== 'shared';
  $('compareAdd').disabled = comparisonRows.length >= 8;
  if (byPrompt) {
    $('compareRows').replaceChildren();
    return;
  }
  $('compareRows').replaceChildren(...comparisonRows.map((row, index) => {
    const content = element('div', undefined, 'compare-workflow-row');
    const label = element('label', 'Workflow ' + (index + 1));
    const select = element('select');
    options(select, workflows.map(([id, profile]) => [id, profile.name]), 'Select image workflow');
    select.value = row.workflow;
    select.onchange = () => {
      row.workflow = select.value;
      renderComparisonForm();
      $('compareRows').children[index].querySelector('select').focus();
    };
    label.append(select);
    content.append(label);
    const canSetSeed = hasSeed(workflowFor(row.workflow));
    if (seedMode === 'individual' && canSetSeed) {
      const seedLabel = element('label', 'Seed');
      const seed = element('input');
      Object.assign(seed, {inputMode: 'numeric', pattern: '[0-9]{1,20}', maxLength: 20, value: row.seed, required: true});
      seed.oninput = () => { row.seed = seed.value; };
      seedLabel.append(seed);
      content.append(seedLabel);
    } else if (row.workflow && !canSetSeed) {
      content.append(element('p', 'Seed controlled by workflow', 'hint'));
    }
    if (comparisonRows.length > 2) {
      content.append(resultButton('Remove', () => { comparisonRows.splice(index, 1); renderComparisonForm(); }));
    }
    return content;
  }));
}
$('compareType').onchange = renderComparisonForm;
$('compareSeedMode').onchange = renderComparisonForm;
$('compareExactPrompt').onchange = renderComparisonForm;
$('compareAdd').onclick = () => {
  comparisonRows.push({workflow: '', seed: ''});
  renderComparisonForm();
  $('compareRows').lastElementChild.querySelector('select').focus();
};
$('compareForm').onsubmit = event => {
  event.preventDefault();
  guarded(async () => {
    const seed_mode = $('compareSeedMode').value;
    notice('Checking the ComfyUI workflows…');
    const {group} = await api('compare', {idea: $('compareIdea').value, comparison_type: $('compareType').value,
      workflow: $('comparePromptWorkflow').value, seed_mode, exact_prompt: $('compareExactPrompt').checked,
      seed: $('compareSharedSeed').value,
      rows: comparisonRows.map(row => ({workflow: row.workflow, seed: row.seed}))});
    comparisonGroup = group;
    notice('Comparison submitted. Follow it in Queue.');
    await poll();
  }).call($('compareSubmit'));
};
$('compareHistory').onchange = () => {
  comparisonGroup = $('compareHistory').value;
  renderComparison(studioJobs);
};

function renderComparison(jobs) {
  if ($('compare').hidden) return;
  const groups = new Map();
  for (const job of [...jobs].sort((a, b) => b.created - a.created)) {
    const group = job.request?.comparison;
    if (!group) continue;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(job);
  }
  if (!groups.has(comparisonGroup)) comparisonGroup = groups.keys().next().value || '';
  const signature = JSON.stringify([comparisonGroup, [...groups].map(([key, entries]) =>
    [key, entries.map(job => [job.id, job.state, job.message, job.image_prompt, job.render_seeds, job.can_retry])])]);
  if (comparisonSignature === signature) return;
  comparisonSignature = signature;
  options($('compareHistory'), [...groups].map(([key, entries]) =>
    [key, resultDate.format(new Date(entries[0].created * 1000)) + ' · ' + entries[0].request.idea.slice(0, 70)]));
  $('compareHistory').value = comparisonGroup;
  $('compareHistory').disabled = !groups.size;
  const results = [...(groups.get(comparisonGroup) || [])].sort((a, b) =>
    a.request.comparison_index - b.request.comparison_index || a.created - b.created);
  $('compareResults').replaceChildren(...(results.length ? results.map(job => {
    const card = element('article', undefined, 'panel compare-card');
    const workflow = job.workflow_names?.workflow || 'Image workflow';
    const variant = {as_written: 'As written', llm: 'With LLM help'}[job.request.comparison_variant];
    card.append(element('h3', variant || workflow));
    if (variant) card.append(element('p', `${workflow} · Seed ${job.request.seed}`, 'hint'));
    const index = job.assets?.findIndex(asset => /\.(png|jpe?g|webp|bmp|gif)$/i.test(asset.filename)) ?? -1;
    if (index >= 0) {
      const preview = element('img');
      preview.src = resultMediaUrl(job.id, index);
      preview.alt = variant || workflow;
      preview.loading = 'lazy';
      const open = resultButton('Open in Gallery', () => openJobGallery(job));
      card.append(preview, open);
    }
    card.append(element('p', job.state === 'error' ? job.message : stateLabel(job), 'hint'));
    if (job.can_retry) card.append(resultButton('Retry', queueAction(job, 'retry')));
    const metadata = renderResultPrompts(job, null, 'compare');
    if (metadata) card.append(metadata);
    return card;
  }) : [element('p', 'Queue a comparison to see the outputs here.', 'hint')]));
}

function activeWorkflows() {
  const entries = [];
  if (mode === 'describe' && $('recreateMethod').value === 'reference') {
    entries.push(['edit_workflow', $('recreateReferenceWorkflow').value, 'Recreate image']);
  } else if (mode !== 'video') entries.push(['workflow', $('imageWorkflow').value, 'Image']);
  if (mode === 'video' || mode === 'chain') entries.push(['video_workflow', $('videoWorkflow').value, 'Video']);
  if (!$('revisionPanel').hidden) entries.push(['edit_workflow', $('editWorkflow').value, 'Revision']);
  return entries.filter(([, id]) => id && workflowFor(id));
}

function generationWorkflowOverrides(body) {
  for (const [key, drafts] of workflowDrafts) {
    const overrides = Object.fromEntries(Object.keys(workflowFields)
      .filter(field => drafts.has(body[field])).map(field => [field, drafts.get(body[field])]));
    if (Object.keys(overrides).length) body = {...body, [key]: overrides};
  }
  return body;
}

function restoreWorkflowOverrides(request) {
  for (const [key, drafts] of workflowDrafts) {
    for (const field of Object.keys(workflowFields)) {
      if (!request[field]) continue;
      if (request[key] && Object.hasOwn(request[key], field)) drafts.set(request[field], request[key][field]);
      else drafts.delete(request[field]);
    }
  }
}

function renderWorkflowResolution(section, result, draft, changed) {
  section.hidden = result.status === 'fulfilled' && !Object.keys(result.value.slots).length;
  if (section.hidden) return;
  section.append(element('h3', 'Resolution'));
  if (result.status === 'rejected') {
    section.append(element('p', result.reason.message, 'hint'));
    return;
  }
  const slots = Object.entries(result.value.slots);
  for (const [key, slot] of slots) {
    const label = element('label', slots.length === 1 ? 'Aspect ratio' : 'Aspect ratio · Node #' + key);
    const select = element('select');
    select.add(new Option('Workflow default · ' + slot.current, ''));
    for (const ratio of slot.choices) if (ratio !== slot.current) select.add(new Option(ratio, ratio));
    select.value = draft.resolution[key] || '';
    select.onchange = () => {
      if (select.value) draft.resolution[key] = select.value;
      else delete draft.resolution[key];
      draft.resolutionChanged = true;
      changed();
    };
    label.append(select);
    if (typeof slot.megapixels === 'number') label.append(element('span', slot.megapixels + ' MP from the workflow', 'hint'));
    section.append(label);
  }
}

function renderWorkflowModels(section, result, draft, changed) {
  if (result.status === 'rejected') {
    section.append(element('p', result.reason.message, 'hint'));
    return;
  }
  const {slots, catalog} = result.value;
  if (draft.models === null) draft.models = {};
  const fields = Object.entries(slots);
  const canChoose = fields.some(([, slot]) => catalog[slot.folder]?.length);
  section.append(element('p', canChoose
    ? 'Choose a model compatible with this workflow and its LoRAs.'
    : 'Showing the saved model. Connect ComfyUI to choose another installed model.', 'hint'));
  for (const [index, [key, slot]] of fields.entries()) {
    const row = element('label', fields.length > 1 ? slot.label + ' ' + (index + 1) : slot.label);
    const select = element('select');
    const names = catalog[slot.folder] || [];
    select.add(new Option('Workflow default · ' + slot.current, ''));
    for (const name of names) if (name !== slot.current) select.add(new Option(name, name));
    if (draft.models[key] && !names.includes(draft.models[key])) {
      select.add(new Option(draft.models[key] + ' · unavailable', draft.models[key]));
    }
    select.value = draft.models[key] || '';
    select.disabled = !names.length;
    select.onchange = () => {
      if (select.value) draft.models[key] = select.value;
      else delete draft.models[key];
      draft.modelChanged = true;
      changed();
    };
    row.append(select);
    section.append(row);
  }
}

function renderWorkflowLoras(section, result, draft, changed) {
  if (result.status === 'rejected') {
    section.append(element('p', result.reason.message, 'hint'));
    return;
  }
  const {names, stack, clip, catalog_available: catalogAvailable} = result.value;
  const items = draft.loras === null ? structuredClone(stack) : draft.loras;
  function edited() {
    draft.loras = items;
    draft.lorasChanged = true;
    changed();
  }
  if (!catalogAvailable) {
    section.append(element('p', 'You can edit the saved stack now. Connect ComfyUI to browse and add LoRAs.', 'hint'));
  }
  const folderFor = name => name.split(/[\\/]/).slice(0, -1).join('/');
  const folders = [...new Set(names.map(folderFor))].sort();
  const folderSelect = element('select');
  let choices = names;
  if (folders.some(Boolean)) {
    const label = element('label', 'LoRA subfolder');
    folderSelect.add(new Option('All folders', 'all'));
    folders.forEach((folder, index) => folderSelect.add(new Option(folder || 'Top level', index)));
    folderSelect.onchange = () => {
      choices = folderSelect.value === 'all' ? names : names.filter(name => folderFor(name) === folders[Number(folderSelect.value)]);
      render();
    };
    label.append(folderSelect);
    section.append(label);
  }
  const rows = element('div');
  const add = resultButton('Add LoRA', () => {
    items.push({lora_name: choices[0], strength_model: 1, ...(clip ? {strength_clip: 1} : {})});
    edited();
    render();
  });
  function render() {
    add.disabled = !choices.length || items.length >= 16;
    rows.replaceChildren(...items.map((item, index) => {
      const row = element('div', undefined, 'lora-row');
      const modelLabel = element('label', 'LoRA ' + (index + 1));
      const model = element('select');
      options(model, [...new Set([item.lora_name, ...choices])].filter(Boolean).map(name => [name, name]));
      model.value = item.lora_name;
      model.onchange = () => { item.lora_name = model.value; edited(); };
      modelLabel.append(model);
      row.append(modelLabel);
      for (const [key, name] of [['strength_model', 'Model strength'], ...(clip ? [['strength_clip', 'CLIP strength']] : [])]) {
        const label = element('label', name);
        const input = element('input');
        Object.assign(input, {type: 'number', min: '-100', max: '100', step: '0.01', value: item[key]});
        input.oninput = () => { item[key] = input.value === '' ? null : Number(input.value); edited(); };
        label.append(input);
        row.append(label);
      }
      const controls = element('div', undefined, 'row');
      for (const [offset, direction] of [[-1, 'Up'], [1, 'Down']]) {
        const move = resultButton(direction, () => {
          [items[index], items[index + offset]] = [items[index + offset], items[index]];
          edited();
          render();
        });
        move.disabled = !items[index + offset];
        controls.append(move);
      }
      controls.append(resultButton('Remove', () => { items.splice(index, 1); edited(); render(); }));
      row.append(controls);
      return row;
    }));
  }
  section.append(rows, add);
  render();
}

function showLoraFolderState(result) {
  $('comfyLoraPath').value = result.folder;
  $('loraLaunchArg').value = result.launch_arg;
  $('loraLaunchSettings').hidden = !result.launch_arg;
}

async function openLoraFolder() {
  const status = $('loraFolderStatus');
  showLoraFolderState({folder: '', launch_arg: ''});
  status.textContent = 'Loading saved folder…';
  $('loraFolderDialog').showModal();
  $('saveLoraFolder').disabled = true;
  $('browseLoraFolder').disabled = true;
  try {
    showLoraFolderState(await api('comfy-lora-folder', {action: 'read'}));
    status.textContent = '';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    $('saveLoraFolder').disabled = false;
    $('browseLoraFolder').disabled = false;
  }
}

$('settingsLoraFolder').onclick = openLoraFolder;
$('browseLoraFolder').onclick = async function () {
  this.disabled = true;
  $('saveLoraFolder').disabled = true;
  const status = $('loraFolderStatus');
  status.textContent = 'Choose a folder in the window on your desktop.';
  try {
    const {folder} = await api('comfy-lora-folder', {action: 'browse'});
    if (folder) $('comfyLoraPath').value = folder;
    status.textContent = '';
  } catch (error) {
    status.textContent = error.message;
  } finally {
    this.disabled = false;
    $('saveLoraFolder').disabled = false;
  }
};
$('loraFolderForm').onsubmit = async event => {
  event.preventDefault();
  $('saveLoraFolder').disabled = true;
  $('browseLoraFolder').disabled = true;
  $('loraFolderStatus').textContent = 'Saving folder…';
  try {
    showLoraFolderState(await api('comfy-lora-folder', {action: 'save', folder: $('comfyLoraPath').value}));
    $('loraFolderStatus').textContent = 'Folder saved. The LoRAs will appear after ComfyUI starts with this option.';
  } catch (error) {
    $('loraFolderStatus').textContent = error.message;
  } finally {
    $('saveLoraFolder').disabled = false;
    $('browseLoraFolder').disabled = false;
  }
};
$('copyLoraLaunchArg').onclick = async () => {
  const input = $('loraLaunchArg');
  try {
    await navigator.clipboard.writeText(input.value);
    $('loraFolderStatus').textContent = 'Startup option copied.';
  } catch {
    input.select();
    $('loraFolderStatus').textContent = 'The startup option is selected. Copy it to your clipboard.';
  }
};

$('editRunWorkflow').onclick = () => {
  const entries = activeWorkflows();
  if (!entries.length) return notice('Choose a ComfyUI workflow first.', 'error');
  const pickerLabel = element('label', 'Workflow');
  const picker = element('select');
  entries.forEach(([, id, stage], index) => picker.add(new Option(stage + ' · ' + workflowFor(id).name, index)));
  pickerLabel.append(picker);
  pickerLabel.hidden = entries.length === 1;
  const hint = element('p', 'Changes apply to runs in this browser session.', 'hint');
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const loader = element('div', undefined, 'workflow-edit-loader');
  loader.setAttribute('role', 'status');
  const progress = element('div', undefined, 'progress-bar stage-bar');
  progress.setAttribute('aria-hidden', 'true');
  loader.append(element('p', 'Loading workflow settings…', 'hint'), progress);
  loader.hidden = true;
  const settings = element('div');
  const resolutionPanel = element('section', undefined, 'workflow-edit-section');
  const modelPanel = element('section', undefined, 'workflow-edit-section');
  const loraPanel = element('section', undefined, 'workflow-edit-section');
  settings.append(resolutionPanel, modelPanel, loraPanel);
  const actions = element('div', undefined, 'form-actions');
  const drafts = new Map();
  const resources = new Map();
  let loading = true;
  function draftFor(id) {
    if (!drafts.has(id)) drafts.set(id, {
      models: {...modelDrafts.get(id)},
      resolution: {...resolutionDrafts.get(id)},
      loras: loraDrafts.has(id) ? structuredClone(loraDrafts.get(id)) : null,
    });
    return drafts.get(id);
  }
  function currentEntry() { return entries[Number(picker.value)]; }
  function updateActions() {
    apply.disabled = loading || ![...drafts.values()].some(draft =>
      draft.modelChanged || draft.lorasChanged || draft.resolutionChanged);
  }
  const reset = resultButton('Use workflow defaults', () => {
    const [, id] = currentEntry();
    const draft = draftFor(id);
    Object.assign(draft, {models: {}, loras: null, resolution: {},
      modelChanged: true, lorasChanged: true, resolutionChanged: true});
    load();
  });
  const apply = resultButton('Apply changes', () => {
    for (const [id, draft] of drafts) {
      const resource = resources.get(id)?.[1];
      const clip = resource?.value?.clip;
      const invalid = draft.lorasChanged && draft.loras?.some(item =>
        !item.lora_name || !Number.isFinite(item.strength_model) || Math.abs(item.strength_model) > 100 ||
        (clip && (!Number.isFinite(item.strength_clip) || Math.abs(item.strength_clip) > 100)));
      if (invalid) {
        const index = entries.findIndex(([, entryId]) => entryId === id);
        picker.value = index;
        load();
        status.textContent = 'Choose a LoRA and enter strengths between −100 and 100.';
        return;
      }
    }
    for (const [id, draft] of drafts) {
      if (draft.modelChanged) {
        if (Object.keys(draft.models).length) modelDrafts.set(id, draft.models);
        else modelDrafts.delete(id);
      }
      if (draft.lorasChanged) {
        if (draft.loras === null) loraDrafts.delete(id);
        else loraDrafts.set(id, draft.loras);
      }
      if (draft.resolutionChanged) {
        if (Object.keys(draft.resolution).length) resolutionDrafts.set(id, draft.resolution);
        else resolutionDrafts.delete(id);
      }
    }
    $('resultDialog').close();
    notice('Workflow changes applied for future generations.');
  }, 'primary');
  const files = element('div', undefined, 'row');
  const openFolder = resultButton('Open workflow folder', async () => {
    try {
      await api('workflows-folder', {});
      status.textContent = 'Workflow folder opened.';
    } catch (error) {
      status.textContent = error.message;
    }
  });
  files.append(openFolder, resultButton('Set LoRA folder', openLoraFolder));
  actions.append(reset, apply);
  showResultDialog('Edit workflow', hint, pickerLabel, loader, settings, files, actions, status);
  let request = 0;
  async function load() {
    const selected = ++request;
    const [stage, id, description] = currentEntry();
    hint.textContent = description + ' · ' + workflowFor(id).name + '. Changes apply to runs in this browser session.';
    status.textContent = '';
    resolutionPanel.replaceChildren();
    resolutionPanel.hidden = true;
    modelPanel.replaceChildren(element('h3', 'Model'));
    loraPanel.replaceChildren(element('h3', 'LoRAs'));
    let resource = resources.get(id);
    if (!Array.isArray(resource)) {
      loading = true;
      loader.hidden = false;
      settings.hidden = true;
      settings.setAttribute('aria-busy', 'true');
      reset.disabled = true;
      updateActions();
      if (!resource) {
        resource = Promise.allSettled(['workflow-models', 'loras', 'workflow-resolution'].map(route => api(route, {stage, [stage]: id})));
        resources.set(id, resource);
      }
      resource = await resource;
      resources.set(id, resource);
    }
    if (selected !== request || !modelPanel.isConnected || !$('resultDialog').open) return;
    loading = false;
    loader.hidden = true;
    settings.hidden = false;
    settings.removeAttribute('aria-busy');
    const [model, loras, resolution] = resource;
    const draft = draftFor(id);
    reset.disabled = model.status === 'rejected' && loras.status === 'rejected' &&
      !Object.keys(resolution.value?.slots || {}).length &&
      !modelDrafts.has(id) && !loraDrafts.has(id) && !resolutionDrafts.has(id);
    renderWorkflowResolution(resolutionPanel, resolution, draft, updateActions);
    renderWorkflowModels(modelPanel, model, draft, updateActions);
    renderWorkflowLoras(loraPanel, loras, draft, updateActions);
    updateActions();
  }
  picker.onchange = load;
  reset.disabled = true;
  updateActions();
  load();
};

function applyImagePrompt(text, negative, job) {
  const workflow = job?.request?.workflow;
  openTab('create');
  switchMode('image');
  if (workflow && workflowFor(workflow)?.kind === 'image') $('imageWorkflow').value = workflow;
  $('idea').value = '';
  $('positive').value = text;
  $('negative').value = negative || '';
  $('manualPrompt').checked = true;
  draftedMessages.image = null;
  syncMode();
  $('positive').focus();
  notice('Prompt ready to generate as written.');
}

async function openRevisionMask(sourceUrl, draft, savedUrl) {
  const source = new Image();
  source.src = sourceUrl;
  try {
    await source.decode();
  } catch {
    throw Error('The source preview could not load. Open the result and retry its preview first.');
  }
  const width = source.naturalWidth;
  const height = source.naturalHeight;
  if (width * height > 24000000 || Math.max(width, height) > 8192) {
    throw Error('This image is too large for the mask painter.');
  }
  const stage = element('div', undefined, 'mask-stage');
  source.alt = 'Starting image';
  const canvas = element('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.setAttribute('aria-label', 'Draw over the area you want to edit');
  stage.append(source, canvas);
  const ink = canvas.getContext('2d', {willReadFrequently: true});
  let changed = Boolean(draft || savedUrl);
  const previousUrl = draft ? URL.createObjectURL(draft) : savedUrl;
  if (previousUrl) {
    try {
      const previous = new Image();
      previous.src = previousUrl;
      await previous.decode();
      ink.drawImage(previous, 0, 0, width, height);
      const data = ink.getImageData(0, 0, width, height);
      for (let index = 0; index < data.data.length; index += 4) {
        data.data[index + 3] = data.data[index];
        data.data[index] = 255;
        data.data[index + 1] = 62;
        data.data[index + 2] = 101;
      }
      ink.putImageData(data, 0, 0);
    } finally {
      if (draft) URL.revokeObjectURL(previousUrl);
    }
  }
  const controls = element('div', undefined, 'row mask-controls');
  const brushLabel = element('label', 'Brush size');
  const brush = element('input');
  Object.assign(brush, {type: 'range', min: '4', max: '90', value: '26'});
  brushLabel.append(brush);
  const eraseLabel = element('label', 'Erase', 'check');
  const erase = element('input');
  erase.type = 'checkbox';
  eraseLabel.prepend(erase);
  const reset = resultButton('Clear', () => {
    ink.clearRect(0, 0, width, height);
    changed = false;
  });
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  let pointer = null;
  let previousPoint;
  function mark(event) {
    const bounds = canvas.getBoundingClientRect();
    const scale = width / bounds.width;
    const point = [(event.clientX - bounds.left) * scale, (event.clientY - bounds.top) * scale];
    ink.globalCompositeOperation = erase.checked ? 'destination-out' : 'source-over';
    ink.strokeStyle = ink.fillStyle = '#ff3e65';
    ink.lineWidth = Number(brush.value) * scale;
    ink.lineCap = 'round';
    ink.beginPath();
    if (previousPoint) {
      ink.moveTo(...previousPoint);
      ink.lineTo(...point);
      ink.stroke();
    } else {
      ink.arc(...point, ink.lineWidth / 2, 0, Math.PI * 2);
      ink.fill();
    }
    previousPoint = point;
    changed = true;
  }
  canvas.onpointerdown = event => {
    if (event.button !== 0 || pointer !== null) return;
    event.preventDefault();
    pointer = event.pointerId;
    canvas.setPointerCapture(pointer);
    previousPoint = null;
    mark(event);
  };
  canvas.onpointermove = event => { if (pointer === event.pointerId) mark(event); };
  canvas.onlostpointercapture = () => { pointer = null; };
  const apply = resultButton('Use mask', guarded(async () => {
    if (!changed || !ink.getImageData(0, 0, width, height).data.some((value, index) => index % 4 === 3 && value)) {
      status.textContent = 'Paint the area you want to edit first.';
      return;
    }
    const mask = element('canvas');
    mask.width = width;
    mask.height = height;
    const context = mask.getContext('2d');
    context.drawImage(canvas, 0, 0);
    context.globalCompositeOperation = 'source-in';
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#000';
    context.fillRect(0, 0, width, height);
    const file = await new Promise(resolve => mask.toBlob(resolve, 'image/png'));
    if (!file) throw Error('Could not save the mask.');
    setRevisionMask(file);
    $('resultDialog').close();
  }), 'primary');
  controls.append(brushLabel, eraseLabel, reset, apply);
  const upload = element('label', 'Or choose a black-and-white PNG mask');
  const maskFile = element('input');
  maskFile.type = 'file';
  maskFile.accept = 'image/png';
  maskFile.onchange = async () => {
    const file = maskFile.files[0];
    if (!file) return;
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.src = url;
    try {
      await image.decode();
      if (image.naturalWidth !== width || image.naturalHeight !== height) {
        throw Error('Choose a PNG mask with the same dimensions as the starting image.');
      }
      setRevisionMask(file);
      $('resultDialog').close();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      URL.revokeObjectURL(url);
    }
  };
  upload.append(maskFile);
  showResultDialog('Paint the area to edit', element('p', 'Paint over the part you want the workflow to change.', 'hint'),
    stage, controls, upload, status);
}

function askAboutResult(job, index, url) {
  openPhotoQuestion(() => ({source: {job: job.id, asset: index}}), url);
}

function choosePhotoCrop(url, onCrop) {
  const dialog = $('photoCropDialog');
  const stage = $('cropPhotoStage');
  const photo = $('cropPhoto');
  const selection = $('cropBox');
  const status = $('cropStatus');
  const confirm = $('usePhotoCrop');
  let box = {x: .25, y: .25, width: .5, height: .5};
  let start;
  const clamp = (value, limit = 1) => Math.max(0, Math.min(limit, value));
  function paint() {
    selection.style.left = 100 * box.x + '%';
    selection.style.top = 100 * box.y + '%';
    selection.style.width = 100 * box.width + '%';
    selection.style.height = 100 * box.height + '%';
    confirm.disabled = !photo.naturalWidth || box.width < .02 || box.height < .02;
  }
  function point(event) {
    const rect = photo.getBoundingClientRect();
    return [clamp((event.clientX - rect.left) / rect.width), clamp((event.clientY - rect.top) / rect.height)];
  }
  stage.onpointerdown = event => {
    if (!photo.naturalWidth || event.button !== 0 || !event.isPrimary) return;
    start = point(event);
    stage.setPointerCapture(event.pointerId);
  };
  stage.onpointermove = event => {
    if (!start || !event.isPrimary) return;
    const [x, y] = point(event);
    box = {x: Math.min(x, start[0]), y: Math.min(y, start[1]),
      width: Math.abs(x - start[0]), height: Math.abs(y - start[1])};
    paint();
  };
  stage.onpointerup = stage.onpointercancel = () => { start = null; };
  stage.onkeydown = event => {
    const direction = {ArrowLeft: [-.025, 0], ArrowRight: [.025, 0],
      ArrowUp: [0, -.025], ArrowDown: [0, .025]}[event.key];
    if (!direction) return;
    event.preventDefault();
    const [x, y] = direction;
    if (event.shiftKey) {
      box.width = Math.max(.02, clamp(box.width + x, 1 - box.x));
      box.height = Math.max(.02, clamp(box.height + y, 1 - box.y));
    } else {
      box.x = clamp(box.x + x, 1 - box.width);
      box.y = clamp(box.y + y, 1 - box.height);
    }
    paint();
  };
  confirm.onclick = () => {
    try {
      const width = photo.naturalWidth * box.width;
      const height = photo.naturalHeight * box.height;
      const scale = Math.min(1, 1024 / Math.max(width, height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, photo.naturalWidth * box.x, photo.naturalHeight * box.y,
        width, height, 0, 0, canvas.width, canvas.height);
      onCrop(canvas.toDataURL('image/jpeg', .9));
      dialog.close();
    } catch {
      status.textContent = 'Could not create a close-up of this photo.';
    }
  };
  photo.onload = () => {
    status.textContent = '';
    paint();
  };
  photo.onerror = () => {
    confirm.disabled = true;
    status.textContent = 'Could not open this photo.';
  };
  photo.removeAttribute('src');
  photo.src = url;
  status.textContent = 'Loading photo…';
  confirm.disabled = true;
  dialog.showModal();
  stage.focus();
}

function photoCloseUp(url) {
  const row = element('div', undefined, 'photo-close-up');
  const preview = element('img');
  preview.alt = 'Selected close-up';
  preview.hidden = true;
  const select = resultButton('Add close-up', () => choosePhotoCrop(url, crop => {
    preview.src = crop;
    preview.hidden = remove.hidden = false;
    select.textContent = 'Change close-up';
  }));
  const remove = resultButton('Remove close-up', () => {
    preview.removeAttribute('src');
    preview.hidden = remove.hidden = true;
    select.textContent = 'Add close-up';
    select.focus();
  });
  remove.hidden = true;
  row.append(preview, select, remove);
  return {
    row,
    get url() { return preview.getAttribute('src'); },
    disable(value) { select.disabled = remove.disabled = value; },
  };
}

function closeUpPayload(url) {
  return url ? {close_up: url.split(',', 2)[1]} : {};
}

function attachCloseUpPreview(requests, url) {
  for (const request of requests || []) {
    if (request.close_up && url) request.close_up.preview = url;
  }
}

function openPhotoQuestion(photoInput, url, useAnswer) {
  const preview = element('img', undefined, 'assistant-source');
  preview.src = url;
  preview.alt = 'Photo being discussed';
  const form = element('form');
  const label = element('label', 'Your question');
  const input = element('textarea');
  Object.assign(input, {rows: 2, maxLength: 4000, required: true,
    placeholder: 'e.g. Where is each person looking?'});
  label.append(input);
  const send = element('button', 'Send question', 'primary');
  send.type = 'submit';
  const closeUp = photoCloseUp(url);
  form.append(label, closeUp.row, send);
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const answer = element('p', '', 'prompt-chat-reply photo-answer');
  answer.hidden = true;
  const use = resultButton('Use in description');
  use.hidden = true;
  const model = describeModelPayload();
  form.onsubmit = async event => {
    event.preventDefault();
    const question = input.value.trim();
    if (send.disabled || !question) return;
    send.disabled = input.readOnly = true;
    closeUp.disable(true);
    const crop = closeUp.url;
    status.textContent = 'Looking at the photo…';
    answer.hidden = use.hidden = true;
    displayStream(answer, '', true);
    let received = '';
    try {
      const result = await streamApi('photo-question', {...model, ...await photoInput(), question, ...closeUpPayload(crop),
        include_inputs: Boolean(useAnswer)}, chunk => {
        if (!answer.isConnected || !$('resultDialog').open) return;
        answer.hidden = false;
        status.textContent = '';
        displayStream(answer, received += chunk);
      });
      if (answer.isConnected && $('resultDialog').open) {
        answer.hidden = false;
        displayStream(answer, result.answer, true);
        status.textContent = '';
        if (useAnswer) {
          attachCloseUpPreview(result.requests, crop);
          use.hidden = false;
          use.onclick = () => useAnswer(question, result, model);
        }
      }
    } catch (error) {
      displayStream(answer, '', true);
      answer.hidden = true;
      status.textContent = error.message;
    } finally {
      send.disabled = input.readOnly = false;
      closeUp.disable(false);
    }
  };
  showResultDialog('Ask about this photo', preview, form, status, answer, use);
  input.focus();
}

$('checkDescription').onclick = () => {
  const description = $('imageDescription');
  const original = description.value;
  const photo = $('describePreview').src;
  if (!original.trim() || !photo || description.readOnly) return;
  const model = describeModelPayload();
  const preview = element('img', undefined, 'assistant-source');
  preview.src = photo;
  preview.alt = 'Photo being checked';
  const closeUp = photoCloseUp(photo);
  const grid = element('div', undefined, 'prompt-review-grid');
  const before = element('label', 'Current description');
  const current = element('textarea');
  Object.assign(current, {value: original, rows: 8, readOnly: true});
  before.append(current);
  const after = element('label', 'Suggested description');
  const proposed = element('textarea');
  Object.assign(proposed, {rows: 8, maxLength: 20000, readOnly: true});
  after.append(proposed);
  grid.append(before, after);
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  let trace = [];
  const actions = element('div', undefined, 'row');
  const apply = resultButton('Use suggested description', () => {
    if ($('describePreview').src !== photo || description.value !== original || description.readOnly) {
      status.textContent = 'The photo or description changed. Start a new check.';
      return;
    }
    if (!proposed.value.trim() || proposed.value.length > 20000) {
      status.textContent = 'Enter a description of up to 20,000 characters.';
      proposed.focus();
      return;
    }
    description.value = proposed.value;
    lastDescriptionInputs = {
      request: lastDescriptionInputs?.request || {mode: 'describe', ...model},
      requests: [...(lastDescriptionInputs?.requests || []), ...trace],
    };
    updateDescriptionActions();
    $('resultDialog').close();
    description.focus();
  }, 'primary');
  apply.hidden = true;
  const check = resultButton('Check against photo', async () => {
    check.disabled = true;
    closeUp.disable(true);
    apply.hidden = true;
    proposed.readOnly = true;
    displayStream(proposed, '', true);
    status.textContent = 'Checking the description against the photo…';
    const crop = closeUp.url;
    let received = '';
    try {
      const result = await streamApi('check-description', {...model, ...await describePhotoInput(),
        description: original, ...closeUpPayload(crop)}, chunk => {
        if (proposed.isConnected && $('resultDialog').open) displayStream(proposed, received += chunk);
      });
      displayStream(proposed, result.description, true);
      trace = result.requests;
      attachCloseUpPreview(trace, crop);
      proposed.readOnly = false;
      apply.hidden = false;
      status.textContent = 'Review or edit the suggestion before using it.';
    } catch (error) {
      displayStream(proposed, '', true);
      status.textContent = error.message;
    } finally {
      check.disabled = false;
      closeUp.disable(false);
    }
  }, 'primary');
  actions.append(check, apply);
  showResultDialog('Check photo details', preview, closeUp.row, grid, status, actions);
};

async function reviewPhotoDetail(question, result, model, stillSelected) {
  const description = $('imageDescription');
  const original = description.value;
  const grid = element('div', undefined, 'prompt-review-grid');
  const beforeLabel = element('label', 'Current description');
  const before = element('textarea');
  Object.assign(before, {value: original, rows: 8, readOnly: true});
  beforeLabel.append(before);
  beforeLabel.hidden = !original.trim();
  const updatedLabel = element('label', 'Updated description');
  const updated = element('textarea');
  Object.assign(updated, {rows: 8, maxLength: 20000, readOnly: true});
  updatedLabel.append(updated);
  if (beforeLabel.hidden) updatedLabel.classList.add('full-width');
  grid.append(beforeLabel, updatedLabel);
  const observation = element('details', undefined, 'input-json');
  observation.append(element('summary', 'Photo answer'), element('pre', result.answer, 'prompt-preview'));
  const status = element('p', 'Preparing a focused edit…', 'hint');
  status.setAttribute('role', 'status');
  const trace = [...(result.requests || [])];
  const apply = resultButton('Apply to description', () => {
    if (!stillSelected() || description.readOnly || description.value !== original) {
      status.textContent = 'The photo or description changed. Open the photo question again.';
      return;
    }
    if (!updated.value.trim() || updated.value.length > 20000) {
      status.textContent = 'Enter a description of up to 20,000 characters.';
      updated.focus();
      return;
    }
    description.value = updated.value;
    $('descriptionResult').hidden = false;
    lastDescriptionInputs = {
      request: lastDescriptionInputs?.request || {mode: 'describe', ...model},
      requests: [...(lastDescriptionInputs?.requests || []), ...trace],
    };
    updateDescriptionActions();
    $('resultDialog').close();
    description.focus();
    notice('Description updated. You can edit it, recreate the photo, or send it to Text to Image.');
  }, 'primary');
  apply.disabled = true;
  showResultDialog('Review photo detail', grid, status, observation, apply);
  try {
    const proposal = original.trim()
      ? await api('refine-description', {...model, description: original, question, detail: result.answer})
      : {description: result.answer, requests: []};
    updated.value = proposal.description;
    trace.push(...proposal.requests);
    status.textContent = proposal.description === original ? 'This detail is already in the description.' : 'Review the wording before applying it.';
  } catch {
    updated.value = original;
    observation.open = true;
    status.textContent = 'The LLM couldn’t merge this detail. You can add it to the description here.';
  } finally {
    updated.readOnly = false;
    apply.disabled = false;
    if (updated.isConnected && $('resultDialog').open) updated.focus();
  }
}

function openPromptAssistant(prompt, workflow, initialAction = 'chat') {
  if (!prompt.trim()) return notice('Enter an idea or image prompt first.', 'error');
  const transcript = element('div', undefined, 'prompt-chat');
  const variants = element('div', undefined, 'prompt-variants');
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const form = element('form');
  const label = element('label', 'What would you like to improve?');
  const input = element('textarea');
  input.rows = 2;
  input.maxLength = 4000;
  label.append(input);
  const row = element('div', undefined, 'row');
  const ask = element('button', 'Send', 'primary');
  ask.type = 'submit';
  const remix = resultButton('Remix prompt', () => send('remix'));
  row.append(ask);
  row.append(remix);
  form.append(label, row);
  const source = element('details');
  source.append(element('summary', 'Original prompt'), element('pre', prompt, 'prompt-preview'));
  const modelChoice = {...modeModels.image};
  const turns = [];
  async function send(action) {
    if (ask.disabled) return;
    const feedback = input.value.trim();
    if (action === 'chat' && !feedback) return input.focus();
    const nextTurns = action === 'chat' ? [...turns, {role: 'user', text: feedback}] : [];
    ask.disabled = remix.disabled = true;
    input.readOnly = true;
    status.textContent = action === 'chat' ? 'Writing a suggestion…' : 'Writing alternate prompts…';
    const question = action === 'chat' ? element('p', feedback, 'prompt-chat-user') : null;
    const answer = element('p', undefined, 'prompt-chat-reply');
    if (question) transcript.append(question);
    transcript.append(answer);
    transcript.scrollTop = transcript.scrollHeight;
    let response = '';
    try {
      const draft = await streamApi('prompt-assist',
        {action, prompt, workflow, turns: nextTurns.slice(-11), ...modelChoice}, chunk => {
          response += chunk;
          if (!answer.isConnected || !$('resultDialog').open || /^\s*[{`]/.test(response)) return;
          status.textContent = '';
          const follow = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 24;
          displayStream(answer, response);
          if (follow) transcript.scrollTop = transcript.scrollHeight;
        });
      if (!answer.isConnected || !$('resultDialog').open) return;
      if (action === 'chat') {
        turns.push(nextTurns.at(-1), {role: 'assistant', text: [draft.reply, ...draft.variants].filter(Boolean).join('\n\n').slice(0, 4000)});
        input.value = '';
      }
      displayStream(answer, draft.reply, true);
      if (!draft.reply) answer.remove();
      variants.replaceChildren(...draft.variants.map(value => {
        const card = element('div', undefined, 'panel');
        const apply = resultButton('Use this prompt', () => {
          $('resultDialog').close();
          applyImagePrompt(value, '', {request: {workflow}});
        });
        card.append(element('p', value), apply);
        return card;
      }));
      status.textContent = '';
    } catch (error) {
      displayStream(answer, '', true);
      answer.remove();
      question?.remove();
      status.textContent = error.message;
    } finally {
      ask.disabled = remix.disabled = false;
      input.readOnly = false;
    }
  }
  form.onsubmit = event => { event.preventDefault(); send('chat'); };
  showResultDialog('Prompt assistant', source, transcript, variants, form, status);
  if (initialAction === 'remix') send('remix');
  else input.focus();
}

$('askPrompt').onclick = () => openPromptAssistant(
  ($('manualPrompt').checked ? $('positive') : $('idea')).value, $('imageWorkflow').value);
$('askUploadedImage').onclick = guarded(() => {
  const file = $('describeImage').files[0];
  const replay = describeReplay;
  requireInput(file || replay, 'describeImage', 'Choose a photo to ask about.');
  const stillSelected = () => $('describeImage').files[0] === file && describeReplay === replay;
  openPhotoQuestion(async () => replay ? {replay_input: replay} : {reference_image: await referenceData(file)},
    $('describePreview').src, (question, result, model) => reviewPhotoDetail(question, result, model, stillSelected));
});

function onWorkbenchTab(tab) {
  if (tab === 'compare') {
    renderComparisonForm();
    renderComparison(studioJobs);
  }
  if (tab === 'queue') renderQueue(studioJobs);
}
