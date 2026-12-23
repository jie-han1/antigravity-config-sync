---
name: gemini-live-api-dev
description: Use this skill when building real-time, bidirectional audio/video streaming applications with Gemini Live 1 (gemini-live-1), Gemini Live Duplex 1 (gemini-live-duplex-1), and the Live Interactions API (WebRTC and WebSocket on v1beta), or BidiGenerateContent WebSocket apps with gemini-live-1, gemini-4-live (BidiGenerateContent history seeding), gemini-4-live-translate, and gemini-transcribe-live-1, or migrating legacy Live models (2.0/2.5/3.1/3.5/3.8). Covers interaction-scoped ephemeral auth tokens, WebRTC media tracks and DataChannel events, mode="immediate" text barge-in, 2,000+ preset voices (default Fola), Tier 3 voice replication, thinking_level casing, VAD, async tools, reconnection, Duplex behavior tuning, pricing, rate limits, live translation, and live transcription. SDKs covered - google-genai (Python >= 3.7.0), @google/genai (TypeScript/JavaScript >= 3.7.0).
---

# Gemini Live API Development Skill

## Overview

Build real-time, low-latency voice and video applications over two `v1beta` streaming surfaces:

- **Live Interactions API (`v1beta` — WebRTC and WebSocket; recommended default)**: Unified session API supporting **`gemini-live-1`** (turn-based conversational AV) and **`gemini-live-duplex-1`** (full-duplex overlapping AV). Provides native browser WebRTC with interaction-scoped ephemeral tokens (`auth_tokens/...`) plus server-to-server WebSockets—avoid embedding `GEMINI_API_KEY` or building custom browser WebSocket audio proxies when WebRTC fits.
- **`BidiGenerateContent` (`v1beta` — WebSocket)**: Supported by **`gemini-live-1`**, **`gemini-4-live`** (`BidiGenerateContent` history seeding), **`gemini-4-live-translate`**, **`gemini-transcribe-live-1`**, and third-party voice partner integrations. **Not** supported by `gemini-live-duplex-1`.

> [!NOTE]
> **Interactive world simulation (`models/genie-4`)**: Genie 4 also uses Live Interactions (`interactions.connect()`). Use **`google-gemini/genie-4-live-world`** instead.
>
> **Music generation (`lyria-realtime-exp` shut down Dec 15, 2026)**: Use non-real-time `lyria-4` (or `lyria-3.5` / `lyria-3-clip-preview`) via **`google-gemini/gemini-api-dev`**.

## Models & Routing

| Model | Status | API Surfaces | Paradigm & When to Use |
| :--- | :--- | :--- | :--- |
| **`gemini-live-1`** | **Stable (default)** | Live Interactions (`v1beta` WebRTC & WS) + `BidiGenerateContent` (WS) | **Production default.** Turn-based conversational AV with voice and `mode: "immediate"` text barge-in, auto/manual VAD (WS only), 70+ languages, 2,000+ preset voices (default `Fola`), Tier 3 custom voice replication, multi-step tools, telephony, and voice partner integrations. Available on Free and Paid tiers. |
| **`gemini-live-duplex-1`** | **Preview (`v1beta`)** | Live Interactions (`v1beta` only — WebRTC preferred, WS supported; **no** `BidiGenerateContent`) | **Full-duplex overlapping AV peers** on one continuous timeline (natural backchannels, smooth barge-in, continuous 1 FPS camera/screen vision, async tools & Google Search). Optimized for English with preset voices (default `Fola`; no custom voice replication); SynthID audio watermark. Available on Free (`1` concurrent session) and Paid tiers (`10` / `25` / `50` Day-1 concurrent session caps). **Do not use in always-on apps** (continuous AV capture can capture bystanders—notify end users and obtain any consent required by law). |
| **`gemini-4-live`** | Stable (retained, no shutdown date) | `BidiGenerateContent` (WS) | Use **only** when specifically required: **`BidiGenerateContent` conversation history seeding** (`setup.history_config` / `role: "model"` turns—Live Interactions supports create-time `input` with `input_mode: "silent"` on `gemini-live-1` and `gemini-live-duplex-1`), or existing `BidiGenerateContent` integrations staying on `gemini-4-live`. Available on Free and Paid tiers; supports Tier 3 custom voice replication. |
| **`gemini-4-live-translate`** | Stable | `BidiGenerateContent` (WS) | Real-time speech-to-speech translation across 70+ languages (4,900+ pairs), `<2s` start, up to 60-minute continuous session lifetime, instant speaker voice replication or preset voice. |
| **`gemini-transcribe-live-1`** | Stable | `BidiGenerateContent` (WS) | Real-time speech-to-text (`8 kHz`/`16 kHz` PCM, 88 languages, 1,000 `custom_vocabulary` terms, `VERBATIM` & `SMART` multi-turn voice editing, Hybrid VAD). |

> [!WARNING]
> **Legacy models** (`gemini-3.8-live`, `gemini-3.8-live-extended-thinking`, `gemini-3.5-live-translate-preview`, `gemini-3.5-transcribe-live`, `gemini-3.1-flash-live-preview`, `gemini-2.5-flash-native-audio-preview-12-2025`, `gemini-live-2.5-flash-preview`, `gemini-2.0-flash-live-001`): Replace conversational models with **`gemini-live-1`** (or **`gemini-4-live`** only for `BidiGenerateContent` history seeding). See [`references/migration.md`](references/migration.md).

## SDKs & `v1beta` Pinning

