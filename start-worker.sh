#!/bin/bash
# Start the shared warm worker service (local-worker.py --serve 8768): the
# single ASR/LLM/TTS stack used by the listener and by outbound dialers.
# Before this service existed, every --call dialer spawned a second COLD
# stack beside the warm listener stack (call 9f36a3a6, 2026-11-12).
cd /home/hatch/workspace/beagle-voice-agent || exit 1
export HOME=/home/hatch BVA_PROFILE=fast
# GPU router primary for ASR + LLM (gpu.beagle.chat, 2026-12-04; routes each
# call to whichever 4090 has whisper + qwen3:14b loaded and isn't rendering).
# Local CPU stack stays loaded as per-stage fallback. GPU TTS stays OFF:
# qwen3tts measured ~6 s/sentence vs Piper ~1 s. BVA_GPU_TTS=1 enables it.
export BVA_GPU_BASE=https://gpu.beagle.chat/v1
export BVA_GPU_ASR=1 BVA_GPU_LLM=1 BVA_GPU_LLM_MODEL=qwen3:14b
if pgrep -f "local-worker.py --serve" >/dev/null 2>&1; then
  echo "worker service already running"
  exit 0
fi
setsid .venv/bin/python -u local-worker.py --serve 8768 >> out/worker-service.log 2>&1 < /dev/null &
echo "worker service starting"
