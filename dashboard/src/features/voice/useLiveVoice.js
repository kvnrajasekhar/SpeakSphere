import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_OUTPUT_RATE,
  MAX_SESSION_INPUT_BYTES,
  TARGET_INPUT_RATE,
  createWorkletProcessorBlobUrl,
  downsampleToInt16Pcm,
  parsePcmSampleRate,
  pcm16ToFloat32,
  splitEvenChunks,
} from './audioUtils';

const INITIAL_LATENCY = {
  status: 'unmeasured',
  latencyMs: null,
  latencyBasis: '',
  measurement: '',
  turnId: null,
};

const INITIAL_METRICS = {
  inputBytesSent: 0,
  outputBytesReceived: 0,
  inputRate: TARGET_INPUT_RATE,
  outputRate: DEFAULT_OUTPUT_RATE,
  lastConnectionSummary: null,
};

function buildLiveWebSocketUrl() {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/v1/voice/live`;
}

export default function useLiveVoice({
  enabled,
  onCandidateEvent,
  onCandidateResult,
  onRecoveryNeeded,
  onSessionExpired,
}) {
  const [connectionState, setConnectionState] = useState('idle');
  const [micActive, setMicActive] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [errorCode, setErrorCode] = useState('');
  const [conversationId, setConversationId] = useState('');
  const [negotiatedFormat, setNegotiatedFormat] = useState({
    inputRate: TARGET_INPUT_RATE,
    outputRate: DEFAULT_OUTPUT_RATE,
    maxDurationSeconds: 300,
  });
  const [metrics, setMetrics] = useState(INITIAL_METRICS);
  const [latency, setLatency] = useState(INITIAL_LATENCY);
  const [transcripts, setTranscripts] = useState([]);
  const [toolTraces, setToolTraces] = useState([]);

  const wsRef = useRef(null);
  const connectPromiseRef = useRef(null);
  const manualCloseRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const wantMicRef = useRef(false);
  const speakerMutedRef = useRef(false);

  const captureCtxRef = useRef(null);
  const micStreamRef = useRef(null);
  const workletNodeRef = useRef(null);
  const scriptNodeRef = useRef(null);
  const workletUrlRef = useRef(null);

  const playbackCtxRef = useRef(null);
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef(new Set());
  const pendingAudioMetaRef = useRef(null);
  const activeGenerationRef = useRef(0);
  const minValidGenerationRef = useRef(0);
  const inputBytesRef = useRef(0);
  const outputBytesRef = useRef(0);
  const conversationIdRef = useRef('');

  const callbacksRef = useRef({
    onCandidateEvent,
    onCandidateResult,
    onRecoveryNeeded,
    onSessionExpired,
  });
  callbacksRef.current = {
    onCandidateEvent,
    onCandidateResult,
    onRecoveryNeeded,
    onSessionExpired,
  };

  useEffect(() => {
    speakerMutedRef.current = speakerMuted;
  }, [speakerMuted]);

  const stopPlayback = useCallback(() => {
    pendingAudioMetaRef.current = null;
    minValidGenerationRef.current = activeGenerationRef.current + 1;
    activeSourcesRef.current.forEach((source) => {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped source nodes
      }
    });
    activeSourcesRef.current.clear();
    if (playbackCtxRef.current) {
      nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
    } else {
      nextPlayTimeRef.current = 0;
    }
  }, []);

  const stopMicCapture = useCallback((sendAudioEnd = true) => {
    wantMicRef.current = false;
    setMicActive(false);
    setMicLevel(0);

    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null;
        workletNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      workletNodeRef.current = null;
    }
    if (scriptNodeRef.current) {
      try {
        scriptNodeRef.current.onaudioprocess = null;
        scriptNodeRef.current.disconnect();
      } catch {
        // Ignore disconnect error
      }
      scriptNodeRef.current = null;
    }
    if (workletUrlRef.current) {
      URL.revokeObjectURL(workletUrlRef.current);
      workletUrlRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((track) => track.stop());
      micStreamRef.current = null;
    }
    if (captureCtxRef.current) {
      captureCtxRef.current.close().catch(() => {});
      captureCtxRef.current = null;
    }

    if (sendAudioEnd && wsRef.current?.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'audio.end' }));
      } catch {
        // Ignore socket write error on teardown
      }
    }
  }, []);

  const sendJson = useCallback((payload) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const sendPcmBytes = useCallback((bytes) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !bytes?.byteLength) return false;
    if (inputBytesRef.current + bytes.byteLength > MAX_SESSION_INPUT_BYTES) {
      stopMicCapture(true);
      setErrorCode('sessionExpired');
      return false;
    }
    ws.send(bytes);
    inputBytesRef.current += bytes.byteLength;
    const nextTotal = inputBytesRef.current;
    setMetrics((prev) => ({ ...prev, inputBytesSent: nextTotal }));
    return true;
  }, [stopMicCapture]);

  const schedulePcmPlayback = useCallback((arrayBuffer, sampleRate) => {
    if (speakerMutedRef.current) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    if (!playbackCtxRef.current || playbackCtxRef.current.state === 'closed') {
      playbackCtxRef.current = new AudioCtx();
      nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
    }
    const ctx = playbackCtxRef.current;
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }

    const float32 = pcm16ToFloat32(arrayBuffer);
    if (float32.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.02, nextPlayTimeRef.current);
    nextPlayTimeRef.current = startAt + audioBuffer.duration;

    activeSourcesRef.current.add(source);
    source.onended = () => {
      activeSourcesRef.current.delete(source);
      if (activeSourcesRef.current.size === 0 && !wantMicRef.current && wsRef.current?.readyState === WebSocket.OPEN) {
        setConnectionState((curr) => (curr === 'speaking' ? 'idle' : curr));
      }
    };
    source.start(startAt);
    setConnectionState('speaking');
  }, []);

  const mergeTranscript = useCallback((role, text, finished) => {
    if (!text) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role && !last.finished) {
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          text: finished ? text : text,
          finished: Boolean(finished),
        };
        return updated.slice(-60);
      }
      return [
        ...prev,
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          role,
          text,
          finished: Boolean(finished),
        },
      ].slice(-60);
    });
  }, []);

  const appendToolTraces = useCallback((incoming) => {
    const list = Array.isArray(incoming) ? incoming : [incoming];
    setToolTraces((prev) => {
      const next = [...prev];
      for (const item of list) {
        if (!item?.tool) continue;
        const duplicate = next.some(
          (existing) =>
            existing.tool === item.tool &&
            existing.phase === item.phase &&
            existing.durationMs === (item.duration_ms ?? null) &&
            Date.now() - existing.ts < 1500
        );
        if (!duplicate) {
          next.push({
            id: `${item.tool}-${item.phase}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tool: item.tool,
            phase: item.phase || 'started',
            durationMs: item.duration_ms ?? null,
            ts: Date.now(),
          });
        }
      }
      return next.slice(-40);
    });
  }, []);

  const archiveConnectionCounters = useCallback(() => {
    if (!conversationIdRef.current && inputBytesRef.current === 0 && outputBytesRef.current === 0) return;
    setMetrics((prev) => ({
      ...INITIAL_METRICS,
      inputRate: prev.inputRate,
      outputRate: prev.outputRate,
      lastConnectionSummary: {
        conversationId: conversationIdRef.current,
        inputBytesSent: inputBytesRef.current,
        outputBytesReceived: outputBytesRef.current,
        inputRate: prev.inputRate,
        outputRate: prev.outputRate,
      },
    }));
  }, []);

  const connectSocket = useCallback(() => {
    if (!enabled) return Promise.reject(new Error('Live voice disabled'));
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      return Promise.resolve(wsRef.current);
    }
    if (connectPromiseRef.current) {
      return connectPromiseRef.current;
    }

    manualCloseRef.current = false;
    setErrorCode('');
    setConnectionState((prev) => (prev === 'reconnecting' ? 'reconnecting' : 'connecting'));

    connectPromiseRef.current = new Promise((resolve, reject) => {
      const ws = new WebSocket(buildLiveWebSocketUrl());
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      let settled = false;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
      };

      ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          outputBytesRef.current += event.data.byteLength;
          const totalOut = outputBytesRef.current;
          setMetrics((prev) => ({ ...prev, outputBytesReceived: totalOut }));

          const meta = pendingAudioMetaRef.current;
          pendingAudioMetaRef.current = null;
          if (!meta) return;
          if (meta.generation < minValidGenerationRef.current) return;
          const rate = parsePcmSampleRate(meta.mimeType, negotiatedFormat.outputRate);
          schedulePcmPlayback(event.data, rate);
          return;
        }

        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        switch (msg.type) {
          case 'session.ready': {
            archiveConnectionCounters();
            inputBytesRef.current = 0;
            outputBytesRef.current = 0;
            const inRate = parsePcmSampleRate(msg.input_audio, TARGET_INPUT_RATE);
            const outRate = parsePcmSampleRate(msg.output_audio, DEFAULT_OUTPUT_RATE);
            conversationIdRef.current = msg.conversation_id || '';
            setConversationId(msg.conversation_id || '');
            setNegotiatedFormat({
              inputRate: inRate,
              outputRate: outRate,
              maxDurationSeconds: msg.max_duration_seconds || 300,
            });
            setMetrics((prev) => ({
              ...prev,
              inputBytesSent: 0,
              outputBytesReceived: 0,
              inputRate: inRate,
              outputRate: outRate,
            }));
            setConnectionState(wantMicRef.current ? 'listening' : 'idle');
            if (!settled) {
              settled = true;
              connectPromiseRef.current = null;
              resolve(ws);
            }
            break;
          }
          case 'audio': {
            const gen = Number(msg.generation ?? 0);
            activeGenerationRef.current = Math.max(activeGenerationRef.current, gen);
            pendingAudioMetaRef.current = {
              mimeType: msg.mime_type,
              generation: gen,
            };
            break;
          }
          case 'audio.interrupted': {
            stopPlayback();
            setConnectionState(wantMicRef.current ? 'listening' : 'idle');
            break;
          }
          case 'transcript': {
            mergeTranscript(msg.role === 'user' ? 'user' : 'agent', msg.text, msg.finished);
            if (msg.role === 'user' && msg.finished) {
              setConnectionState((curr) => (curr === 'listening' ? 'processing' : curr));
            }
            break;
          }
          case 'turn.complete': {
            setConnectionState(wantMicRef.current ? 'listening' : 'idle');
            break;
          }
          case 'tool_trace': {
            appendToolTraces(msg);
            break;
          }
          case 'telemetry': {
            if (Array.isArray(msg.tool_trace) && msg.tool_trace.length > 0) {
              appendToolTraces(msg.tool_trace);
            }
            if (msg.interrupted || msg.latency_ms == null) {
              setLatency({
                status: 'interrupted',
                latencyMs: null,
                latencyBasis: msg.latency_basis || '',
                measurement: msg.measurement || 'interrupted_before_first_audio',
                turnId: msg.turn_id ?? null,
              });
            } else {
              setLatency({
                status: 'measured',
                latencyMs: Number(msg.latency_ms),
                latencyBasis: msg.latency_basis || '',
                measurement: msg.measurement || '',
                turnId: msg.turn_id ?? null,
              });
            }
            break;
          }
          case 'candidate.updated':
          case 'candidate.validation':
          case 'reversal.updated': {
            callbacksRef.current.onCandidateEvent?.(msg);
            break;
          }
          case 'candidate.result': {
            callbacksRef.current.onCandidateResult?.(msg);
            break;
          }
          case 'session.recovered': {
            callbacksRef.current.onRecoveryNeeded?.(msg);
            break;
          }
          case 'session.expired': {
            stopMicCapture(false);
            stopPlayback();
            setErrorCode('sessionExpired');
            setConnectionState('ended');
            callbacksRef.current.onSessionExpired?.(msg);
            callbacksRef.current.onRecoveryNeeded?.();
            break;
          }
          case 'error': {
            if (msg.code === 'LIVE_NOT_CONFIGURED') {
              manualCloseRef.current = true;
              setErrorCode('notConfigured');
              setConnectionState('not_configured');
              if (!settled) {
                settled = true;
                connectPromiseRef.current = null;
                reject(new Error('LIVE_NOT_CONFIGURED'));
              }
            } else if (msg.code === 'LIVE_UNAVAILABLE') {
              setErrorCode('disconnected');
              callbacksRef.current.onRecoveryNeeded?.();
            } else if (msg.code === 'CANDIDATE_CONFLICT') {
              callbacksRef.current.onCandidateResult?.({ error: true, code: msg.code, request_id: msg.request_id });
            }
            break;
          }
          default:
            break;
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          connectPromiseRef.current = null;
          reject(new Error('WebSocket error'));
        }
      };

      ws.onclose = (event) => {
        wsRef.current = null;
        connectPromiseRef.current = null;
        stopPlayback();

        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed (${event.code})`));
        }

        if (manualCloseRef.current || event.code === 1000 || event.code === 1013 || event.code === 1008) {
          stopMicCapture(false);
          setConnectionState((curr) => (curr === 'not_configured' ? 'not_configured' : 'ended'));
          return;
        }

        stopMicCapture(false);
        callbacksRef.current.onRecoveryNeeded?.();

        if (reconnectAttemptRef.current < 3) {
          const delayMs = 1000 * 2 ** reconnectAttemptRef.current;
          reconnectAttemptRef.current += 1;
          setConnectionState('reconnecting');
          setErrorCode('disconnected');
          clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = setTimeout(() => {
            connectSocket().catch(() => {
              setConnectionState('unavailable');
            });
          }, delayMs);
        } else {
          setConnectionState('unavailable');
          setErrorCode('disconnected');
        }
      };
    });

    return connectPromiseRef.current;
  }, [
    enabled,
    archiveConnectionCounters,
    appendToolTraces,
    mergeTranscript,
    negotiatedFormat.outputRate,
    schedulePcmPlayback,
    stopMicCapture,
    stopPlayback,
  ]);

  const startMicrophone = useCallback(async () => {
    if (micActive) return;
    setErrorCode('');

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AudioCtx) {
      setErrorCode('unsupportedAudio');
      setConnectionState('unavailable');
      return;
    }

    setConnectionState('requesting_permission');
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setErrorCode('deviceMissing');
      } else {
        setErrorCode('permissionDenied');
      }
      setConnectionState('idle');
      return;
    }

    micStreamRef.current = stream;
    wantMicRef.current = true;
    stopPlayback();

    try {
      await connectSocket();
    } catch {
      stopMicCapture(false);
      return;
    }

    const ctx = new AudioCtx();
    captureCtxRef.current = ctx;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const source = ctx.createMediaStreamSource(stream);
    const processFloatFrame = (float32) => {
      if (!wantMicRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
      const { pcmBytes, rms } = downsampleToInt16Pcm(float32, ctx.sampleRate, negotiatedFormat.inputRate);
      setMicLevel(rms);
      const chunks = splitEvenChunks(pcmBytes, 6400);
      for (const chunk of chunks) {
        sendPcmBytes(chunk);
      }
    };

    if (ctx.audioWorklet) {
      try {
        const blobUrl = createWorkletProcessorBlobUrl();
        workletUrlRef.current = blobUrl;
        await ctx.audioWorklet.addModule(blobUrl);
        const workletNode = new AudioWorkletNode(ctx, 'speaksphere-capture-processor');
        workletNode.port.onmessage = (event) => processFloatFrame(event.data);
        source.connect(workletNode);
        workletNode.connect(ctx.destination);
        workletNodeRef.current = workletNode;
      } catch {
        // Fallback to ScriptProcessorNode if AudioWorklet module loading is blocked
        const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        scriptNode.onaudioprocess = (e) => processFloatFrame(e.inputBuffer.getChannelData(0));
        source.connect(scriptNode);
        scriptNode.connect(ctx.destination);
        scriptNodeRef.current = scriptNode;
      }
    } else {
      const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (e) => processFloatFrame(e.inputBuffer.getChannelData(0));
      source.connect(scriptNode);
      scriptNode.connect(ctx.destination);
      scriptNodeRef.current = scriptNode;
    }

    setMicActive(true);
    setConnectionState('listening');
  }, [connectSocket, micActive, negotiatedFormat.inputRate, sendPcmBytes, stopMicCapture, stopPlayback]);

  const stopMicrophone = useCallback(() => {
    stopMicCapture(true);
    setConnectionState((curr) => (curr === 'listening' ? 'processing' : curr));
  }, [stopMicCapture]);

  const endSession = useCallback(() => {
    manualCloseRef.current = true;
    clearTimeout(reconnectTimerRef.current);
    stopMicCapture(false);
    stopPlayback();
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'session.end' }));
      } catch {
        // Ignore
      }
      wsRef.current.close(1000, 'Ended by user');
    } else if (wsRef.current) {
      wsRef.current.close();
    }
    wsRef.current = null;
    connectPromiseRef.current = null;
    setConnectionState('ended');
  }, [stopMicCapture, stopPlayback]);

  const sendTextCommand = useCallback(async (text) => {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    stopPlayback();
    mergeTranscript('user', trimmed, true);

    try {
      await connectSocket();
    } catch {
      return false;
    }

    const ok = sendJson({ type: 'text', text: trimmed });
    if (ok) {
      setConnectionState('processing');
    }
    return ok;
  }, [connectSocket, mergeTranscript, sendJson, stopPlayback]);

  const sendCandidateCommand = useCallback((type, candidateId, revision, requestId) => {
    return sendJson({
      type,
      candidate_id: candidateId,
      revision,
      request_id: requestId,
    });
  }, [sendJson]);

  const toggleSpeakerMute = useCallback(() => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      if (next) stopPlayback();
      return next;
    });
  }, [stopPlayback]);

  useEffect(() => {
    return () => {
      manualCloseRef.current = true;
      clearTimeout(reconnectTimerRef.current);
      stopMicCapture(false);
      stopPlayback();
      if (wsRef.current) {
        try {
          wsRef.current.close(1000, 'Component unmount');
        } catch {
          // Ignore
        }
        wsRef.current = null;
      }
      if (playbackCtxRef.current) {
        playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
      }
    };
  }, [stopMicCapture, stopPlayback]);

  return {
    connectionState,
    micActive,
    micLevel,
    speakerMuted,
    errorCode,
    conversationId,
    negotiatedFormat,
    metrics,
    latency,
    transcripts,
    toolTraces,
    startMicrophone,
    stopMicrophone,
    endSession,
    reconnect: connectSocket,
    sendTextCommand,
    sendCandidateCommand,
    toggleSpeakerMute,
  };
}
