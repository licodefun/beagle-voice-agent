// Voice-message ASR for the text agent (Wei, 2026-12-08): a Beagle
// voice note arrives as a file message with empty text. The text agent
// decodes it to 16 kHz s16le mono PCM and transcribes it with the
// shared worker's 'asr' op — the LOCAL faster-whisper on this VM
// (Wei: "use your local virtual machine to do that, Whisper is good
// enough"). The worker caps one asr call at 20 s of audio, so the PCM
// is chunked at 18 s and the chunk transcripts are joined.

export const AUDIO_FILE_RE = /\.(m4a|mp3|wav|ogg|opus|aac|webm|amr|flac)$/i;

export function isAudioFile(file) {
  const name = (file && typeof file.name === 'string') ? file.name : '';
  return AUDIO_FILE_RE.test(name);
}

// 18 s of 16 kHz 16-bit mono PCM — safely under the worker's 20 s cap.
export const ASR_CHUNK_BYTES = 16000 * 2 * 18;

export function splitPcm(buf, chunkBytes = ASR_CHUNK_BYTES) {
  const chunks = [];
  for (let off = 0; off < buf.length; off += chunkBytes) {
    chunks.push(buf.subarray(off, Math.min(buf.length, off + chunkBytes)));
  }
  return chunks;
}

// asrCall(base64Pcm) -> Promise<{ text }> (the worker's asr op).
export async function transcribePcm(buf, asrCall) {
  const parts = [];
  for (const chunk of splitPcm(buf)) {
    const res = await asrCall(chunk.toString('base64'));
    if (res && res.text) parts.push(String(res.text).trim());
  }
  return parts.filter(Boolean).join(' ').trim();
}
