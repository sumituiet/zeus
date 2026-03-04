// scripts/startup.mjs
// Runs before Next.js starts: ensures DB, whisper model, piper model, and Ollama models are ready.

import { execSync, spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import https from 'https';
import http from 'http';

const DB_PATH = process.env.DB_PATH || '/data/app.db';
const WHISPER_MODEL_PATH = process.env.WHISPER_MODEL_PATH || '/models/whisper/ggml-base.en.bin';
const PIPER_VOICE_PATH = process.env.PIPER_VOICE_PATH || '/models/piper/en_US-lessac-medium.onnx';
const PIPER_VOICE_JSON = process.env.PIPER_VOICE_JSON || '/models/piper/en_US-lessac-medium.onnx.json';
const OLLAMA_HOST = process.env.OLLAMA_HOST || 'http://ollama:11434';
const LLM_MODEL = process.env.LLM_MODEL || 'phi4-mini';
const EMBED_MODEL = process.env.EMBED_MODEL || 'nomic-embed-text';
const MIN_WHISPER_MODEL_BYTES = 100 * 1024 * 1024; // base.en is ~140MB

function downloadFile(url, dest, redirectCount = 0) {
  return new Promise((resolve, reject) => {
    console.log(`Downloading ${url} -> ${dest}`);
    const dir = path.dirname(dest);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

    const file = fs.createWriteStream(dest);
    const requestUrl = new URL(url);
    const get = requestUrl.protocol === 'https:' ? https.get : http.get;

    get(requestUrl, (response) => {
      if (response.statusCode >= 300 && response.statusCode < 400 && response.headers.location) {
        if (redirectCount > 10) {
          file.close();
          if (fs.existsSync(dest)) fs.unlinkSync(dest);
          return reject(new Error(`Too many redirects while downloading ${url}`));
        }
        const redirectedUrl = new URL(response.headers.location, requestUrl).toString();
        file.close();
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        return downloadFile(redirectedUrl, dest, redirectCount + 1).then(resolve).catch(reject);
      }
      if (response.statusCode !== 200) {
        file.close();
        if (fs.existsSync(dest)) fs.unlinkSync(dest);
        return reject(new Error(`HTTP ${response.statusCode} for ${url}`));
      }
      const total = parseInt(response.headers['content-length'] || '0', 10);
      let downloaded = 0;
      response.on('data', (chunk) => {
        downloaded += chunk.length;
        if (total > 0) {
          const pct = ((downloaded / total) * 100).toFixed(1);
          process.stdout.write(`\r  ${pct}% (${(downloaded / 1048576).toFixed(1)}MB / ${(total / 1048576).toFixed(1)}MB)`);
        }
      });
      response.pipe(file);
      file.on('finish', () => {
        file.close();
        console.log('\n  Download complete.');
        resolve();
      });
    }).on('error', (err) => {
      file.close();
      if (fs.existsSync(dest)) fs.unlinkSync(dest);
      reject(err);
    });
  });
}

async function ensureWhisperModel() {
  if (fs.existsSync(WHISPER_MODEL_PATH)) {
    try {
      const stat = fs.statSync(WHISPER_MODEL_PATH);
      if (stat.size >= MIN_WHISPER_MODEL_BYTES) {
        console.log(`Whisper model already present (${(stat.size / 1048576).toFixed(1)}MB).`);
        return;
      }
      console.warn(`Whisper model is too small (${stat.size} bytes). Re-downloading...`);
      fs.unlinkSync(WHISPER_MODEL_PATH);
    } catch (err) {
      console.warn('Failed to validate existing whisper model. Re-downloading...', err);
      try {
        fs.unlinkSync(WHISPER_MODEL_PATH);
      } catch {}
    }
  }

  const url = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin';
  await downloadFile(url, WHISPER_MODEL_PATH);

  const stat = fs.statSync(WHISPER_MODEL_PATH);
  if (stat.size < MIN_WHISPER_MODEL_BYTES) {
    throw new Error(
      `Downloaded whisper model looks invalid (${stat.size} bytes). Expected at least ${MIN_WHISPER_MODEL_BYTES} bytes.`
    );
  }
  console.log(`Whisper model ready (${(stat.size / 1048576).toFixed(1)}MB).`);
}

async function ensurePiperVoice() {
  if (fs.existsSync(PIPER_VOICE_PATH) && fs.existsSync(PIPER_VOICE_JSON)) {
    console.log('Piper voice already present.');
    return;
  }
  const base = 'https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium';
  await downloadFile(`${base}/en_US-lessac-medium.onnx`, PIPER_VOICE_PATH);
  await downloadFile(`${base}/en_US-lessac-medium.onnx.json`, PIPER_VOICE_JSON);
}

async function pullOllamaModel(model) {
  console.log(`Pulling Ollama model: ${model} ...`);
  return new Promise((resolve, reject) => {
    const url = new URL('/api/pull', OLLAMA_HOST);
    const body = JSON.stringify({ name: model });
    const opts = {
      hostname: url.hostname,
      port: url.port,
      path: url.pathname,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    };
    const req = http.request(opts, (res) => {
      let output = '';
      res.on('data', (chunk) => {
        const text = chunk.toString();
        output += text;
        // Ollama streams JSON lines with status
        for (const line of text.split('\n')) {
          if (!line.trim()) continue;
          try {
            const j = JSON.parse(line);
            if (j.status) process.stdout.write(`\r  ${j.status}`);
          } catch {}
        }
      });
      res.on('end', () => {
        console.log(`\n  Model ${model} ready.`);
        resolve();
      });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

async function ensureOllamaModels() {
  // Wait for Ollama to be reachable
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${OLLAMA_HOST}/api/tags`);
      if (res.ok) break;
    } catch {}
    console.log('Waiting for Ollama...');
    await new Promise((r) => setTimeout(r, 3000));
  }

  await pullOllamaModel(LLM_MODEL);
  await pullOllamaModel(EMBED_MODEL);
}

function ensureDb() {
  const dir = path.dirname(DB_PATH);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  // We use the compiled better-sqlite3 directly here via a simpler approach:
  // Just create the file and let the Next.js app handle schema on first access.
  // The Next.js db module auto-creates schema + seed.
  if (!fs.existsSync(DB_PATH)) {
    console.log('DB will be created on first access by the app.');
  } else {
    console.log('DB already exists.');
  }
}

async function main() {
  console.log('=== Zeus Restaurant Agent Startup ===');

  ensureDb();

  await Promise.all([
    ensureWhisperModel(),
    ensurePiperVoice(),
  ]);

  await ensureOllamaModels();

  console.log('=== Startup complete ===');
}

main().catch((err) => {
  console.error('Startup error:', err);
  process.exit(1);
});
