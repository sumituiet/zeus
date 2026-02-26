import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { v4 as uuidv4 } from 'uuid';

const WHISPER_CLI = process.env.WHISPER_CLI || 'whisper-cli';
const WHISPER_MODEL = process.env.WHISPER_MODEL_PATH || '/models/whisper/ggml-base.en.bin';
const WHISPER_PROMPT =
  process.env.WHISPER_PROMPT ||
  'Restaurant ordering terms: Coca-Cola, Diet Coke, Sprite, water, cheeseburger, burger, chicken burger, grilled chicken, fries, onion rings, salad, steak, salmon bowl.';
const PIPER_CLI = process.env.PIPER_CLI || 'piper';
const PIPER_VOICE = process.env.PIPER_VOICE_PATH || '/models/piper/en_US-lessac-medium.onnx';
const PIPER_VOICE_JSON = process.env.PIPER_VOICE_JSON || '/models/piper/en_US-lessac-medium.onnx.json';

function tmpFile(ext: string): string {
  return path.join(os.tmpdir(), `zeus-${uuidv4()}${ext}`);
}

function cleanUp(...files: string[]) {
  for (const f of files) {
    try {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    } catch {}
  }
}

function runProcess(
  cmd: string,
  args: string[],
  options?: { input?: Buffer; timeout?: number }
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      timeout: options?.timeout || 30000,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    proc.stdout.on('data', (d) => (stdout += d.toString()));
    proc.stderr.on('data', (d) => (stderr += d.toString()));

    if (options?.input) {
      proc.stdin.write(options.input);
      proc.stdin.end();
    } else {
      proc.stdin.end();
    }

    proc.on('close', (code) => {
      resolve({ stdout, stderr, code: code ?? 1 });
    });

    proc.on('error', (err) => {
      reject(err);
    });
  });
}

/**
 * Convert audio buffer to 16kHz mono WAV using ffmpeg.
 */
export async function convertToWav(inputBuffer: Buffer, mimeType: string): Promise<string> {
  // Determine input format hint
  let inputFormat = 'webm';
  if (mimeType.includes('ogg')) inputFormat = 'ogg';
  else if (mimeType.includes('mp4') || mimeType.includes('m4a')) inputFormat = 'mp4';
  else if (mimeType.includes('wav')) inputFormat = 'wav';
  else if (mimeType.includes('webm')) inputFormat = 'webm';

  const inputPath = tmpFile(`.${inputFormat}`);
  const outputPath = tmpFile('.wav');

  fs.writeFileSync(inputPath, inputBuffer);

  try {
    const result = await runProcess('ffmpeg', [
      '-y',
      '-i', inputPath,
      '-ar', '16000',
      '-ac', '1',
      '-sample_fmt', 's16',
      '-f', 'wav',
      outputPath,
    ], { timeout: 15000 });

    if (result.code !== 0) {
      throw new Error(`ffmpeg failed: ${result.stderr}`);
    }

    return outputPath;
  } finally {
    cleanUp(inputPath);
  }
}

/**
 * Run whisper.cpp on a WAV file and return the transcript.
 */
export async function transcribeAudio(wavPath: string): Promise<string> {
  if (!fs.existsSync(WHISPER_MODEL)) {
    cleanUp(wavPath);
    throw new Error(`Whisper model not found at ${WHISPER_MODEL}`);
  }

  const result = await runProcess(WHISPER_CLI, [
    '-m', WHISPER_MODEL,
    '-f', wavPath,
    '-l', 'en',
    '--prompt', WHISPER_PROMPT,
    '-nt',       // no timestamps
    '--no-prints', // suppress progress
  ], { timeout: 60000 });

  // Clean up the wav file
  cleanUp(wavPath);

  if (result.code !== 0) {
    console.error('Whisper stderr:', result.stderr);
    throw new Error(`Whisper failed with code ${result.code}`);
  }

  // Parse output: whisper.cpp outputs text lines, possibly with timestamps
  // With -nt flag, it outputs plain text
  const text = result.stdout
    .split('\n')
    .map((line) => line.replace(/^\[.*?\]\s*/, '').trim()) // Remove any timestamp prefixes
    .filter((line) => line.length > 0)
    .join(' ')
    .trim();

  return text;
}

/**
 * Generate TTS audio from text using piper, return WAV buffer.
 */
export async function synthesizeSpeech(text: string): Promise<Buffer> {
  const normalized = text.trim();
  if (!normalized) {
    throw new Error('Piper TTS skipped: empty text');
  }

  const outputPath = tmpFile('.wav');

  try {
    // Mode 1: plain text over stdin.
    let result = await runProcess(PIPER_CLI, [
      '--model', PIPER_VOICE,
      '--config', PIPER_VOICE_JSON,
      '--output_file', outputPath,
    ], {
      input: Buffer.from(normalized, 'utf-8'),
      timeout: 30000,
    });

    // Mode 2 fallback: some piper builds expect JSON lines on stdin.
    if (result.code !== 0 && /json\.exception\.parse_error/i.test(result.stderr)) {
      result = await runProcess(PIPER_CLI, [
        '--model', PIPER_VOICE,
        '--config', PIPER_VOICE_JSON,
        '--json-input',
        '--output_file', outputPath,
      ], {
        input: Buffer.from(`${JSON.stringify({ text: normalized })}\n`, 'utf-8'),
        timeout: 30000,
      });
    }

    if (result.code !== 0) {
      console.error('Piper stderr:', result.stderr);
      throw new Error(`Piper TTS failed with code ${result.code}`);
    }

    const wavBuffer = fs.readFileSync(outputPath);
    return wavBuffer;
  } finally {
    cleanUp(outputPath);
  }
}
