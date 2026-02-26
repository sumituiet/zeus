# Zeus - AI Restaurant Ordering Agent

A fully functional AI-powered restaurant ordering web app with voice and text interaction, built with Next.js, Ollama, and local voice processing.

## Features

- **Text & Voice Ordering** - Type or speak your order
- **Smart Menu Matching** - Hybrid lexical + semantic matching using Fuse.js + Ollama embeddings
- **Conversational AI** - Powered by Ollama (local LLM)
- **Disambiguation** - Asks clarifying questions when multiple items match
- **Required Modifiers** - Asks for steak temperature, etc.
- **Order Confirmation** - Read-back and explicit confirmation before placing
- **Voice Pipeline** - whisper.cpp (ASR) + piper (TTS) + ffmpeg
- **Barge-in Support** - Speaking interrupts assistant audio playback
- **SQLite Database** - Zero-config, auto-seeded with demo data

## Quick Start

### Prerequisites

- Docker & Docker Compose installed
- At least 8GB RAM available (for Ollama LLM)
- ~5GB disk space (for models)

### Run

```bash
docker compose up --build
```

Then open **http://localhost:3000**

First startup will take several minutes as it downloads:
1. Ollama LLM model (size varies by model, default: phi4-mini)
2. Ollama embeddings model (~274MB for nomic-embed-text)
3. Whisper ASR model (~142MB)
4. Piper TTS voice (~100MB)

Subsequent starts are fast since models are cached in Docker volumes.

### Try It

1. Type: **"I want a large coke"** - Should add Coca-Cola 500ml to cart
2. Type: **"I want a steak"** - Should ask for temperature (rare/medium/well-done)
3. Type: **"Add fries and a cheeseburger"** - Adds both items
4. Click **Checkout** - Shows order summary for confirmation
5. Click **Place Order** - Persists order to SQLite

### Voice

1. Click the microphone button
2. Speak your order
3. Recording auto-stops after ~1.2s of silence
4. Server transcribes, processes, and responds with audio

## Configuration

### Environment Variables

| Variable | Default | Description |
|----------|---------|-------------|
| `LLM_MODEL` | `phi4-mini` | Ollama LLM model for dialogue |
| `EMBED_MODEL` | `nomic-embed-text` | Ollama model for embeddings |
| `USE_LANGGRAPH` | `true` | Enable LangGraph tool-calling intent orchestration |
| `OLLAMA_HOST` | `http://ollama:11434` | Ollama API URL |
| `DB_PATH` | `/data/app.db` | SQLite database path |

### Changing the LLM Model

Edit `.env` or pass directly:

```bash
LLM_MODEL=qwen2.5:3b docker compose up --build
```

Available models: any Ollama-compatible model. Larger models give better results but need more RAM/VRAM.

## Architecture

```
Browser (localhost:3000)
  |
  +-- Next.js App (TypeScript, App Router)
  |     |-- UI: Menu Explorer + Chat + Cart (React client component)
  |     |-- API Routes:
  |     |     GET  /api/menu/[restaurant_id]
  |     |     POST /api/session
  |     |     POST /api/chat          (text + voice)
  |     |     POST /api/orders/submit
  |     |     GET  /api/orders/[order_id]
  |     |-- Server-side orchestration:
  |           ASR (whisper.cpp) -> LLM (Ollama) -> Matching -> TTS (piper)
  |
  +-- Ollama Container
  |     |-- LLM: phi4-mini
  |     |-- Embeddings: nomic-embed-text
  |
  +-- SQLite (single file in /data/app.db)
```

### Order Matching Pipeline

1. **LLM Intent Parsing** - Ollama extracts structured JSON intent from user text
2. **Deterministic Matching** - Fuse.js (lexical) + Ollama embeddings (semantic) combined scoring
3. **Disambiguation** - If scores are too close, asks user to pick
4. **Modifier Resolution** - Checks required modifiers, asks if missing
5. **Cart Update** - Persists state to SQLite session

## Database Schema

- `restaurants` - Restaurant info
- `menu_items` - Menu items with category, price, availability
- `menu_synonyms` - Alternative names for items (e.g., "coke" -> Coca-Cola)
- `modifiers` - Item modifiers (e.g., steak temperature)
- `sessions` - Conversation state + cart (JSON)
- `orders` - Placed orders with payload and status

## Demo Menu

| Item | Price | Modifiers |
|------|-------|-----------|
| Coca-Cola 330ml | $2.50 | - |
| Coca-Cola 500ml | $3.50 | - |
| Classic Burger | $8.99 | - |
| Cheese Burger | $9.99 | - |
| Bacon Burger | $11.99 | - |
| Veggie Burger | $9.99 | - |
| Ribeye Steak | $24.99 | temperature (REQUIRED) |
| French Fries | $3.99 | size (optional) |
| Garden Salad | $5.99 | - |
| Chocolate Brownie | $6.99 | - |
| NY Cheesecake | $7.99 | - |

## Troubleshooting

### "Waiting for Ollama..." on startup
Ollama needs time to start. Wait for the healthcheck to pass (30-60s).

### Models downloading slowly
First run downloads ~2.5GB of models. This is one-time; they persist in Docker volumes.

### Voice not working
- Ensure browser has microphone permission
- HTTPS may be required in some browsers for mic access (localhost is usually exempt)
- Check container logs: `docker compose logs web`

### Out of memory
- Memory usage depends on the chosen model.
- For lower memory use, pick a smaller model via `LLM_MODEL=<model-name>`.
- Ensure Docker has enough memory allocated (8GB recommended)

### Resetting data
```bash
docker compose down -v   # removes volumes (models + data)
docker compose up --build
```

## Tech Stack

- **Frontend**: Next.js 16, React 19, Tailwind CSS
- **Backend**: Next.js API Routes (Node.js runtime)
- **LLM**: Ollama (local)
- **ASR**: whisper.cpp (local, C++)
- **TTS**: piper (local, C++)
- **Audio**: ffmpeg
- **Database**: SQLite via better-sqlite3
- **Matching**: Fuse.js + Ollama embeddings
- **Validation**: Zod
- **Deployment**: Docker Compose
