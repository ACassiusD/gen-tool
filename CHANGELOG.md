# Changelog

## 0.9.10

- Add a saved Pipeline Builder example that combines two vision descriptions and sends the resulting prompt and original image to Image to Image.

## 0.9.9

- Add Linux command-line export help inside the Kobold config import dialog.

## 0.9.8

- Label the default KoboldCpp option as the model already running in KoboldCpp.

## 0.9.7

- Show the saved LLM profile name or the LLM connection from Settings directly in the default picker.

## 0.9.6

- Rename LLM profile controls and use dialogs for profile setup, JSON imports, and saving prompt presets.

## 0.9.5

- Import KoboldCpp configs and choose one model profile for text and vision in Create, Workflows, and Pipeline Builder.

## 0.9.4

- Add optional must-keep details to Image input and prioritize them when combining vision descriptions.

## 0.9.3

- Show selected and inherited model profiles on pipeline node cards.

## 0.9.2

- Add compact KoboldCpp setup help beside the model profile controls.

## 0.9.1

- Add text and vision model profiles for workflows and pipeline nodes, including KoboldCpp Router Mode.
- Add a Combine descriptions node, a Scene description input for Image to Video, and a two-model example.

## 0.9.0

- Add a searchable Gallery for generated images and videos, with prompts, workflow details, and result actions.
- Add the beta Pipeline Builder for connecting GenTool steps with typed ports and running them in dependency order.
- Save and share pipeline definitions, restore completed runs, and inspect progress and outputs per node.

## 0.8.6

- Simplify Create, workflows, and settings with grouped controls, clearer primary actions, and a compact creation-mode selector.
- Improve small-screen layouts and visible keyboard focus. Keep setup details collapsed when the required services are connected.

## 0.8.5

- Keep Workflow type visible before and after import, and label Image to image explicitly.

## 0.8.4

- Label results by creation mode and restore saved inputs, workflow presets, and seeds.
- Read finished prompts while ComfyUI runs, and view or edit the exact vision instructions from Describe & Recreate.
- Open ComfyUI and download the submitted graph for each generation stage.
- Permanently delete results and their files from configured local ComfyUI folders.
- Choose whether recreation uses the description alone or uses the original as a reference.

## 0.8.3

- Improve the default Describe & Recreate instructions for visible adult details, partial occlusion, and anatomical specificity.

## 0.8.2

- Use the shared Text to Image pipeline for Recreate, with an optional real-world description and a side-by-side comparison.
- Preview and edit LLM messages in Create, with per-session drafts and saved defaults.
- Stream LLM text on supported servers and animate generation progress.
- Simplify Results, improve the full-screen viewer, and add a button for opening local image copies.

## 0.8.1

- Give Describe & Recreate a systematic frame scan and clearer guidance for visible spatial relationships, physical contact, and uncertain details.

## 0.8.0

- Add Describe & Recreate in Create. Use a vision-capable LLM to get a detailed image description or send it to a selected text-to-image workflow in one action.

## 0.7.10

- Show recognized negative prompt inputs in the main text-to-image workflow setup.

## 0.7.9

- Show recognized negative prompt inputs in the main video workflow setup. Keep manual mapping available for custom graphs.

## 0.7.8

- Show an Add video workflow button directly in Create when no video workflow is saved. Select the only available workflow automatically and label saved workflows by type.

## 0.7.7

- Add prompt length targets to all built-in presets, including separate shot, soundscape, and music guidance for MiniMax H3.
- Give the LLM a concise default when a workflow has no length guidance. Refresh unchanged built-in rules saved in 0.7.5 and 0.7.6.

## 0.7.6

- Rewrite the built-in prompt presets with model-specific formats and offline examples. Add a separate Krea 2 RAW preset for workflows with an active negative input.
- Apply the same workflow rules when drafting prompts and generating. Refresh unchanged presets saved with workflows and preserve custom instructions.

## 0.7.5

- Keep prompt instructions visible in a dedicated section of the workflow editor.
- Add separate image and video prompt tabs on chained results.

## 0.7.4

- Give gallery results a single surface, a clearer View large action, and a title and time for each result.

## 0.7.3

- Fill the browser window in View large and add previous, next, and close controls.
- Carry the workflow type over from Create and simplify the results list.

## 0.7.2

- Replace the two-panel workflow editor with a compact form and one advanced section.

## 0.7.1

- Move idea / model prompt tabs onto completed results in Your creations.
- Cleaner modern gallery cards with large media view.

## 0.7.0

- Single prompt editor with tabs for Your idea and Model prompt.
- Improved creations gallery with card layout and large image/video lightbox view.
- Progress bar and stage messages while a generation is running.

## 0.6.1

- Show the final image prompt and motion prompt under each generation in Your creations.

## 0.6.0

- Simplify workflow setup to a prompt box and a prompt style choice.
- Add named reusable prompt presets and show the saved style beside each workflow on Create.

## 0.5.0

- Add local model prompt presets for Krea 2, WAI Illustrious SDXL, MiniMax H3, and Wan 2.2.

## 0.4.1

- Clarify ComfyUI workflow selection, prompt instructions, seed controls, and connection feedback.
- Save local copies of still images and show a retry action if an older preview is unavailable.

## 0.4.0

- Start with one idea by default and expose model-specific prompt instructions on every workflow.
- Revise or animate a saved image directly from Your creations.

## 0.3.1

- Put the main prompt first on Create and group LLM, negative prompt, and seed controls under options.
- Keep setup expanded when the selected mode needs attention.

## 0.3.0

- Add separate creation modes for still images, chained image and video, and video from an uploaded image.
- Allow compatible local vision models to inspect starting images when writing motion prompts.

## 0.2.3

- Show the loaded filename or a specific import error beside the workflow picker.

## 0.2.2

- Add a live setup checklist on Create with links to fix missing connections and workflows.

## 0.2.1

- Guide first-time users through workflow import, field selection, and saving.
- Suggest common ComfyUI inputs and show the starting image field for video workflows.

## 0.2.0

- Add a release updater to the Linux and Windows launchers with checksum verification.
- Build versioned ZIPs from VERSION and embed the release repository in CI.
- Prefer saved stills over temporary previews when choosing the video input.

## 0.1.0

- Local browser UI with KoboldCpp and OpenAI-compatible LLM support.
- Editable prompts, styles, and checkpoint-specific instructions.
- API workflow import, input mapping, editing, and preset export.
- Automatic image-to-video chaining and output gallery.
- External user data directory and minimal ZIP packaging.
