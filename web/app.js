const $ = id => document.getElementById(id);
let config, token, editing = '', draftBindings = {}, polling = false;
let connectionResults = null;
let connectionCheck = null;
let mode = 'image';
let referencePreviewUrl = '';
let describePreviewUrl = '';
let lastSetupBlocked = null;
let resultReference = null;
let revisionSource = null;
let promptPresets = [];
let instructionsBeforePreset = null;
let builtinTemplates = {};
const templateDrafts = {};
let archivedProfiles = {};
let describeReplay = null;
let replayVision;
const modelRoles = ['text_model', 'vision_model'];
const modelFields = ['model_profile', ...modelRoles];
const modeModels = {image: {}, chain: {}, video: {}, describe: {}, edit: {}};
let workflowModelDraft = {};
let editingModelProfile = '';
const workflowFor = id => archivedProfiles[id] || config?.workflows[id];
function visionEnabled() {
  const workflow = selectedModelWorkflows(mode).at(-1);
  const chosen = modeModels[mode];
  const vision = selectedModelFor('vision_model', chosen, workflow);
  return vision ? config?.model_profiles?.[vision]?.vision !== false
    : Boolean(!selectedModelFor('text_model', chosen, workflow) && (replayVision ?? config?.llm_vision));
}
const originalUrl = id => '/api/original/' + encodeURIComponent(id);
const resultMediaUrl = (id, asset) => '/api/media?' + new URLSearchParams({job: id, asset});
const referenceSelection = source => source?.archive ? {replay_input: source.archive} : source ? {source} : {};
const drafts = {image: {}, video: {}};
function notice(text, kind = 'info') {
  $('notice').dataset.kind = kind;
  $('notice').textContent = text;
  $('notice').hidden = false;
}
async function api(path, body) {
  const r = await apiResponse(path, body);
  const data = await r.json(); if (!r.ok) throw Error(data.error || r.statusText); return data;
}
function apiResponse(path, body) {
  return fetch('/api/' + path, body === undefined ? {} : {method:'POST', headers:{'Content-Type':'application/json','X-GenTool-Token':token}, body:JSON.stringify(body)});
}
async function streamApi(path, body, onText) {
  const response = await apiResponse(path, {...body, stream: true});
  if (!response.ok) throw Error((await response.json()).error || response.statusText);
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let result;
  try {
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += value;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line) continue;
        const event = JSON.parse(line);
        if (event.error) throw Error(event.error);
        if (event.text) onText(event.text);
        if (event.result) result = event.result;
      }
    }
    if (!result) throw Error('The LLM response was interrupted. Try again.');
    return result;
  } finally {
    await reader.cancel().catch(() => {});
  }
}
function guarded(fn) { return async function() { const button = this; button.disabled = true; try { await fn(); } catch(e) { notice(e.message, 'error'); } finally { button.disabled = false; } }; }
function dialogAction(status, action) {
  return async function() {
    this.disabled = true;
    $(status).textContent = '';
    try { await action(); }
    catch (error) { $(status).textContent = error.message; }
    finally { this.disabled = false; }
  };
}
function requireInput(condition, control, message) {
  if (condition) return;
  $(control).focus();
  throw Error(message);
}
function options(el, items, placeholder) {
  const old = el.value; el.replaceChildren();
  if (placeholder) el.add(new Option(placeholder, ''));
  items.forEach(([id,label]) => el.add(new Option(label,id)));
  if ([...el.options].some(o => o.value === old)) el.value = old;
}
function refresh() {
  const list = Object.entries(config.workflows);
  const choices = [...list, ...Object.entries(archivedProfiles)];
  for (const [id, kind] of [['imageWorkflow', 'image'], ['videoWorkflow', 'video'], ['editWorkflow', 'edit'], ['recreateReferenceWorkflow', 'edit']]) {
    const picker = $(id);
    const workflows = choices.filter(([, profile]) => profile.kind === kind)
      .map(([id, profile]) => [id, profile.name + (id in archivedProfiles ? ' (from result)' : '')]);
    options(picker, workflows, `Choose ${kind} workflow`);
    if (!picker.value && workflows.length === 1) picker.value = workflows[0][0];
  }
  const needsEditWorkflow = $('editWorkflow').options.length === 1;
  $('editWorkflowHelp').hidden = $('addEditWorkflow').hidden = !needsEditWorkflow;
  const workflowTypes = {image: 'Text to image', video: 'Image to video', edit: 'Image to image'};
  options($('savedWorkflow'), list.map(([id, profile]) => [id, `${profile.name} · ${workflowTypes[profile.kind]}`]), 'Select a saved workflow');
  $('workflowLibrary').hidden = !list.length;
  $('openComfy').href = /^https?:\/\//.test(config.comfy_url) ? config.comfy_url : '#';
  renderSetup();
  refreshModelSelectors();
  if (typeof refreshPipelineInspector === 'function' && !$('pipelines').hidden) {
    refreshPipelineModels();
    refreshPipelineInspector();
  }
}
function renderSetup() {
  const describing = mode === 'describe';
  const recreateWithImage = $('recreateMethod').value === 'reference';
  const imagePicker = $(describing && recreateWithImage ? 'recreateReferenceWorkflow' : 'imageWorkflow');
  const selectedImage = imagePicker.selectedOptions[0];
  const selectedVideo = $('videoWorkflow').selectedOptions[0];
  const hasImage = Boolean(selectedImage?.value);
  const hasVideo = Boolean(selectedVideo?.value);
  const comfyReady = connectionResults?.ComfyUI === 'Connected';
  const namedModels = hasModelOverride(mode);
  const llmReady = connectionResults?.LLM === 'Connected' || namedModels;
  const canChooseImage = imagePicker.options.length > 1;
  const canChooseVideo = $('videoWorkflow').options.length > 1;
  $('standardImageWorkflowSlot').classList.toggle('picker-empty', $('imageWorkflow').options.length < 2);
  $('addImageWorkflow').hidden = $('imageWorkflow').options.length > 1;
  $('addRecreateWorkflow').hidden = canChooseImage;
  $('recreateWorkflowSlot').hidden = recreateWithImage || !canChooseImage;
  $('recreateReferenceSlot').hidden = !recreateWithImage || !canChooseImage;
  $('addRecreateWorkflow').textContent = recreateWithImage ? 'Add image-to-image workflow' : 'Add image workflow';
  $('recreateMethodHelp').textContent = recreateWithImage ? 'Uses the description and original image.' : 'Uses the description to make a fresh image.';
  $('recreateSeedField').hidden = !workflowFor(selectedImage?.value)?.bindings?.seed;
  $('revisionSeedField').hidden = !workflowFor($('editWorkflow').value)?.bindings?.seed;
  $('videoWorkflowPicker').hidden = !canChooseVideo;
  $('videoWorkflowEmpty').hidden = canChooseVideo;
  const needsImage = !describing && mode !== 'video';
  const needsVideo = mode === 'video' || mode === 'chain';
  const needsReference = mode === 'video' && !resultReference && !$('referenceImage').files[0];
  const imageHasSeed = needsImage && workflowFor(selectedImage?.value)?.bindings?.seed;
  const videoHasSeed = needsVideo && workflowFor(selectedVideo?.value)?.bindings?.seed;
  $('seedControl').hidden = !(imageHasSeed || videoHasSeed);
  for (const [id, selected] of [['image', selectedImage], ['video', selectedVideo]]) {
    const workflow = workflowFor(selected?.value);
    $(id + 'PromptStyle').textContent = workflow ? 'Prompt style: ' + promptStyle(workflow).name : '';
  }
  $('imageStatus').closest('li').hidden = !needsImage && !describing;
  $('videoStatus').closest('li').hidden = !needsVideo;
  $('comfyStatus').closest('li').hidden = false;
  function row(id, state, label, help, action = '') {
    const status = $(id + 'Status');
    status.dataset.state = state;
    status.textContent = label;
    $(id + 'Help').textContent = help;
    const button = $('fix' + id[0].toUpperCase() + id.slice(1));
    button.hidden = !action;
    if (action) button.textContent = action;
  }
  function service(id, ready, description, needs, action) {
    const state = ready ? 'ready' : connectionResults ? 'missing' : 'pending';
    row(id, state, ready ? 'Connected' : connectionResults ? 'Not connected' : 'Checking…',
        state === 'missing' ? needs : description, state === 'missing' ? action : '');
  }
  service('comfy', comfyReady, 'Runs your image and video workflows.',
          'Start ComfyUI or check its URL in Settings.', 'ComfyUI settings');
  row('image', hasImage ? 'ready' : 'missing', hasImage ? 'Selected' : 'Required',
      hasImage ? selectedImage.textContent : canChooseImage ? 'Choose a saved image workflow below.' : 'Import an image workflow from ComfyUI.',
      hasImage ? '' : canChooseImage ? 'Choose workflow' : 'Add image workflow');
  service('llm', connectionResults?.LLM === 'Connected',
          describing ? 'Describes your upload using a vision model.' : 'Writes image and video prompts.',
          describing ? 'Start your vision-capable LLM or check its URL in Settings.'
            : mode === 'chain' ? 'Connect the LLM to write the motion prompt after the still image is generated.'
            : 'Connect the LLM to write a prompt automatically, or type one yourself.', 'LLM settings');
  if (namedModels) row('llm', 'ready', 'LLM profile selected', 'Uses the selected LLM profiles for this run.', 'LLM profiles');
  row('video', hasVideo ? 'ready' : 'missing', hasVideo ? 'Selected' : 'Required',
      hasVideo ? selectedVideo.textContent : 'Choose or add an image-to-video workflow.',
      hasVideo ? '' : canChooseVideo ? 'Choose video workflow' : 'Add video workflow');
  let summary = 'Checking connections…';
  if (connectionResults) {
    if (describing) summary = !llmReady ? 'Connect your vision-capable LLM.'
      : comfyReady && hasImage ? 'Ready to describe or recreate an image.'
      : 'Ready to describe. Recreation also needs ComfyUI and an image workflow.';
    else if (!comfyReady) summary = 'Connect ComfyUI to generate.';
    else if ((needsImage && !hasImage) || (needsVideo && !hasVideo)) summary = 'Choose a workflow below.';
    else if (needsReference) summary = 'Choose a starting image below.';
    else if (!llmReady) summary = mode === 'chain' ? 'Connect your LLM to generate the motion prompt.'
      : 'Ready to generate with a prompt you type yourself.';
    else summary = 'Ready to enter a prompt or generate one with your LLM.';
  }
  if ($('setupSummary').textContent !== summary) $('setupSummary').textContent = summary;
  const blocked = Boolean(connectionResults && (describing ? !llmReady
    : !comfyReady || (!llmReady && (mode === 'chain' || !$('manualPrompt').checked))));
  $('setupChecklist').dataset.state = blocked ? 'attention' : 'normal';
  if ((connectionResults || blocked) && blocked !== lastSetupBlocked) {
    $('setupChecklist').open = blocked;
    lastSetupBlocked = blocked;
  }
}