- **Python**: `google-genai >= 3.7.0` — `pip install -U google-genai`
- **TypeScript / JavaScript**: `@google/genai >= 3.7.0` — `npm install @google/genai`
- `google-genai >= 3.7.0` and `@google/genai >= 3.7.0` work at runtime with Python dicts / untyped JS objects; **full typed Live Interactions schemas and exports require `>= 3.11.0` (latest SDK release)**.

> [!IMPORTANT]
> **Pin `v1beta` everywhere.** SDKs `>= 3.0.0` default to `v1`, while Live Interactions (`interactions.connect`, `auth_tokens`), `BidiGenerateContent`, Ephemeral Tokens, and Voices API require `api_version="v1beta"` / `apiVersion: "v1beta"` (omitting it returns `404`). Legacy `google-generativeai` and `@google/generative-ai` are deprecated—never use them.

---

## Live Interactions API (`v1beta` — Recommended)

Both `gemini-live-1` and `gemini-live-duplex-1` are available on **both the Free and Paid tiers** across the Gemini API and Google AI Studio, and require **`store=False` / `store: false`** on all Live Interactions calls.

**Session retention & idle behavior (`gemini-live-1` and `gemini-live-duplex-1` across both Live Interactions and `BidiGenerateContent`):**
- Active in-memory session state lasts up to **24 hours from creation** while actively connected and **does not survive host task restarts**. Disconnected `gemini-live-1` sessions expire after **1 hour** with no connected client (cannot be resumed past 1 hour); `gemini-live-duplex-1` sessions terminate after the **60-second** `session_idle_timeout` when idle or detached without a connected client (mid-call maintenance reconnection to the same active `interaction.id` is supported via `interaction.requires_reconnection`).
- On **Live Interactions**, idle `gemini-live-1` model streams **suspend automatically and resume on new client input** (rather than disconnecting on an inactivity timeout).

### Quick Start: Python (`google-genai >= 3.7.0`)

```python
from google import genai

client = genai.Client(http_options={"api_version": "v1beta"})

# Backend: create live interaction and mint interaction-scoped auth_token for WebRTC clients
interaction = client.interactions.create(
    model="gemini-live-1",  # or "gemini-live-duplex-1"
    store=False,
    system_instruction="You are a helpful, concise voice assistant.",
    tools=[{"type": "google_search"}],
    generation_config={
        "thinking_level": "low",  # lowercase on Live Interactions; "low"|"medium"|"high" on Duplex 1
        "speech_config": [{"voice": "Fola", "language": "en-US"}],
    },
    api_version="v1beta",
)
token = client.interactions.auth_tokens.create(interaction.id, api_version="v1beta")
# Return {"interactionId": interaction.id, "authToken": token.auth_token} to client

# Server-to-server WebSocket:
# async with client.aio.interactions.connect(interaction.id, api_version="v1beta") as session:
#     await session.send({"event_type": "input.audio.append", "data": pcm_16k_b64})
#     async for event in session.receive():
#         ...
```

### Quick Start: TypeScript / JavaScript (`@google/genai >= 3.7.0`)

```typescript
// Server (Node.js):
import { GoogleGenAI } from "@google/genai";

const serverAi = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY, apiVersion: "v1beta" });
const interaction = await serverAi.interactions.create({
  model: "gemini-live-duplex-1", // or "gemini-live-1"
  store: false,
  system_instruction: "You are a sharp, collaborative brainstorming partner.",
  tools: [{ type: "google_search" }],
  generation_config: {
    thinking_level: "medium", // lowercase on Live Interactions
    speech_config: [{ voice: "Fola", language: "en-US" }],
  },
  api_version: "v1beta",
});
const { auth_token } = await serverAi.interactions.authTokens.create(interaction.id, { api_version: "v1beta" });

// Browser WebRTC client:
import { GoogleGenAI, InteractionWebRTCTransport } from "@google/genai";

const mediaStream = await navigator.mediaDevices.getUserMedia({
  audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  video: { width: 640, height: 360, frameRate: 1 }, // optional
});
const clientAi = new GoogleGenAI({ apiKey: auth_token, apiVersion: "v1beta" });
const transport = new InteractionWebRTCTransport({ mediaStream, audioElement });
const session = await clientAi.interactions.connect(
  interaction.id,
  { transport, api_version: "v1beta" },
  { timeout_ms: 30_000 },
);
for await (const event of session.receive()) {
  if (event.event_type === "interaction.requires_reconnection") {
    session.detach();
    // Reconnect with clientAi.interactions.connect(interaction.id, { transport, api_version: "v1beta" })
  }
}
```

### REST & WebSocket Endpoints (`https://generativelanguage.googleapis.com/v1beta`)

| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `POST /v1beta/interactions` | API key | Omit `input` (or pass `input` with `input_mode: "silent"` for create-time context seeding) and set `"store": false` to create a live interaction; returns `{ "id": "..." }`. |
| `POST /v1beta/interactions/{id}/auth_tokens` | API key | Mints an interaction-scoped reusable ephemeral token (`auth_tokens/...`; optional `expire_time`, 30 min default, 20 h max). |
| `DELETE /v1beta/interactions/{id}/auth_tokens/{token}` | API key | Revokes an active ephemeral token. |
| `POST /v1beta/interactions/{id}:webrtc` | `auth_token` or API key | Exchanges `{ "offer_sdp": "..." }` for `{ "answer_sdp": "..." }` (RTP media tracks + `"events"` DataChannel). |
| `WSS /v1beta/interactions/live` | `x-goog-api-key` or `?auth_token=...` | Bidirectional WebSocket event stream. |

### Configuration Schema (`generation_config` & `tools`)

