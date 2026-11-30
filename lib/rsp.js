// RSP/2 (Rendezvous Signaling Protocol) support for the voice-agent listener.
//
// Docs: https://beagle.chat/en/docs/rsp/ — call order is Carrier → RSP →
// socket.io; RSP is an extra path beside the legacy one, never a replacement.
// Apps get RSP from @decentnetwork/peer-webrtc 0.3.2's `/rsp` export
// (RspCallBridge), which owns the standing listener, ringing, joining on
// answer, the sealed wake, and the call's signaling lifetime. This module is
// the host side of that bridge for Noor's agent:
//
//   signer        — carrierSigner backed by the identity keypair the daemon
//                   holds (~/.agentnet/carrier/keypair.json, read-only here;
//                   the secret never leaves this process).
//   isFriend      — the SAME accepted-friend policy as the doorbell path,
//                   refreshed from the daemon's /api/friends-list. The bridge
//                   itself stays silent for non-friends (presence privacy).
//   advertisement — a friend's Carrier profile `extra`, read from the peer
//                   store the daemon persists (keypair.json.friends.json),
//                   validated with parseRspAdvertisement.
//   notify        — an inbound RSP ring. This agent auto-answers accepted
//                   friends, so a ring is answered immediately through the
//                   bridge (fromUi accept); the caller's offer then arrives
//                   over RSP and enters the normal CallEngine flow. If the
//                   engine is busy it rejects the offer and the bridge ends
//                   the RSP call cleanly.
//   push          — the wake push. NOT wired: the sealed wake's field format
//                   on the legacy express push gateway is not specified in
//                   anything installed here, and guessing a push format to
//                   Wei's phone is worse than not sending. Returning
//                   'undelivered' makes the bridge abandon the RSP attempt
//                   BEFORE any signal is lost, and CombinedSignaling falls
//                   back to the legacy socket.io path whose push does wake
//                   the phone (proven in production). A callee that is
//                   already listening rings within the bridge's ~2 s window
//                   and push is never consulted.
import fs from 'node:fs';
import path from 'node:path';
import { loadPeer, loadPeerSharedKey, loadRsp } from './decent.js';
import { PW } from './engine.js';

const peer = await loadPeer();
const { sharedKey } = await loadPeerSharedKey();
const rsp = await loadRsp();

export const RSP_NODE_URL = process.env.BVA_RSP_NODE_URL || 'https://rsp.beagle.chat';
export const RSP_ADVERTISEMENT_JSON = JSON.stringify({ rsp: { protocol: 'rsp/2', nodeUrl: RSP_NODE_URL } });
// Second standing listener (Wei, 2026-11-24): the advertisement names only
// the primary node, but friends' clients may hold Noor's cached rio
// advertisement for a while, and rio remains a backup rendezvous — so the
// listener ALSO listens on rio. Listen-side only: outbound routing is
// unchanged (the primary bridge follows each callee's advertised nodeUrl).
export const RSP_BACKUP_NODE_URL = process.env.BVA_RSP_BACKUP_NODE_URL || 'https://rio.beagle.chat';
export const RSP_LISTEN_NODE_URLS = [...new Set([RSP_NODE_URL, RSP_BACKUP_NODE_URL])];

const carrierDir = process.env.BVA_CARRIER_DIR || path.join(process.env.HOME || '/home/hatch', '.agentnet', 'carrier');
const KEY_FILE = process.env.BVA_RSP_KEY_FILE || path.join(carrierDir, 'keypair.json');
const FRIENDS_FILE = process.env.BVA_RSP_FRIENDS_FILE || path.join(carrierDir, 'keypair.json.friends.json');

function loadSecretKey() {
  const kp = JSON.parse(fs.readFileSync(KEY_FILE, 'utf8'));
  if (!kp?.secretKey || typeof kp.secretKey !== 'string') throw new Error('identity keypair has no secretKey');
  return new Uint8Array(Buffer.from(kp.secretKey, 'hex'));
}

export class RspSupport {
  constructor({ base, selfId, log }) {
    this.log = log;
    this.base = base;
    this.selfId = selfId;
    this.secret = loadSecretKey();
    this.handler = null; // engine signal handler, set via onDeliver()
    this.friends = new Set();
    this.friendsFileCache = { mtimeMs: 0, byUserid: new Map() };
    this.signer = rsp.carrierSigner({
      userid: selfId,
      createProof: ({ serverPublicKey, transcript }) =>
        peer.createCarrierRendezvousAuthProof(this.secret, peer.base58ToBytes(serverPublicKey), transcript),
    });
    // Wake proof: the X25519 DH shared key with the peer (a carrier userid
    // IS the base58 public key). sharedKey() returns its memoised array and
    // seal/openRspWake zero-fill what prove returns — hand back a copy.
    this.prove = async (peerUserid) => sharedKey(peer.base58ToBytes(peerUserid), this.secret).slice();
    // One bridge per listen node, all sharing the signer, the friend
    // policy and the inbound handlers. this.bridge stays the primary
    // (advertised) node's bridge — outbound send() goes through it.
    this.bridges = RSP_LISTEN_NODE_URLS.map((nodeUrl) => this.makeBridge(nodeUrl));
    this.bridge = this.bridges[0];
    // No network I/O in the constructor: the friend refresh (and its
    // interval) starts with start(), so constructing this object in unit
    // tests or tooling has no side effects.
    this.friendTimer = null;
  }

