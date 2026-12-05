import test from 'node:test';
import assert from 'node:assert/strict';
import { HQ_PEER, isUnknownReply, escalationId, holdingReply, hqQuestionText, parseHqAnswer, resolveHqAnswer } from '../lib/hq-escalation.js';

const USER = 'USERPEER1111111111111111111111111111111111111';

test('explicit worker signals count as unknown', () => {
  // beagle_faq.unknown_pricing() — deterministic "not specified" reply
  assert.equal(isUnknownReply({ reply: "The official pages I've checked don't specify that price; confirm with the Beagle team before paying.", replySource: 'documented-unknown-pricing' }), true);
  assert.equal(isUnknownReply({ reply: '已核对的官方资料没有注明这项价格，付款前请向Beagle团队确认。', replySource: 'documented-unknown-pricing' }), true);
  // grounding.text_reply_repair() degraded / snag swaps
  assert.equal(isUnknownReply({ reply: "My main models are unreachable right now (the 4090 is offline and Gemini is erroring), so I can't answer that properly at the moment — please ask again once they're back.", replySource: 'local-model-public', misheardGuard: 'text-fallback' }), true);
  assert.equal(isUnknownReply({ reply: '抱歉，我刚才回答时出了点问题，请再发一次。', replySource: 'local-model-public', misheardGuard: 'text-fallback' }), true);
});

test('model admissions of ignorance count as unknown (EN + ZH)', () => {
  for (const r of [
    "I don't know whether Beagle supports that yet.",
    'I am not sure how group admins export member lists.',
    "I can't verify that from the official docs.",
    '我不知道这个功能在哪里设置。',
    '这个我不清楚，也无法确认。',
    '目前没有相关信息。',
  ]) {
    assert.equal(isUnknownReply({ reply: r, replySource: 'local-model-public' }), true, r);
  }
});

test('substantive and deterministic replies never escalate', () => {
  // scope redirect is a complete answer for off-topic user questions
  assert.equal(isUnknownReply({ reply: "I'm Noor, Wei's AI assistant; for friends I can help with BeagleChat, its SDKs, or this voice agent's development story.", replySource: 'scope-redirect' }), false);
  // deterministic replies are substantive by construction — even if the
  // wording happened to contain an admission-shaped phrase, the pattern
  // gate only applies to local-model-* sources
  assert.equal(isUnknownReply({ reply: "I'm Noor, an AI assistant here on Beagle.", replySource: 'identity-deterministic' }), false);
  assert.equal(isUnknownReply({ reply: 'Beagle identities are keypairs generated on your device; no phone or email is needed.', replySource: 'local-model-public' }), false);
  assert.equal(isUnknownReply({ reply: '', replySource: 'local-model-public' }), false);
  assert.equal(isUnknownReply(null), false);
});

test('escalation id is deterministic per peer+message and differs across messages', () => {
  assert.equal(escalationId(USER, 'm1'), escalationId(USER, 'm1'));
  assert.notEqual(escalationId(USER, 'm1'), escalationId(USER, 'm2'));
  assert.notEqual(escalationId(USER, 'm1'), escalationId(HQ_PEER, 'm1'));
  assert.match(escalationId(USER, 'm1'), /^esc-[0-9a-f]{12}$/);
});

test('holding + HQ question texts carry the marker contract', () => {
  assert.match(holdingReply(false), /checking with the Beagle team/);
  assert.match(holdingReply(true), /Beagle 团队确认/);
  const q = hqQuestionText('esc-abc123abc123', 'How do I export my keys?');
  assert.match(q, /\[HQ-ANSWER esc-abc123abc123\]/);
  assert.match(q, /How do I export my keys\?/);
});

test('HQ answer interception against a fake pending store', () => {
  // Fake store: one pending escalation, as persisted in the state file.
  const pending = { 'esc-abc123abc123': { id: 'esc-abc123abc123', peer: USER, question: 'q', ts: 1, holdingSent: true, hqSent: true } };
  // A marker reply forwards to the original user peer…
  const fwd = resolveHqAnswer(pending, '[HQ-ANSWER esc-abc123abc123] Use Settings → Keys → Export.');
  assert.deepEqual(fwd, { action: 'forward', id: 'esc-abc123abc123', peer: USER, body: 'Use Settings → Keys → Export.' });
  // …and once text-agent clears the entry, a repeat of the same marker
  // is a stale id: dropped, not forwarded a second time.
  delete pending['esc-abc123abc123'];
  assert.equal(resolveHqAnswer(pending, '[HQ-ANSWER esc-abc123abc123] Use Settings → Keys → Export.').action, 'drop');
  // Unknown id and empty body are dropped; ordinary HQ text is untouched.
  assert.equal(resolveHqAnswer(pending, '[HQ-ANSWER esc-000000000000] hi').action, 'drop');
  pending['esc-abc123abc123'] = { id: 'esc-abc123abc123', peer: USER };
  assert.equal(resolveHqAnswer(pending, '[HQ-ANSWER esc-abc123abc123]   ').action, 'drop');
  assert.equal(resolveHqAnswer(pending, 'Morning — the relay deploy is done.'), null);
  assert.equal(parseHqAnswer('no marker here'), null);
});
