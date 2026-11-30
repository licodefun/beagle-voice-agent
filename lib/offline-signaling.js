// Use the installed SDK's supported Socket.IO + push bridge, not custom endpoints.
import {loadOfflineCall} from './decent.js';
const {OfflineCallBridge,DEFAULT_OFFLINE_CONFIG}=await loadOfflineCall();
import {PW,DaemonSignaling} from './engine.js';
import {RspSupport} from './rsp.js';
export class CombinedSignaling {
 constructor(base,selfUserId,log){this.log=log;this.daemon=new DaemonSignaling(base,log);this.ids=new Set();this.inbound=new Set();this.answers=new Set();this.preAccepted=new Set();this.pendingAccepts=new Map();this.offersSeen=new Set();this.acceptResent=new Set();this.awaitingAnswer=new Set();this.candidateQueue=new Map();this.bridge=new OfflineCallBridge({config:{...DEFAULT_OFFLINE_CONFIG,enabled:true},selfUserId,selfName:process.env.AGENT_NAME||'Noor',log});
  // RSP/2 (2026-11-24): an extra path beside the legacy ones — Carrier →
  // RSP → socket.io. rspCalls holds the callIds routed over RSP; every
  // signal for such a call goes through the RspCallBridge, which owns
  // ordering (it queues candidates until the peer accepts, subsuming the
  // local pre-answer hold below). If RSP cannot be constructed (key file
  // unreadable, node module missing), the listener stays legacy-only —
  // RSP must never take the working paths down with it.
  this.rspCalls=new Set();this.rspStarted=false;
  try{this.rsp=new RspSupport({base,selfId:selfUserId,log});}catch(e){this.rsp=null;log('RSP_UNAVAILABLE',e.message);}}
 offline(id){this.ids.add(id.toLowerCase());}
 async joinDoorbellCall(callId){const key=callId.toLowerCase();this.ids.add(key);this.inbound.add(key);await (this.bridge.joinIncoming ? this.bridge.joinIncoming(callId) : this.bridge.joinInboundCall(callId));this.log('DOORBELL_JOINED',callId);}
 async sendAccept(peer,callId,options){const key=callId.toLowerCase();this.preAccepted.add(key);this.pendingAccepts.set(key,{peer,callId,options});const r=await this.bridge.sendSignal(peer,PW.encodeSignal({type:'action',action:'accept',callId,options}),false);this.log('SOCKET_IO_SUBMITTED','action','accept',callId,'pushAccepted',r.pushed,'socketConnected',this.bridge.connected);this.log('DOORBELL_ACCEPT_SENT',callId,options.join('+'));}
 leaveSocketCall(callId){const key=callId?.toLowerCase();if(key){this.ids.delete(key);this.inbound.delete(key);this.preAccepted.delete(key);this.pendingAccepts.delete(key);this.offersSeen.delete(key);this.acceptResent.delete(key);this.awaitingAnswer.delete(key);this.candidateQueue.delete(key);this.rspCalls?.delete(key);}try{this.bridge.forgetCall(callId);}catch{}try{this.rsp?.forget(callId);}catch{}}
 async tryRspDoorbell(evt){if(!this.rsp)return false;try{return await this.rsp.invitationFromDoorbell(evt);}catch(e){this.log('RSP_DOORBELL_FAILED',evt?.callId,e.message);return false;}}
 onSignal(handler){this.daemon.onSignal((userid,s)=>{if(s.type==='offer'&&s.callId){this.inbound.add(s.callId.toLowerCase());this.awaitingAnswer.add(s.callId.toLowerCase());}handler(userid,s);});this.bridge.on('signal',evt=>{const s=PW.decodeSignal(evt.data);if(s.type==='offer'&&s.callId){this.offersSeen.add(s.callId.toLowerCase());this.awaitingAnswer.add(s.callId.toLowerCase());}if(s.type==='event'&&s.event==='online'&&s.callId){const key=s.callId.toLowerCase();const p=this.pendingAccepts.get(key);if(p&&!this.offersSeen.has(key)&&!this.acceptResent.has(key)){this.acceptResent.add(key);this.log('DOORBELL_ACCEPT_RESENT',s.callId);this.sendAccept(p.peer,p.callId,p.options).catch(e=>this.log('DOORBELL_ACCEPT_RESENT_FAILED',s.callId,e.message));}}if(s.type==='answer'||s.action==='accept'){const key=s.callId?.toLowerCase();const first=!this.answers.has(key);this.answers.add(key);if(first)this.onRemoteAnswered?.(key);}this.log('SOCKET_IO_RECEIVED',s.type,s.action||'',s.callId||'');handler(evt.userid,s);});
  // RSP deliveries enter the same engine handler.
  if(this.rsp){this.rsp.onDeliver((userid,s)=>{if(s.callId){const key=s.callId.toLowerCase();(this.rspCalls??=new Set()).add(key);if(s.type==='answer'||s.action==='accept'){const first=!this.answers.has(key);this.answers.add(key);if(first)this.onRemoteAnswered?.(key);}}this.log('RSP_RECEIVED',s.type,s.action||'',s.callId||'');handler(userid,s);if(s.type==='bye'&&s.callId)this.rspCalls?.delete(s.callId.toLowerCase());});}}
 // Start the standing RSP listener. Called explicitly by the production
 // entry point once the engine exists — never implicitly, so constructing
 // CombinedSignaling (unit tests, tooling) has no network side effects,
 // and a ring can never deliver an offer before the engine handler is set.
 startRsp(){if(this.rsp&&!this.rspStarted){this.rspStarted=true;this.rsp.start();}}
 async deliverSignal(peer,signal){if(this.outboundPeer===peer&&signal.type==='offer'){this.outboundPeer=null;this.offline(signal.callId);this.onOutboundId?.(signal.callId);}const key=signal.callId?.toLowerCase();if(!this.ids.has(key)){const r=await this.daemon.send(peer,signal); // inbound mesh call: ALSO mirror answer/accept/candidates onto the Socket.IO call channel — the Apple clients run their call state machine there (all signaling in the working outbound calls arrived via SOCKET_IO_RECEIVED; a daemon-only answer left the caller hearing ringback, 0 packets, 2026-11-10 + 2026-11-11). Dual-send is idempotent-safe: the caller applies the first copy it accepts.
  if(key&&this.inbound.has(key)&&signal.type!=='offer'){try{const b=await this.bridge.sendSignal(peer,PW.encodeSignal(signal),false);this.log('SOCKET_IO_DUAL_SUBMITTED',signal.type,signal.action||'',signal.callId,'socketConnected',this.bridge.connected);}catch(e){this.log('SOCKET_IO_DUAL_FAILED',signal.type,signal.callId,e.message);}}return r;}const r=await this.bridge.sendSignal(peer,PW.encodeSignal(signal),false);this.log('SOCKET_IO_SUBMITTED',signal.type,signal.action||'',signal.callId,'pushAccepted',r.pushed,'socketConnected',this.bridge.connected);}
 async send(peer,signal){const key=signal.callId?.toLowerCase();const rspCalls=(this.rspCalls??=new Set());
  // RSP-routed call: every signal goes through the bridge (it queues our
  // candidates until the peer accepts — the local hold below must not
  // also apply). A null from the bridge means the call is gone there;
  // fall through to the legacy paths for terminal signals like bye.
  if(key&&rspCalls.has(key)&&this.rsp){const r=await this.rsp.send(peer,signal).catch(e=>{this.log('RSP_SEND_FAILED',signal.callId,e.message);return null;});if(r){if(signal.type==='bye')rspCalls.delete(key);return r;}rspCalls.delete(key);}
  // New outbound offer: this dialer only runs when Carrier could not
  // reach the peer, so RSP is next in the documented order. The bridge
  // returns null when the friend does not advertise RSP/2 or the node is
  // unreachable (and when its wake push reports undelivered) — the
  // socket.io flow below then proceeds exactly as before.
  if(signal.type==='offer'&&key&&this.outboundPeer===peer&&this.rsp){const r=await this.rsp.send(peer,signal).catch(e=>{this.log('RSP_SEND_FAILED',signal.callId,e.message);return null;});if(r){this.outboundPeer=null;rspCalls.add(key);this.onOutboundId?.(signal.callId);this.log('RSP_OUTBOUND',signal.callId,peer,'pushed',r.pushed);return r;}}
  if(signal.type==='action'&&signal.action==='accept'&&key&&this.preAccepted.has(key)){this.log('TRAILING_ACCEPT_SKIPPED',signal.callId);return;}if(signal.type==='candidate'&&key&&this.awaitingAnswer.has(key)){let q=this.candidateQueue.get(key);if(!q){q=[];this.candidateQueue.set(key,q);}q.push([peer,signal]);this.log('CANDIDATE_QUEUED',signal.callId);return;}const r=await this.deliverSignal(peer,signal);if(signal.type==='answer'&&key&&this.awaitingAnswer.has(key)){this.awaitingAnswer.delete(key);const q=this.candidateQueue.get(key)||[];this.candidateQueue.delete(key);for(const [p,cs] of q)await this.deliverSignal(p,cs);if(q.length){this.log('CANDIDATES_FLUSHED',signal.callId,q.length);setTimeout(()=>{for(const [p,cs] of q)void this.deliverSignal(p,cs).catch(()=>{});this.log('CANDIDATES_RESENT',signal.callId,q.length);},300).unref?.();}}return r;}
 stop(){this.daemon.stop();this.bridge.close();try{this.rsp?.stop();}catch{}}
}