function checkConnections() {
  if (connectionCheck) return connectionCheck;
  $('check').disabled = $('recheckSetup').disabled = true;
  $('connectionStatus').textContent = 'Checking saved service settings…';
  connectionCheck = (async () => {
    try {
      const results = await api('check', {});
      connectionResults = results;
      $('connectionStatus').textContent = Object.entries(results).map(([name, result]) => name + ': ' + result).join('\n');
    } catch (error) {
      connectionResults = {};
      $('connectionStatus').textContent = 'Could not check connections. ' + error.message;
    } finally {
      connectionCheck = null;
      $('check').disabled = $('recheckSetup').disabled = false;
      renderSetup();
    }
  })();
  return connectionCheck;
}
function fillSettings() {
  for (const [id,key] of Object.entries({comfyUrl:'comfy_url',comfyOutputDir:'comfy_output_dir',comfyTempDir:'comfy_temp_dir',llmUrl:'llm_url',provider:'provider',model:'model',apiKey:'api_key',timeout:'timeout'})) $(id).value=config[key];
  $('llmVision').checked = Boolean(config.llm_vision);
  syncProviderFields();
  refreshModelProfilePicker();
}
function syncProviderFields() {
  const kobold = $('provider').value === 'kobold';
  $('llmModelField').hidden = kobold;
  $('llmUrlHelp').textContent = kobold ? 'Default http://127.0.0.1:5001'
    : 'Include /v1, for example http://127.0.0.1:1234/v1';
}
$('provider').onchange = syncProviderFields;

function selectedModelWorkflows(creationMode) {
  if (creationMode === 'edit') return [workflowFor($('editWorkflow').value)];
  if (creationMode === 'video') return [workflowFor($('videoWorkflow').value)];
  if (creationMode === 'describe') return [workflowFor($($('recreateMethod').value === 'reference'
    ? 'recreateReferenceWorkflow' : 'imageWorkflow').value)];
  return [workflowFor($('imageWorkflow').value), ...(creationMode === 'chain' ? [workflowFor($('videoWorkflow').value)] : [])];
}

function hasModelOverride(creationMode) {
  return [modeModels[creationMode], ...selectedModelWorkflows(creationMode)]
    .some(value => modelFields.some(field => value?.[field] && config?.model_profiles?.[value[field]]));
}

function connectedLlmName() {
  return config?.provider === 'kobold' ? 'the model already running in KoboldCpp'
    : config?.model || 'the model on your connected LLM server';
}

function defaultLlmLabel(workflows = [], roles = modelRoles) {
  const names = workflows.map((workflow, index) => {
    const activeRoles = workflows.length === 2 && index === 0 ? ['text_model'] : roles;
    const ids = new Set(activeRoles.map(role => selectedModelFor(role, {}, workflow)).filter(Boolean));
    if (ids.size > 1) return 'separate text and vision LLMs (saved with workflow)';
    const id = [...ids][0];
    return id ? (config?.model_profiles?.[id]?.name || 'unavailable LLM profile') + ' (saved with workflow)'
      : connectedLlmName();
  });
  if (names.length === 2 && names[0] !== names[1]) return `Image: ${names[0]} · Video: ${names[1]}`;
  return 'Use ' + (names[0] || connectedLlmName());
}

function modelProfileChoices(selected, fallback) {
  const profiles = config?.model_profiles || {};
  const items = Object.entries(profiles).map(([key, value]) => [key, value.name]);
  if (selected && !Object.hasOwn(profiles, selected)) items.unshift([selected, 'Unavailable LLM profile']);
  return [['', fallback], ...items];
}

function selectedModelFor(role, choices, workflow) {
  const bundle = choices.model_profile || workflow?.model_profile;
  if (!choices.model_profile && choices[role]) return choices[role];
  if (!bundle) return workflow?.[role];
  return role === 'vision_model' && config?.model_profiles?.[bundle]?.vision === false ? '' : bundle;
}

function renderModelPicker(container, values, roles, fallback, onChange, beforeChange) {
  container.replaceChildren();
  container.classList.add('model-picker');
  const addSelect = (parent, title, value, choices, change) => {
    const label = document.createElement('label');
    label.textContent = title;
    const select = document.createElement('select');
    options(select, choices);
    select.value = value;
    select.onchange = () => {
      beforeChange?.();
      change(select.value);
      onChange?.();
    };
    label.append(select);
    parent.append(label);
    return select;
  };
  const split = !values.model_profile && modelRoles.some(role => values[role]);
  const choices = modelProfileChoices(values.model_profile, fallback);
  if (split) choices.push(['_split', 'Separate selections']);
  const select = addSelect(container, 'LLM profile', split ? '_split' : values.model_profile || '', choices, value => {
    values.model_profile = value === '_split' ? '' : value;
    if (value !== '_split') for (const role of modelRoles) values[role] = '';
    renderModelPicker(container, values, roles, fallback, onChange, beforeChange);
    container.querySelector('select').focus();
  });
  if (!Object.keys(config?.model_profiles || {}).length) {
    const setup = document.createElement('button');
    setup.type = 'button';
    setup.className = 'llm-editor-link';
    setup.textContent = 'Import Kobold config';
    setup.onclick = () => openModelProfile('', true);
    container.append(setup);
  }
  if (split || roles.length > 1) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = 'Choose separate text and vision LLMs';
    details.append(summary);
    details.hidden = Boolean(values.model_profile);
    details.open = Boolean(split);
    const row = document.createElement('div');
    row.className = 'row';
    for (const role of roles) {
      addSelect(row, role === 'text_model' ? 'Text model' : 'Vision model', values[role] || '',
        modelProfileChoices(values[role], fallback), value => {
          values[role] = value;
          const separate = modelRoles.some(key => values[key]);
          const splitOption = [...select.options].find(option => option.value === '_split');
          if (separate && !splitOption) select.add(new Option('Separate selections', '_split'));
          if (!separate) splitOption?.remove();
          select.value = separate ? '_split' : '';
        });
    }
    details.append(row);
    container.append(details);
  }
}

function refreshModelSelectors() {
  $('createModels').hidden = $('manualPrompt').checked && mode !== 'chain';
  const roles = mode === 'image' ? ['text_model'] : modelRoles;
  renderModelPicker($('createModels'), modeModels[mode], roles, defaultLlmLabel(selectedModelWorkflows(mode), roles),
    () => { renderSetup(); updateIdeaHelp(); });
  renderModelPicker($('describeModels'), modeModels.describe, modelRoles,
    defaultLlmLabel(selectedModelWorkflows('describe')), renderSetup);
  renderModelPicker($('revisionModels'), modeModels.edit, modelRoles, defaultLlmLabel(selectedModelWorkflows('edit')));
  renderModelPicker($('workflowModels'), workflowModelDraft, modelRoles, defaultLlmLabel());
}

function refreshModelProfilePicker(preferred = $('modelProfilePicker').value) {
  const picker = $('modelProfilePicker');
  options(picker, Object.entries(config?.model_profiles || {}).map(([id, profile]) => [id, profile.name]), 'Choose a saved LLM profile');
  if (Object.hasOwn(config?.model_profiles || {}, preferred)) picker.value = preferred;
  picker.disabled = !Object.keys(config?.model_profiles || {}).length;
  $('editModelProfile').disabled = !picker.value;
}

function showModelProfileFormat() {
  const provider = $('modelProfileProvider').value;
  $('modelProfileIdField').hidden = provider === 'kobold';
  $('modelProfileId').placeholder = provider === 'kobold_router' ? 'e.g. vision-a.kcpps' : 'Model ID on this server';
}

function editModelProfile(id = '') {
  editingModelProfile = id;
  const profile = config?.model_profiles?.[id] || {};
  for (const [control, field] of Object.entries({modelProfileName: 'name', modelProfileUrl: 'llm_url',
    modelProfileId: 'model', modelProfileKey: 'api_key'})) $(control).value = profile[field] || '';
  $('modelProfileProvider').value = profile.provider || 'kobold_router';
  $('modelProfileVision').checked = profile.vision !== false;
  $('modelServerIds').replaceChildren();
  $('modelProfileStatus').textContent = '';
  showModelProfileFormat();
}

function openModelProfile(id = '', importing = false) {
  editModelProfile(id);
  $('modelProfileTitle').textContent = importing ? 'Import Kobold config' : id ? 'Edit LLM profile' : 'New LLM profile';
  $('koboldProfileImport').hidden = !importing;
  $('modelProfileFields').hidden = importing;
  $('modelConnectionDetails').open = !importing && !id;
  $('modelProfileDialog').showModal();
  $(importing ? 'importModelProfile' : 'modelProfileName').focus();
}

function readModelProfile() {
  const provider = $('modelProfileProvider').value;
  return {name: $('modelProfileName').value.trim(), llm_url: $('modelProfileUrl').value.trim(), provider,
    model: provider === 'kobold' ? '' : $('modelProfileId').value.trim(), api_key: $('modelProfileKey').value,
    vision: $('modelProfileVision').checked};
}

function modelConfigFilename(id = '') {
  return id.split(/[\\/]/).at(-1);
}

function hasKoboldFile(value) {
  return (Array.isArray(value) ? value : [value]).some(path => typeof path === 'string' && path.trim());
}