- **`thinking_level` casing (critical)**:
  - **Live Interactions uses lowercase**: `"minimal"` (default on `gemini-live-1`; **rejected** with `INVALID_ARGUMENT` on `gemini-live-duplex-1`), `"low"`, `"medium"` (default on `gemini-live-duplex-1`), `"high"`.
  - **`BidiGenerateContent` uses UPPERCASE**: `"MINIMAL"`, `"LOW"`, `"MEDIUM"`, `"HIGH"` (lowercase fails with WS close `1007` and TypeScript errors).
  - Never pass `thinkingBudget` / `thinking_budget` or `XHIGH`.
- **`speech_config`**: **Must be an array**, e.g. `[{ "voice": "Fola", "language": "en-US" }]`—passing a flat object fails validation. **`Fola` is the default voice** on both `gemini-live-1` and `gemini-live-duplex-1`, including when `speech_config` is omitted. List 2,000+ preset voices via `client.voices.list(type_=["prebuilt"])` / `ai.voices.list({ type: ["prebuilt"] })` / `GET /v1beta/voices?type=prebuilt`.
  - **Voice replication (Paid Tier 3)**: Supported on **both `gemini-live-1` and `gemini-4-live`** (`voice_...` / `voicekey_...`); **not supported on `gemini-live-duplex-1`**. Designed voices are unsupported on all Live models.
- **`audio_config`**: `{ "input_stream": "audio/pcm;rate=16000", "vad_mode": "auto" | "manual", "start_of_speech_sensitivity": "low" | "high" }`. `vad_mode: "manual"` is **`gemini-live-1` WebSocket only**—rejected on WebRTC, rejected on `gemini-live-duplex-1`, and cannot be combined with `start_of_speech_sensitivity`.
- **`tools`**: Custom `{ "type": "function", "name", "description", "parameters" }` declarations and/or `{ "type": "google_search" }`.
  - **Day-1 mid-session tool update caveat (`gemini-live-1`)**: Under `"low"` / `"medium"` / `"high"` thinking, declare **at least one custom function** at initial setup if you plan to update custom tools mid-session (`"minimal"` / omitted thinking supports adding tools from a tool-less start).

### Wire Events Reference

**Client → Server:**
- `interaction.create` / `interaction.connect` — WebSocket setup (handled automatically by SDK `interactions.connect`).
- `interaction.update` — Mid-session updates (`gemini-live-1` API-key sessions update `system_instruction`/`tools`; rejected on `auth_tokens/...`; `gemini-live-duplex-1` API-key sessions support custom-function `tools`-only updates).
- `interaction.complete` (`session.complete()`), `interaction.cancel` (`session.cancel()`), `interaction.disconnect` (`session.detach()`).
- `input` — Discrete text or inline base64 media turns mid-session (`gemini-live-1` only; unsupported on Duplex 1; no File API URIs). Optional `mode`: `"queue"` (default when omitted, including plain-string `session.send("...")`, which waits for the active model turn to finish before responding) or **`"immediate"`** (interrupts active model output immediately for text barge-in and emits `output.interrupted`). For create-time silent history seeding without triggering a response on either `gemini-live-1` or `gemini-live-duplex-1`, pass `input` with `input_mode: "silent"` on `POST /v1beta/interactions`.
- `input.audio.append` — WebSocket only, base64 16 kHz 16-bit mono PCM.
- `input.audio.activity_start` / `input.audio.activity_end` / `input.audio.stop` — `gemini-live-1` WebSocket only; **avoid `input.audio.stop` on Duplex 1**.
- `input.video.append` — WebSocket or WebRTC DataChannel, up to 1 FPS base64 `image/jpeg` (**keep raw JPEG under ~48 KiB on DataChannel** due to 64 KiB SCTP limit).
- `function_result` — `{ "event_type": "function_result", "call_id", "name", "is_error", "result" }`.

**Server → Client:**
- `interaction.created`, `interaction.connected`, `interaction.requires_reconnection`, `interaction.completed`, `interaction.cancelled`.
- `interaction.status_update` — `status`: `"in_progress"`, `"requires_action"`, `"idle"`, `"completed"`, `"failed"`, `"cancelled"` (carries cumulative `usage` on both `gemini-live-1` and `gemini-live-duplex-1`).
- `output.audio.start` / `.append` / `.stop` — 24 kHz 16-bit mono PCM over WebSocket. When thinking is enabled on `gemini-live-1`, wait for `interaction.status_update` (`status: "idle"`) rather than the first `output.audio.stop`.
- `output.transcript.start` / `.delta` / `.stop` — Keyed by `transcript_id`, `source`: `"user" | "model"`, `transcription_type`: `"interim" | "final"`, `text`.
- `output.interrupted` — Signals that user speech or an `input` event with `mode: "immediate"` interrupted active model output so the client can flush buffered audio playback and pending output state (`gemini-live-1` only; **intentionally omitted** on `gemini-live-duplex-1`).
- `function_call` (`call_id`, `name`, `arguments`), `media.standby` / `media.active` (Duplex 1 standby transitions), `step.start` / `.delta` / `.stop` (ignore unrecognized or non-model `step.*` echoes), `error` (`error.code`, e.g. `rate_limit_exceeded`, `quota_exceeded`, `too_many_requests`).

### Mid-Session Text Turns & Barge-In (`gemini-live-1`)

On `gemini-live-1`, omitting `mode` on `input` (including `session.send("...")` with a plain string) defaults to `"queue"` (buffers until active model output completes). Pass `mode: "immediate"` over WebSocket or the WebRTC `"events"` DataChannel to interrupt active model speech immediately (**text barge-in**); the server cancels generation and emits `output.interrupted` so your client can flush buffered audio playback and pending output state. (`gemini-live-duplex-1` does not support mid-session discrete `input` turns.)

