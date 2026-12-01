# GenTool

A small local studio: idea → LLM prompts → ComfyUI image → optional ComfyUI video.
Bring your own models, LoRAs, custom nodes, and workflows. No Python packages, Node
build, cloud account, model download, or virtual machine is required by this app.

![GenTool Create screen with an illustrative alpine cabin result](docs/screenshots/create.jpg)

*Real GenTool interface with staged demo data. The landscape was generated separately
for illustration; it is not a verified output from the selected ComfyUI workflow.*

<details>
<summary>See Pipeline Builder and Gallery</summary>

Connect image, vision, text, and video steps in the Pipeline Builder:

![GenTool Pipeline Builder showing two vision descriptions combined for a video step](docs/screenshots/pipeline-builder.jpg)

Browse saved creations and inspect their prompts, workflow, and seed:

![GenTool Gallery with an illustrative demo result and its details](docs/screenshots/gallery.jpg)

</details>

## Start

Install **Python 3.10+**, start your existing **ComfyUI** and **KoboldCpp** (or another
OpenAI-compatible local LLM server), extract GenTool, and run from its folder:

```sh
sh start.sh
```

Open **http://127.0.0.1:7865** in your browser. On Windows use `start.bat`.
To choose another port, run `sh start.sh --port 7866`.
The app runs on Linux, Windows, and macOS. GPU and model requirements belong to
your ComfyUI and LLM setups; GenTool itself only needs Python and a browser.

## First setup

The **Setup checklist** on **Create** checks your saved service URLs and shows
which workflow to add or select. ComfyUI and an image workflow are needed for
images. The LLM writes prompts and is required when GenTool writes the motion
prompt automatically in the chained mode.

1. Open **Settings**, enter service URLs, save, then test connections.
   Defaults: ComfyUI `http://127.0.0.1:8188`, KoboldCpp `http://127.0.0.1:5001`.
   For an OpenAI-compatible server select that provider, include `/v1` in its base
   URL, and enter its loaded model ID if required. API keys are optional.
2. In ComfyUI, build and successfully run your image workflow with your own model.
   Export it in **API format** (enable developer options if your frontend requires
   this). A normal canvas JSON with a `nodes` array is a different format.
3. In **Workflows**, choose the exported file, name it, and pick your **Prompt
   box**. Check the suggested fields against the boxes you use in ComfyUI.
   If GenTool recognizes a negative prompt input, map it in **Negative prompt
   box (optional)**. Open **Advanced settings** to map a custom negative prompt
   input manually or choose a seed field.
   If you start from an **Add workflow** button on Create, GenTool already knows
   which type of workflow you need.
   For a typical graph these are the text inputs on CLIPTextEncode and the seed
   on KSampler. If your graph routes text through a primitive node, map that
   primitive’s value instead. Connected inputs cannot be replaced directly.
4. Under **Image prompt instructions**, add any rules for the
   model used by this workflow. Video and edit workflows have their own boxes.
   This can be natural sentences, comma-separated tags, LoRA trigger words, or
   preferred motion cues. GenTool applies them each time the LLM writes a prompt
   for this workflow.
   Pick **General**, choose your model’s prompt preset, or select **Write my
   own rules**. To reuse custom rules, open **Save as preset**,
   enter a name, and save it. Click **Save & open Create** to apply
   the prompt style to that workflow. Create shows the saved style below each
   workflow picker. These rules guide the LLM. The model itself is selected in
   ComfyUI.
5. In **Create**, pick **Text to image** and your workflow. Enter one idea and
   let the LLM write the prompt when you generate. Select **Enter the model
   prompt myself** to send your exact text instead. Use
   **LLM and prompt options → Write image prompt with LLM** if you want to
   review it before generating.

