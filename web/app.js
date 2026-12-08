const $ = id => document.getElementById(id);
let config, token, editing = '', draftBindings = {}, polling = false;
let connectionResults = null;
let connectionCheck = null;
let mode = 'image';
let referencePreviewUrl = '';
let describePreviewUrl = '';
let lastDescriptionInputs = null;
let lastSetupBlocked = null;
let resultReference = null;
let resultReferencePrompt = '';
let useOriginalPrompt = false;
const draftedMessages = {image: null, video: null};
let revisionSource = null;
let promptPresets = [];
const runPromptStyles = {image: {id: 'general'}, video: {id: 'general'}};
let promptTasks = {};
let builtinTemplates = {};
const templateDrafts = {};
let archivedProfiles = {};
let describeReplay = null;
let replayVision;
const guideKeys = ['pose', 'depth'];
const guidePreviews = {};
let savedGuides = [];
let revisionMask = null;
let savedRevisionMask = '';
const modelRoles = ['text_model', 'vision_model'];
const modelFields = ['model_profile', ...modelRoles];
const modeModels = {image: {}, chain: {}, video: {}, describe: {}, edit: {}};
let workflowModelDraft = {};
let editingModelProfile = '';
const workflowFor = id => archivedProfiles[id] || config?.workflows[id];
const hasSeed = workflow => Boolean(workflow?.bindings?.seed || workflow?.seed_available ||
  Object.values(workflow?.graph || {}).some(node =>
    ['seed', 'noise_seed'].some(field => Number.isInteger(node.inputs?.[field]))));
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
  if (path === 'generate' && typeof generationWorkflowOverrides === 'function') body = generationWorkflowOverrides(body);
  if (['generate', 'prompts', 'prompt-preview', 'prompt-assist', 'motion-ideas', 'compare', 'pipeline-run'].includes(path)) {
    body = {...runPromptPayload(), ...body};
  }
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

const streamDisplays = new WeakMap();
function displayStream(node, text, finish = false) {
  const field = node.matches('textarea') ? 'value' : 'textContent';
  const write = value => {
    const follow = node.scrollHeight - node.scrollTop - node.clientHeight < 24;
    node[field] = value;
    if (follow) node.scrollTop = node.scrollHeight;
  };
  let stream = streamDisplays.get(node);
  if (finish || matchMedia('(prefers-reduced-motion: reduce)').matches || !text) {
    if (stream) cancelAnimationFrame(stream.frame);
    streamDisplays.delete(node);
    if (node[field] !== text) write(text);
    return;
  }
  if (!stream) {
    stream = {target: '', frame: 0, shown: node[field]};
    streamDisplays.set(node, stream);
  }
  if (!text.startsWith(stream.shown)) stream.shown = '';
  stream.target = text;
  if (stream.frame || stream.shown === text) return;
  function advance() {
    stream.frame = 0;
    const remaining = stream.target.slice(stream.shown.length);
    if (!remaining) return;
    const characters = Array.from(remaining);
    stream.shown += characters.slice(0, Math.max(1, Math.ceil(characters.length / 26))).join('');
    write(stream.shown);
    if (stream.shown !== stream.target) stream.frame = requestAnimationFrame(advance);
  }
  stream.frame = requestAnimationFrame(advance);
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
  const workflowTools = $(describing ? 'recreateWorkflowTools' : 'selectedWorkflowTools');
  const editWorkflow = $('editRunWorkflow');
  if (editWorkflow.parentElement !== workflowTools) workflowTools.append(editWorkflow);
  editWorkflow.hidden = !(mode === 'video' ? hasVideo : hasImage || (mode === 'chain' && hasVideo));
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
  $('recreateSeedField').hidden = !hasSeed(workflowFor(selectedImage?.value));
  $('revisionSeedField').hidden = !hasSeed(workflowFor($('editWorkflow').value));
  $('videoWorkflowPicker').hidden = !canChooseVideo;
  $('videoWorkflowEmpty').hidden = canChooseVideo;
  const needsImage = !describing && mode !== 'video';
  const needsVideo = mode === 'video' || mode === 'chain';
  const imageProfile = workflowFor(selectedImage?.value);
  const videoProfile = workflowFor(selectedVideo?.value);
  const manual = $('manualPrompt').checked;
  const initialProfile = mode === 'video' ? videoProfile : imageProfile;
  const negativeInput = manual && Boolean(initialProfile?.bindings?.negative);
  const generateNegative = ((!manual && Boolean(initialProfile?.bindings?.negative) &&
    runPromptPreset(mode === 'video' ? 'video' : 'image')?.negative_prompt !== false) ||
    (mode === 'chain' && Boolean(videoProfile?.bindings?.negative) && runPromptPreset('video')?.negative_prompt !== false));
  $('createNegativeSettings').hidden = !(negativeInput || generateNegative);
  $('manualNegativeField').hidden = !negativeInput;
  $('generateNegativeField').hidden = !generateNegative;
  $('createOptions').hidden = manual && mode !== 'chain' && !negativeInput;
  const needsReference = mode === 'video' && !resultReference && !$('referenceImage').files[0];
  const imageHasSeed = needsImage && hasSeed(workflowFor(selectedImage?.value));
  const videoHasSeed = needsVideo && hasSeed(workflowFor(selectedVideo?.value));
  $('seedControl').hidden = !(imageHasSeed || videoHasSeed);
  $('recreateGuides').hidden = !guideKeys.some(key => imageProfile?.bindings?.[key]);
  $('guideSetupHelp').hidden = !$('recreateGuides').hidden;
  for (const key of guideKeys) $(key + 'Guide').hidden = !imageProfile?.bindings?.[key];
  updateGuidePreviews();
  $('revisionMaskTools').hidden = !revisionSource || !workflowFor($('editWorkflow').value)?.bindings?.mask;
  const imageRule = runPromptPreset('image');
  const krea = ['krea-2', 'krea-2-raw-cfg'].includes(imageRule?.base || imageRule?.id);
  const names = Object.values(imageProfile?.graph || {}).flatMap(node => [node.inputs?.ckpt_name, node.inputs?.unet_name])
    .filter(name => typeof name === 'string');
  const different = names.find(name => /sdxl|illustrious|autismmix|pony|flux|qwen[_. -]*image/i.test(name) && !/krea[_. -]*2/i.test(name));
  $('kreaCheckpointNotice').hidden = !krea || !different || mode === 'video' || manual;
  $('kreaCheckpointNotice').textContent = different && krea
    ? `Selected workflow loads ${different}. The Krea 2 preset changes the instructions only.` : '';
  $('imageStatus').closest('li').hidden = !needsImage;
  $('videoStatus').closest('li').hidden = mode !== 'chain';
  $('comfyStatus').closest('li').hidden = describing;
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
    if (describing) summary = llmReady ? 'Ready to describe photos.' : 'Connect your vision-capable LLM.';
    else if (mode === 'video') summary = !comfyReady ? 'ComfyUI isn’t connected'
      : !llmReady && !$('manualPrompt').checked ? 'LLM isn’t connected' : 'Ready';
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
    if (mode !== 'video') $('setupChecklist').open = blocked;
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
  renderModelPicker($('revisionModels'), modeModels.edit, ['text_model'], defaultLlmLabel(selectedModelWorkflows('edit'), ['text_model']));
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
    ? visionEnabled() ? 'Motion direction is optional with a vision model.' : ''
    : mode === 'chain' ? 'One idea guides both the image and the video.' : 'Describe the scene. GenTool writes the model prompt.';
  $('ideaHelp').hidden = !$('ideaHelp').textContent;
}
function syncMode() {
  $('describeForm').hidden = mode !== 'describe';
  $('standardCreateForm').hidden = mode === 'describe';
  const direct = mode === 'video';
  $('create').classList.toggle('video-create', direct);
  $('setupLabel').textContent = direct ? 'Connections' : 'Setup';
  $('createWorkflowHelp').hidden = direct;
  const manual = $('manualPrompt').checked;
  $('manualPromptLabel').textContent = mode === 'chain' ? 'Use exact image prompt' : 'Use exact prompt (skip LLM)';
  $('createImagePromptPreset').hidden = direct || manual;
  $('createVideoPromptPreset').hidden = mode !== 'chain' && (!direct || manual);
  $('askPrompt').hidden = direct;
  $('ideaField').hidden = manual;
  updateAnimationPromptChoice();
  updatePositiveWordCount();
  $('manualPromptField').hidden = !manual;
  $('writePrompts').hidden = manual;
  $('createLlmSettings').hidden = manual && mode !== 'chain';
  const workflowSlot = $(mode === 'describe' ? 'recreateWorkflowSlot' : 'standardImageWorkflowSlot');
  if ($('imageWorkflowField').parentElement !== workflowSlot) workflowSlot.append($('imageWorkflowField'));
  $('standardImageWorkflowSlot').hidden = direct;
  $('videoWorkflowField').hidden = mode === 'image';
  $('referenceField').hidden = !direct;
  $('createSubjects').hidden = direct || manual;
  $('ideaLabel').textContent = direct ? 'Motion' : 'What do you want to see?';
  $('idea').placeholder = direct ? 'e.g. A cyclist passes as the camera pans right' : 'e.g. A lantern-lit noodle shop in the rain';
  updateIdeaHelp();
  $('positiveLabel').textContent = direct ? 'Motion prompt' : 'Exact image prompt';
  $('positive').placeholder = direct ? 'e.g. The camera moves slowly closer as the curtains sway' : 'e.g. A lantern-lit noodle shop in the rain';
  $('promptHelp').textContent = mode === 'chain'
    ? 'Enter one image prompt. GenTool writes the motion prompt and makes the video after the image is ready.'
    : direct
      ? 'GenTool sends these words directly to the video model.'
      : 'GenTool sends these words directly to the image model.';
  $('writePrompts').textContent = direct ? 'Draft motion prompt' : 'Draft prompt';
  $('generate').textContent = mode === 'chain' ? 'Generate image and video' : direct ? 'Generate video' : 'Generate image';
  refreshModelSelectors();
  renderSetup();
}