```python
await session.send("Answer after you finish this sentence.")  # Default: "queue"
await session.send({"event_type": "input", "content": [{"type": "text", "text": "Stop and summarize."}], "mode": "immediate"})
```

```typescript
await session.send("Answer after you finish this sentence."); // Default: "queue"
await session.send({ event_type: "input", content: [{ type: "text", text: "Stop and summarize." }], mode: "immediate" });
```

```json
{"event_type": "input", "content": [{"type": "text", "text": "Stop and summarize."}], "mode": "immediate"}
```

### Critical Client Rules for Gemini Live Duplex 1 (`gemini-live-duplex-1`)

1. **WebRTC preferred**: Enable `echoCancellation`, `noiseSuppression`, and `autoGainControl` (or use headphones). Soft-mute audio via `session.transport.setAudioEnabled(!muted)`. To stop video, **stop or remove the video track**—**never** use `setVideoEnabled(false)` or `track.enabled = false`, which keeps streaming 1 FPS black frames and keeps audio+video billing active.
2. **Direct WebSocket keepalive & playback**: Continuously stream zero-PCM (`0x00`) 16 kHz mono `input.audio.append` chunks every **100 ms to 500 ms** during pauses, mute, or tool execution so full-duplex inference does not stall or hit the 60-second `session_idle_timeout` (silence bills as active time; call `session.complete()` when done). Output streams faster than real time (~2–3 s lead) with no `output.interrupted`, so keep playback buffers near **~250 ms** and do **not** hard-cut playback on client-side VAD. Native 8 kHz / mu-law telephony audio is unsupported (upsample to 16 kHz PCM).
   - **Capture `sendError` in Node.js keepalive loops** so early send failures stop the loop, skip post-speech waits / `session.complete()`, and rethrow:
     ```typescript
     let sendError: unknown = null;
     let streaming = true;
     const keepalive = (async () => {
       try {
         while (streaming) {
           await session.send({ event_type: "input.audio.append", data: zeroPcm16kB64 });
           await new Promise((r) => setTimeout(r, 200));
         }
       } catch (err) {
         sendError = err;
         streaming = false;
       }
     })();
     // After speech ends, skip post-speech wait and session.complete() if sendError is set:
     streaming = false;
     await keepalive;
     if (sendError) throw sendError;
     await session.complete();
     ```
3. **UI & tools**: Render a **3-row Rolling Captions UI** keyed by `transcript_id` + `source` for overlapping speech. Keep client tools fast (`<15–20 s`) and concise; active tools persist across barge-in with no server-side cancellation event.
4. **Reconnection**: On `interaction.requires_reconnection`, keep `MediaStream` tracks alive, call `session.detach()`, and reconnect to the same `interaction.id` with `interactions.connect`.
5. **Privacy / always-on warning**: Do **not** use `gemini-live-duplex-1` in always-on applications—continuous audio/video capture can capture bystanders, so notify end users and obtain any consent required by law.

### Tuning Duplex Behavior (Backchannel & Interruption Knobs)