$('importModelProfile').onclick = () => $('modelProfileFile').click();
$('modelProfileFile').onchange = async () => {
  const input = $('modelProfileFile');
  const file = input.files[0];
  input.value = '';
  if (!file) return;
  try {
    if (!/\.kcpps$/i.test(file.name) || file.size > 1024 * 1024) throw Error();
    const saved = JSON.parse((await file.text()).replace(/^\uFEFF/, ''));
    if (!$('modelProfileDialog').open) return;
    if (!saved || ![saved.model, saved.model_param].some(hasKoboldFile)) throw Error();
    const matches = Object.entries(config.model_profiles || {}).filter(([, profile]) => profile.provider === 'kobold_router' &&
      modelConfigFilename(profile.model) === file.name);
    const match = matches.length === 1 ? matches[0] : null;
    const routerUrl = Object.values(config.model_profiles || {}).find(profile => profile.provider === 'kobold_router')?.llm_url;
    const base = ($('modelProfileProvider').value === 'kobold_router' ? $('modelProfileUrl').value : '') ||
      routerUrl || (config.provider === 'kobold' ? config.llm_url : '');
    editModelProfile(match?.[0]);
    $('modelProfileName').value ||= file.name.slice(0, -6).slice(0, 100);
    $('modelProfileUrl').value ||= base || 'http://127.0.0.1:5001';
    $('modelProfileId').value ||= file.name;
    $('modelProfileVision').checked = hasKoboldFile(saved.mmproj);
    $('modelProfileFields').hidden = false;
    $('modelProfileStatus').textContent = ($('modelProfileVision').checked ? 'Vision projector found. ' : 'No vision projector found. ') +
      'Check the KoboldCpp URL, then save the profile.';
    $('modelProfileName').focus();
  } catch {
    $('modelProfileStatus').textContent = 'Choose a saved KoboldCpp .kcpps config with a model selected.';
  }
};
$('modelProfilePicker').onchange = () => $('editModelProfile').disabled = !$('modelProfilePicker').value;
$('addKoboldProfile').onclick = () => openModelProfile('', true);
$('editModelProfile').onclick = () => openModelProfile($('modelProfilePicker').value);
$('modelProfileProvider').onchange = () => {
  $('modelServerIds').replaceChildren();
  showModelProfileFormat();
};
$('modelProfileUrl').onchange = () => $('modelServerIds').replaceChildren();
$('newModelProfile').onclick = () => openModelProfile();
$('listServerModels').onclick = dialogAction('modelProfileStatus', async () => {
  const {models} = await api('model-list', {profile: readModelProfile()});
  $('modelServerIds').replaceChildren(...models.map(id => new Option(id, id)));
  const current = $('modelProfileId').value;
  const matches = current ? models.filter(id => modelConfigFilename(id) === current) : models;
  if (!models.includes(current) && matches.length === 1) $('modelProfileId').value = matches[0];
  $('modelProfileStatus').textContent = models.length ? 'Select a model ID in the field above.' : 'This server returned no model IDs.';
  $('modelProfileId').focus();
});
$('saveModelProfile').onclick = dialogAction('modelProfileStatus', async () => {
  const profile = readModelProfile();
  requireInput(profile.name, 'modelProfileName', 'Enter a name for the LLM profile.');
  requireInput(profile.llm_url, 'modelProfileUrl', 'Enter the URL for your LLM server.');
  const id = editingModelProfile || crypto.randomUUID();
  const next = {...config, model_profiles: {...config.model_profiles, [id]: profile}};
  await api('config', next);
  config = next;
  $('modelProfileDialog').close();
  refresh();
  refreshModelProfilePicker(id);
  $('modelProfileFeedback').textContent = 'LLM profile saved.';
  notice('LLM profile saved. You can now select ' + profile.name + '.');
});

function updateIdeaHelp() {
  $('ideaHelp').textContent = mode === 'video'
    ? visionEnabled() ? 'The selected vision model can inspect the image. Add motion direction if you want.'
      : 'Describe the starting image and how it should move.'
    : mode === 'chain' ? 'One idea guides both the image and the video.' : 'Describe the scene. GenTool writes the model prompt.';
}
function syncMode() {
  $('describeForm').hidden = mode !== 'describe';
  $('standardCreateForm').hidden = mode === 'describe';
  const direct = mode === 'video';
  const manual = $('manualPrompt').checked;
  $('ideaField').hidden = manual;
  $('manualPromptField').hidden = !manual;
  $('writePrompts').hidden = manual;
  const workflowSlot = $(mode === 'describe' ? 'recreateWorkflowSlot' : 'standardImageWorkflowSlot');
  if ($('imageWorkflowField').parentElement !== workflowSlot) workflowSlot.append($('imageWorkflowField'));
  $('standardImageWorkflowSlot').hidden = direct;
  $('videoWorkflowField').hidden = mode === 'image';
  $('referenceField').hidden = !direct;
  $('imageInstructionsField').hidden = direct;
  $('videoInstructionsField').hidden = mode === 'image';
  $('ideaLabel').textContent = direct ? 'How should the image move?' : 'What do you want to see?';
  $('idea').placeholder = direct ? 'e.g. The curtains move gently as the camera slowly pans right' : 'e.g. A lantern-lit noodle shop in the rain';
  updateIdeaHelp();
  $('positiveLabel').textContent = direct ? 'Motion prompt' : 'Model prompt';
  $('positive').placeholder = direct ? 'e.g. The camera moves slowly closer as the curtains sway' : 'e.g. A lantern-lit noodle shop in the rain';
  $('promptHelp').textContent = mode === 'chain'
    ? 'Enter one image prompt. GenTool writes the motion prompt and makes the video after the image is ready.'
    : direct
      ? 'GenTool sends these words directly to the video model.'
      : 'GenTool sends these words directly to the image model.';
  $('writePrompts').textContent = direct ? 'Write motion prompt with LLM' : 'Write prompt with LLM';
  $('generate').textContent = mode === 'chain' ? 'Generate image and video' : direct ? 'Generate video' : 'Generate image';
  refreshModelSelectors();
  renderSetup();
}
function switchMode(next) {
  const currentDraft = mode === 'video' ? 'video' : 'image';
  const targetDraft = next === 'video' ? 'video' : 'image';
  if (currentDraft !== targetDraft) {
    drafts[currentDraft].manual = $('manualPrompt').checked;
    $('manualPrompt').checked = Boolean(drafts[targetDraft].manual);
    for (const id of ['idea', 'positive', 'negative']) {
      drafts[currentDraft][id] = $(id).value;
      $(id).value = drafts[targetDraft][id] || '';
    }
  }
  mode = next;
  document.querySelector(`[name="creationMode"][value="${mode}"]`).checked = true;
  syncMode();
}

function referenceData(file = $('referenceImage').files[0]) {
  if (!file) throw Error('Choose an image first.');
  if (file.size > 10 * 1024 * 1024) throw Error('The image must be 10 MB or smaller.');
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(Error('Could not read the image. Choose it again.'));
    reader.readAsDataURL(file);
  });
}
function graphValue() {
  const graph=JSON.parse($('graph').value);
  if (!graph || typeof graph !== 'object' || Array.isArray(graph) || !Object.keys(graph).length ||
      Object.values(graph).some(n => !n?.class_type || !n.inputs || typeof n.inputs !== 'object' || Array.isArray(n.inputs))) {
    throw Error('In ComfyUI, choose File → Export (API), then choose that .json file here.');
  }
  return graph;
}
function showWorkflowFields(loaded) {
  $('workflowDetails').hidden = !loaded;
  $('workflowFields').hidden = !loaded;
  $('workflowActions').hidden = !loaded;
  $('workflowAdvancedBindings').hidden = !loaded;
  $('exportWorkflow').hidden = !loaded;
  $('workflowFileLabel').textContent = loaded ? 'Replace file' : 'Choose file';
  $('deleteWorkflow').hidden = !editing;
}
function importStatus(state, message) {
  const status = $('workflowImportStatus');
  status.dataset.state = state;
  status.textContent = message;
}
function openFileImport(kind) {
  const dialog = $('fileImportDialog');
  const workflow = kind === 'workflow';
  dialog.dataset.kind = kind;
  $('fileImportTitle').textContent = workflow ? 'Import ComfyUI workflow' : 'Import GenTool pipeline';
  $('workflowExportHelp').hidden = !workflow;
  $('pipelineImportHelp').hidden = workflow;
  $('fileImportStatus').textContent = '';
  dialog.showModal();
  $('chooseImportFile').focus();
}
function fileImportActive(kind) {
  const dialog = $('fileImportDialog');
  return dialog.open && dialog.dataset.kind === kind;
}
$('chooseImportFile').onclick = () => $($('fileImportDialog').dataset.kind + 'File').click();
function allPromptPresets(kind) {
  return [...promptPresets, ...(config?.custom_prompt_presets || [])].filter(item => item.kind === kind);
}

function promptStyle(workflow) {
  const instructions = workflow.instructions?.trim();
  if (!instructions) return {id: 'general', name: 'General'};
  const matches = allPromptPresets(workflow.kind).filter(item => item.instructions.trim() === instructions);
  return matches.find(item => item.id === workflow.prompt_preset) || matches[0] ||
    {id: 'custom', name: 'Custom instructions'};
}

function showSelectedPromptPreset() {
  const preset = allPromptPresets($('workflowKind').value).find(item => item.id === $('promptPreset').value);
  $('promptPresetHelp').textContent = preset?.summary || '';
  $('promptPresetHelp').hidden = !preset?.summary;
  const source = $('promptPresetSource');
  source.hidden = !preset?.source;
  if (preset?.source) source.href = preset.source;
  else source.removeAttribute('href');
}

function refreshPromptPresets(preferred = $('promptPreset').value) {
  const kind = $('workflowKind').value;
  const matches = allPromptPresets(kind);
  options($('promptPreset'), [['general', 'General'], ...matches.map(item => [item.id, item.name]), ['custom', 'Write my own rules']]);
  $('promptPreset').value = promptStyle({kind, instructions: $('workflowInstructions').value, prompt_preset: preferred}).id;
  showSelectedPromptPreset();
}

function resetPromptPresetDraft() {
  $('promptPresetName').value = '';
  $('undoPromptPreset').hidden = $('promptPresetStatus').hidden = true;
  instructionsBeforePreset = null;
  refreshPromptPresets();
}