function countWords(value) {
  return (value.match(/[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*/gu) || []).length;
}
function wordCountLabel(value) {
  const count = countWords(value);
  return `${count} ${count === 1 ? 'word' : 'words'}`;
}
function updatePositiveWordCount() {
  $('positiveWordCount').textContent = wordCountLabel($('positive').value);
}
function originalAnimationSelected() {
  return mode === 'video' && Boolean(resultReference) && useOriginalPrompt && !$('manualPrompt').checked;
}
function updateAnimationPromptChoice() {
  const active = originalAnimationSelected();
  $('animationPromptChoice').hidden = mode !== 'video' || !resultReference;
  $('originalPromptActive').hidden = !active;
  $('previewAnimationMessage').hidden = !active && !(resultReference && draftedMessages.video);
  $('ideaDirection').hidden = active;
}
$('positive').oninput = () => {
  if (!$('positive').value.trim()) draftedMessages[mode === 'video' ? 'video' : 'image'] = null;
  updatePositiveWordCount();
};
$('useOriginalPrompt').onclick = () => {
  $('manualPrompt').checked = false;
  useOriginalPrompt = true;
  $('idea').value = '';
  syncMode();
  $('writePrompts').click();
};
$('writeMyMotion').onclick = () => {
  useOriginalPrompt = false;
  $('manualPrompt').checked = true;
  syncMode();
  $('positive').focus();
};
$('pickMotionIdea').onclick = guarded(async () => {
  const workflow = $('videoWorkflow').value;
  requireInput(workflow, $('addVideoWorkflow').hidden ? 'videoWorkflow' : 'addVideoWorkflow', 'Choose a video workflow first.');
  const source = resultReference;
  const status = element('p', 'Thinking of motion ideas…', 'hint');
  showResultDialog('Motion ideas', status);
  try {
    const {ideas} = await api('motion-ideas', {video_workflow: workflow, ...referenceSelection(source),
      ...modeModels.video, llm_vision_override: replayVision});
    if (!status.isConnected || !$('resultDialog').open || source !== resultReference) return;
    status.replaceWith(...ideas.map(idea => {
      const row = element('div', undefined, 'motion-idea');
      row.append(element('p', idea), resultButton('Draft this motion', () => {
        $('resultDialog').close();
        $('manualPrompt').checked = false;
        useOriginalPrompt = false;
        $('idea').value = idea;
        syncMode();
        $('writePrompts').click();
      }));
      return row;
    }));
  } catch (error) {
    status.textContent = error.message;
  }
});
$('previewAnimationMessage').onclick = guarded(async () => {
  if (!originalAnimationSelected() && draftedMessages.video?.text) {
    showResultDialog('Message sent to the video LLM', element('pre', draftedMessages.video.text, 'prompt-preview'));
    return;
  }
  const workflow = $('videoWorkflow').value;
  requireInput(workflow, $('addVideoWorkflow').hidden ? 'videoWorkflow' : 'addVideoWorkflow', 'Choose a video workflow first.');
  const label = element('label', 'Motion instructions for this run');
  const input = element('textarea');
  input.rows = 3;
  input.value = $('videoInstructions').value;
  label.append(input);
  const preview = element('pre', '', 'prompt-preview');
  preview.tabIndex = 0;
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const refresh = resultButton('Update message', async () => {
    refresh.disabled = true;
    status.textContent = 'Preparing message preview…';
    $('videoInstructions').value = input.value;
    const instructions = input.value;
    try {
      const {prompt} = await api('prompt-preview', {
        kind: 'video', video_workflow: workflow, use_original_prompt: true,
        ...referenceSelection(resultReference), attach_image: true, ...modeModels.video,
        llm_templates: {...templateDrafts}, llm_vision_override: replayVision,
        use_negative: $('useNegative').checked, video_instructions: instructions,
      });
      if (instructions === input.value) {
        preview.textContent = prompt;
        status.textContent = '';
      }
    } catch (error) {
      status.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  });
  input.oninput = () => {
    $('videoInstructions').value = input.value;
    status.textContent = 'Instructions updated. Refresh the message to see the changes.';
  };
  showResultDialog('Message to video LLM', label, refresh, status, preview);
  await refresh.onclick();
});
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
  if (next === 'video' && mode !== 'video') {
    $('setupChecklist').open = false;
    $('createOptions').open = false;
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

function runPromptPreset(kind) {
  return allPromptPresets(kind).find(item => item.id === runPromptStyles[kind].id);
}

function runPromptPayload() {
  return Object.fromEntries(Object.entries(runPromptStyles).flatMap(([kind, state]) => {
    const rules = state.rules ?? runPromptPreset(kind)?.instructions ?? promptTasks[kind];
    return [[kind + '_prompt_style', state.id], ...(rules ? [[kind + '_prompt_rules', rules]] : [])];
  }));
}

function refreshRunPromptPickers() {
  for (const container of document.querySelectorAll('[data-prompt-picker]')) {
    const kind = container.dataset.promptPicker;
    const state = runPromptStyles[kind];
    const label = element('label', kind === 'video' ? 'Video prompt preset' : 'Image prompt preset');
    const select = element('select');
    options(select, [['general', 'General'], ...allPromptPresets(kind).map(item => [item.id, item.name])]);
    select.value = state.id;
    select.onchange = () => {
      runPromptStyles[kind] = {id: select.value};
      for (const peer of document.querySelectorAll(`[data-prompt-picker="${kind}"] select`)) peer.value = select.value;
      renderSetup();
    };
    label.append(select);
    container.replaceChildren(label, resultButton('View / edit', () => editRunPromptPreset(kind, container.closest('.tab').id)));
  }
}

function presetPreviewInput(kind, scope) {
  if (scope === 'pipelines') return {idea: '[Input from the pipeline node]'};
  if (scope === 'compare') return {idea: $('compareIdea').value.trim() || '[Your idea]'};
  const directVideo = kind === 'video' && mode === 'video';
  const chainedVideo = kind === 'video' && mode === 'chain';
  const describing = mode === 'describe';
  const editReference = describing && $('recreateMethod').value === 'reference';
  const workflow = kind === 'video' ? 'videoWorkflow' : editReference ? 'recreateReferenceWorkflow' : 'imageWorkflow';
  const workflowField = kind === 'video' ? 'video_workflow' : editReference ? 'edit_workflow' : 'workflow';
  const idea = describing ? $('imageDescription').value.trim() : $('idea').value.trim();
  return {kind, mode, idea: chainedVideo ? idea : idea || (describing ? '[Description of the uploaded image]' : '[Your idea]'),
    [workflowField]: $(workflow).value, ...modeModels[mode], llm_vision_override: replayVision,
    ...referenceSelection(directVideo ? resultReference : null),
    use_original_prompt: chainedVideo || (directVideo && originalAnimationSelected()),
    attach_image: kind === 'video' && (chainedVideo || Boolean(resultReference || $('referenceImage').files[0])),
    image_context: chainedVideo ? $('manualPrompt').checked ? $('positive').value : '[Prompt written for the generated image]' : '',
    subjects: kind === 'image' ? subjectNotes(describing ? 'recreateSubjects' : 'createSubjects') : [],
    must_keep: describing ? $('recreateMustKeep').value.trim() : '',
    use_negative: $('useNegative').checked, image_instructions: $('imageInstructions').value,
    video_instructions: $('videoInstructions').value};
}

function editRunPromptPreset(kind, scope) {
  const state = runPromptStyles[kind];
  const preset = runPromptPreset(kind);
  const instructions = element('label', 'Instructions sent to the LLM');
  const rules = element('textarea');
  Object.assign(rules, {rows: 10, maxLength: 20000, value: state.rules ?? preset?.instructions ?? promptTasks[kind] ?? ''});
  instructions.append(rules);
  const nameLabel = element('label', 'Name for a new preset');
  const name = element('input');
  Object.assign(name, {maxLength: 80, placeholder: 'e.g. Krea 2 — Keep all details'});
  nameLabel.append(name);
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const previewNote = element('p', scope === 'pipelines'
    ? 'The preview uses a placeholder for inputs supplied by pipeline nodes.'
    : scope === 'compare' ? 'The preview uses your comparison idea. Prompt settings can differ by workflow.' : '', 'hint');
  previewNote.hidden = true;
  const preview = element('pre', '', 'prompt-preview');
  preview.hidden = true;
  const apply = () => {
    if (!rules.value.trim()) throw Error('Enter instructions first.');
    return rules.value.trim();
  };
  const buttons = element('div', undefined, 'row');
  buttons.append(resultButton('Preview full message', guarded(async () => {
    const text = apply();
    const {prompt} = await api('prompt-preview', {kind, ...presetPreviewInput(kind, scope),
      [kind + '_prompt_style']: state.id, [kind + '_prompt_rules']: text});
    preview.textContent = prompt;
    preview.hidden = false;
    previewNote.hidden = !previewNote.textContent;
  })), resultButton('Use for this run', guarded(async () => {
    state.rules = apply();
    $('resultDialog').close();
    notice('Prompt instructions updated for this run.');
  })), resultButton('Save as new preset', guarded(async () => {
    const text = apply();
    const title = name.value.trim();
    if (!title) {
      name.focus();
      status.textContent = 'Enter a name for this version.';
      return;
    }
    if (allPromptPresets(kind).some(item => item.name.toLowerCase() === title.toLowerCase())) {
      status.textContent = 'A preset with that name already exists. Choose a different name.';
      return;
    }
    const saved = await api('prompt-presets', {kind, name: title, instructions: text,
      base: preset?.base || preset?.id || 'general'});
    config.custom_prompt_presets = saved.custom_prompt_presets;
    runPromptStyles[kind] = {id: saved.id};
    refreshRunPromptPickers();
    renderSetup();
    $('resultDialog').close();
    notice('Prompt preset saved and selected.');
  }), 'primary'));
  showResultDialog(`Edit ${kind} prompt preset`, instructions, nameLabel, buttons, status, previewNote, preview);
  rules.focus();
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
    ...(kind !== 'video' ? [
      ['pose', 'Pose reference image', 'Map a separate image loader used by your pose workflow.'],
      ['depth', 'Depth reference image', 'Map a separate image loader used by your depth workflow.'],
    ] : []),
    ...(kind === 'edit' ? [['mask', 'Edit mask image', 'Map a separate image loader that feeds a mask from its red channel.']] : []),
  ];
  $('bindings').replaceChildren();
  $('optionalBindings').replaceChildren();
  for (const [key, title, help] of fields) {
    const suggestions = input => {
      if (key === 'image') return input.node.class_type === 'LoadImage' && input.field === 'image';
      if (['pose', 'depth', 'mask'].includes(key)) return input.field === 'image' && input.title.toLowerCase().includes(key);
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
  showWorkflowFields(true);
}
function loadWorkflow(id = '', kind = '') {
  editing=id; const p=config.workflows[id] || {};
  $('savedWorkflow').value=id;$('workflowName').value=p.name || '';$('workflowKind').value=p.kind || kind || 'image';
  $('graph').value=JSON.stringify(p.graph || {},null,2);
  draftBindings={...p.bindings};
  workflowModelDraft = Object.fromEntries(modelFields.map(field => [field, p[field] || '']));
  refreshModelSelectors();
  $('workflowOptional').open = false;
  importStatus('', p.graph ? '' : 'No file selected');
  showWorkflowFields(false);
  if (p.graph) {
    inspect(p.output_node || '');
  }
}
function profile() {
  const p={name:$('workflowName').value.trim(),kind:$('workflowKind').value,graph:graphValue(),bindings:{...draftBindings},output_node:$('outputNode').value.trim()};
  for (const field of modelFields) if (workflowModelDraft[field]) p[field] = workflowModelDraft[field];
  if (p.kind === 'image') delete p.bindings.image;
  if (p.kind !== 'edit') delete p.bindings.mask;
  if (p.kind === 'video') {
    delete p.bindings.pose;
    delete p.bindings.depth;
  }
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
  if (typeof onWorkbenchTab === 'function') onWorkbenchTab(b.dataset.tab);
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
$('addRecreateWorkflow').onclick = () => {
  $('recreateDialog').close();
  addWorkflow($('recreateMethod').value === 'reference' ? 'edit' : 'image');
};
$('imageWorkflow').onchange = $('videoWorkflow').onchange = $('recreateMethod').onchange =
  $('recreateReferenceWorkflow').onchange = $('editWorkflow').onchange = () => {
    refreshModelSelectors();
    renderSetup();
    updateIdeaHelp();
  };
$('manualPrompt').onchange = () => {
  const draft = draftedMessages[mode === 'video' ? 'video' : 'image'];
  if ($('manualPrompt').checked) {
    $('positive').value = $('idea').value;
    draftedMessages[mode === 'video' ? 'video' : 'image'] = null;
    if (mode === 'video') useOriginalPrompt = false;
  } else if (!draft) {
    $('idea').value = $('positive').value;
  }
  syncMode();
  $($('manualPrompt').checked ? 'positive' : 'idea').focus();
};
$('addEditWorkflow').onclick = () => addWorkflow('edit');
$('cancelRevision').onclick = () => {
  $('revisionPanel').hidden = true;
  revisionSource = null;
  setRevisionMask(null);
};
$('clearResultReference').onclick = () => setResultReference(null);
document.querySelectorAll('[name="creationMode"]').forEach(input => {
  input.onchange = () => switchMode(input.value);
});
$('referenceImage').onchange = () => {
  if (referencePreviewUrl) URL.revokeObjectURL(referencePreviewUrl);
  const file = $('referenceImage').files[0];
  $('referenceFileName').textContent = file?.name || 'PNG, JPEG, or WebP · Up to 10 MB';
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
  lastDescriptionInputs = null;
  savedGuides = [];
  for (const key of guideKeys) {
    $(key + 'Mode').value = '';
    $(key + 'Input').value = '';
    setGuideFile(key);
  }
  $('recreateMustKeep').value = '';
  $('recreateExact').checked = false;
  $('recreatePromptPreset').hidden = false;
  setSubjectNotes('recreateSubjects', []);
  if (describePreviewUrl) URL.revokeObjectURL(describePreviewUrl);
  const file = $('describeImage').files[0];
  describePreviewUrl = file ? URL.createObjectURL(file) : '';
  showDescribePhoto(describePreviewUrl, file?.name);
  $('descriptionResult').hidden = true;
  $('imageDescription').value = '';
  updateDescriptionActions();
};
function showDescribePhoto(url, name) {
  const preview = $('describePreview');
  preview.hidden = !url;
  if (url) preview.src = url;
  else preview.removeAttribute('src');
  $('describeUploadTitle').textContent = url ? 'Photo ready' : 'Drop a photo here';
  $('describeUploadAction').textContent = url ? 'Replace photo' : 'Choose photo';
  $('describeFileName').textContent = name || 'PNG, JPEG, or WebP · Up to 10 MB';
}
const describeDrop = $('describeDrop');
describeDrop.ondragover = event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = $('describeImage').disabled ? 'none' : 'copy';
  if (!$('describeImage').disabled) describeDrop.classList.add('dragging');
};
describeDrop.ondragleave = event => {
  if (!describeDrop.contains(event.relatedTarget)) describeDrop.classList.remove('dragging');
};
describeDrop.ondrop = event => {
  event.preventDefault();
  describeDrop.classList.remove('dragging');
  const input = $('describeImage');
  const file = event.dataTransfer.files[0];
  if (!file || input.disabled) return;
  if (!/\.(png|jpe?g|webp)$/i.test(file.name) && !['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
    return notice('Choose a PNG, JPEG, or WebP photo.', 'error');
  }
  if (file.size > 10 * 1024 * 1024) return notice('Choose a photo under 10 MB.', 'error');
  const upload = new DataTransfer();
  upload.items.add(file);
  input.files = upload.files;
  input.onchange();
};
$('recreateExact').onchange = () => { $('recreatePromptPreset').hidden = $('recreateExact').checked; };
function updateDescriptionActions() {
  const hasDescription = Boolean($('imageDescription').value.trim());
  const hasPhoto = Boolean($('describeImage').files[0] || describeReplay);
  $('askUploadedImage').hidden = $('openRecreation').hidden = !hasPhoto;
  $('recreateImage').textContent = hasDescription ? 'Recreate from this description' : 'Recreate image';
  $('recreateDescriptionHelp').textContent = hasDescription
    ? 'Uses the description currently on screen.' : 'GenTool will describe the photo, then use that description to recreate it.';
  $('writeDescription').hidden = hasDescription;
  $('copyDescription').disabled = $('sendDescription').disabled = !hasDescription;
  $('checkDescription').hidden = !hasPhoto || !hasDescription;
  $('descriptionInputs').hidden = !lastDescriptionInputs;
}
$('imageDescription').oninput = updateDescriptionActions;
$('sendDescription').onclick = () => {
  const description = $('imageDescription').value;
  if (!description.trim()) return;
  $('idea').value = description;
  $('positive').value = $('negative').value = '';
  $('manualPrompt').checked = false;
  draftedMessages.image = null;
  switchMode('image');
  $('idea').focus();
  notice('Description added as your idea. Generate when you’re ready.');
};
$('writeDescription').onclick = () => {
  $('recreateDialog').close();
  $('descriptionResult').hidden = false;
  $('imageDescription').focus();
};
$('openDescribeModels').onclick = () => $('describeModelDialog').showModal();
$('closeDescribeModels').onclick = () => $('describeModelDialog').close();
$('openRecreation').onclick = () => {
  $('recreateStatus').textContent = '';
  $('recreateDialog').showModal();
};
$('closeRecreation').onclick = () => $('recreateDialog').close();

function setGuideFile(key) {
  if (guidePreviews[key]) URL.revokeObjectURL(guidePreviews[key]);
  const file = $(key + 'Input').files[0];
  guidePreviews[key] = file ? URL.createObjectURL(file) : '';
  updateGuidePreviews();
}
function guideUrl(job, key) {
  return '/api/guide-image/' + encodeURIComponent(job) + '/' + key;
}
function updateGuidePreviews() {
  for (const key of guideKeys) {
    const choice = $(key + 'Mode').value;
    const enabled = !$(key + 'Guide').hidden;
    const src = choice === 'original' ? $('describePreview').getAttribute('src') :
      choice === 'upload' ? guidePreviews[key] || (describeReplay && savedGuides.includes(key) ? guideUrl(describeReplay, key) : '') : '';
    $(key + 'GuideUpload').hidden = !enabled || choice !== 'upload';
    const preview = $(key + 'GuidePreview');
    preview.hidden = !enabled || !src;
    if (src) preview.src = src;
    else preview.removeAttribute('src');
  }
}
for (const key of guideKeys) {
  $(key + 'Mode').onchange = updateGuidePreviews;
  $(key + 'Input').onchange = () => setGuideFile(key);
}

async function recreateGuides(workflow) {
  const inputs = {};
  for (const key of guideKeys) {
    const choice = $(key + 'Mode').value;
    if (!choice || !workflowFor(workflow)?.bindings?.[key]) continue;
    inputs[key + '_mode'] = choice;
    if (choice !== 'upload') continue;
    const input = $(key + 'Input');
    const file = input.files[0];
    requireInput(file || (describeReplay && savedGuides.includes(key)), input.id, `Choose a ${key} reference image.`);
    if (file) inputs[key + '_image'] = await referenceData(file);
  }
  return inputs;
}

function setSubjectNotes(containerId, notes) {
  const container = $(containerId);
  const list = document.createElement('div');
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'secondary';
  add.textContent = 'Add subject';
  const heading = document.createElement('p');
  heading.className = 'hint';
  heading.textContent = 'Describe each subject’s position, pose, and action.';
  function addNote(note = '') {
    const row = document.createElement('div');
    row.className = 'subject-note';
    const field = document.createElement('textarea');
    field.rows = 2;
    field.maxLength = 500;
    field.value = note;
    field.placeholder = 'e.g. Left: seated, reaching for the cup';
    field.setAttribute('aria-label', 'Subject position, pose, and action');
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'llm-editor-link';
    remove.textContent = 'Remove';
    remove.onclick = () => {
      row.remove();
      add.disabled = false;
      add.focus();
    };
    row.append(field, remove);
    list.append(row);
    add.disabled = list.childElementCount >= 4;
    return field;
  }
  add.onclick = () => addNote().focus();
  container.replaceChildren(heading, list, add);
  notes.forEach(note => addNote(note));
}
function subjectNotes(containerId) {
  return [...$(containerId).querySelectorAll('textarea')].map(field => field.value.trim()).filter(Boolean);
}
setSubjectNotes('createSubjects', []);
setSubjectNotes('recreateSubjects', []);
$('describeStyle').value = localStorage.getItem('gentool.realisticDescription') === 'true' ? 'realistic' : 'detailed';
$('describeStyle').onchange = () => {
  localStorage.setItem('gentool.realisticDescription', String($('describeStyle').value === 'realistic'));
};

function describeModelPayload() {
  const reference = $('recreateMethod').value === 'reference';
  const workflow = $(reference ? 'recreateReferenceWorkflow' : 'imageWorkflow').value;
  return {...modeModels.describe, llm_vision_override: replayVision,
    [reference ? 'edit_workflow' : 'workflow']: workflow};
}

function descriptionOptions() {
  return {realistic_description: $('describeStyle').value === 'realistic', description_notes: $('describeNotes').value.trim()};
}

async function describePhotoInput() {
  if (describeReplay) return {replay_input: describeReplay};
  return {reference_image: await referenceData($('describeImage').files[0])};
}

$('generateDescription').onclick = guarded(async () => {
  const input = $('describeImage');
  requireInput(input.files[0] || describeReplay, input.id, 'Choose a photo first.');
  const description = $('imageDescription');
  const previous = description.value;
  const wasHidden = $('descriptionResult').hidden;
  const settings = {...describeModelPayload(), ...descriptionOptions(), llm_templates: {...templateDrafts}};
  input.disabled = $('openRecreation').disabled = true;
  description.readOnly = true;
  $('copyDescription').disabled = $('sendDescription').disabled = true;
  $('descriptionInputs').hidden = true;
  $('descriptionProgress').hidden = false;
  $('descriptionStatus').textContent = 'Describing the photo…';
  $('descriptionResult').hidden = false;
  displayStream(description, '', true);
  try {
    let received = '';
    const result = await streamApi('describe', {...settings, ...await describePhotoInput(), include_inputs: true},
      chunk => displayStream(description, received += chunk));
    displayStream(description, result.description, true);
    const {llm_templates, ...submitted} = settings;
    lastDescriptionInputs = {request: {mode: 'describe', ...submitted}, requests: result.requests};
  } catch (error) {
    displayStream(description, previous, true);
    $('descriptionResult').hidden = wasHidden;
    throw error;
  } finally {
    description.readOnly = false;
    input.disabled = $('openRecreation').disabled = false;
    $('descriptionProgress').hidden = true;
    updateDescriptionActions();
  }
});

$('recreateImage').onclick = dialogAction('recreateStatus', async () => {
  const method = $('recreateMethod').value;
  const picker = method === 'reference' ? 'recreateReferenceWorkflow' : 'imageWorkflow';
  const workflow = $(picker).value;
  const control = $('addRecreateWorkflow').hidden ? picker : 'addRecreateWorkflow';
  requireInput(workflow, control, 'Choose a ComfyUI workflow for recreation.');
  const description = $('imageDescription').value.trim();
  if ($('recreateExact').checked && !description) {
    throw Error('Generate or write a description before using it as the exact prompt.');
  }
  const settings = {...describeModelPayload(), ...descriptionOptions(), llm_templates: {...templateDrafts},
    mode: 'recreate', recreate_method: method, description_override: description, must_keep: $('recreateMustKeep').value.trim(),
    recreate_exact: $('recreateExact').checked, subjects: subjectNotes('recreateSubjects'),
    ...readSeed('recreateSeed', 'recreateSeedField'), stream: true,
    use_negative: $('useNegative').checked, image_instructions: $('imageInstructions').value};
  $('recreateStatus').textContent = 'Checking the ComfyUI workflow…';
  $('describeImage').disabled = $('generateDescription').disabled = true;
  try {
    const [photo, guides] = await Promise.all([describePhotoInput(), recreateGuides(workflow)]);
    await api('generate', {...settings, ...photo, ...guides});
  } finally {
    $('describeImage').disabled = $('generateDescription').disabled = false;
  }
  $('recreateDialog').close();
  notice('Recreation submitted. Follow it in Queue.');
  await poll();
});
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
      draftBindings = {...preset.bindings};
      workflowModelDraft = Object.fromEntries(modelFields.map(field => [field, preset[field] || '']));
      refreshModelSelectors();
    } else if (!$('workflowName').value) {
      $('workflowName').value = file.name.replace(/\.json$/i,'');
    }
    inspect(preset?.output_node ?? (editing ? $('outputNode').value : ''));
    importStatus('ready', file.name);
    $('fileImportDialog').close();
  } catch(e) {
    if (fileImportActive('workflow')) $('fileImportStatus').textContent = `Could not load ${file.name}. ${e.message}`;
  } finally {
    $('chooseImportFile').disabled = false;
  }
};
$('checkWorkflow').onclick = guarded(async () => {
  const name = $('workflowName').value.trim();
  const graph = graphValue();
  const content = element('div');
  const status = element('p', 'Checking nodes and model files…');
  status.setAttribute('role', 'status');
  content.append(status);
  showResultDialog(name ? `Check setup for ${name}` : 'Check workflow setup', content);
  try {
    const {available, issues} = await api('workflow-check', {name, graph});
    if (!available) status.textContent = 'ComfyUI’s node and model list is unavailable. You can still try generating.';
    else if (issues.length) {
      status.textContent = `${issues.length} ${issues.length === 1 ? 'issue needs' : 'issues need'} attention.`;
      const list = element('ul');
      list.append(...issues.map(issue => element('li', issue)));
      content.append(list);
    } else status.textContent = 'ComfyUI found all node types and the model files this check covers.';
  } catch (error) {
    status.textContent = error.message;
  }
});
$('saveWorkflow').onclick=guarded(async()=>{
  const p=profile();const id=editing || crypto.randomUUID();const next={...config,workflows:{...config.workflows,[id]:p}};
  await api('config',next);config=next;editing=id;refresh();$('savedWorkflow').value=id;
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
  $('llmStep').closest('label').hidden = steps.length < 2;
  $('llmStep').selectedIndex = 0;
  loadLlmTemplate();
  $('llmEditor').showModal();
  if (source === 'describe') $('previewLlmPrompt').click();
}
document.querySelectorAll('[data-llm-editor]').forEach(button => {
  button.onclick = () => openLlmEditor(button.dataset.llmEditor);
});
$('closeLlmEditor').onclick = () => $('llmEditor').close();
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
    : mode === 'describe' && kind === 'image' ? $('imageDescription').value.trim() || '[Description from your uploaded image]' : $('idea').value.trim();
  const referenceRecreation = mode === 'describe' && kind === 'image' && $('recreateMethod').value === 'reference';
  const workflowField = kind === 'video' ? 'video_workflow' : kind === 'edit' || referenceRecreation ? 'edit_workflow' : 'workflow';
  const workflow = $(referenceRecreation ? 'recreateReferenceWorkflow' : kind === 'video' ? 'videoWorkflow'
    : kind === 'edit' ? 'editWorkflow' : 'imageWorkflow').value;
  const template = $('llmTemplate').value;
  try {
    const result = await api('prompt-preview', kind === 'describe' ? {
      kind, ...descriptionOptions(), llm_templates: {describe: template},
    } : {
      kind, idea, [workflowField]: workflow, llm_templates: {[kind]: template}, llm_vision_override: replayVision,
      ...modeModels[kind === 'edit' ? 'edit' : mode],
      use_original_prompt: kind === 'video' && originalAnimationSelected(),
      use_negative: $('useNegative').checked, image_instructions: $('imageInstructions').value,
      subjects: subjectNotes(mode === 'describe' ? 'recreateSubjects' : 'createSubjects'),
      must_keep: mode === 'describe' ? $('recreateMustKeep').value.trim() : '',
      video_instructions: $('videoInstructions').value,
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
$('openWorkflowsFolder').onclick = guarded(async () => {
  await api('workflows-folder', {});
  notice('Edits are saved to your copies. Use Replace file to import an edited workflow.');
});

function promptDraftSetup() {
  const direct = mode === 'video';
  const kind = direct ? 'video' : 'image';
  const presets = runPromptPayload();
  return JSON.stringify({mode, workflow: $(direct ? 'videoWorkflow' : 'imageWorkflow').value,
    model: modeModels[mode], vision: replayVision, manual: $('manualPrompt').checked,
    idea: $('idea').value, useOriginal: originalAnimationSelected(), negative: $('useNegative').checked,
    preset: presets[kind + '_prompt_style'], rules: presets[kind + '_prompt_rules'],
    extra: $(kind + 'Instructions').value, subjects: direct ? [] : subjectNotes('createSubjects'),
    template: templateDrafts[kind]});
}

$('writePrompts').onclick=guarded(async()=>{
  const direct = mode === 'video';
  const fromOriginal = originalAnimationSelected();
  const idea = fromOriginal ? '' : $('idea').value.trim();
  const subjects = direct ? [] : subjectNotes('createSubjects');
  if (!idea && !subjects.length && !(direct && (visionEnabled() || resultReference))) throw Error(direct ? 'Describe the starting image and the motion you want.' : 'Describe your idea first.');
  const workflow = workflowFor($(direct ? 'videoWorkflow' : 'imageWorkflow').value);
  if (!workflow) throw Error(direct ? 'Choose a video workflow first.' : 'Choose an image workflow first.');
  const negative = $('useNegative').checked;
  const selectedFile = $('referenceImage').files[0];
  const selectedResult = resultReference;
  const initialSetup = promptDraftSetup();
  const initialRules = runPromptPayload();
  const initialModel = {...modeModels[mode]};
  const initialTemplates = {...templateDrafts};
  const initialVision = replayVision;
  let request;
  if (direct) {
    if (!selectedFile && !selectedResult) throw Error('Choose a starting image first.');
    request = {mode, idea, use_original_prompt: fromOriginal, use_negative: negative, video_workflow: $('videoWorkflow').value,
      video_instructions: $('videoInstructions').value};
    if (selectedResult) Object.assign(request, referenceSelection(selectedResult));
    else if (visionEnabled()) request.reference_image = await referenceData(selectedFile);
  } else {
    request = {idea, subjects, workflow: $('imageWorkflow').value, use_negative: negative, image_instructions: $('imageInstructions').value};
  }
  notice('Writing prompts with your local LLM…');
  const draft = $('promptDraft');
  draft.textContent = '';
  draft.hidden = true;
  let r;
  let received = '';
  try {
    r = await streamApi('prompts', {...initialRules, ...request, ...initialModel, llm_templates: initialTemplates, llm_vision_override: initialVision}, chunk => {
      draft.hidden = false;
      displayStream(draft, received += chunk);
    });
  } finally {
    draft.hidden = true;
    displayStream(draft, '', true);
  }
  if ($('create').hidden || initialSetup !== promptDraftSetup() || (direct && (selectedFile !== $('referenceImage').files[0] || selectedResult !== resultReference))) {
    notice('The setup changed while the prompt was being written. Write it again for the current inputs.');
    return;
  }
  const columns = element('div', undefined, 'prompt-review-grid');
  const originalLabel = element('label', fromOriginal ? 'Original image prompt' : 'Your input');
  const original = element('textarea');
  Object.assign(original, {rows: 7, readOnly: true, value: fromOriginal
    ? resultReferencePrompt || 'The starting image was used as the reference.' : [idea, ...subjects].filter(Boolean).join('\n\n')});
  originalLabel.append(original);
  const draftLabel = element('label', 'Draft prompt');
  const edited = element('textarea');
  Object.assign(edited, {rows: 7, value: r.positive});
  draftLabel.append(edited);
  columns.append(originalLabel, draftLabel);
  const negativeLabel = element('label', 'Negative prompt');
  const editedNegative = element('textarea');
  Object.assign(editedNegative, {rows: 2, value: r.negative});
  const positiveOnly = runPromptPreset(direct ? 'video' : 'image')?.negative_prompt === false;
  negativeLabel.hidden = !workflow.bindings?.negative || (!r.negative && (!negative || positiveOnly));
  negativeLabel.append(editedNegative);
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const useDraft = resultButton('Use draft', () => {
    if (!edited.value.trim()) {
      status.textContent = 'Enter a prompt first.';
      edited.focus();
      return;
    }
    $('positive').value = edited.value;
    $('negative').value = editedNegative.value;
    draftedMessages[direct ? 'video' : 'image'] = r.llm_message || null;
    $('manualPrompt').checked = true;
    $('resultDialog').close();
    syncMode();
    $('positive').focus();
    notice('Draft applied. Generate when you’re ready.');
  }, 'primary');
  showResultDialog('Review draft prompt', columns, negativeLabel, status, useDraft);
  edited.focus();
  notice('Draft ready to review.');
});
for (const [input, field] of [['seed', 'seedControl'], ['recreateSeed', 'recreateSeedField'],
  ['revisionSeed', 'revisionSeedField']]) {
  const label = document.createElement('label');
  label.htmlFor = input + 'Mode';
  label.textContent = 'Seed';
  const picker = document.createElement('select');
  picker.id = input + 'Mode';
  options(picker, [['random', 'Random each run'], ['fixed', 'Fixed seed'], ['workflow', 'Use workflow seed']]);
  const number = document.createElement('input');
  Object.assign(number, {id: input, type: 'text', inputMode: 'numeric', maxLength: 20, hidden: true});
  number.setAttribute('aria-label', 'Fixed seed number');
  picker.onchange = () => { number.hidden = picker.value !== 'fixed'; };
  $(field).append(label, picker, number);
}

function setSeed(input, request = {}) {
  const picker = $(input + 'Mode');
  picker.value = request.seed_mode || (request.seed != null ? 'fixed' : 'random');
  $(input).value = request.seed ?? '';
  picker.onchange();
}

function readSeed(input, field) {
  if ($(field).hidden) return {};
  const seed_mode = $(input + 'Mode').value;
  if (seed_mode !== 'fixed') return {seed_mode};
  const seed = $(input).value.trim();
  if (!/^[0-9]{1,20}$/.test(seed) || BigInt(seed) > 18446744073709551615n) {
    $(input).focus();
    throw Error('Enter a fixed seed from 0 to 18446744073709551615.');
  }
  return {seed, seed_mode};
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
  const fromOriginal = originalAnimationSelected();
  const p = {mode, idea: fromOriginal ? '' : $('idea').value.trim(), use_original_prompt: fromOriginal,
    positive: manual ? $('positive').value : '', negative: $('negative').value, use_negative: $('useNegative').checked,
    image_instructions: $('imageInstructions').value, video_instructions: $('videoInstructions').value};
  if (manual) requireInput(p.positive.trim(), 'positive', 'Enter the model prompt first.');
  else {
    p.subjects = mode === 'video' ? [] : subjectNotes('createSubjects');
    requireInput(p.idea || p.subjects.length || (mode === 'video' && (visionEnabled() || resultReference)), 'idea', 'Describe what you want first.');
  }
  if ((!manual || mode === 'chain') && connectionResults && connectionResults.LLM !== 'Connected' && !hasModelOverride(mode)) {
    $('setupChecklist').open = true;
    throw Error(mode === 'chain' ? 'Connect your LLM so it can write the motion prompt.'
      : 'Connect your LLM, or choose Use prompt as written.');
  }
  if (mode !== 'video') p.workflow = $('imageWorkflow').value;
  if (mode !== 'image') p.video_workflow = $('videoWorkflow').value;
  if (mode === 'video') {
    if (resultReference) Object.assign(p, referenceSelection(resultReference));
    else p.reference_image = await referenceData();
  }
  Object.assign(p, readSeed('seed', 'seedControl'));
  if (manual) p.drafted_llm_message = draftedMessages[mode === 'video' ? 'video' : 'image'];
  notice('Checking the ComfyUI workflow…');
  await api('generate', {...p, ...modeModels[mode], stream: true, llm_templates: {...templateDrafts}, llm_vision_override: replayVision});
  notice('Generation submitted. Follow it in Queue.');
  await poll();
});
function setResultReference(source, url = '', originalPrompt = '') {
  resultReference = source;
  resultReferencePrompt = originalPrompt.trim();
  useOriginalPrompt = false;
  draftedMessages.video = null;
  $('referenceUpload').hidden = Boolean(source);
  $('referenceFromResult').hidden = !source;
  $('referenceImage').value = '';
  $('referenceFileName').textContent = 'PNG, JPEG, or WebP · Up to 10 MB';
  const preview = $('referencePreview');
  preview.hidden = !source;
  if (source) preview.src = url;
  else preview.removeAttribute('src');
  updateAnimationPromptChoice();
  renderSetup();
}
function animateResult(job, asset, index, url) {
  openTab('create');
  switchMode('video');
  setResultReference({job: job.id, asset: index}, url,
    asset.prompt_context || job.image_prompt || job.description || job.request?.positive || '');
  $('idea').value = $('positive').value = $('negative').value = '';
  $('manualPrompt').checked = false;
  syncMode();
  $(resultReferencePrompt ? 'useOriginalPrompt' : 'idea').focus();
}
function reviseResult(source, url) {
  revisionSource = source;
  $('revisionPreview').src = url;
  $('revisionPreview').hidden = false;
  $('revisionFeedback').value = '';
  $('revisionOptions').open = false;
  $('manualRevision').checked = false;
  $('revisionModelPrompt').value = '';
  $('revisionPromptField').hidden = true;
  savedRevisionMask = '';
  setRevisionMask(null);
  setSeed('revisionSeed');
  $('revisionPanel').hidden = false;
  renderSetup();
  $('revisionTitle').focus();
}
function setRevisionMask(mask) {
  revisionMask = mask;
  const active = Boolean(mask || savedRevisionMask);
  $('drawRevisionMask').textContent = active ? 'Edit mask' : 'Paint edit area';
  $('clearRevisionMask').hidden = !active;
  $('revisionMaskStatus').textContent = active ? 'Mask ready' : '';
}
$('drawRevisionMask').onclick = guarded(() => openRevisionMask($('revisionPreview').src, revisionMask, savedRevisionMask));
$('clearRevisionMask').onclick = () => {
  savedRevisionMask = '';
  setRevisionMask(null);
};
$('manualRevision').onchange = () => {
  const manual = $('manualRevision').checked;
  if (manual) $('revisionOptions').open = true;
  $('revisionPromptField').hidden = !manual;
  if (manual && !$('revisionModelPrompt').value) $('revisionModelPrompt').value = $('revisionFeedback').value;
};
$('generateRevision').onclick = guarded(async () => {
  if (!revisionSource) throw Error('Choose an image to revise first.');
  requireInput($('editWorkflow').value, $('addEditWorkflow').hidden ? 'editWorkflow' : 'addEditWorkflow',
    'Add or select an image edit workflow first.');
  const feedback = $('revisionFeedback').value.trim();
  const manual = $('manualRevision').checked;
  const exact = manual ? $('revisionModelPrompt').value.trim() : '';
  if (manual) requireInput(exact, 'revisionModelPrompt', 'Enter an edit prompt.');
  else requireInput(feedback, 'revisionFeedback', 'Describe what should change first.');
  if (!manual && connectionResults && connectionResults.LLM !== 'Connected' && !hasModelOverride('edit')) {
    throw Error('Connect your LLM or choose Use an exact edit prompt.');
  }
  const mask = {};
  if ((revisionMask || savedRevisionMask) && workflowFor($('editWorkflow').value)?.bindings?.mask) {
    mask.mask_mode = 'upload';
    if (revisionMask) mask.mask_image = await referenceData(revisionMask);
  }
  notice('Checking the ComfyUI workflow…');
  await api('generate', {mode: 'edit', ...referenceSelection(revisionSource), edit_workflow: $('editWorkflow').value,
    idea: feedback, positive: exact, stream: true, llm_templates: {...templateDrafts}, ...modeModels.edit,
    ...mask, ...readSeed('revisionSeed', 'revisionSeedField'), llm_vision_override: replayVision});
  notice('Revision submitted. Follow it in Queue.');
  await poll();
});
function addImageFallback(container, media, link, actions, url) {
  const unavailable = 'This image could not be loaded. Retry after checking that the output file is available.';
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

function restorePromptPresets(request) {
  for (const kind of ['image', 'video']) {
    const fromResult = request[kind + '_prompt_style'];
    runPromptStyles[kind] = {id: fromResult || 'general', rules: request[kind + '_prompt_rules']};
  }
  refreshRunPromptPickers();
}

async function restoreResult(job) {
  const restored = await api('result-setup', {job: job.id});
  const request = restored.request;
  if (request.mode === 'pipeline') {
    await loadPipelineResult(job.id, restored);
    return;
  }
  restorePromptPresets(request);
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
  savedRevisionMask = '';
  setRevisionMask(null);
  setResultReference(null);
  $('describeImage').value = '';
  $('describeImage').onchange();
  $('recreateMethod').value = request.recreate_method || 'text';
  $('describeStyle').value = request.realistic_description ? 'realistic' : 'detailed';
  $('describeNotes').value = request.description_notes || '';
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
    ['videoInstructions', 'video_instructions']]) $(id).value = request.mode === 'edit' ? '' : request[field] ?? '';
  setSeed('seed', request);
  setSeed('recreateSeed', request);
  $('manualPrompt').checked = request.mode !== 'edit' && Boolean(request.positive);
  if (typeof restoreWorkflowOverrides === 'function') restoreWorkflowOverrides(request);
  $('useNegative').checked = request.use_negative !== false;
  const hasSource = Boolean(sourceUrl) && !problems.includes('Choose the original image again.');
  if (request.mode === 'recreate' && restored.saved_input && hasSource) {
    describeReplay = job.id;
    showDescribePhoto(sourceUrl, 'Original photo from this result');
    $('imageDescription').value = request.description_override || '';
    $('descriptionResult').hidden = !$('imageDescription').value;
    $('recreateMustKeep').value = request.must_keep || '';
    $('recreateExact').checked = request.recreate_exact === true;
    $('recreateExact').onchange();
    setSubjectNotes('recreateSubjects', request.subjects || []);
    savedGuides = restored.guides || [];
    for (const key of guideKeys) $(key + 'Mode').value = request[key + '_mode'] || '';
    updateDescriptionActions();
  } else if (request.mode === 'video' && hasSource) {
    setResultReference(source, sourceUrl, restored.reference_prompt);
    useOriginalPrompt = Boolean(request.use_original_prompt);
  } else if (request.mode === 'edit') {
    if (hasSource) reviseResult(source, sourceUrl);
    else {
      $('revisionPreview').hidden = true;
      $('revisionPanel').hidden = false;
    }
    $('revisionFeedback').value = request.idea || '';
    $('revisionModelPrompt').value = restored.revision_prompt || request.positive || '';
    $('manualRevision').checked = Boolean($('revisionModelPrompt').value);
    $('manualRevision').onchange();
    setSeed('revisionSeed', request);
    savedRevisionMask = restored.guides?.includes('mask') && restored.saved_input ? guideUrl(job.id, 'mask') : '';
    setRevisionMask(null);
  }
  setSubjectNotes('createSubjects', ['image', 'chain'].includes(request.mode) ? request.subjects || [] : []);
  draftedMessages[request.mode === 'video' ? 'video' : 'image'] = request.drafted_llm_message || null;
  syncMode();
  const control = $(request.mode === 'edit' ? ($('manualRevision').checked ? 'revisionModelPrompt' : 'revisionFeedback')
    : createMode === 'describe' ? 'describeImage'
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

function renderPipelineStep(panel, entry, data, job, picker) {
  const names = {text_a: 'First description', text_b: 'Second description', text: 'Text', notes: 'Must-keep details',
    rules: 'Instructions', image: 'Image', prompt: 'Image prompt', motion: 'Motion prompt', description: 'Scene description',
    video: 'Video', value: 'Result', negative: 'Negative prompt', image_instructions: 'Image instructions',
    video_instructions: 'Motion instructions'};
  const columns = element('div', undefined, 'prompt-review-grid pipeline-step-review');
  for (const [title, ports] of [['Received', entry.inputs], ['Produced', entry.outputs]]) {
    const section = element('section');
    section.append(element('h3', title));
    for (const [port, value] of Object.entries(ports)) {
      const field = element('div', undefined, 'input-field');
      field.append(element('strong', names[port] || port));
      if (value.from) {
        const source = data.pipeline_steps[value.from]?.label || value.from;
        field.append(element('p', `From ${source} · ${names[value.port] || value.port}`, 'hint'));
      }
      if (typeof value.text === 'string') field.append(element('pre', value.text || '(empty)'));
      else if (value.input || value.asset !== undefined) {
        const video = (value.port || port) === 'video';
        const media = element(video ? 'video' : 'img');
        media.src = value.input ? `/api/pipeline-image/${job.id}/${value.input}` : resultMediaUrl(job.id, value.asset);
        if (video) Object.assign(media, {controls: true, preload: 'metadata'});
        else media.alt = 'Image at this step';
        media.onerror = () => media.replaceWith(element('p', 'Preview unavailable.', 'hint'));
        field.append(media);
      } else field.append(element('p', 'Preview unavailable.', 'hint'));
      section.append(field);
    }
    if (!Object.keys(ports).length) section.append(element('p', title === 'Produced' ? 'No output recorded.' : 'No connected input.', 'hint'));
    columns.append(section);
  }
  panel.append(columns);
  const requests = element('div', undefined, 'row');
  data.requests.forEach((request, index) => {
    if (request.node === entry.node) requests.append(resultButton(`View ${request.kind === 'llm' ? 'LLM' : 'ComfyUI'} request`, () => {
      picker.value = String(index + 1);
      picker.onchange();
      picker.focus();
    }, 'llm-editor-link'));
  });
  if (requests.childElementCount) panel.append(requests);
}

function renderInputViewer(viewer, data, job, localImage, selected = '') {
  const entries = [{kind: 'source', label: 'Your input', payload: data.request}, ...data.requests];
  const label = element('label', 'Step');
  const picker = element('select');
  const panel = element('div', undefined, 'input-step');
  const names = {source: 'Your input', llm: 'LLM', upload: 'ComfyUI image upload', comfy: 'ComfyUI workflow'};
  label.append(picker);
  const choices = entries.map((entry, index) => {
    const prefix = job?.pipeline_records?.[entry.node]?.label;
    const detail = entry.kind === 'llm' ? entry.label : entry.model;
    const name = index ? [prefix, names[entry.kind], detail].filter(Boolean).join(' · ') : 'Your input';
    return [String(index), index ? `${index}. ${name}` : name];
  });
  options(picker, choices.slice(0, 1));
  const nodes = Object.entries(data.pipeline_steps || {});
  if (nodes.length) {
    const group = element('optgroup');
    group.label = 'Pipeline steps';
    for (const [node, step] of nodes) {
      group.append(new Option(step.label, String(entries.length)));
      entries.push({kind: 'node', node, ...step});
    }
    picker.append(group);
  }
  if (choices.length > 1) {
    const group = element('optgroup');
    group.label = 'Requests sent';
    for (const [id, name] of choices.slice(1)) group.append(new Option(name, id));
    picker.append(group);
  }
  if (selected && entries[selected]) picker.value = selected;
  label.hidden = entries.length < 2;
  picker.onchange = () => {
    viewer.dataset.step = picker.value;
    const entry = entries[Number(picker.value)];
    const payload = entry.payload || {};
    panel.replaceChildren();
    if (entry.kind === 'node') {
      renderPipelineStep(panel, entry, data, job, picker);
      return;
    }

    const fields = [];
    if (entry.kind === 'llm') {
      if (payload.prompt !== undefined) fields.push(['Prompt sent', payload.prompt]);
      const roles = {system: 'System instructions', user: 'User message', assistant: 'Assistant message', developer: 'Developer instructions'};
      for (const message of payload.messages || []) {
        const content = typeof message.content === 'string' ? message.content
          : Array.isArray(message.content) ? message.content.filter(part => part.type === 'text').map(part => part.text).join('\n') : '';
        if (content) fields.push([roles[message.role] || message.role, content]);
      }
    } else if (entry.kind === 'source') {
      for (const [key, name] of [['idea', 'Your idea'], ['positive', 'Exact prompt'], ['negative', 'Negative prompt'],
        ['description_override', 'Image description'], ['description_notes', 'Extra notes for the vision model'],
        ['image_prompt_rules', 'Image prompt instructions'], ['video_prompt_rules', 'Video prompt instructions'],
        ['image_instructions', 'Extra image instructions'], ['video_instructions', 'Extra motion instructions'],
        ['must_keep', 'Details to keep'], ['subjects', 'Subject notes']]) {
        if (payload[key]?.length) fields.push([name, payload[key]]);
      }
      for (const node of payload.graph?.nodes || []) {
        for (const [key, name] of [['text', 'Text'], ['notes', 'Notes'], ['rules', 'Instructions']]) {
          if (node[key]) fields.push([`${node.label || node.id} · ${name}`, node[key]]);
        }
      }
    } else if (entry.kind === 'comfy') {
      const mappedNames = {positive: 'Positive prompt', negative: 'Negative prompt', image: 'Starting image filename',
        mask: 'Mask filename', pose: 'Pose reference filename', depth: 'Depth reference filename', seed: 'Seed'};
      for (const [key, value] of Object.entries(entry.mapped || {})) fields.push([mappedNames[key] || key, value]);
    }
    if (entry.route) panel.append(element('p', [entry.model, `POST ${entry.route}`].filter(Boolean).join(' · '), 'hint input-route'));
    if (entry.attachment) {
      const file = entry.attachment.file;
      const url = file && job ? `/api/input-image/${job.id}/${file}` : localImage;
      const figure = element('figure', undefined, 'input-attachment');
      const format = entry.attachment.mime?.split('/')[1]?.toUpperCase();
      const title = format ? `Attached image · ${format}` : 'Attached image';
      if (url) {
        const photo = element('img');
        photo.src = url;
        photo.alt = 'Image sent with this request';
        photo.onerror = () => photo.replaceWith(element('p', 'Image preview unavailable.', 'hint'));
        figure.append(photo);
      } else figure.append(element('p', 'Image preview unavailable for this request.', 'hint'));
      figure.append(element('figcaption', title));
      panel.append(figure);
    }
    if (entry.close_up) {
      const figure = element('figure', undefined, 'input-attachment');
      if (entry.close_up.preview) {
        const photo = element('img');
        photo.src = entry.close_up.preview;
        photo.alt = 'Close-up sent with this request';
        figure.append(photo);
      }
      figure.append(element('figcaption', 'Attached close-up'));
      panel.append(figure);
    }
    for (const [name, value] of fields) {
      const section = element('section', undefined, 'input-field');
      const text = Array.isArray(value) ? value.join('\n') : String(value ?? '');
      if (!text && entry.kind !== 'comfy') continue;
      section.append(element('h3', name), element('pre', text || '(empty)'));
      panel.append(section);
    }
    if (!fields.length && entry.kind === 'source' && !data.requests.length) {
      panel.append(element('p', 'The request details will appear as each step sends its inputs.', 'hint'));
    }
    const raw = element('details', undefined, 'input-json');
    const rawText = element('pre', entry.json || JSON.stringify(payload, null, 2), 'prompt-preview');
    rawText.tabIndex = 0;
    raw.append(element('summary', entry.kind === 'source' ? 'All submitted settings' : 'Request data'), rawText);
    panel.append(raw);
  };
  viewer.replaceChildren(label, panel);
  if (data.legacy) viewer.prepend(element('p', 'This older result has a partial record of what was sent.', 'hint'));
  picker.onchange();
}

function openGenerationInputs(job) {
  const viewer = element('div', undefined, 'input-viewer');
  const status = element('p', '', 'hint');
  status.setAttribute('role', 'status');
  const refresh = resultButton('Refresh', async () => {
    refresh.disabled = true;
    status.textContent = 'Loading inputs…';
    try {
      const inputs = await api('result-inputs', {job: job.id});
      renderInputViewer(viewer, inputs, job, '', viewer.dataset.step);
      status.textContent = '';
    } catch (error) {
      status.textContent = error.message;
    } finally {
      refresh.disabled = false;
    }
  });
  refresh.hidden = !['queued', 'running'].includes(job.state);
  showResultDialog('Generation inputs', viewer, refresh, status);
  refresh.onclick();
}

$('descriptionInputs').onclick = () => {
  if (!lastDescriptionInputs) return;
  const viewer = element('div', undefined, 'input-viewer');
  renderInputViewer(viewer, lastDescriptionInputs, null, $('describePreview').src, '1');
  showResultDialog('Description inputs', viewer);
};

function openResultWorkflow(job) {
  const hint = document.createElement('p');
  hint.textContent = 'Download the workflow JSON, then drag it onto the ComfyUI canvas to load it.';
  const actions = document.createElement('div');
  actions.className = 'editor-actions';
  const status = document.createElement('p');
  status.className = 'hint';
  status.setAttribute('role', 'status');
  const choices = document.createElement('select');
  const label = document.createElement('label');
  label.textContent = 'Workflow stage';
  label.append(choices);
  const download = document.createElement('a');
  download.textContent = 'Download workflow JSON';
  download.className = 'secondary-link';
  download.hidden = true;
  const open = document.createElement('a');
  open.textContent = 'Open ComfyUI in a new tab';
  open.className = 'secondary-link';
  open.target = '_blank';
  open.rel = 'noopener';
  function setAddress(value) {
    open.hidden = true;
    try {
      const address = new URL(value);
      if (['http:', 'https:'].includes(address.protocol)) {
        open.href = address.href;
        open.hidden = false;
      }
    } catch {}
  }
  setAddress(job.comfy_url || config.comfy_url);
  const stages = job.comfy_stages?.length ? job.comfy_stages : ['history'];
  const names = {workflow: 'Image workflow', video_workflow: 'Video workflow', edit_workflow: 'Image-to-image workflow',
    history: 'Workflow from ComfyUI history'};
  for (const stage of stages) {
    const [node, field] = stage.split('.');
    const stageLabel = field ? `${job.pipeline_records?.[node]?.label || 'Node'} · ${names[field] || 'Workflow'}`
      : names[stage] || 'Workflow';
    choices.add(new Option(stageLabel, stage));
  }
  label.hidden = stages.length === 1;
  actions.append(open, download);
  const dialog = $('resultDialog');
  let objectUrl;
  let requestId = 0;
  function releaseDownload() {
    download.hidden = true;
    download.removeAttribute('href');
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
  }
  dialog.addEventListener('close', () => {
    requestId++;
    releaseDownload();
  }, {once: true});
  async function loadStage() {
    const id = ++requestId;
    const stage = choices.value;
    releaseDownload();
    status.textContent = 'Looking up the submitted workflow…';
    try {
      const workflow = await api('result-workflow', {job: job.id, stage});
      if (id !== requestId || !dialog.open) return;
      setAddress(workflow.comfy_url);
      objectUrl = URL.createObjectURL(new Blob([JSON.stringify(workflow.graph, null, 2)], {type: 'application/json'}));
      download.href = objectUrl;
      download.download = `gentool-${job.id}-${stage.replace('_workflow', '')}.json`;
      download.hidden = false;
      status.textContent = open.hidden ? 'Set a valid ComfyUI URL in Settings to open the editor from GenTool.' : '';
    } catch (error) {
      if (id === requestId && dialog.open) status.textContent = 'Could not retrieve the workflow. ' + error.message;
    }
  }
  choices.onchange = loadStage;
  showResultDialog('Open in ComfyUI', hint, label, actions, status);
  loadStage();
}

function confirmDeleteResult(job) {
  confirmDeleteResults([job]);
}

function confirmDeleteResults(jobs, deleted) {
  const plural = jobs.length > 1;
  const hint = document.createElement('p');
  hint.textContent = plural ? `Permanently delete ${jobs.length} results, including all generated files and saved references from each run?`
    : 'Delete this result, its saved reference, and its generated files from this PC? This cannot be undone.';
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
  settings.hidden = !jobs.some(job => job.assets?.some(asset => !(asset.type === 'temp' ? config.comfy_temp_dir : config.comfy_output_dir)));
  actions.append(resultButton('Cancel', () => $('resultDialog').close()),
    resultButton('Permanently delete', guarded(async () => {
      try {
        await api('delete-results', {jobs: jobs.map(job => job.id), confirmed: true});
        for (const {id: jobId} of jobs) {
          for (const id of Object.keys(archivedProfiles)) if (id.startsWith('result:' + jobId + ':')) delete archivedProfiles[id];
          if (describeReplay === jobId) $('describeImage').onchange();
          if (resultReference?.archive === jobId || resultReference?.job === jobId) setResultReference(null);
          if (revisionSource?.archive === jobId || revisionSource?.job === jobId) $('cancelRevision').click();
        }
        refresh();
        $('resultDialog').close();
        await poll();
        deleted?.();
        notice(plural ? `${jobs.length} results permanently deleted.` : 'Result permanently deleted.');
      } catch (error) {
        status.textContent = error.message;
      }
    }), 'danger'), settings);
  showResultDialog(plural ? 'Delete selected results?' : 'Delete result?', hint, actions, status);
}

function resultPrompts(job) {
  if (job.request?.mode === 'pipeline') {
    const records = Object.entries(job.pipeline_records || {}).map(([key, record]) => [
      'pipeline-step-' + key, record.label, [
        record.description && 'Description\n' + record.description,
        record.revision_original_prompt && 'Original prompt\n' + record.revision_original_prompt,
        record.revision_edit_request && 'User edit request\n' + record.revision_edit_request,
        record.revision_prompt && `New prompt · ${wordCountLabel(record.revision_prompt)}\n${record.revision_prompt}`,
        !record.revision_prompt && record.image_prompt &&
          `Image prompt · ${wordCountLabel(record.image_prompt)}\n${record.image_prompt}`,
        record.image_negative && 'Negative prompt\n' + record.image_negative,
        record.video_prompts?.positive &&
          `Video prompt · ${wordCountLabel(record.video_prompts.positive)}\n${record.video_prompts.positive}`,
        record.video_prompts?.negative && 'Video negative prompt\n' + record.video_prompts.negative,
        record.description_prompt && 'Vision instructions\n' + record.description_prompt,
        record.combine_prompt && 'Consolidation instructions\n' + record.combine_prompt,
        record.video_llm_message?.text && 'Message to video LLM\n' + record.video_llm_message.text,
      ].filter(Boolean).join('\n\n')
    ]);
    const outputs = (job.pipeline_outputs || []).filter(output => output.text)
      .map((output, i) => ['output-' + i, output.label, output.text]);
    return [...outputs, ...records].filter(([, , text]) => text);
  }
  const request = job.request || {};
  if (request.mode === 'edit') return [
    ['revision-original', 'Original prompt', job.revision_original_prompt || 'No original prompt was saved.'],
    ['revision-request', 'User edit request', job.revision_edit_request || request.idea || 'No edit request was saved.'],
    ['revision-new', 'New prompt', job.revision_prompt || request.positive || 'No new prompt was saved.'],
  ];
  const videoOnly = request.mode === 'video' ||
    (!request.mode && !request.workflow && !job.image_prompt && Boolean(job.video_prompts));
  const image = videoOnly ? '' : (job.revision_prompt || job.image_prompt || request.positive || '').trim();
  const video = (job.video_prompts?.positive || (videoOnly ? request.positive : '') || '').trim();
  const idea = (request.idea || '').trim();
  return [
    ['image', request.mode === 'recreate' && !job.description ? 'Image description' : 'Image prompt', image, job.image_negative],
    ['video', 'Video prompt', video, job.video_prompts?.negative],
    ['idea', 'Your idea', idea],
    ['description', 'Image description', job.description],
    ['subjects', 'Subject notes', request.subjects?.join('\n\n')],
    ['must-keep', 'Details to keep', request.must_keep],
    ['description-instructions', 'Vision model instructions', job.description_prompt],
    ['video-message', 'Message to video LLM', job.video_llm_message?.text],
  ].filter(([, , value]) => value);
}

function resultProfileRows(job) {
  const request = job.request || {};
  const rows = [];
  const workflows = {workflow: 'ComfyUI image workflow', edit_workflow: 'ComfyUI image-to-image workflow',
    video_workflow: 'ComfyUI video workflow'};
  for (const [key, label] of Object.entries(workflows)) {
    if (job.workflow_names?.[key]) rows.push([label, job.workflow_names[key]]);
    else if (workflowFor(request[key])?.name) rows.push([label + ' (current name)', workflowFor(request[key]).name]);
  }
  for (const [stage, seeds] of Object.entries(job.render_seeds || {})) {
    const node = job.pipeline_records?.[stage.split('.')[0]]?.label;
    const type = stage.endsWith('video_workflow') ? 'Video' : 'Image';
    rows.push([(node ? node + ' · ' : '') + type + ' seed', seeds.join(', ')]);
  }
  if (!job.render_seeds && Number.isInteger(request.seed)) rows.push(['Requested seed', request.seed]);
  for (const [stage, ratios] of Object.entries(job.render_aspect_ratios || {})) {
    const node = job.pipeline_records?.[stage.split('.')[0]]?.label;
    const type = stage.endsWith('video_workflow') ? 'Video' : 'Image';
    rows.push([(node ? node + ' · ' : '') + type + ' aspect ratio', ratios.join(', ')]);
  }
  for (const [stage, models] of Object.entries(job.render_models || {})) {
    const node = job.pipeline_records?.[stage.split('.')[0]]?.label;
    const type = stage.endsWith('video_workflow') ? 'Video' : 'Image';
    for (const model of models) rows.push([(node ? node + ' · ' : '') + type + ' · ' + model.label, model.current]);
  }
  for (const [stage, stack] of Object.entries(job.render_loras || {})) {
    const node = job.pipeline_records?.[stage.split('.')[0]]?.label;
    const label = stage.endsWith('video_workflow') ? 'Video LoRAs' : 'Image LoRAs';
    rows.push([node ? node + ' · ' + label : label, stack.length
      ? stack.map(item => item.lora_name + ' · Model ' + item.strength_model +
        (item.strength_clip == null ? '' : ' · CLIP ' + item.strength_clip)).join('\n')
      : 'None']);
  }
  const addModels = (record, prefix = '') => {
    for (const [label, value] of [['Image LLM', record.image_llm_message?.profile],
      ['Vision LLM', record.description_llm_profile], ['Combine LLM', record.combine_llm_profile],
      ['Video LLM', record.video_llm_message?.profile]]) {
      if (value) rows.push([prefix + label, value]);
    }
  };
  addModels(job);
  for (const record of Object.values(job.pipeline_records || {})) {
    for (const workflow of record.workflows || []) rows.push([record.label + ' · ComfyUI workflow', workflow]);
    addModels(record, record.label + ' · ');
  }
  if (!job.image_llm_message && !job.video_llm_message && !job.description_llm_profile) {
    for (const [key, label] of [['model_profile', 'LLM profile'], ['text_model', 'Text LLM profile'], ['vision_model', 'Vision LLM profile']]) {
      const id = request[key];
      if (id) rows.push([label + ' selected', config?.model_profiles?.[id]?.name || 'Saved profile unavailable']);
      if (key === 'model_profile' && id) break;
    }
  }
  return rows;
}

function renderResultPrompts(job, previous, namespace = 'result') {
  const prompts = resultPrompts(job);
  const profiles = resultProfileRows(job);
  if (profiles.length) prompts.push(['profiles', 'Profiles & workflows', '']);
  if (!prompts.length) return null;
  const details = document.createElement('details');
  details.className = 'job-prompts';
  details.dataset.job = job.id;
  details.open = previous?.open ?? (job.state === 'running');
  const summary = document.createElement('summary');
  summary.textContent = 'Metadata';
  const tablist = document.createElement('div');
  tablist.className = 'result-prompt-tabs';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', 'Result metadata');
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
    if (key === 'profiles') {
      const list = element('dl', undefined, 'gallery-meta');
      for (const [name, detail] of profiles) list.append(element('dt', name), element('dd', detail));
      panel.append(list);
    } else {
      if (key === 'image' || key === 'video') panel.append(element('p', wordCountLabel(value), 'hint prompt-word-count'));
      if (key === 'video-message' && job.video_llm_message.image_attached) {
        panel.append(element('p', 'The starting image was attached to this message.', 'hint'));
      }
      panel.append(element('p', value));
      if (key === 'image' && resultMode(job) !== 'edit' && typeof applyImagePrompt === 'function') {
        const actions = element('div', undefined, 'job-frame-toolbar');
        actions.append(resultButton('Use this prompt', () => applyImagePrompt(value, negative, job)),
          resultButton('Ask the LLM', () => openPromptAssistant(value, job.request?.workflow)),
          resultButton('Remix prompt', () => openPromptAssistant(value, job.request?.workflow, 'remix')));
        panel.append(actions);
      }
    }
    if (negative) {
      const omitted = document.createElement('p');
      const heading = document.createElement('strong');
      heading.textContent = 'Negative prompt · ' + wordCountLabel(negative);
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
  const initialTab = previous?.tab || (job.request?.use_original_prompt && job.state === 'running' ? 'video-message'
    : job.state === 'running' && job.description ? 'description' : '');
  select(Math.max(0, entries.findIndex(item => item.key === initialTab)));
  return details;
}

function renderLiveJob(running) {
  const wrap = $('generationProgressWrap');
  const progress = $('generationProgress');
  const fill = $('generationProgressFill');
  const draft = $('generationDraft');
  const cancel = $('cancelGeneration');
  wrap.hidden = !running;
  draft.hidden = !running?.live_text;
  const text = running?.live_text || '';
  displayStream(draft, text, !running);
  if (running) {
    $('generationInputs').onclick = () => openGenerationInputs(running);
    cancel.disabled = Boolean(running.cancel_requested);
    cancel.onclick = queueAction(running, 'cancel');
    const stage = progressForMessage(running.message, running.state);
    const label = running.cancel_requested ? 'Cancelling generation…' :
      running.pipeline_total ? `Step ${running.pipeline_step} of ${running.pipeline_total} · ${running.message}` : stage.label;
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
    if (job.state === 'queued') return;
    if (job.state === 'running' && !job.assets?.length && !resultPrompts(job).length) return;
    const card = document.createElement('article');
    card.className = 'job-card';

    if (job.state === 'error' || job.state === 'cancelled') {
      const error = document.createElement('p');
      error.className = job.state === 'cancelled' ? 'hint' : 'job-error';
      error.textContent = job.message || 'Generation failed.';
      card.append(error);
    }

    const mediaWrap = document.createElement('div');
    mediaWrap.className = 'job-media-wrap';
    const assets = job.assets || [];
    const videoResult = resultMode(job) === 'video' && assets.some(asset => /\.(mp4|webm|mov)$/i.test(asset.filename));
    const otherPreviews = element('details', undefined, 'other-workflow-previews');
    const otherMedia = element('div', undefined, 'job-media-wrap');
    otherPreviews.append(element('summary', 'Other workflow previews'), otherMedia);
    const canCompare = Boolean(['recreate', 'edit'].includes(resultMode(job)) && job.original_suffix &&
      assets.some(asset => /\.(png|jpe?g|webp|bmp|gif)$/i.test(asset.filename)));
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
      if (isVideo && job.original_suffix) {
        const sourceButton = resultButton('View source image', () => openLightbox([
          {url: originalUrl(job.id), isVideo: false, alt: 'Source image', label: 'Source image'},
        ], 0));
        toolbar.append(sourceButton);
      }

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
        animate.onclick = () => animateResult(job, asset, index, url);
        toolbar.append(revise, animate, resultButton('Ask about this photo', () => askAboutResult(job, index, url)));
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
      } else if (isVideo && job.original_suffix) {
        const pair = element('div', undefined, 'video-with-source');
        const source = element('figure', undefined, 'video-source');
        const thumb = element('img');
        thumb.src = originalUrl(job.id);
        thumb.alt = 'Source image';
        thumb.loading = 'lazy';
        thumb.onerror = () => { source.hidden = true; };
        source.append(element('figcaption', 'Source image'), thumb);
        pair.append(frame, source);
        mediaWrap.append(pair);
      } else if (videoResult && isImage) {
        otherMedia.append(frame);
      } else {
        mediaWrap.append(frame);
      }
    });
    if (mediaWrap.childElementCount) card.append(mediaWrap);
    if (otherMedia.childElementCount) card.append(otherPreviews);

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
      actions.append(resultButton('View inputs', () => openGenerationInputs(job)));
      if (job.comfy_stages?.length || job.prompt_id) actions.append(resultButton('Open in ComfyUI', () => openResultWorkflow(job)));
      if (job.can_retry && typeof queueAction === 'function') actions.append(resultButton('Retry', queueAction(job, 'retry')));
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
    promptTasks = state.prompt_tasks;
    refreshRunPromptPickers();
    token = state.token;
    fillSettings();
    refresh();
    syncMode();
    fetch('/prompt-presets.json')
      .then(response => response.ok ? response.json() : [])
      .then(presets => { promptPresets = presets; refreshRunPromptPickers(); renderSetup(); })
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
