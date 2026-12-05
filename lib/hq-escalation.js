// HQ escalation for USER help questions (Wei, 2026-12-04): when Noor is
// acting as a user help assistant and does not know how to answer a
// Beagle question from a user peer, she must ask Decent HQ FIRST over
// the mesh and only answer the user after HQ replies — no guessing.
//
// This module holds the pure, testable pieces: unknown-reply detection,
// the escalation-id derivation, the holding / HQ-question texts, and
// resolving an inbound [HQ-ANSWER <id>] marker against the pending
// store. text-agent.js owns the I/O (worker, daemon, state file).
import { createHash } from 'node:crypto';

export const HQ_PEER = 'HTkF2BMBDYEqUCJJzcTiMu1GzMUaLCF9pzAXB3rCw2gn'; // Decent HQ

// --- Unknown detection -------------------------------------------------
// The worker (local-worker.py) returns no explicit "unknown" flag, so
// detection layers the signals it DOES return, most reliable first:
//  1. replySource 'documented-unknown-pricing' — the deterministic
//     unknown_pricing() reply in beagle_faq.py ("the official pages
//     don't specify that price; confirm with the Beagle team").
//  2. misheardGuard 'text-fallback' — grounding.py text_reply_repair()
//     swapped the model reply for the text snag line or the degraded
//     line ("my main models are unreachable… can't answer properly"):
//     by construction the agent did not produce a real answer.
//  3. A tight admission pattern, applied ONLY to model-generated
//     replies (replySource 'local-model-*'): deterministic replies
//     (identity, capabilities, clock, stack, role correction) and the
//     scope redirect are substantive by construction and never match.
// Deliberately NOT unknown: 'scope-redirect' (off-topic redirect is a
// complete answer for a user peer, not a Beagle question we failed).
const UNKNOWN_EN = /\b(i (?:don'?t|do not) know|i'?m not sure|i am not sure|not sure (?:about|whether|if|how)|can(?:'?t|not) (?:verify|confirm)|no (?:information|details|record) (?:about|on|available)|i (?:don'?t|do not) have (?:that |any )?(?:information|details|info))\b/i;
const UNKNOWN_ZH = /(不知道|不清楚|不确定|无法确认|无法核实|不能确认|没有(相关)?(信息|资料)|暂无(相关)?(信息|资料))/;
export function isUnknownReply(res) {
  if (!res || !res.reply) return false;
  if (res.replySource === 'documented-unknown-pricing') return true;
  if (res.misheardGuard === 'text-fallback') return true;
  if (typeof res.replySource === 'string' && res.replySource.startsWith('local-model-')) {
    return UNKNOWN_EN.test(res.reply) || UNKNOWN_ZH.test(res.reply);
  }
  return false;
}

// --- Escalation ids ----------------------------------------------------
// Derived deterministically from user peer + inbound message id, so a
// re-delivered copy of the same user message maps to the SAME id and
// the pending-entry check in text-agent.js dedupes it (one pending
// escalation per user message).
export function escalationId(peer, msgKey) {
  const h = createHash('sha256').update(String(peer) + ':' + String(msgKey)).digest('hex').slice(0, 12);
  return 'esc-' + h;
}

// --- Texts ---------------------------------------------------------------
export function holdingReply(zh) {
  return zh
    ? '这个我不知道——我正在向 Beagle 团队确认，一有回复就马上在这里告诉你。'
    : "I don't know that one — I'm checking with the Beagle team and I'll reply here as soon as I hear back.";
}

export function hqQuestionText(id, question) {
  return '[user-help escalation ' + id + '] A Beagle user asked me a help question I don\'t know how to answer. ' +
    'Please reply to me starting with the marker [HQ-ANSWER ' + id + '] followed by the answer I should send the user. ' +
    'User question: ' + question;
}

// --- HQ answer interception ----------------------------------------------
// Parse a leading [HQ-ANSWER <id>] marker. Returns null for ordinary
// (non-marker) HQ messages, which keep their normal team handling.
export function parseHqAnswer(text) {
  const m = /^\s*\[HQ-ANSWER\s+([A-Za-z0-9_-]+)\]\s*/.exec(String(text || ''));
  if (!m) return null;
  return { id: m[1], body: String(text).slice(m[0].length).trim() };
}

// Resolve a marker message against the pending store (a plain object
// keyed by escalation id). Returns:
//  - null                    → not a marker message; handle normally
//  - { action:'forward', id, peer, body } → send body to peer, clear id
//  - { action:'drop', id, reason }        → unknown/stale id or empty
//    body: log and drop, never forward, never run through the worker.
export function resolveHqAnswer(pending, text) {
  const parsed = parseHqAnswer(text);
  if (!parsed) return null;
  const entry = pending && pending[parsed.id];
  if (!entry) return { action: 'drop', id: parsed.id, reason: 'unknown-or-stale-id' };
  if (!parsed.body) return { action: 'drop', id: parsed.id, reason: 'empty-body' };
  return { action: 'forward', id: parsed.id, peer: entry.peer, body: parsed.body };
}