Each built-in preset includes the expected prompt format, a length target, and
a worked example for your local LLM. [Krea 2](https://github.com/krea-ai/krea-2/blob/main/docs/expansion.txt)
uses natural-language paragraphs. Choose **Krea 2 RAW (with negative input)**
if your graph uses RAW with an active negative branch.
[WAI Illustrious SDXL v17](https://civitaiarchive.com/models/827184?modelVersionId=2883731)
uses comma-separated tags. For local first-frame video,
[MiniMax H3 I2VA](https://docs.comfy.org/tutorials/video/minimax/minimax-h3-prompt-guide)
uses named shot and audio fields, and
[Wan 2.2 I2V 14B / TI2V 5B](https://github.com/Wan-Video/Wan2.2/blob/main/wan/utils/system_prompt.py#L81)
uses a short motion paragraph. Workflows using an unchanged built-in preset from
0.7.5 or 0.7.6 receive the updated rules automatically. Edited rules stay as saved.

Extra image and video instructions apply to the current run. Follow the prompt
conventions for the model in the selected workflow. To tweak a workflow,
edit its JSON or open ComfyUI, change the graph there, and re-import its API JSON.
Use **Export preset** to share mappings, instructions, and graph together.

## Describe or recreate an image

In **Create → Describe & Recreate**, upload a PNG, JPEG, or WebP up to 10 MB.
Use **Generate Description** to read or copy a description. Use **Recreate
Image** to describe the upload, then use that description as the idea for the
same workflow and LLM prompt-writing step as **Text to Image**. Turn on
**Describe as a real-world scene** to translate fantasy features into plausible
clothing, makeup, or props. GenTool remembers that choice in your browser.
Results show the source and recreation side by side, with separate tabs for the
description and the generated image prompt. Those tabs are available as soon as
their text is ready, including while ComfyUI renders. Open **Prompt sent to the
vision model** in Describe & Recreate to read or edit the instructions.

Use **Text to image** for a fresh interpretation of the scene. Use **Image to
image** to pass both the description-based prompt and the source image into a
ComfyUI image-to-image workflow. Add it in Workflows as **Image to image** and
map its prompt and starting image inputs.

This mode requires a vision-capable LLM, such as KoboldCpp with the model’s
multimodal projector loaded. GenTool preserves the upload for detail. KoboldCpp
has [its own vision resolution settings](https://github.com/LostRuins/koboldcpp.net/blob/main/src/content/docs/docs/reference/flags.mdoc).

In each Create mode, **View / edit LLM instructions** shows the instruction
template for each LLM step. **Preview message** fills in the current idea and
workflow rules. Edits apply until the page reloads. Use **Save as default** to
reuse them, or load and save the built-in template to restore it. When supported
by the LLM server, text appears as it arrives.

## Make a video

In **Create**, choose **Text to image to video** or **Image to video**. If you
haven’t saved a video workflow, click **Add video workflow** and import the
API JSON exported from ComfyUI. Choose its **Prompt box** and **Starting image
box**, then click **Save & open Create**. The new workflow is selected for you.
Add separate video
instructions, e.g. “subtle facial motion, slow dolly, no scene cuts.” If GenTool
recognizes a negative prompt box, you can map it beside the main inputs. For
custom graphs, check **Advanced settings** if you need to map it manually.

Choose one of these modes on **Create**:

- **Image to video** takes an uploaded PNG, JPEG, or WebP (up to 10 MB) and runs
  only the video workflow. Type a motion prompt yourself, or use the LLM to
  write it. With a text-only LLM, describe the image and the motion you want
  in **Motion direction**.
- **Text to image to video** runs the image workflow first, then writes a motion
  prompt and animates the saved image with the video workflow. If the image
  workflow has several outputs, choose **Image to pass to the video workflow**
  under the image preset’s **Optional settings**.

Under **Settings**, enable **Let a vision-capable LLM inspect starting images**
if your KoboldCpp or OpenAI-compatible server has a vision model loaded. When
the LLM writes the motion prompt, it receives the actual starting image. When
vision is off, the chained mode gives it the idea and still image prompt as
text context. Both video modes always send the starting image to ComfyUI.

The video workflow must save media to ComfyUI history. Common `images`,
`gifs`, and `videos` outputs are supported. MP4/WebM and common image formats preview
in the gallery; other saved formats get download links.

## Your models and files

To revise an image, import a ComfyUI workflow and select **Image to image**.
Choose its **Starting image box** and **Prompt box**,
and add any saved instructions for that edit model. In **Your creations**, click
**Revise** on the image you want to change and enter your feedback. GenTool
creates a separate result. Use **Revise** again on either version, or choose
**Animate this image** to send that exact version to the video workflow. You can
send your feedback directly to the edit model if you are using GenTool without
an LLM.

Keep checkpoints and LoRAs in ComfyUI’s model directories, or use its
`extra_model_paths.yaml`. Set model names and LoRA strengths in ComfyUI before
exporting. GenTool uploads small workflow JSON files; it does not upload or manage
multi-gigabyte model files. Custom nodes required by a workflow must already be
installed in ComfyUI. No sample model-dependent workflow is bundled.

Settings, workflow presets, and job records are stored in **~/.gentool**, outside
the app. Set `GENTOOL_DATA` before startup to choose another directory. Back up
this directory. It contains any saved API key in plaintext, so keep it private.
Media stays in ComfyUI’s output directory. GenTool also saves local copies of
still-image results so their previews remain available when ComfyUI is closed.
Older images are saved locally the first time their previews load successfully.
**Open images folder** in Results opens these local copies. Starting images for
new generation runs are copied into the data directory's `originals` folder for
replay and comparison.
Video playback and uncached files need the ComfyUI server and original files.

**Load setup** opens the creation mode and restores the saved inputs from a
result. New results capture the workflow presets, LLM templates, and seed.
Older results use the records and presets still available. Generation uses your
current service connections and model files. **Open in ComfyUI** opens the editor
and downloads the exact submitted graph for the selected stage. Drag the JSON
onto the ComfyUI canvas to import it.

To permanently delete a result and its generated files from this PC, set the
actual ComfyUI output folder in **Settings → Folders for permanent deletion**.
Set the temporary folder too if your workflow produces preview files. Results
that share the same output file must be resolved before it can be deleted
safely from GenTool.

GenTool binds to loopback for use on your own computer. It does not provide a
multi-user login. Service URLs can point to another machine you control. If app
and services are on different machines, `127.0.0.1` refers to the machine running
each process; configure reachable addresses and service networking accordingly.
ComfyUI and the LLM remain separately managed processes. GenTool does not install,
start, stop, or update those services.

## Updates and lightweight distribution

Starting with 0.2.0, run this command from the folder you extracted from the
official release ZIP:

```sh
sh start.sh --update
```

On Windows, run `start.bat --update` in a Command Prompt. Use `--check-update`
to check without installing. The updater verifies the release ZIP against
GitHub’s SHA-256 digest, stages it under the app folder, and selects it for the
next start. If GenTool is open, let any job finish and restart using the same
startup command. Settings, workflows, and job records in `~/.gentool` carry over.

If you have 0.1.0, extract 0.2.0 or newer once to get the launcher. For a Git
checkout, update the source with `git pull --ff-only`. If you have a locally
built ZIP with no repository embedded, specify the public release repository
with `sh start.sh --update --repo OWNER/REPO`.

Build the essential-files-only download:

```sh
python3 scripts/package.py
```

This creates `dist/gentool-<version>.zip` with runtime files and documentation.
GitHub Actions tests Linux and Windows, embeds the release repository in the ZIP,
and publishes it when a matching version tag is pushed. Update `VERSION` and
the changelog, then tag the commit with the version prefixed by `v` (for example,
`v0.2.0`). A public GitHub repository and its first published release are needed
for users to fetch updates.

## Choose an LLM profile for workflows and nodes

1. In the KoboldCpp launcher, select a model and its matching vision projector,
   then click **Save Config**. Save one `.kcpps` file per model. From the
   command line, add `--exportconfig` followed by the filename to save a config.
2. Put the configs in KoboldCpp's Router Mode folder and start KoboldCpp in
   **Router Mode**.
3. In GenTool, go to **Settings → Local LLM → LLM profiles → Import Kobold
   config**. Pick a config, check the KoboldCpp URL, and click **Save LLM profile**.
   Repeat for each model. For configs in a subfolder, use **Connection details
   → List server models** to verify the exact model ID.

Pick the saved **LLM profile** in Create or on a pipeline node. Set a default
for a ComfyUI workflow on the **Workflows** tab. The same profile handles text
and, when a vision projector is configured, images. Older split selections
are available under **Choose separate text and vision LLMs**.

To add a standalone KoboldCpp instance or an OpenAI-compatible server, use
**New LLM profile → Connection details**. For standalone KoboldCpp, the profile
uses the model and projector already loaded at that server URL. For an
OpenAI-compatible server, include `/v1` in the URL if required and enter the
published model ID.

For the two-model flow, open **Pipeline Builder → Load two-model vision
example**. Set the two **Describe image** nodes to different vision profiles
and pick a text profile for **Combine descriptions**. Enter your consolidation
rules there. The example passes the combined text into **Scene description**
on **Image to Video** and passes the original photo into that node's **Image**
port. You can add separate motion directions in the video node.

For image recreation, open **Pipeline Builder → Saved pipelines → Two vision
models → Image to Image**. Upload one original image, choose a different
vision-capable LLM profile on each Describe node, and choose an LLM profile on
Combine descriptions. Select your ComfyUI workflow on the Image to Image node.
That node uses the original image and the combined description as its prompt.
Click **Save** to keep your model and workflow choices.

Use **Must-keep details** on **Image input** for facts you want preserved. The
two-model example sends those notes to **Combine descriptions**, where they
take priority when the descriptions disagree. In a saved pipeline, connect
the **Must-keep details** ports or enter notes directly on **Combine descriptions**.

[KoboldCpp Router Mode documentation](https://koboldcpp.net/docs/settings/admin-mode/#router-mode)

## Gallery

Open **Gallery** to browse images and videos from GenTool runs. Use the search box
to find prompts, workflow names, and filenames, and filter by media or creation
mode. Select a tile to see its prompts, seed, workflow, and result actions.
Double-click a tile to open the full-size viewer.

## Pipeline Builder (beta)

Open **Pipeline Builder** and add nodes or load the example. Select a node to
configure it in **Node settings**, including which saved ComfyUI workflow to use.
Drag from an output port to a compatible input, or select them in that order.
Text, image, and video
connections have distinct colors. One output can feed several nodes. Each input
accepts one connection, and the builder rejects loops.

For example, connect **Text input → Text to image → Image to video → Output**.
You can also connect **Image input → Describe image → Text to image**, or use
**Describe & Recreate** as a single node. Give an **Output** node a label to
identify the resulting text, image, or video.

Drag node headings to rearrange them, drag the canvas background to pan, and use
the zoom and fit controls to navigate. Focus a node heading and use the arrow
keys to move it with the keyboard. Press Escape to clear a pending connection.
Use **Undo**, **Redo**, **Duplicate**, and **Disconnect** to edit the graph.

**Save** stores the graph in your local library. **Export JSON** shares the graph
and its settings. On another installation, select the corresponding local ComfyUI
workflows and choose any required image files. **Run pipeline** executes the steps
in dependency order and records generated media in Gallery. **Load setup** on a
run restores its graph and saved input images. It uses the current presets and
services referenced by the nodes.

## Troubleshooting and development

- Connection refused: start the relevant service and verify its URL in Settings.
- Workflow validation error: check model names, required custom nodes, and input
  mappings. Run the graph in ComfyUI first. API errors are shown in the app.
- LLM response error: the model must return JSON with `positive` and `negative`
  strings. Retry with clearer instructions or enter prompts manually.
- Out of memory: both services may compete for GPU memory. Adjust offloading,
  model size, resolution, or workflow. GenTool does not manage GPU allocation.
- Timeout/restart: check ComfyUI’s queue/history before retrying; an already
  submitted job can keep running. Stopping GenTool does not cancel ComfyUI jobs.
- One GenTool generation pipeline runs at a time. The current UI reports queue /
  stage status, not sampling percentages. There is no cancellation control yet.

```sh
python3 -m unittest discover -s tests -v
```

Tests use local mock services, including an entire image → upload → LLM → video
pipeline, provider parsing, workflow errors, persistence, and request protection.
Real GPU/model compatibility must be verified with your services and workflows.

API references: [ComfyUI server routes](https://docs.comfy.org/development/comfyui-server/comms_routes)
and [KoboldCpp API](https://github.com/LostRuins/koboldcpp/wiki).