Fetch verbatim `system_instruction` tuning blocks from [`https://aistudio.google.com/docs/live-api/duplex.md`](https://aistudio.google.com/docs/live-api/duplex.md) (section `#tuning-duplex-behavior`).

- **Exact formatting rules**:
  - Append verbatim block(s) **after** your persona prompt separated by `\n\n` (e.g. `f"{persona}\n\n{knob}"`).
  - When combining both knobs, place **Backchannel (BC) first**, then `\n\n`, then **Interruption (INT)**.
  - Avoid leading indentation inside multi-line strings and **do not alter punctuation** (keep the exact em-dash in `stalls—even` inside the `Interruption: LOW` verbatim string).
  - Remove conflicting persona rules.
  - Knobs are configured at **session start only** (cannot be toggled mid-session).
- **Soft-steering expectations**: `LOW` / `HIGH` blocks act as **best-effort soft steering** rather than strict gates. `HIGH` steering and interruption restraint are more pronounced than `Backchannel: LOW` (which can still emit frequent mid-turn backchannels on long user turns).

---

## Pricing & Rate Limits (Free & Paid Tiers)

Both `gemini-live-1` and `gemini-live-duplex-1` are available on **both the Free and Paid tiers** across the Gemini API and Google AI Studio (Free tier usage is free of charge within Free-tier quotas).

| Metric | `gemini-live-1` (Stable) | `gemini-live-duplex-1` (Preview, `v1beta`) |
| :--- | :--- | :--- |
| **Context / Compaction** | `131,072` input / `65,536` output tokens | Automatic server-side compaction |
| **Free Tier** | Free of charge · `5` RPM · `65K` TPM · `20` RPD · `5` shared concurrent sessions | Free of charge · `1` concurrent active session · `5` RPM · `65K` TPM · `5` RPD |
| **Paid Tier Pricing** | Input (per 1M tokens): `$0.75` text, `$3.00` (`$0.005/min`) audio, `$1.00` (`~$0.015/min`) image/video 1 FPS. Output: `$4.50` text, `$12.00` (`$0.018/min`) audio. | Two meters: **Session time** (per second): `$0.09/min` audio, `$0.105/min` audio+video 1 FPS (`$0.09` + `$0.015`), `$0.02/min` standby (Paid WebRTC via `audio_config.standby_config`; WebSocket coming soon). **Thinking tokens**: `$1.50/1M` in, `$7.50/1M` out. |
| **Caching / Billing Notes** | Implicit context caching 95% discount (`$0.0375` text / `$0.15` audio / `$0.05` image/video); explicit caching unsupported. | `$0.075/1M` implicit cached thinking input (95% discount). WebRTC sessions ending with no conversation incur a **15 s minimum** once per `interaction.id`; WebSocket bills exact whole seconds. |
| **Paid Rate Limits (Tier 1 / 2 / 3)** | `150` / `300` / `1,000` RPM · `250K` / `600K` / `5M` TPM · `5,000` / `15,000` / `50,000` RPD · `100` / `250` / `1,000` shared concurrent sessions | `10` / `25` / `50` concurrent active sessions (Day-1 caps) · `10` / `25` / `50` RPM · `200K` / `1M` / `2M` TPM · `500` / Unlimited / Unlimited RPD |

---

## `BidiGenerateContent` WebSocket API (`v1beta`)

Use `BidiGenerateContent` (`client.aio.live.connect` / `ai.live.connect`) for:
- **`gemini-live-1`** when integrating with third-party voice partners, native 8 kHz telephony (`audio/pcm;rate=8000`), or existing `ai.live.connect` codebases.
- **`gemini-4-live`** **only** when you specifically require **`BidiGenerateContent` conversation history seeding** (`setup.history_config` / `role: "model"` turns via `send_client_content`), or existing `BidiGenerateContent` integrations staying on `gemini-4-live`.
- **`gemini-4-live-translate`** and **`gemini-transcribe-live-1`** (`BidiGenerateContent`-only).
- **ZDR note (`BidiGenerateContent`)**: Zero Data Retention (ZDR) projects using `BidiGenerateContent` should **avoid `SessionResumptionConfig`**.

### Partner Integrations (`BidiGenerateContent`)

- [LiveKit](https://docs.livekit.io/agents/models/realtime/plugins/gemini/) · [Pipecat by Daily](https://docs.pipecat.ai/guides/features/gemini-live) · [Fishjam](https://docs.fishjam.io/tutorials/gemini-live-integration) · [Vision Agents by Stream](https://visionagents.ai/integrations/gemini) · [Voximplant](https://voximplant.com/products/gemini-client) · [Firebase AI SDK](https://firebase.google.com/docs/ai-logic/live-api?api=dev)

### Audio Formats (`BidiGenerateContent`)

- **Input**: Raw 16-bit little-endian mono PCM—16 kHz native (`audio/pcm;rate=16000`) or 8 kHz telephony (`audio/pcm;rate=8000` with upgraded 8 kHz VAD).
- **Output**: Raw 16-bit little-endian mono PCM at 24 kHz.

> [!IMPORTANT]
> Always pin `http_options={"api_version": "v1beta"}` at the **client** level (never inside `LiveConnectConfig(http_options=...)`). Use `send_realtime_input` / `sendRealtimeInput` with specific keys `audio`, `video`, or `text`—never `media`. Use **UPPERCASE** `thinking_level` / `thinkingLevel` (`"MINIMAL"`, `"LOW"`, `"MEDIUM"`, `"HIGH"`) on `BidiGenerateContent` (lowercase fails with close `1007` and TypeScript errors).

### Quick Start (`BidiGenerateContent` with `gemini-live-1`)

#### Python
```python
from google import genai
from google.genai import types

client = genai.Client(http_options={"api_version": "v1beta"})
config = types.LiveConnectConfig(
    response_modalities=[types.Modality.AUDIO],
    output_audio_transcription=types.AudioTranscriptionConfig(),
    speech_config=types.SpeechConfig(
        voice_config=types.VoiceConfig(prebuilt_voice_config=types.PrebuiltVoiceConfig(voice_name="Fola"))
    ),
    system_instruction="You are a helpful assistant.",
)

async with client.aio.live.connect(model="gemini-live-1", config=config) as session:
    await session.send_realtime_input(audio=types.Blob(data=pcm_16k_bytes, mime_type="audio/pcm;rate=16000"))
    # For multi-turn/continuous streams, wrap in `while True:` (BidiGenerateContent receive() ends per turn).
    async for response in session.receive():
        sc = response.server_content
        if not sc:
            continue
        if sc.model_turn:
            for part in sc.model_turn.parts:  # process ALL parts in each event
                if part.inline_data:
                    audio_chunk = part.inline_data.data
        if sc.output_transcription:  # Use output_audio_transcription (not response.text) on AUDIO sessions
            print("Gemini:", sc.output_transcription.text)
        if sc.interrupted:
            pass  # Stop playback, clear audio queue
        # Default/MINIMAL: sc.turn_complete ends turn; LOW/MEDIUM/HIGH thinking: wait for sc.interaction_status == "IDLE".
```

#### TypeScript / JavaScript
```typescript
import { GoogleGenAI, Modality } from "@google/genai";

const ai = new GoogleGenAI({ httpOptions: { apiVersion: "v1beta" } });
const session = await ai.live.connect({
  model: "gemini-live-1", // use "gemini-4-live" only for BidiGenerateContent history seeding
  config: {
    responseModalities: [Modality.AUDIO],
    inputAudioTranscription: {},
    outputAudioTranscription: {},
    speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Fola" } } },
    systemInstruction: { parts: [{ text: "You are a helpful assistant." }] },
  },
  callbacks: {
    onmessage: (response) => {
      const sc = response.serverContent;
      if (!sc) return;
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData) {
          const audioB64 = part.inlineData.data; // 24 kHz PCM base64
        }
      }
      if (sc.inputTranscription) console.log("User:", sc.inputTranscription.text);
      if (sc.outputTranscription) console.log("Gemini:", sc.outputTranscription.text);
      if (sc.interrupted) { /* Stop playback, clear audio queue */ }
    },
  },
});

session.sendRealtimeInput({ audio: { data: chunkB64, mimeType: "audio/pcm;rate=16000" } });
session.sendRealtimeInput({ video: { data: jpegB64, mimeType: "image/jpeg" } });
session.sendRealtimeInput({ text: "Hello!" });
```

### `BidiGenerateContent` Turn Signals, Tool Cancellation, Proactivity & Timeouts

- **Client inactivity timeout**: Uniformly **120 seconds** across all `BidiGenerateContent` models (closes immediately with WS `1008` / HTTP `409 ABORTED` and no `GoAway`; WebSocket Ping/Pong does not reset the timer).
- **Turn signals (`gemini-live-1` and `gemini-4-live`)**: In default / `"MINIMAL"` mode, `turn_complete: true` marks turn completion. Under `"LOW"` / `"MEDIUM"` / `"HIGH"` thinking, **both** `gemini-live-1` and `gemini-4-live` emit `turn_complete: true` on every intermediate spoken update and populate `server_content.interaction_status` (`"IN_PROGRESS"` vs `"IDLE"`)—clients must wait for `server_content.interaction_status == "IDLE"`, and all function declarations must set `behavior: "NON_BLOCKING"`.
- **`tool_call_cancellation` on `gemini-live-1`**: Only emitted on interruption for functions explicitly declared `behavior: "BLOCKING"` in default / `"MINIMAL"` mode—**never** for `NON_BLOCKING` / default-behavior functions, and **never** when `thinking_level` is `"LOW"`, `"MEDIUM"`, or `"HIGH"`.
- **Proactivity**: `proactive_audio` is permanently on (`proactive_audio: false` fails). Proactive Video is supported on both Live Interactions (`generation_config.proactivity_config`) and `BidiGenerateContent` (`proactivity=types.ProactivityConfig(proactive_video=True)` / `proactivity: { proactiveVideo: true }`, requiring `turn_coverage` to be `TURN_INCLUDES_AUDIO_ACTIVITY_AND_ALL_VIDEO` or `TURN_INCLUDES_ALL_INPUT`).
- **Mid-session updates**: `await session.send_context_update(system_instruction=..., tools=...)` / `session.sendContextUpdate(...)` (on `gemini-live-1` under `"LOW"` / `"MEDIUM"` / `"HIGH"` thinking, declare at least one custom function at setup if updating custom tools later).
- **History seeding (`gemini-4-live` only on `BidiGenerateContent`)**: `gemini-live-1` does not support `BidiGenerateContent` history seeding yet; use Live Interactions create-time `input` with `input_mode: "silent"`, or stay on `gemini-4-live` for `setup.history_config` / `send_client_content` with `role: "model"` turns.
- **Ephemeral tokens (`BidiGenerateContent`)**: Tokens minted via `POST /v1beta/auth_tokens` with `bidiGenerateContentSetup` must connect to `BidiGenerateContentConstrained` (not `BidiGenerateContent`, which fails with WS `1008`):
  ```text
  wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained?access_token=${EPHEMERAL_TOKEN}
  ```

---

## Live Translation (`gemini-4-live-translate`)

Real-time speech-to-speech translation over `BidiGenerateContent` (`v1beta`) across 70+ languages (4,900+ pairs), starting in `<2s` (`16,384` input / `32,768` output tokens, up to **60-minute** continuous session lifetime with transparent server-side connection refreshes and `GoAway` ~50s before disconnect). Audio-only input; does **not** support tools, thinking, text input, or Voices API custom voices (`voice_...` / `voicekey_...` fail with `400 INVALID_ARGUMENT`).

- **Voice**: Omit `speech_config` for default instant speaker voice replication, or set `speech_config.voice_config.prebuilt_voice_config.voice_name` (sibling of `translationConfig` inside `generationConfig` in raw WebSockets—never nested inside `translationConfig`) for a fixed preset voice (e.g. `Fola`).
- **Optional setup-time `system_instruction`**: Custom glossaries, domain terminology, and formality/register guidance (setup-only).

```python
import asyncio, contextlib
from pathlib import Path

config = types.LiveConnectConfig(
    response_modalities=[types.Modality.AUDIO],
    translation_config=types.TranslationConfig(target_language_code="es", echo_target_language=False),
    system_instruction="Use formal Spanish (usted) and keep product names in English.",
    input_audio_transcription=types.AudioTranscriptionConfig(),
    output_audio_transcription=types.AudioTranscriptionConfig(),
)
async def translate_pcm(pcm_path: Path):
    pcm, step = pcm_path.read_bytes(), 3200  # 100 ms of 16 kHz 16-bit LE mono PCM
    async with client.aio.live.connect(model="gemini-4-live-translate", config=config) as session:
        async def recv():
            while True:  # BidiGenerateContent receive() ends after one turn
                async for msg in session.receive():
                    if msg.go_away:
                        return
                    sc = msg.server_content
                    if sc and sc.output_transcription and sc.output_transcription.text:
                        print("Translated:", sc.output_transcription.text)
        task = asyncio.create_task(recv())
        try:
            for i in range(0, len(pcm), step):
                if task.done():
                    break
                await session.send_realtime_input(audio=types.Blob(data=pcm[i : i + step], mime_type="audio/pcm;rate=16000"))
                await asyncio.sleep(0.1)
            if not task.done():  # Flush audio, drain output, then close (do not idle >120 s)
                await session.send_realtime_input(audio_stream_end=True)
                await asyncio.sleep(5)
        finally:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
```

---

## Live Streaming Transcription (`gemini-transcribe-live-1`)

Real-time streaming speech-to-text over `BidiGenerateContent` (`v1beta`, `32,768` input / `8,192` output tokens, up to **10 min** continuous streaming, native 8 kHz & 16 kHz 16-bit LE PCM, 88 languages with auto-detection in `input_transcription.language_code`, up to 1,000 `custom_vocabulary` terms, Hybrid VAD via `audio_stream_end=True`).

- **`VERBATIM` (default)**: Exact word-for-word transcript.
- **`SMART` (`mode="SMART"`)**: Removes filler words, formats text, and enables multi-turn voice editing (optional initial `source_text` up to 64 KiB).
  - **Replace, don't append**: `server_content.input_transcription.text` returns the full cumulative/updated transcript on each finalized turn; treat unset/`None` (e.g., *"Delete everything"*) as `""`. Keep `interim_input_transcription` separate from the document buffer. Effective `8,192`-token per-turn output cap (~30+ KiB documents may truncate).
- **Unsupported (`400 INVALID_ARGUMENT`)**: Passing `word_timestamp=true` or `diarization=true` in `input_audio_transcription` fails in all modes.

```python
config = types.LiveConnectConfig(
    response_modalities=[types.Modality.TEXT],
    input_audio_transcription=types.AudioTranscriptionConfig(mode="SMART", custom_vocabulary=["Gemini", "BigQuery"]),
)

document_buffer = ""
async with client.aio.live.connect(model="gemini-transcribe-live-1", config=config) as session:
    await session.send_realtime_input(audio=types.Blob(data=chunk, mime_type="audio/pcm;rate=16000"))
    await session.send_realtime_input(audio_stream_end=True)  # Hybrid VAD
    # Single turn shown; wrap session.receive() in `while True:` for multi-turn SMART editing.
    async for msg in session.receive():
        if msg.server_content:
            sc = msg.server_content
            if sc.interim_input_transcription:
                print("Interim:", sc.interim_input_transcription.text)
            if sc.input_transcription:
                document_buffer = sc.input_transcription.text or ""
                print("Final:", document_buffer)
            if sc.generation_complete or sc.turn_complete:
                break
```

---

## Invalid / Deprecated Fields & Current Limitations

- **Never use**: `thinkingBudget` / `thinking_budget`, `XHIGH`, `enable_affective_dialog`, or `proactive_audio: false` (all unsupported/rejected).
- **Never pass** `thinking_level: "minimal"` on `gemini-live-duplex-1` (rejected with `INVALID_ARGUMENT`), or lowercase `thinking_level` / `thinkingLevel` on `BidiGenerateContent` (fails with close `1007` / TS errors).
- **Never pass** a flat object to `speech_config` on Live Interactions (must be an array `[{ "voice": "Fola", "language": "en-US" }]`).
- **Never use** `BidiGenerateContent` with `gemini-live-duplex-1`, mid-session discrete `input` turns with `gemini-live-duplex-1`, File API URIs with `gemini-live-1` (inline media only), custom voice replication with `gemini-live-duplex-1`, or designed voices on any Live model.
- **Unsupported tools**: Google Maps, Code Execution, and URL Context are unsupported on Live models (`google_search` and custom functions are supported).
- **Current session & compression limits**:
  - `gemini-live-1` and `gemini-live-duplex-1` active in-memory session state lasts up to **24 h from creation** while connected and does not survive host task restarts. Disconnected `gemini-live-1` sessions expire after **1 h** with no connected client; `gemini-live-duplex-1` terminates after the **60-second** `session_idle_timeout` when idle/detached.
  - On `BidiGenerateContent`: response modality is `AUDIO` or `TEXT` (not both); 120 s client inactivity timeout (close `1008` / `409 ABORTED`, no `GoAway`); **~60 min** connection lifetime on `gemini-live-1`, `gemini-4-live`, and `gemini-4-live-translate` (with `GoAway` sent around ~57 min giving `~50 s` `time_left` before hard disconnect; ~10 min on earlier Live models—use session resumption except ZDR projects which should avoid `SessionResumptionConfig`); 15 min audio-only / 2 min audio+video without context window compression.

## Best Practices

1. **Default to Live Interactions (`v1beta`) + `gemini-live-1`** for turn-based production voice/video apps—or **`gemini-live-duplex-1`** for full-duplex overlapping AV peers—using browser WebRTC + interaction-scoped `auth_tokens` instead of exposing `GEMINI_API_KEY` or building custom browser WebSocket audio proxies.
2. **Pin `v1beta`** on every client (`google-genai >= 3.7.0` / `@google/genai >= 3.7.0`; `>= 3.11.0` for typed Live Interactions schemas) and set `store=False` / `store: false` on Live Interactions.
3. **Match `thinking_level` casing to the surface**: lowercase (`"minimal"`, `"low"`, `"medium"`, `"high"`) on Live Interactions; UPPERCASE (`"MINIMAL"`, `"LOW"`, `"MEDIUM"`, `"HIGH"`) on `BidiGenerateContent`.
4. **Use `mode: "immediate"` intentionally for text barge-in (`gemini-live-1`)**: Omitting `mode` on `input` (including `session.send("...")`) queues behind active model speech; pass `"mode": "immediate"` to interrupt active speech immediately and flush playback on `output.interrupted`. Use create-time `input` with `input_mode: "silent"` for silent history seeding.
5. **Handle `interaction.requires_reconnection`** cleanly: keep `MediaStream` tracks alive, call `session.detach()`, and reconnect to the same `interaction.id` within the valid retention window. Call `session.complete()` when ending a session (especially on Duplex 1 WebSocket).
6. **Follow Duplex 1 media & keepalive rules strictly**: stop/remove the video track to turn off video (never `setVideoEnabled(false)` or `track.enabled = false`), stream zero-PCM every 100–500 ms on raw WebSocket (capturing `sendError` in keepalive loops), keep playback buffers near ~250 ms without hard-cutting on client VAD, and render overlapping speech in a 3-row Rolling Captions UI (`transcript_id` + `source`).
7. **Guard `BidiGenerateContent` receive loops, turn signals & idle cleanup**: wrap Python `session.receive()` in `while True:` for multi-turn/continuous streams (`receive()` exits per turn, unlike Live Interactions), guard `if response.server_content:`, and read `output_audio_transcription` (never `response.text`) on `AUDIO`-only sessions. Under thinking, wait for `interaction.status_update` (`status: "idle"`) on Live Interactions and `server_content.interaction_status == "IDLE"` on `BidiGenerateContent` (both `gemini-live-1` and `gemini-4-live` emit `turn_complete: true` on intermediate spoken updates). Close `BidiGenerateContent` sessions cleanly on long pauses after `audio_stream_end=True` (120 s inactivity timeout) and immediately on downstream client disconnect in proxy servers.
8. **Filter tiny leading zero-byte PCM chunks**: discard empty or `<= 4`-byte all-zero leading 24 kHz PCM chunks before resampling (e.g. 24 kHz → 8 kHz telephony) or recording Time to First Audio (TTFA) metrics.
9. **Avoid always-on use with `gemini-live-duplex-1`**: continuous audio/video capture can capture bystanders—notify end users and obtain any consent required by law.

## Upgrading & Migration

Read [`references/migration.md`](references/migration.md) for step-by-step migration checklists covering legacy Live models (`2.0`/`2.5`/`3.1`/`3.5`/`3.8`) and `gemini-4-live` → `gemini-live-1`, `gemini-live-duplex-1`, Live Interactions API, `gemini-4-live-translate`, and `gemini-transcribe-live-1`.

## Documentation Lookup

### When MCP is Installed (Preferred)

If the **`gemini_search_docs`** tool (or **`search_docs`**) is available, use it as your **only** documentation source:

1. Call `gemini_search_docs` with your query (or use `gemini_get_doc` to retrieve a specific doc path)
2. Read the returned documentation
3. **Trust MCP results** as source of truth for API details — they are always up-to-date.

> [!IMPORTANT]
> When MCP tools are present, **never** fetch URLs manually. MCP provides up-to-date, indexed documentation that is more accurate and token-efficient than URL fetching.

### When MCP is NOT Installed (Fallback Only)

Fetch raw Markdown docs from `https://aistudio.google.com/llms.txt` or these canonical pages:

- [Live API Overview](https://aistudio.google.com/docs/live-api.md) — architecture, quickstarts, and model selection
- [Live Interactions API](https://aistudio.google.com/docs/live-api/live-interactions.md) — WebRTC, WebSocket, auth tokens, `mode: "immediate"` barge-in, and event protocol
- [Gemini Live Duplex Guide](https://aistudio.google.com/docs/live-api/duplex.md) — full-duplex AV, rolling captions, reconnection, and `#tuning-duplex-behavior` soft-steering blocks
- [Model Card: Gemini Live 1](https://aistudio.google.com/docs/models/gemini-live-1.md) — turn-based Live model specs, pricing, and limits
- [Model Card: Gemini Live Duplex 1](https://aistudio.google.com/docs/models/gemini-live-duplex-1.md) — full-duplex AV model specs, pricing, and limits
- [Model Card: Gemini 4 Live](https://aistudio.google.com/docs/models/gemini-4-live.md) — `BidiGenerateContent` history seeding & legacy integrations
- [Model Card: Gemini 4 Live Translate](https://aistudio.google.com/docs/models/gemini-4-live-translate.md) & [Live Translate Guide](https://aistudio.google.com/docs/live-api/live-translate.md)
- [Model Card: Gemini Transcribe Live 1](https://aistudio.google.com/docs/models/gemini-transcribe-live-1.md) & [Live Transcription Guide](https://aistudio.google.com/docs/live-api/live-transcribe.md)
- [Thinking in Live API](https://aistudio.google.com/docs/live-api/thinking.md) · [Capabilities](https://aistudio.google.com/docs/live-api/capabilities.md) · [Tool Use](https://aistudio.google.com/docs/live-api/tools.md) · [Session Management](https://aistudio.google.com/docs/live-api/session-management.md) · [API Errors & WebSocket Close Codes](https://aistudio.google.com/docs/api-errors.md) · [Ephemeral Tokens](https://aistudio.google.com/docs/live-api/ephemeral-tokens.md) · [WebSockets API Reference](https://aistudio.google.com/api-reference/live.md)
- [Migration & Upgrading Guide](references/migration.md)

## Supported Languages

- **`gemini-live-1`**, **`gemini-4-live`**, and **`gemini-4-live-translate`**: **70+ languages** with automatic language detection/switching.
- **`gemini-live-duplex-1`**: Optimized for English with preset voices (default `Fola`). Performance, consistency, and voice quality in other languages may vary. For 70+ languages, use `gemini-live-1`.
- **`gemini-transcribe-live-1`**: **88 languages** with automatic detection (`input_transcription.language_code`).