  makeBridge(nodeUrl) {
    // The notify closure must answer on the bridge that rang, so it
    // captures this bridge through a holder (the callback can only fire
    // after construction, but the holder keeps that obvious).
    const holder = {};
    holder.bridge = new rsp.RspCallBridge({
      nodeUrl,
      signer: this.signer,
      self: this.selfId,
      isFriend: (userid) => this.friends.has(userid),
      advertisement: (userid) => this.advertisement(userid),
      push: async (userid) => { this.log('RSP_PUSH_UNWIRED', userid, 'returning undelivered -> legacy fallback'); return 'undelivered'; },
      notify: (userid, envelope) => this.onNotify(userid, envelope, holder.bridge),
      deliver: (userid, signal) => { this.handler?.(userid, signal); },
      missed: (userid, callId) => this.log('RSP_MISSED', callId, userid),
      log: (msg) => this.log('RSP', nodeUrl, msg),
    });
    return holder.bridge;
  }

  async refreshFriends() {
    try {
      const f = await fetch(this.base + '/api/friends-list', { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
      const next = new Set((f.friends || []).filter((x) => x.accepted === true).map((x) => x.userid));
      if (next.size) this.friends = next;
    } catch (e) { this.log('RSP_FRIENDS_REFRESH_FAILED', e.message); }
  }

  advertisement(userid) {
    try {
      const st = fs.statSync(FRIENDS_FILE);
      if (st.mtimeMs !== this.friendsFileCache.mtimeMs) {
        const list = JSON.parse(fs.readFileSync(FRIENDS_FILE, 'utf8'));
        const byUserid = new Map();
        for (const f of Array.isArray(list) ? list : []) if (f?.userid) byUserid.set(f.userid, f.extra);
        this.friendsFileCache = { mtimeMs: st.mtimeMs, byUserid };
      }
      const extra = this.friendsFileCache.byUserid.get(userid);
      return extra ? rsp.parseRspAdvertisement(extra) : undefined;
    } catch { return undefined; }
  }

  onNotify(userid, envelope, bridge = this.bridge) {
    if (envelope?.kind === 'call-ring') {
      this.log('RSP_RING', envelope.callId, userid, 'via', envelope.via || 'rsp');
      // Auto-answer policy: accepted friends only (the bridge already
      // enforced isFriend before ringing). Joining makes the caller send
      // its offer over RSP; the engine takes it from there. The accept
      // goes back on the bridge that delivered the ring.
      void bridge.fromUi(userid, { type: 'action', action: 'accept', callId: envelope.callId, options: envelope.video ? ['audio', 'video'] : ['audio'] })
        .catch((e) => this.log('RSP_ACCEPT_FAILED', envelope.callId, e.message));
    } else if (envelope?.kind === 'call-ring-stop') {
      this.log('RSP_RING_STOP', envelope.callId, userid, envelope.reason || '');
    }
  }

  onDeliver(handler) { this.handler = handler; }

  /** Route one engine signal over RSP. Null = not an RSP call / no ad / node unreachable. */
  async send(peerUserid, signal) {
    return this.bridge.send(peerUserid, PW.encodeSignal(signal));
  }

  forget(callId) { for (const b of this.bridges) { try { b.forget(callId); } catch { /* not that bridge's call */ } } }

  get status() {
    const ss = this.bridges.map((b) => b.status);
    return { listening: ss.some((s) => s.listening), calls: ss.reduce((n, s) => n + (s.calls || 0), 0), nodes: ss };
  }

  /**
   * A doorbell wake for an RSP call carries the sealed invitation. Try to
   * open it from the doorbell payload (the payload itself or any nested
   * string/object field — openRspWake validates protocol, self, peer,
   * callId, node and expiry strictly, so a false positive cannot open).
   * Returns true when the invitation was handed to the bridge.
   */
  async invitationFromDoorbell(evt) {
    const payload = evt?.payload;
    if (!payload || typeof payload !== 'object') return false;
    const candidates = [payload, payload.rsp, payload.wake, payload.invitation, payload.sealed, payload.data];
    for (const c of candidates) {
      if (c == null) continue;
      // A wake is sealed for one specific node — try each listened node
      // and hand the opened invitation to that node's bridge.
      for (const [i, nodeUrl] of RSP_LISTEN_NODE_URLS.entries()) {
        try {
          const inv = await rsp.openRspWake(c, this.selfId, nodeUrl, evt.from, evt.callId, this.prove);
          if (inv) { await this.bridges[i].invitation(inv, true); this.log('RSP_DOORBELL_INVITATION', evt.callId, evt.from); return true; }
        } catch { /* not an RSP wake for this node — keep looking */ }
      }
    }
    return false;
  }

  start() {
    void this.refreshFriends();
    if (!this.friendTimer) { this.friendTimer = setInterval(() => void this.refreshFriends(), 30000); this.friendTimer.unref?.(); }
    // The bridges retry a failed listener silently (backoff, no log), so
    // startup health is observed here, per node: one line when that
    // node's listener is up, one line if it is still not up after 15 s.
    for (const [i, nodeUrl] of RSP_LISTEN_NODE_URLS.entries()) {
      const bridge = this.bridges[i];
      this.log('RSP_START', nodeUrl);
      try { bridge.start(); } catch (e) { this.log('RSP_START_THROW', nodeUrl, e.message); continue; }
      let waited = 0;
      const poll = setInterval(() => {
        waited += 1000;
        if (bridge.status.listening) { this.log('RSP_LISTENING_OK', nodeUrl, 'after', waited + 'ms'); clearInterval(poll); }
        else if (waited >= 15000) { this.log('RSP_LISTEN_TIMEOUT', nodeUrl, 'bridge status', JSON.stringify(bridge.status)); clearInterval(poll); }
      }, 1000);
      poll.unref?.();
    }
  }
  stop() { if (this.friendTimer) { clearInterval(this.friendTimer); this.friendTimer = null; } for (const b of this.bridges) b.close(); }
}
