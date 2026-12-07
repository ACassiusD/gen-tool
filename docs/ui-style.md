# GenTool UI guide

## Main flows

- Name the primary action after its result. Use **Generate video**, **Generate image**, or **Queue comparison**. Keep an active **Queue** entry visible during generation.
- Put media before long text. Use a short mode and date header, keep the idea and prompts in **Metadata**, and label a starting frame **Source image**.
- Show the common controls first. Use a labeled disclosure for advanced options and a dialog for a focused task such as editing LoRAs or reviewing the LLM message.
- Preserve the idea, exact prompts, workflow names, LLM profiles, and actual seeds. Label legacy or missing values clearly.

## Layout and interaction

- Reuse the shared color variables, main layout, form labels, button classes, and focus ring in [style.css](../web/style.css). Use [studio.css](../web/studio.css) for Gallery, Compare, and Queue layouts.
- Use a visible focus ring and accessible labels for icon controls. Keep status text visible alongside any color coding. On narrow screens, stack form fields and keep the primary media first.
- Show a reason and a practical next action for failures. Reserve a retry button for a failed job or media request. Honor reduced motion for streamed text.

[Usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) · [Progressive disclosure](https://www.nngroup.com/articles/progressive-disclosure/) · [Reduced-motion guidance](https://www.w3.org/WAI/WCAG22/Understanding/animation-from-interactions)