function inspect(output = $('outputNode').value) {
  const graph = graphValue();
  const nodes = Object.entries(graph);
  const kind = $('workflowKind').value;
  const video = kind === 'video';
  const inputs = nodes.flatMap(([id, node]) => Object.entries(node.inputs).map(([field, value]) => ({
    id, node, field, value, target: `${id}.${field}`,
    title: node._meta?.title || node.class_type
  })));
  const fields = [
    ['positive', 'Prompt box', 'Choose where ComfyUI receives the prompt.'],
    ...(kind !== 'image' ? [['image', 'Starting image box', 'Choose where ComfyUI loads the image.']] : []),
    ['negative', 'Negative prompt box (optional)', 'Choose the ComfyUI box for things to avoid, or leave it as set in ComfyUI.'],
    ['seed', 'Seed field', 'Choose a sampler seed if you want to set it from Create.'],
  ];
  $('bindings').replaceChildren();
  $('optionalBindings').replaceChildren();
  for (const [key, title, help] of fields) {
    const suggestions = input => {
      if (key === 'image') return input.node.class_type === 'LoadImage' && input.field === 'image';
      if (key === 'seed') return /^(seed|noise_seed)$/.test(input.field);
      if (key === 'negative') {
        if (/^negative(?:[_ -]?(?:prompt|text|conditioning))?$/i.test(input.field)) return true;
        if (!/^(text|prompt)$/i.test(input.field)) return false;
        return /\bnegative\b/i.test(input.title.replaceAll('_', ' ')) || nodes.some(([, node]) =>
          Array.isArray(node.inputs.negative) && node.inputs.negative[0] === input.id);
      }
      if (input.field !== 'text') return false;
      return /\bpositive\b/i.test(input.title) || nodes.some(([, node]) => node.class_type.startsWith('KSampler') &&
        node.inputs[key]?.[0] === input.id && Array.isArray(node.inputs[key]));
    };
    const candidates = inputs.filter(input => typeof input.value === (key === 'seed' ? 'number' : 'string'));
    candidates.sort((a, b) => Number(suggestions(b)) - Number(suggestions(a)));
    const label = document.createElement('label');
    label.textContent = title;
    const select = document.createElement('select');
    select.id = 'bind-' + key;
    const choices = candidates.map(input => [
      input.target,
      `${suggestions(input) ? 'Suggested · ' : ''}${input.title} #${input.id} · ${input.field}${input.value === '' ? '' : ' — ' + String(input.value).trim().replace(/\s+/g, ' ').slice(0, 30)}`
    ]);
    const required = key === 'positive' || key === 'image';
    const suggested = candidates.filter(suggestions);
    const existing = !editing && required && !(key in draftBindings) && suggested.length === 1
      ? suggested[0].target : draftBindings[key];
    if (existing && !choices.some(([target]) => target === existing) && inputs.some(input => input.target === existing)) {
      choices.push([existing, `Previously saved field · ${existing}`]);
    }
    options(select, choices, required ? 'Choose a box' : 'Leave as set in ComfyUI');
    select.value = choices.some(([target]) => target === existing) ? existing : '';
    draftBindings[key] = select.value;
    select.onchange = () => { draftBindings[key] = select.value; };
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = help;
    label.append(select);
    if (!required || !select.value) label.append(hint);
    const showInMainForm = required || (kind !== 'edit' && key === 'negative' && (suggested.length || select.value));
    $(showInMainForm ? 'bindings' : 'optionalBindings').append(label);
  }
  const outputs = nodes
    .sort(([, a], [, b]) => Number(b.class_type === 'SaveImage') - Number(a.class_type === 'SaveImage'))
    .map(([id, node]) => [id, `${node._meta?.title || node.class_type} (#${id})`]);
  if (output && !graph[output]) outputs.push([output, `Previously saved node #${output}`]);
  options($('outputNode'), outputs, 'Choose automatically');
  $('outputNode').value = output;
  $('outputChoice').hidden = video;
  $('workflowInstructions').placeholder = video
    ? 'e.g. Describe subject motion and camera movement in one short paragraph.'
    : kind === 'edit' ? 'e.g. State the requested changes clearly and say what to preserve.'
      : 'e.g. Use natural sentences for Krea, or short comma-separated tags for an anime model.';
  const instructionLabels = {image: 'Image prompt instructions', video: 'Video prompt instructions', edit: 'Image-to-image prompt instructions'};
  $('workflowInstructionsLabel').textContent = instructionLabels[kind];
  refreshPromptPresets();
  showWorkflowFields(true);
}
function loadWorkflow(id = '', kind = '') {
  editing=id; const p=config.workflows[id] || {};
  $('savedWorkflow').value=id;$('workflowName').value=p.name || '';$('workflowKind').value=p.kind || kind || 'image';
  $('graph').value=JSON.stringify(p.graph || {},null,2);$('workflowInstructions').value=p.instructions || '';
  draftBindings={...p.bindings};
  workflowModelDraft = Object.fromEntries(modelFields.map(field => [field, p[field] || '']));
  refreshModelSelectors();
  $('workflowOptional').open = false;
  resetPromptPresetDraft();
  importStatus('', p.graph ? '' : 'No file selected');
  showWorkflowFields(false);
  if (p.graph) {
    inspect(p.output_node || '');
    refreshPromptPresets(p.prompt_preset);
  }
}
function profile() {
  const p={name:$('workflowName').value.trim(),kind:$('workflowKind').value,graph:graphValue(),bindings:{...draftBindings},instructions:$('workflowInstructions').value,output_node:$('outputNode').value.trim()};
  for (const field of modelFields) if (workflowModelDraft[field]) p[field] = workflowModelDraft[field];
  if (p.kind === 'image') delete p.bindings.image;
  p.prompt_preset = promptStyle({...p, prompt_preset: $('promptPreset').value}).id;
  requireInput(p.name, 'workflowName', 'Give the workflow a name.');
  requireInput(p.bindings.positive, 'bind-positive', 'Choose the box where you normally type the prompt in ComfyUI.');
  if (p.kind !== 'image') {
    requireInput(p.bindings.image, 'bind-image', 'Choose the box where ComfyUI should load the starting image.');
  }
  const selectedFields = Object.values(p.bindings).filter(Boolean);
  if (new Set(selectedFields).size !== selectedFields.length) {
    $('workflowOptional').open = true;
    requireInput(false, 'bind-positive', 'Two settings point to the same box. Choose a different box for each setting, or leave optional boxes blank.');
  }
  return p;
}
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{
  document.querySelectorAll('.tab').forEach(s=>s.hidden=s.id!==b.dataset.tab);
  document.querySelectorAll('[data-tab]').forEach(n=>{
    n.classList.toggle('active', n === b);
    if (n === b) n.setAttribute('aria-current', 'page');
    else n.removeAttribute('aria-current');
  });
  if (typeof onStudioTab === 'function') onStudioTab(b.dataset.tab);
});
const openTab = tab => document.querySelector(`[data-tab="${tab}"]`).click();
$('openWorkflows').onclick = () => openTab('workflows');
$('fixComfy').onclick = () => { openTab('settings'); $('comfyUrl').focus(); };
$('fixLlm').onclick = () => {
  openTab('settings');
  if (hasModelOverride(mode)) {
    $('namedModels').open = true;
    $('modelProfilePicker').focus();
  } else $('llmUrl').focus();
};
function addWorkflow(kind) {
  openTab('workflows');
  loadWorkflow('', kind);
  openFileImport('workflow');
}
$('fixImage').onclick = () => {
  const useReference = mode === 'describe' && $('recreateMethod').value === 'reference';
  const picker = $(useReference ? 'recreateReferenceWorkflow' : 'imageWorkflow');
  if (picker.options.length > 1) picker.focus();
  else addWorkflow(useReference ? 'edit' : 'image');
};
$('fixVideo').onclick = () => $('videoWorkflow').options.length > 1 ? $('videoWorkflow').focus() : addWorkflow('video');
$('addVideoWorkflow').onclick = () => addWorkflow('video');
$('addImageWorkflow').onclick = () => addWorkflow('image');
$('addRecreateWorkflow').onclick = () => addWorkflow($('recreateMethod').value === 'reference' ? 'edit' : 'image');
$('imageWorkflow').onchange = $('videoWorkflow').onchange = $('recreateMethod').onchange =
  $('recreateReferenceWorkflow').onchange = $('editWorkflow').onchange = () => {
    refreshModelSelectors();
    renderSetup();
    updateIdeaHelp();
  };
$('manualPrompt').onchange = syncMode;
$('addEditWorkflow').onclick = () => addWorkflow('edit');
$('cancelRevision').onclick = () => {
  $('revisionPanel').hidden = true;
  revisionSource = null;
};
$('clearResultReference').onclick = () => setResultReference(null);
document.querySelectorAll('[name="creationMode"]').forEach(input => {
  input.onchange = () => switchMode(input.value);
});
$('referenceImage').onchange = () => {
  if (referencePreviewUrl) URL.revokeObjectURL(referencePreviewUrl);
  const file = $('referenceImage').files[0];
  const preview = $('referencePreview');
  preview.hidden = !file;
  if (file) {
    referencePreviewUrl = URL.createObjectURL(file);
    preview.src = referencePreviewUrl;
  } else {
    referencePreviewUrl = '';
    preview.removeAttribute('src');
  }
  renderSetup();
};
$('describeImage').onchange = () => {
  describeReplay = null;
  if (describePreviewUrl) URL.revokeObjectURL(describePreviewUrl);
  const file = $('describeImage').files[0];
  describePreviewUrl = file ? URL.createObjectURL(file) : '';
  const preview = $('describePreview');
  preview.hidden = !describePreviewUrl;
  if (describePreviewUrl) preview.src = describePreviewUrl;
  else preview.removeAttribute('src');
  $('descriptionResult').hidden = true;
  $('imageDescription').value = '';
};
$('realisticDescription').checked = localStorage.getItem('gentool.realisticDescription') === 'true';
$('realisticDescription').onchange = () => {
  localStorage.setItem('gentool.realisticDescription', String($('realisticDescription').checked));
  refreshDescriptionPrompt();
};

