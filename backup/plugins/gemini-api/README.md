# Gemini API

Equip your agent with current SDK patterns, CLI workflows, model identifiers,
and live documentation lookup for building with the
[Gemini API](https://aistudio.google.com/docs).

## What's included

### Skills

| Skill | Description |
| :--- | :--- |
| `gemini-api-dev` | Build applications with the [Interactions API](https://aistudio.google.com/docs/interactions-overview) and [Decisions API](https://aistudio.google.com/docs/decisions-api) (`gemini-helium`, `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`). Covers text generation, stateful multi-turn chat, streaming, function calling, structured output, calibrated decisions (`gemini-decision-2`), image generation and editing (`gemini-nano-banana-3` / Nano Banana 3), audio transcription (`gemini-transcribe-1`), speech generation (TTS), Voice Design, Voice Replication, Voice Remixing, music generation and editing (`lyria-4`), managed agents, Deep Research, and migrations from `generateContent`. |
| `gemini-embeddings-rag` | Build retrieval-augmented generation (RAG) with Gemini embeddings (`gemini-embedding-2`, `gemini-embedding-001`) and managed File Search. Covers retrieval design, Matryoshka dimensions, chunking, vector stores, File Search stores, metadata filters, and citations. |
| `gemini-live-api-dev` | Build low-latency, bidirectional voice and video applications with **Gemini Live 1** (`gemini-live-1`), **Gemini Live Duplex 1** (`gemini-live-duplex-1`), `gemini-4-live`, `gemini-4-live-translate`, and `gemini-transcribe-live-1` over the [Live Interactions API](https://aistudio.google.com/docs/live-api/live-interactions) (`v1beta` WebRTC and WebSocket) and `BidiGenerateContent` (WebSocket). Covers WebRTC media tracks and DataChannel events, interaction-scoped ephemeral auth tokens, `mode: "immediate"` text barge-in, 2,000+ preset voices (default `Fola`), background reasoning, asynchronous non-blocking tool calls, Duplex tuning, real-time transcription, live speech translation, and session management. |
| `gemini-omni-flash-api` | Generate and edit videos with Gemini Omni Flash using the Interactions API, including text-to-video, first-and-last-frame transitions, reference-guided generation, and video extensions. |
| `genie-4-live-world` | Build real-time interactive 3D/video world generation and simulation apps with Genie 4 (`models/genie-4`) over `interactions.connect()` (WebRTC and WebSocket), including ephemeral auth tokens, `world_setup`, keyboard `user_action` controls, and mid-session prompt steering. |
| `gemini-api-cli` | Call the Gemini API from the shell with the [`gemini-api` CLI](https://aistudio.google.com/docs/cli). Covers media generation (images, TTS, music, video), local file and YouTube analysis, audio and video transcription, Deep Research, and sandboxed agents. |

### MCP server

- **`gemini-api-docs`** (`https://gemini-api-docs-mcp.dev`): Provides
  `gemini_search_docs` and `gemini_get_doc` so your agent can search and read
  official Gemini API documentation directly without manual URL fetching.

## Prerequisites

1. **API key**: Set the `GEMINI_API_KEY` environment variable with a key from
   [Google AI Studio](https://aistudio.google.com/apikey).
2. **SDK installation**:
   - **Python**: `pip install -U google-genai`
   - **JavaScript / TypeScript**: `npm install @google/genai`
3. **CLI installation** *(optional, for shell workflows)*:
   - `curl -fsSL https://raw.githubusercontent.com/google-gemini/gemini-api-cli/main/scripts/install.sh | bash`

## Example prompts

- *"Build a stateful multi-turn chat script using the Interactions API and the
  latest models."*
- *"Create a real-time voice agent using the Gemini Live API and non-blocking
  function calling."*
- *"Generate multi-speaker dialogue audio using the latest Gemini TTS models
  and `speech_metadata` annotations."*
- *"Use the `gemini-api` CLI to transcribe `./interview.mp4` to an SRT file and
  summarize the action items."*
- *"Migrate `src/` from `client.models.generate_content` to
  `client.interactions.create`."*

## Resources

- [Gemini API Documentation in Google AI Studio](https://aistudio.google.com/docs)
- [Interactions API Guide](https://aistudio.google.com/docs/interactions-overview)
- [GitHub Repository (`google-gemini/gemini-skills`)](https://github.com/google-gemini/gemini-skills)
