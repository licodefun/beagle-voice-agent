import test from 'node:test';
import assert from 'node:assert/strict';
import { isAudioFile, splitPcm, transcribePcm, ASR_CHUNK_BYTES } from '../lib/voice-asr.js';

test('audio files are detected', () => {
  for (const name of ['voice-1796748138975-21317.m4a', 'note.mp3', 'a.wav', 'b.ogg', 'c.opus', 'd.aac', 'e.webm', 'f.amr', 'g.flac', 'VOICE_2.m4a']) {
    assert.equal(isAudioFile({ name }), true, name);
  }
});

test('non-audio files are not detected', () => {
  for (const f of [{ name: 'photo.jpg' }, { name: 'doc.pdf' }, { name: 'voice-notes.txt' }, {}, { name: 42 }, null, undefined]) {
    assert.equal(isAudioFile(f), false, JSON.stringify(f));
  }
});

test('pcm splits into <=18s chunks', () => {
  const buf = Buffer.alloc(ASR_CHUNK_BYTES * 2 + 100, 1);
  const chunks = splitPcm(buf);
  assert.equal(chunks.length, 3);
  assert.equal(chunks[0].length, ASR_CHUNK_BYTES);
  assert.equal(chunks[2].length, 100);
  assert.equal(Buffer.concat(chunks).length, buf.length);
  assert.deepEqual(splitPcm(Buffer.alloc(0)), []);
});

test('transcribePcm joins chunk transcripts in order', async () => {
  const buf = Buffer.alloc(ASR_CHUNK_BYTES + 10, 7);
  const seen = [];
  const text = await transcribePcm(buf, async (b64) => {
    seen.push(Buffer.from(b64, 'base64').length);
    return { text: ' part' + seen.length + ' ' };
  });
  assert.equal(text, 'part1 part2');
  assert.deepEqual(seen, [ASR_CHUNK_BYTES, 10]);
});

test('transcribePcm skips empty chunk results', async () => {
  const buf = Buffer.alloc(ASR_CHUNK_BYTES + 10, 7);
  let n = 0;
  const text = await transcribePcm(buf, async () => (++n === 1 ? { text: '' } : { text: 'hello' }));
  assert.equal(text, 'hello');
});