function describeAction(recreate) {
  return guarded(async () => {
    const input = $('describeImage');
    requireInput(input.files[0] || describeReplay, 'describeImage', 'Choose an image first.');
    const method = $('recreateMethod').value;
    const picker = method === 'reference' ? 'recreateReferenceWorkflow' : 'imageWorkflow';
    const workflow = $(picker).value;
    if (recreate) {
      const control = $('addRecreateWorkflow').hidden ? picker : 'addRecreateWorkflow';
      requireInput(workflow, control, 'Choose an image workflow for recreation first.');
    }
    const status = $('descriptionStatus');
    const peer = $(recreate ? 'generateDescription' : 'recreateImage');
    input.disabled = peer.disabled = true;
    $('descriptionProgress').hidden = false;
    status.textContent = recreate ? 'Starting recreation…' : 'Describing the image…';
    try {
      const workflowField = method === 'reference' ? 'edit_workflow' : 'workflow';
      const payload = {realistic_description: $('realisticDescription').checked, llm_templates: {...templateDrafts},
        ...modeModels.describe, [workflowField]: workflow};
      if (describeReplay) payload.replay_input = describeReplay;
      else payload.reference_image = await referenceData(input.files[0]);
      if (recreate) {
        const seed = readSeed('recreateSeed', 'recreateSeedField');
        await api('generate', {...payload, mode: 'recreate', recreate_method: method,
          seed, stream: true,
          use_negative: $('useNegative').checked, image_instructions: $('imageInstructions').value});
        await poll();
      } else {
        const description = $('imageDescription');
        description.value = '';
        $('copyDescription').disabled = true;
        $('descriptionResult').hidden = false;
        const result = await streamApi('describe', payload, chunk => {
          description.value += chunk;
          description.scrollTop = description.scrollHeight;
        });
        description.value = result.description;
      }
    } finally {
      input.disabled = peer.disabled = false;
      $('copyDescription').disabled = !$('imageDescription').value;
      $('descriptionProgress').hidden = true;
    }
  });
}
$('generateDescription').onclick = describeAction(false);
$('recreateImage').onclick = describeAction(true);
$('copyDescription').onclick = guarded(async () => {
  await navigator.clipboard.writeText($('imageDescription').value);
  notice('Description copied.');
});
$('check').onclick = $('recheckSetup').onclick = async () => {
  const feedback = $('setupFeedback');
  feedback.hidden = false;
  feedback.textContent = 'Checking connections…';
  delete feedback.dataset.state;
  await checkConnections();
  const missing = ['ComfyUI', 'LLM'].filter(name => connectionResults?.[name] !== 'Connected');
  const message = missing.length === 0 ? 'Connections are good. ComfyUI and your LLM are both connected.'
    : missing.length === 2 ? 'Could not connect to ComfyUI or your LLM. Check their addresses in Settings.'
      : `${missing[0] === 'LLM' ? 'Your LLM' : 'ComfyUI'} did not respond. Start it or check its address in Settings.`;
  feedback.textContent = message;
  feedback.dataset.state = missing.length ? 'missing' : 'ready';
  notice(message, missing.length ? 'error' : 'info');
};
$('saveSettings').onclick=guarded(async()=>{
  const next = {...config};
  next.llm_vision = $('llmVision').checked;
  for(const [id,key] of Object.entries({comfyUrl:'comfy_url',comfyOutputDir:'comfy_output_dir',comfyTempDir:'comfy_temp_dir',llmUrl:'llm_url',provider:'provider',model:'model',apiKey:'api_key'})) next[key]=$(id).value.trim();
  next.timeout=Number($('timeout').value);if(next.timeout<30 || next.timeout>86400) throw Error('Timeout must be 30–86400 seconds.');
  await api('config',next);config=next;replayVision=undefined;
  if (connectionCheck) await connectionCheck;
  connectionResults = null;
  $('setupFeedback').hidden = true;
  refresh();
  syncMode();
  notice('Settings saved.');
  await checkConnections();
});
$('newWorkflow').onclick=()=>{loadWorkflow();$('workflowFileButton').focus();};
$('workflowFileButton').onclick = () => openFileImport('workflow');
$('savedWorkflow').onchange=()=>loadWorkflow($('savedWorkflow').value);
$('inspectWorkflow').onclick=guarded(async()=>inspect());
$('promptPreset').onchange = () => {
  const selected = $('promptPreset').value;
  if (selected === 'custom') {
    showSelectedPromptPreset();
    $('workflowInstructions').focus();
    return;
  }
  const kind = $('workflowKind').value;
  const instructions = $('workflowInstructions').value;
  instructionsBeforePreset = {instructions, id: promptStyle({kind, instructions}).id};
  $('workflowInstructions').value = allPromptPresets(kind).find(item => item.id === selected)?.instructions || '';
  $('promptPresetStatus').textContent = 'Style selected. Save the workflow to keep it.';
  $('undoPromptPreset').hidden = $('promptPresetStatus').hidden = false;
  showSelectedPromptPreset();
};
$('workflowInstructions').oninput = () => refreshPromptPresets();
$('undoPromptPreset').onclick = () => {
  if (instructionsBeforePreset === null) return;
  $('workflowInstructions').value = instructionsBeforePreset.instructions;
  refreshPromptPresets(instructionsBeforePreset.id);
  instructionsBeforePreset = null;
  $('promptPresetStatus').textContent = 'Previous instructions restored.';
  $('undoPromptPreset').hidden = true;
};
$('openPromptPreset').onclick = guarded(() => {
  requireInput($('workflowInstructions').value.trim(), 'workflowInstructions', 'Write prompt instructions before saving a preset.');
  $('promptPresetName').value = '';
  $('promptPresetDialogStatus').textContent = '';
  $('promptPresetDialog').showModal();
});
$('savePromptPreset').onclick = dialogAction('promptPresetDialogStatus', async () => {
  const name = $('promptPresetName').value.trim();
  const instructions = $('workflowInstructions').value.trim();
  const kind = $('workflowKind').value;
  requireInput(name, 'promptPresetName', 'Give the preset a name.');
  requireInput(instructions, 'workflowInstructions', 'Write the prompt rules before saving a preset.');
  if (allPromptPresets(kind).some(item => item.name.toLowerCase() === name.toLowerCase())) {
    requireInput(false, 'promptPresetName', 'A preset with that name already exists. Choose a different name.');
  }
  const preset = {id: crypto.randomUUID(), name, kind, instructions};
  const next = {...config, custom_prompt_presets: [...(config.custom_prompt_presets || []), preset]};
  await api('config', next);
  config = next;
  $('workflowInstructions').value = instructions;
  refreshPromptPresets(preset.id);
  $('promptPresetName').value = '';
  $('promptPresetDialog').close();
  $('promptPresetStatus').textContent = 'Preset saved. Save the workflow to use it here.';
  $('promptPresetStatus').hidden = false;
});
$('workflowKind').onchange = () => {
  if ($('workflowDetails').hidden) return;
  try { inspect(); } catch (error) { notice(error.message, 'error'); }
};
$('workflowFile').onchange=async()=>{
  const file = $('workflowFile').files[0];
  if (!file) return;
  // Reset so the same file can be selected again after an export or edit.
  $('workflowFile').value = '';
  $('fileImportStatus').textContent = `Reading ${file.name}…`;
  $('chooseImportFile').disabled = true;
  try {
    let parsed;
    try { parsed = JSON.parse((await file.text()).replace(/^\uFEFF/, '')); }
    catch (error) {
      if (error instanceof SyntaxError) throw Error('This file is not valid JSON. Export the workflow again and choose the new file.');
      throw Error('The browser could not read this file. Choose it again or try another copy.');
    }
    if (Array.isArray(parsed?.nodes)) {
      throw Error('This is the ComfyUI canvas file. Open it in ComfyUI, choose File → Export (API), then select the new file here.');
    }
    if (!fileImportActive('workflow')) return;
    const preset = parsed?.graph && parsed.bindings ? parsed : null;
    const presetKind = ['image', 'video', 'edit'].includes(preset?.kind) ? preset.kind : '';
    const previous = $('graph').value;
    $('graph').value = JSON.stringify(preset ? preset.graph : parsed, null, 2);
    try { graphValue(); } catch (error) { $('graph').value = previous; throw error; }
    if (preset) {
      $('workflowName').value = preset.name || file.name.replace(/\.json$/i,'');
      if (presetKind) $('workflowKind').value = presetKind;
      $('workflowInstructions').value = preset.instructions || '';
      draftBindings = {...preset.bindings};
      workflowModelDraft = Object.fromEntries(modelFields.map(field => [field, preset[field] || '']));
      refreshModelSelectors();
    } else if (!$('workflowName').value) {
      $('workflowName').value = file.name.replace(/\.json$/i,'');
    }
    resetPromptPresetDraft();
    inspect(preset?.output_node ?? (editing ? $('outputNode').value : ''));
    if (preset) refreshPromptPresets(preset.prompt_preset);
    importStatus('ready', file.name);
    $('fileImportDialog').close();
  } catch(e) {
    if (fileImportActive('workflow')) $('fileImportStatus').textContent = `Could not load ${file.name}. ${e.message}`;
  } finally {
    $('chooseImportFile').disabled = false;
  }
};
$('saveWorkflow').onclick=guarded(async()=>{
  const p=profile();const id=editing || crypto.randomUUID();const next={...config,workflows:{...config.workflows,[id]:p}};
  await api('config',next);config=next;editing=id;refresh();$('savedWorkflow').value=id;
  resetPromptPresetDraft();
  refreshPromptPresets(p.prompt_preset);
  if (p.kind === 'edit') {
    $('editWorkflow').value = $('recreateReferenceWorkflow').value = id;
  } else {
    $(p.kind === 'video' ? 'videoWorkflow' : 'imageWorkflow').value = id;
  }
  if (p.kind === 'video' && mode === 'image') switchMode('video');
  else if (p.kind === 'image' && mode === 'video') switchMode('image');
  else syncMode();
  showWorkflowFields(true);
  openTab('create');
  notice(p.kind === 'edit' ? 'Image-to-image workflow saved. Use it in Describe & Recreate or Revise.' : 'Workflow saved and selected on the Create tab.');
});
$('deleteWorkflow').onclick=guarded(async()=>{if(!editing)return;if(!confirm('Delete this workflow preset? Your ComfyUI files will stay in place.'))return;const next=structuredClone(config);delete next.workflows[editing];await api('config',next);config=next;refresh();loadWorkflow();notice('Workflow deleted.');});
$('exportWorkflow').onclick=guarded(async()=>{const blob=new Blob([JSON.stringify(profile(),null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='gentool-preset.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);});

const templateNames = {image: 'Write the image prompt', video: 'Write the motion prompt',
  describe: 'Describe the uploaded image', edit: 'Write the revision prompt'};
let descriptionPreviewRequest = 0;
async function refreshDescriptionPrompt() {
  if (!$('describeInstructions').open || !config) return;
  const request = ++descriptionPreviewRequest;
  try {
    const response = await api('prompt-preview', {kind: 'describe', realistic_description: $('realisticDescription').checked,
      llm_templates: Object.hasOwn(templateDrafts, 'describe') ? {describe: templateDrafts.describe} : {}});
    if (request === descriptionPreviewRequest) $('describePromptText').textContent = response.prompt;
  } catch (error) {
    if (request === descriptionPreviewRequest) $('describePromptText').textContent = error.message;
  }
}
$('describeInstructions').ontoggle = refreshDescriptionPrompt;
function loadLlmTemplate() {
  const kind = $('llmStep').value;
  $('llmTemplate').value = templateDrafts[kind] ?? config.llm_templates?.[kind] ?? builtinTemplates[kind];
  $('llmTemplateHelp').textContent = kind === 'describe'
    ? 'Keep {{realism_rules}} so the realistic description option works. Edits last until you refresh unless you save them.'
    : 'Keep {{idea}} for your input and {{model_rules}} for the workflow’s rules. Edits last until you refresh unless you save them.';
  $('llmEditorStatus').textContent = '';
  $('llmPreviewField').hidden = true;
}
function openLlmEditor(source) {
  if (!config) return;
  const steps = source === 'edit' ? ['edit'] : source === 'describe' ? ['describe'] : source === 'recreate' ? ['image']
    : mode === 'chain' ? ['image', 'video'] : mode === 'video' ? ['video'] : ['image'];
  options($('llmStep'), steps.map(kind => [kind, templateNames[kind]]));
  $('llmStep').selectedIndex = 0;
  loadLlmTemplate();
  $('llmEditor').showModal();
}
document.querySelectorAll('[data-llm-editor]').forEach(button => {
  button.onclick = () => openLlmEditor(button.dataset.llmEditor);
});
$('closeLlmEditor').onclick = () => $('llmEditor').close();
$('llmEditor').addEventListener('close', refreshDescriptionPrompt);
$('llmStep').onchange = loadLlmTemplate;
$('llmTemplate').oninput = () => {
  templateDrafts[$('llmStep').value] = $('llmTemplate').value;
  $('llmEditorStatus').textContent = 'Editing for this session.';
  $('llmPreviewField').hidden = true;
};
$('restoreLlmTemplate').onclick = () => {
  $('llmTemplate').value = builtinTemplates[$('llmStep').value];
  $('llmTemplate').oninput();
};
$('saveLlmTemplate').onclick = guarded(async () => {
  const kind = $('llmStep').value;
  const template = $('llmTemplate').value;
  try {
    const saved = await api('llm-template', {kind, template});
    config.llm_templates = saved.llm_templates;
    if (templateDrafts[kind] === template) delete templateDrafts[kind];
    if ($('llmStep').value === kind) $('llmEditorStatus').textContent = 'Saved as the default for this step.';
  } catch (error) {
    $('llmEditorStatus').textContent = error.message;
  }
});
$('previewLlmPrompt').onclick = guarded(async () => {
  const kind = $('llmStep').value;
  const idea = kind === 'edit' ? $('revisionFeedback').value.trim()
    : mode === 'describe' && kind === 'image' ? '[Description from your uploaded image]' : $('idea').value.trim();
  const referenceRecreation = mode === 'describe' && kind === 'image' && $('recreateMethod').value === 'reference';
  const workflowField = kind === 'video' ? 'video_workflow' : kind === 'edit' || referenceRecreation ? 'edit_workflow' : 'workflow';
  const workflow = $(referenceRecreation ? 'recreateReferenceWorkflow' : kind === 'video' ? 'videoWorkflow'
    : kind === 'edit' ? 'editWorkflow' : 'imageWorkflow').value;
  const template = $('llmTemplate').value;
  try {
    const result = await api('prompt-preview', {
      kind, idea, [workflowField]: workflow, llm_templates: {[kind]: template}, llm_vision_override: replayVision,
      ...modeModels[kind === 'edit' ? 'edit' : mode],
      use_negative: $('useNegative').checked, image_instructions: $('imageInstructions').value,
      video_instructions: $('videoInstructions').value, realistic_description: $('realisticDescription').checked,
      ...referenceSelection(kind === 'edit' ? revisionSource : kind === 'video' && mode === 'video' ? resultReference : null),
      attach_image: kind === 'video' && (mode === 'chain' || Boolean(resultReference || $('referenceImage').files[0])),
      image_context: kind === 'video' && mode === 'chain'
        ? $('manualPrompt').checked ? $('positive').value.trim() : '[Prompt written for the generated image]'
        : ''
    });
    if ($('llmStep').value !== kind || $('llmTemplate').value !== template) return;
    $('llmPreview').textContent = result.prompt;
    $('llmPreviewField').hidden = false;
    $('llmPreview').focus();
  } catch (error) {
    $('llmEditorStatus').textContent = error.message;
  }
});

$('openImagesFolder').onclick = guarded(async () => {
  await api('images-folder', {});
});
$('writePrompts').onclick=guarded(async()=>{
  const direct = mode === 'video';
  const idea = $('idea').value.trim();
  if (!idea && !(direct && (visionEnabled() || resultReference))) throw Error(direct ? 'Describe the starting image and the motion you want.' : 'Describe your idea first.');
  const workflow = workflowFor($(direct ? 'videoWorkflow' : 'imageWorkflow').value);
  if (!workflow) throw Error(direct ? 'Choose a video workflow first.' : 'Choose an image workflow first.');
  const negative = $('useNegative').checked;
  const selectedFile = $('referenceImage').files[0];
  const selectedResult = resultReference;
  let request;
  if (direct) {
    if (!selectedFile && !selectedResult) throw Error('Choose a starting image first.');
    request = {mode, idea, use_negative: negative, video_workflow: $('videoWorkflow').value,
      video_instructions: $('videoInstructions').value};
    if (selectedResult) Object.assign(request, referenceSelection(selectedResult));
    else if (visionEnabled()) request.reference_image = await referenceData();
  } else {
    request = {idea, workflow: $('imageWorkflow').value, use_negative: negative, image_instructions: $('imageInstructions').value};
  }
  notice('Writing prompts with your local LLM…');
  const draft = $('promptDraft');
  draft.textContent = '';
  draft.hidden = true;
  let r;
  try {
    r = await streamApi('prompts', {...request, ...modeModels[mode], llm_templates: {...templateDrafts}, llm_vision_override: replayVision}, chunk => {
      draft.hidden = false;
      draft.textContent += chunk;
      draft.scrollTop = draft.scrollHeight;
    });
  } finally {
    draft.hidden = true;
    draft.textContent = '';
  }
  if (direct !== (mode === 'video') || (direct && (selectedFile !== $('referenceImage').files[0] || selectedResult !== resultReference))) {
    notice('The setup changed while the prompt was being written. Write it again for the current inputs.');
    return;
  }
  $('positive').value = r.positive;
  $('negative').value = r.negative;
  $('manualPrompt').checked = true;
  syncMode();
  $('positive').focus();
  notice('Prompt ready. Edit it here or click Generate.');
});
function readSeed(input, field) {
  if ($(field).hidden || $(input).value === '') return undefined;
  const seed = Number($(input).value);
  if (!Number.isInteger(seed) || seed < 0 || seed > 4294967295) throw Error('Seed must be an integer from 0 to 4294967295.');
  return seed;
}
$('generate').onclick=guarded(async()=>{
  if (mode !== 'video') requireInput($('imageWorkflow').value,
    $('addImageWorkflow').hidden ? 'imageWorkflow' : 'addImageWorkflow', 'Choose an image workflow first.');
  if (mode !== 'image') {
    if (!$('videoWorkflowEmpty').hidden) {
      requireInput(false, 'addVideoWorkflow', 'Add a video workflow first.');
    }
    requireInput($('videoWorkflow').value, 'videoWorkflow', 'Choose a video workflow first.');
  }
  if (mode === 'video') {
    requireInput(resultReference || $('referenceImage').files[0], 'referenceImage', 'Choose a starting image first.');
  }
  const manual = $('manualPrompt').checked;
  const p = {mode, idea: $('idea').value.trim(),
    positive: manual ? $('positive').value.trim() : '', negative: $('negative').value, use_negative: $('useNegative').checked,
    image_instructions: $('imageInstructions').value, video_instructions: $('videoInstructions').value};
  if (manual) requireInput(p.positive, 'positive', 'Enter the model prompt first.');
  else requireInput(p.idea || (mode === 'video' && (visionEnabled() || resultReference)), 'idea', 'Describe what you want first.');
  if ((!manual || mode === 'chain') && connectionResults && connectionResults.LLM !== 'Connected' && !hasModelOverride(mode)) {
    $('setupChecklist').open = true;
    throw Error(mode === 'chain' ? 'Connect your LLM so it can write the motion prompt.'
      : 'Connect your LLM, or choose Enter the model prompt myself.');
  }
  if (mode !== 'video') p.workflow = $('imageWorkflow').value;
  if (mode !== 'image') p.video_workflow = $('videoWorkflow').value;
  if (mode === 'video') {
    if (resultReference) Object.assign(p, referenceSelection(resultReference));
    else p.reference_image = await referenceData();
  }
  p.seed = readSeed('seed', 'seedControl');
  await api('generate', {...p, ...modeModels[mode], stream: true, llm_templates: {...templateDrafts}, llm_vision_override: replayVision});
  await poll();
});
function setResultReference(source, url = '') {
  resultReference = source;
  $('referenceUpload').hidden = Boolean(source);
  $('referenceFromResult').hidden = !source;
  $('referenceImage').value = '';
  const preview = $('referencePreview');
  preview.hidden = !source;
  if (source) preview.src = url;
  else preview.removeAttribute('src');
  renderSetup();
}
function reviseResult(source, url) {
  revisionSource = source;
  $('revisionPreview').src = url;
  $('revisionFeedback').value = '';
  $('revisionSeed').value = '';
  $('revisionPanel').hidden = false;
  $('revisionTitle').focus();
}
$('generateRevision').onclick = guarded(async () => {
  if (!revisionSource) throw Error('Choose an image to revise first.');
  requireInput($('editWorkflow').value, $('addEditWorkflow').hidden ? 'editWorkflow' : 'addEditWorkflow',
    'Add or select an image edit workflow first.');
  const feedback = $('revisionFeedback').value.trim();
  requireInput(feedback, 'revisionFeedback', 'Describe what should change first.');
  const manual = $('manualRevision').checked;
  if (!manual && connectionResults && connectionResults.LLM !== 'Connected' && !hasModelOverride('edit')) {
    throw Error('Connect your LLM or choose Send these words directly to the edit model.');
  }
  await api('generate', {mode: 'edit', ...referenceSelection(revisionSource), edit_workflow: $('editWorkflow').value,
    idea: feedback, positive: manual ? feedback : '', stream: true, llm_templates: {...templateDrafts}, ...modeModels.edit,
    seed: readSeed('revisionSeed', 'revisionSeedField'), llm_vision_override: replayVision});
  await poll();
});
function addImageFallback(container, media, link, actions, url) {
  const unavailable = 'Preview unavailable. Start ComfyUI and make sure the original image is still in its output folder.';
  const fallback = document.createElement('div');
  fallback.className = 'preview-unavailable';
  fallback.hidden = true;
  const explanation = document.createElement('p');
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.className = 'secondary';
  retry.textContent = 'Retry preview';
  retry.onclick = () => {
    retry.disabled = true;
    explanation.textContent = 'Loading preview…';
    media.loading = 'eager';
    media.src = url + '&retry=' + Date.now();
  };
  fallback.append(explanation, retry);
  container.append(fallback);
  media.onerror = () => {
    media.hidden = link.hidden = true;
    if (actions) actions.hidden = true;
    fallback.hidden = false;
    retry.disabled = false;
    explanation.textContent = unavailable;
  };
  media.onload = () => {
    media.hidden = link.hidden = false;
    if (actions) actions.hidden = false;
    fallback.hidden = true;
  };
}

function progressForMessage(message = '', state = '') {
  const text = String(message || '').toLowerCase();
  const stages = [
    { match: ['starting'], pct: 5, label: 'Starting' },
    { match: ['writing image prompt', 'writing the revision prompt', 'writing prompts'], pct: 15, label: 'Writing prompt' },
    { match: ['describing the uploaded image', 'description ready'], pct: 15, label: 'Describing image' },
    { match: ['loading the original image', 'preparing image'], pct: 25, label: 'Preparing image' },
    { match: ['queued in comfyui', 'sending starting image', 'sending image prompt'], pct: 40, label: 'Queued in ComfyUI' },
    { match: ['rendering video'], pct: 70, label: 'Rendering video' },
    { match: ['image complete'], pct: 55, label: 'Image complete' },
    { match: ['writing video prompt'], pct: 60, label: 'Writing motion prompt' },
    { match: ['revision complete', 'complete'], pct: 100, label: 'Complete' },
  ];
  if (state === 'error') return { pct: 100, label: message || 'Error' };
  if (state === 'complete') return { pct: 100, label: 'Complete' };
  for (const stage of stages) {
    if (stage.match.some(token => text.includes(token))) return { pct: stage.pct, label: message || stage.label };
  }
  return { pct: state === 'running' ? 12 : 0, label: message || 'Working…' };
}

let viewerItems = [];
let viewerIndex = 0;

function showViewerItem() {
  const {url, isVideo, alt, label} = viewerItems[viewerIndex];
  $('lightboxPosition').textContent = (label ? label + ' · ' : '') + (viewerIndex + 1) + ' / ' + viewerItems.length;
  const img = $('lightboxImage');
  const video = $('lightboxVideo');
  img.hidden = isVideo;
  video.hidden = !isVideo;
  if (isVideo) {
    img.removeAttribute('src');
    video.src = url;
    video.play().catch(() => {});
  } else {
    clearViewerVideo();
    img.alt = alt;
    img.src = url;
  }
}

function clearViewerVideo() {
  const video = $('lightboxVideo');
  if (video.hasAttribute('src')) {
    video.pause();
    video.removeAttribute('src');
    video.load();
  }
}

function openLightbox(items, index) {
  viewerItems = items;
  viewerIndex = index;
  $('lightboxPrevious').hidden = $('lightboxNext').hidden = items.length < 2;
  $('lightbox').showModal();
  showViewerItem();
}

function moveLightbox(offset) {
  if (viewerItems.length < 2) return;
  viewerIndex = (viewerIndex + offset + viewerItems.length) % viewerItems.length;
  showViewerItem();
}

function clearLightbox() {
  clearViewerVideo();
  $('lightboxImage').removeAttribute('src');
  viewerItems = [];
}

const resultDate = new Intl.DateTimeFormat(undefined, {dateStyle: 'medium', timeStyle: 'short'});
const resultModes = {image: 'Text to Image', chain: 'Text to Image to Video', video: 'Image to Video',
  edit: 'Image Revision', recreate: 'Describe & Recreate', pipeline: 'Pipeline'};
function resultMode(job) {
  return job.request?.mode || (job.request?.video_workflow ? (job.request?.workflow ? 'chain' : 'video') : 'image');
}

async function restoreResult(job) {
  const restored = await api('result-setup', {job: job.id});
  const request = restored.request;
  if (request.mode === 'pipeline') {
    await loadPipelineResult(job.id, request.graph, restored.pipeline_inputs);
    return;
  }
  const legacySource = request.source ? resultMediaUrl(request.source.job, request.source.asset) : '';
  const source = restored.saved_input ? {archive: job.id} : request.source;
  const sourceUrl = restored.saved_input ? originalUrl(job.id) : legacySource;
  const problems = [];
  if (['video', 'edit', 'recreate'].includes(request.mode) && !restored.saved_input) {
    const legacyResponse = legacySource ? await fetch(legacySource) : null;
    if (!legacyResponse?.ok) {
      problems.push('Choose the original image again.');
    }
    await legacyResponse?.body?.cancel();
  }
  if (restored.legacy) problems.push('This older result uses your current workflow and LLM defaults.');
  archivedProfiles = restored.profiles;
  replayVision = typeof restored.llm_vision === 'boolean' ? restored.llm_vision : undefined;
  for (const kind of Object.keys(templateDrafts)) delete templateDrafts[kind];
  Object.assign(templateDrafts, request.llm_templates || {});
  $('revisionPanel').hidden = true;
  revisionSource = null;
  setResultReference(null);
  $('describeImage').value = '';
  $('describeImage').onchange();
  $('recreateMethod').value = request.recreate_method || 'text';
  $('realisticDescription').checked = Boolean(request.realistic_description);
  const createMode = request.mode === 'recreate' ? 'describe' : request.mode === 'edit' ? 'image' : request.mode;
  modeModels[request.mode === 'edit' ? 'edit' : createMode] = Object.fromEntries(modelFields.map(field => [field, request[field] || '']));
  openTab('create');
  switchMode(createMode);
  refresh();
  for (const [field, control] of [['workflow', 'imageWorkflow'], ['video_workflow', 'videoWorkflow'],
    ['edit_workflow', request.mode === 'recreate' ? 'recreateReferenceWorkflow' : 'editWorkflow']]) {
    if (!request[field]) continue;
    $(control).value = request[field];
    if (!$(control).value) problems.push('A previously selected ComfyUI workflow is missing.');
  }
  for (const [id, field] of [['idea', 'idea'], ['positive', 'positive'], ['negative', 'negative'], ['imageInstructions', 'image_instructions'],
    ['videoInstructions', 'video_instructions'], ['seed', 'seed'], ['recreateSeed', 'seed']]) $(id).value = request[field] ?? '';
  $('manualPrompt').checked = Boolean(request.positive);
  $('useNegative').checked = request.use_negative !== false;
  const hasSource = Boolean(sourceUrl) && !problems.includes('Choose the original image again.');
  if (request.mode === 'recreate' && restored.saved_input && hasSource) {
    describeReplay = job.id;
    $('describePreview').src = sourceUrl;
    $('describePreview').hidden = false;
  } else if (request.mode === 'video' && hasSource) {
    setResultReference(source, sourceUrl);
  } else if (request.mode === 'edit') {
    if (hasSource) reviseResult(source, sourceUrl);
    else $('revisionPanel').hidden = false;
    $('revisionFeedback').value = request.idea || request.positive || '';
    $('manualRevision').checked = Boolean(request.positive);
    $('revisionSeed').value = request.seed ?? '';
  }
  syncMode();
  refreshDescriptionPrompt();
  const control = $(request.mode === 'edit' ? 'revisionTitle' : createMode === 'describe' ? 'describeImage'
    : request.positive ? 'positive' : 'idea');
  control.focus();
  notice(problems.length ? problems.join(' ') : 'Setup restored. Generate when you’re ready.');
}

function resultButton(label, action, style = 'secondary') {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = style;
  button.textContent = label;
  button.onclick = action;
  return button;
}

function showResultDialog(title, ...content) {
  $('resultDialogTitle').textContent = title;
  $('resultDialogContent').replaceChildren(...content);
  $('resultDialog').showModal();
}
$('closeResultDialog').onclick = () => $('resultDialog').close();

function openResultWorkflow(job) {
  const hint = document.createElement('p');
  hint.textContent = 'Choose a stage. GenTool downloads the exact graph it submitted and opens ComfyUI. Drag the downloaded JSON onto the ComfyUI canvas to load it.';
  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const stages = job.comfy_stages?.length ? job.comfy_stages : ['history'];
  const names = {workflow: 'Image workflow', video_workflow: 'Video workflow', edit_workflow: 'Image-to-image workflow',
    history: 'Workflow from ComfyUI history'};
  for (const stage of stages) {
    const [node, field] = stage.split('.');
    const stageLabel = field ? `${job.pipeline_records?.[node]?.label || 'Node'} · ${names[field] || 'Workflow'}` : names[stage];
    actions.append(resultButton(stageLabel, guarded(async () => {
      const tab = window.open('about:blank', '_blank');
      if (tab) tab.opener = null;
      try {
        const workflow = await api('result-workflow', {job: job.id, stage});
        const address = new URL(workflow.comfy_url);
        if (!['http:', 'https:'].includes(address.protocol)) throw Error('Enter a valid ComfyUI URL in Settings.');
        const blob = new Blob([JSON.stringify(workflow.graph, null, 2)], {type: 'application/json'});
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = `gentool-${job.id}-${stage.replace('_workflow', '')}.json`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (tab) tab.location = address.href;
        else {
          const open = document.createElement('a');
          open.href = address.href;
          open.target = '_blank';
          open.rel = 'noopener';
          open.textContent = 'Open ComfyUI';
          hint.after(open);
        }
      } catch (error) {
        tab?.close();
        hint.textContent = error.message;
      }
    })));
  }
  showResultDialog('Open in ComfyUI', hint, actions);
}

function confirmDeleteResult(job) {
  const hint = document.createElement('p');
  hint.textContent = 'Delete this result, its saved reference, and its generated files from this PC? This cannot be undone.';
  const status = document.createElement('p');
  status.className = 'hint';
  status.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const settings = resultButton('Folder settings', () => {
    $('resultDialog').close();
    openTab('settings');
    $('comfyOutputDir').closest('details').open = true;
    $('comfyOutputDir').focus();
  });
  settings.hidden = !job.assets?.some(asset => !(asset.type === 'temp' ? config.comfy_temp_dir : config.comfy_output_dir));
  actions.append(resultButton('Cancel', () => $('resultDialog').close()),
    resultButton('Permanently delete', guarded(async () => {
      try {
        await api('delete-result', {job: job.id, confirmed: true});
        for (const id of Object.keys(archivedProfiles)) if (id.startsWith('result:' + job.id + ':')) delete archivedProfiles[id];
        if (describeReplay === job.id) $('describeImage').onchange();
        if (resultReference?.archive === job.id || resultReference?.job === job.id) setResultReference(null);
        if (revisionSource?.archive === job.id || revisionSource?.job === job.id) {
          revisionSource = null;
          $('revisionPanel').hidden = true;
        }
        refresh();
        $('resultDialog').close();
        await poll();
        notice('Result permanently deleted.');
      } catch (error) {
        status.textContent = error.message;
      }
    }), 'danger'), settings);
  showResultDialog('Delete result?', hint, actions, status);
}

function resultPrompts(job) {
  if (job.request?.mode === 'pipeline') {
    const records = Object.entries(job.pipeline_records || {}).map(([key, record]) => [
      key, record.label, [
        record.description && 'Description\n' + record.description,
        (record.revision_prompt || record.image_prompt) && 'Image prompt\n' + (record.revision_prompt || record.image_prompt),
        record.image_negative && 'Negative prompt\n' + record.image_negative,
        record.video_prompts?.positive && 'Video prompt\n' + record.video_prompts.positive,
        record.video_prompts?.negative && 'Video negative prompt\n' + record.video_prompts.negative,
        record.description_prompt && 'Vision instructions\n' + record.description_prompt,
        record.combine_prompt && 'Consolidation instructions\n' + record.combine_prompt,
      ].filter(Boolean).join('\n\n')
    ]);
    const outputs = (job.pipeline_outputs || []).filter(output => output.text)
      .map((output, i) => ['output-' + i, output.label, output.text]);
    return [...outputs, ...records].filter(([, , text]) => text);
  }
  const request = job.request || {};
  const videoOnly = request.mode === 'video' ||
    (!request.mode && !request.workflow && !job.image_prompt && Boolean(job.video_prompts));
  const image = videoOnly ? '' : (job.revision_prompt || job.image_prompt || request.positive || '').trim();
  const video = (job.video_prompts?.positive || (videoOnly ? request.positive : '') || '').trim();
  const idea = (request.idea || '').trim();
  return [
    ['image', request.mode === 'edit' ? 'Edit prompt' : request.mode === 'recreate' && !job.description ? 'Image description' : 'Image prompt', image, job.image_negative],
    ['video', 'Video prompt', video, job.video_prompts?.negative],
    ['idea', job.description ? 'Image description' : 'Your idea', job.description || (idea !== image && idea !== video ? idea : '')],
    ['description-instructions', 'Vision model instructions', job.description_prompt],
  ].filter(([, , value]) => value);
}

function renderResultPrompts(job, previous, namespace = 'result') {
  const prompts = resultPrompts(job);
  if (!prompts.length) return null;
  const details = document.createElement('details');
  details.className = 'job-prompts';
  details.dataset.job = job.id;
  details.open = previous?.open ?? (job.state === 'running');
  const summary = document.createElement('summary');
  summary.textContent = 'Prompts';
  const tablist = document.createElement('div');
  tablist.className = 'result-prompt-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Prompts used for this result');
  details.append(summary, tablist);
  const entries = prompts.map(([key, label, value, negative]) => {
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.id = `${namespace}-prompt-${job.id}-${key}-tab`;
    tab.setAttribute('role', 'tab');
    tab.textContent = label;
    const panel = document.createElement('div');
    panel.id = `${namespace}-prompt-${job.id}-${key}-panel`;
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', tab.id);
    panel.tabIndex = 0;
    const prompt = document.createElement('p');
    prompt.textContent = value;
    panel.append(prompt);
    if (negative) {
      const omitted = document.createElement('p');
      const heading = document.createElement('strong');
      heading.textContent = 'Negative prompt';
      omitted.append(heading, '\n' + negative);
      panel.append(omitted);
    }
    tab.setAttribute('aria-controls', panel.id);
    tablist.append(tab);
    details.append(panel);
    return {key, tab, panel};
  });
  function select(index, focus = false) {
    details.dataset.promptTab = entries[index].key;
    entries.forEach(({tab, panel}, i) => {
      const active = index === i;
      tab.setAttribute('aria-selected', String(active));
      tab.tabIndex = active ? 0 : -1;
      panel.hidden = !active;
    });
    if (focus) entries[index].tab.focus();
  }
  entries.forEach(({tab}, index) => {
    tab.onclick = () => select(index);
    tab.onkeydown = event => {
      const moves = {
        ArrowLeft: (index + entries.length - 1) % entries.length,
        ArrowRight: (index + 1) % entries.length,
        Home: 0,
        End: entries.length - 1,
      };
      if (!Object.hasOwn(moves, event.key)) return;
      event.preventDefault();
      select(moves[event.key], true);
    };
  });
  const initialTab = previous?.tab || (job.state === 'running' && job.description ? 'idea' : '');
  select(Math.max(0, entries.findIndex(item => item.key === initialTab)));
  return details;
}

function renderLiveJob(running) {
  const wrap = $('generationProgressWrap');
  const progress = $('generationProgress');
  const fill = $('generationProgressFill');
  const draft = $('generationDraft');
  wrap.hidden = !running;
  draft.hidden = !running?.live_text;
  const text = running?.live_text || '';
  if (draft.textContent !== text) {
    const atBottom = draft.scrollHeight - draft.scrollTop - draft.clientHeight < 24;
    draft.textContent = text;
    if (atBottom) draft.scrollTop = draft.scrollHeight;
  }
  if (running) {
    const stage = progressForMessage(running.message, running.state);
    const label = running.pipeline_total ? `Step ${running.pipeline_step} of ${running.pipeline_total} · ${running.message}` : stage.label;
    if (progress.textContent !== label) progress.textContent = label;
    fill.style.width = (running.pipeline_total ? Math.round(100 * (running.pipeline_step - 1) / running.pipeline_total) : stage.pct) + '%';
  } else {
    fill.style.width = '0%';
  }
}

function renderJobs(jobs) {
  const container = $('jobs');
  if (!jobs.length) {
    container.innerHTML = $('generationProgressWrap').hidden
      ? '<p class="results-empty">Your images and videos will appear here.</p>' : '';
    return;
  }
  const promptState = new Map([...container.querySelectorAll('.job-prompts')]
    .map(el => [el.dataset.job, {open: el.open, tab: el.dataset.promptTab}]));
  container.replaceChildren();
  const gallery = [];
  jobs.sort((a, b) => b.created - a.created).forEach(job => {
    if (job.state === 'running' && !job.assets?.length && !resultPrompts(job).length) return;
    const card = document.createElement('article');
    card.className = 'job-card';

    if (job.state === 'error') {
      const error = document.createElement('p');
      error.className = 'job-error';
      error.textContent = job.message || 'Generation failed.';
      card.append(error);
    }

    const mediaWrap = document.createElement('div');
    mediaWrap.className = 'job-media-wrap';
    const assets = job.assets || [];
    const canCompare = Boolean(job.original_suffix && assets.some(asset => /\.(png|jpe?g|webp|bmp|gif)$/i.test(asset.filename)));
    let comparison;
    if (canCompare) {
      const url = originalUrl(job.id);
      const galleryIndex = gallery.length;
      gallery.push({url, isVideo: false, alt: 'Original image', label: 'Original'});
      comparison = document.createElement('div');
      comparison.className = 'image-comparison';
      const original = document.createElement('figure');
      const label = document.createElement('figcaption');
      label.textContent = 'Original';
      const button = document.createElement('button');
      button.className = 'comparison-preview';
      button.type = 'button';
      button.setAttribute('aria-label', 'View original image');
      button.onclick = () => openLightbox(gallery, galleryIndex);
      const media = document.createElement('img');
      media.src = url;
      media.alt = 'Original image';
      media.loading = 'lazy';
      button.append(media);
      original.append(label, button);
      comparison.append(original);
      mediaWrap.append(comparison);
    }
    assets.forEach((asset, index) => {
      const url = resultMediaUrl(job.id, index);
      const isVideo = /\.(mp4|webm|mov)$/i.test(asset.filename);
      const isImage = /\.(png|jpe?g|webp|bmp|gif)$/i.test(asset.filename);
      if (!(isVideo || isImage)) return;
      const galleryIndex = gallery.length;
      gallery.push({url, isVideo, alt: job.request?.idea || (isVideo ? 'Generated video' : 'Generated image'),
        label: canCompare && isImage ? 'Recreated' : ''});

      const frame = document.createElement('div');
      frame.className = 'job-frame';
      const media = document.createElement(isVideo ? 'video' : 'img');
      if (isVideo) {
        media.controls = true;
        media.preload = 'metadata';
      } else {
        media.alt = job.request?.idea || 'Generated image';
        media.loading = 'lazy';
      }
      media.src = url;
      if (isImage) media.onclick = () => openLightbox(gallery, galleryIndex);
      frame.append(media);

      const toolbar = document.createElement('div');
      toolbar.className = 'job-frame-toolbar';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'job-view';
      openBtn.textContent = 'Open';
      openBtn.onclick = () => openLightbox(gallery, galleryIndex);
      const download = document.createElement('a');
      download.href = url;
      download.download = asset.filename;
      download.className = 'secondary-link';
      download.textContent = 'Download';
      toolbar.append(openBtn, download);

      if (asset.kind === 'images' && isImage) {
        const source = { job: job.id, asset: index };
        const revise = document.createElement('button');
        revise.type = 'button';
        revise.className = 'secondary';
        revise.textContent = 'Revise';
        revise.onclick = () => reviseResult(source, url);
        const animate = document.createElement('button');
        animate.type = 'button';
        animate.className = 'secondary';
        animate.textContent = 'Animate';
        animate.onclick = () => {
          switchMode('video');
          setResultReference(source, url);
          $('idea').value = $('positive').value = $('negative').value = '';
          $($('manualPrompt').checked ? 'positive' : 'idea').focus();
        };
        toolbar.append(revise, animate);
        addImageFallback(frame, media, download, toolbar, url);
      }
      frame.append(toolbar);
      if (comparison && isImage) {
        const recreated = document.createElement('figure');
        const label = document.createElement('figcaption');
        label.textContent = 'Recreated';
        recreated.append(label, frame);
        comparison.append(recreated);
        comparison = null;
      } else {
        mediaWrap.append(frame);
      }
    });
    if (mediaWrap.childElementCount) card.append(mediaWrap);

    const ideaText = (job.request?.idea || '').trim();
    {
      const caption = document.createElement('div');
      caption.className = 'job-caption';
      const title = document.createElement('h3');
      title.textContent = ideaText || resultModes[resultMode(job)];
      caption.append(title);
      const date = new Date(job.created * 1000);
      if (job.created > 0 && Number.isFinite(date.getTime())) {
        const time = document.createElement('time');
        time.dateTime = date.toISOString();
        time.textContent = resultDate.format(date);
        caption.append(time);
      }
      const type = document.createElement('p');
      type.className = 'result-mode';
      const mode = resultMode(job);
      type.textContent = resultModes[mode] + (mode === 'recreate'
        ? job.request?.recreate_method === 'reference' ? ' · Image to Image' : ' · Text to Image' : '');
      if (type.textContent !== title.textContent) caption.append(type);
      card.prepend(caption);
    }
    const prompts = renderResultPrompts(job, promptState.get(job.id));
    if (prompts) card.append(prompts);
    if (job.state !== 'running') {
      const actions = document.createElement('div');
      actions.className = 'job-frame-toolbar result-setup-actions';
      actions.append(resultButton('Load setup', guarded(() => restoreResult(job))));
      if (job.comfy_stages?.length || job.prompt_id) actions.append(resultButton('Open in ComfyUI', () => openResultWorkflow(job)));
      actions.append(resultButton('Delete result', () => confirmDeleteResult(job), 'danger'));
      card.append(actions);
    }
    container.append(card);
  });
}
let lastJobs = '';
async function poll() {
  if (polling) return;
  polling = true;
  try {
    const jobs = await api('jobs');
    renderLiveJob(jobs.find(job => job.state === 'running'));
    const serialized = JSON.stringify(jobs.map(({live_text, ...job}) => {
      if (job.state === 'running') delete job.message;
      return job;
    }));
    const changed = serialized !== lastJobs;
    if (changed) {
      renderJobs(jobs);
      lastJobs = serialized;
    }
    if (typeof receiveStudioJobs === 'function') receiveStudioJobs(jobs, changed);
  } catch (error) {
    notice(error.message, 'error');
  } finally {
    polling = false;
  }
}
$('lightboxClose').onclick = () => $('lightbox').close();
$('lightboxPrevious').onclick = () => moveLightbox(-1);
$('lightboxNext').onclick = () => moveLightbox(1);
$('lightbox').addEventListener('close', clearLightbox);
$('lightbox').addEventListener('keydown', (event) => {
  if (event.target === $('lightboxVideo') || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    if (viewerItems.length < 2) return;
    event.preventDefault();
    moveLightbox(event.key === 'ArrowLeft' ? -1 : 1);
  }
});
(async()=>{
  try {
    const state = await api('state');
    config = state.config;
    builtinTemplates = state.llm_templates;
    token = state.token;
    fillSettings();
    refresh();
    syncMode();
    fetch('/prompt-presets.json')
      .then(response => response.ok ? response.json() : [])
      .then(presets => { promptPresets = presets; refreshPromptPresets(); renderSetup(); })
      .catch(() => {});
    checkConnections();
    await poll();
    setInterval(poll, 1000);
    setInterval(() => { if (!document.hidden) checkConnections(); }, 20000);
  } catch(e) {
    $('setupSummary').textContent = 'Could not load setup. Reload this page to try again.';
    notice(e.message);
  }
})();
