# AI Video Generator

Open **AI Generator** in the navigation, or go to `/generate`. It is a business-focused planning workspace for a 9:16 short.

## What it creates

- A title, hook, description, hashtags and call to action.
- A timed scene plan for a 30, 45 or 60 second draft.
- American-English narration, short on-screen captions and original visual prompts.
- An editable storyboard and shot list.
- A production script (`.txt`) and captions (`.srt`) that stay in sync after edits.
- A narration playback preview using the browser's speech voices. An `en-US` voice gives the most consistent American accent; the device may not have one installed.

The generator does not publish anything or take an action on a social account.

## Server edition

`POST /api/video/plan` requires the same signed-in account as the rest of the app and is rate-limited.

The request can select `auto`, `openai`, `anthropic`, `both` or `builtin` as its script source. With `auto`, ViralClip uses an already configured AI provider when one is available. Provider keys remain in the existing encrypted credential settings; this feature does not ask for or store a new key.

If no provider is configured, the response is explicitly labelled **Built-in draft**. In `auto` mode, a provider failure also returns a labelled built-in draft with the error in its note; an explicitly selected provider reports the error instead. The built-in draft is a deterministic template, not a simulated response from a remote AI service. Choose **Built-in draft only** in the form if you want to avoid an AI call. AI responses are validated for the requested duration, scene count and a contiguous timeline before they are returned.

## Browser edition

The static GitHub Pages edition uses the same interface and a local built-in planner. It does not send the business idea to an AI provider. The server edition is needed for OpenAI or Claude script generation.

## What is not included

This feature writes and previews a **plan**; it does not render an MP4. A text-to-video provider and its credentials are a separate integration. The storyboard preview is not represented as a finished video, and the narration button only plays speech; it does not create an audio file.

No tool can guarantee thousands of views in one night. Before publishing, review factual claims, customer permissions, music, fonts and visual rights. A useful hook, a clear payoff, readable captions and consistent publishing are better growth practices than a promise of virality.
