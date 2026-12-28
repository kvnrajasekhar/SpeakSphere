import { useCallback, useEffect, useRef, useState } from 'react';
import { photoFrames } from './photoUtils';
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

// Batch ~100ms of 16kHz mono 16-bit PCM (3200 bytes) per frame (~10 frames/sec)
// so we never flood the backend's 64-entry BoundedLiveQueue.
const TARGET_PCM_CHUNK_BYTES = 3200;

function combineTranscript(previous, incoming) {
  if (!previous || incoming === previous || previous.endsWith(incoming)) return previous || incoming;
  if (incoming.startsWith(previous)) return incoming;
  if (previous.startsWith(incoming)) return previous;
  return `${previous}${/\s$/.test(previous) || /^\s|^[.,!?;:]/.test(incoming) ? '' : ' '}${incoming}`;
}

// Session chat survives a page reload in this tab only. Photos are too large to keep.
const chatKey = (merchantId) => `speaksphere:chat:${merchantId}`;

function loadChat(merchantId) {
  try {
    const saved = JSON.parse(sessionStorage.getItem(chatKey(merchantId)));
    return { transcripts: saved?.transcripts || [], toolTraces: saved?.toolTraces || [] };
  } catch {
    return { transcripts: [], toolTraces: [] };
  }
}

function saveChat(merchantId, transcripts, toolTraces) {
  try {
    sessionStorage.setItem(chatKey(merchantId), JSON.stringify({
      transcripts: transcripts.map(({ id, role, text, photo, photoRemoved }) => (
        { id, role, text, finished: true, photoRemoved: Boolean(photo || photoRemoved) })),
      toolTraces,
    }));
  } catch {
    // Storage is full or blocked. The chat still works until the next reload.
  }
}

function historyTurns(transcripts) {
  // Spreading keeps emoji whole when a long message is cut.
  return transcripts.slice(-20).map(({ role, text, photo, photoRemoved }) => (
    { role, text: [...`${photo || photoRemoved ? '[photo] ' : ''}${text || ''}`].slice(0, 400).join('') }));
}

function buildLiveWebSocketUrl(hasHistory) {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}/api/v1/voice/live?protocol=2${hasHistory ? '&history=1' : ''}`;
}

export default function useLiveVoice({
  enabled,
  merchantId,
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
  const [photoActivity, setPhotoActivity] = useState(null);

  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;

  useEffect(() => {
    const chat = merchantId ? loadChat(merchantId) : { transcripts: [], toolTraces: [] };
    setTranscripts(chat.transcripts);
    setToolTraces(chat.toolTraces);
  }, [merchantId]);

  useEffect(() => {
    if (merchantId && (transcripts.length || toolTraces.length)) saveChat(merchantId, transcripts, toolTraces);
  }, [merchantId, transcripts, toolTraces]);

  const clearChat = useCallback(() => {
    try {
      sessionStorage.removeItem(chatKey(merchantId));
    } catch {
      // Storage is blocked, so nothing was saved.
    }
    setTranscripts([]);
    setToolTraces([]);
  }, [merchantId]);

  const wsRef = useRef(null);
  const connectPromiseRef = useRef(null);
  const manualCloseRef = useRef(false);
  const reconnectAttemptRef = useRef(0);
  const reconnectTimerRef = useRef(null);
  const wantMicRef = useRef(false);
  const awaitingReplyRef = useRef(false);
  const speakerMutedRef = useRef(false);

  const captureCtxRef = useRef(null);
  const micStreamRef = useRef(null);
  const workletNodeRef = useRef(null);
  const scriptNodeRef = useRef(null);
  const silentGainRef = useRef(null);
  const workletUrlRef = useRef(null);
  const pcmAccumRef = useRef([]);
  const pcmAccumBytesRef = useRef(0);

  const playbackCtxRef = useRef(null);
  const playbackAnalyserRef = useRef(null);
  const captureAnalyserRef = useRef(null);
  const freqScratchRef = useRef(new Uint8Array(32));
  const nextPlayTimeRef = useRef(0);
  const activeSourcesRef = useRef(new Set());
  const pendingPlaybackFramesRef = useRef([]);
  const pendingAudioMetaRef = useRef(null);
  const activeGenerationRef = useRef(0);
  const minValidGenerationRef = useRef(0);
  const inputBytesRef = useRef(0);
  const outputBytesRef = useRef(0);
  const conversationIdRef = useRef('');
  const photoRequestRef = useRef(null);
  const photoActivityRef = useRef(null);
  const binaryProtocolRef = useRef(1);

  const updatePhoto = useCallback((id, changes) => {
    if (photoActivityRef.current?.id !== id) return;
    const previousPhase = photoActivityRef.current.phase;
    const next = { ...photoActivityRef.current, ...changes };
    photoActivityRef.current = next;
    setPhotoActivity(next);
    if (next.phase !== previousPhase) setTranscripts((prev) => prev.map((entry) => entry.id === id
      ? { ...entry, photoPhase: next.phase, photoReceived: next.receivedAt != null } : entry));
  }, []);

  const photoResponse = useCallback((id, kind) => {
    const current = photoActivityRef.current;
    if (!id || current?.id !== id || ['error', 'stopped', 'done', 'replayed'].includes(current.phase)) return;
    const now = performance.now();
    updatePhoto(id, { phase: 'responding', [`first${kind}Ms`]: current[`first${kind}Ms`] ?? Math.round(now - current.startedAt),
      responseMs: current.responseMs ?? (current.receivedAt != null ? Math.round(now - current.receivedAt) : null),
      totalMs: current.totalMs ?? Math.round(now - current.startedAt) });
  }, [updatePhoto]);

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

  const stopPlayback = useCallback((interrupted = false) => {
    pendingAudioMetaRef.current = null;
    pendingPlaybackFramesRef.current = [];
    if (interrupted) minValidGenerationRef.current = activeGenerationRef.current + 1;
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
      setErrorCode('sessionExpired');
      return false;
    }
    if (binaryProtocolRef.current === 2) {
      const frame = new Uint8Array(bytes.byteLength + 1);
      frame[0] = 1;
      frame.set(bytes, 1);
      ws.send(frame);
    } else ws.send(bytes);
    inputBytesRef.current += bytes.byteLength;
    const nextTotal = inputBytesRef.current;
    setMetrics((prev) => ({ ...prev, inputBytesSent: nextTotal }));
    return true;
  }, []);

  const flushPcmBuffer = useCallback((force = false) => {
    if (!force && pcmAccumBytesRef.current < TARGET_PCM_CHUNK_BYTES) return;
    if (pcmAccumBytesRef.current === 0) return;

    const merged = new Uint8Array(pcmAccumBytesRef.current);
    let offset = 0;
    for (const part of pcmAccumRef.current) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    pcmAccumRef.current = [];
    pcmAccumBytesRef.current = 0;

    const usableLen = merged.byteLength - (merged.byteLength % 2);
    if (usableLen <= 0) return;

    const chunks = splitEvenChunks(merged.subarray(0, usableLen), 6400);
    for (const chunk of chunks) {
      sendPcmBytes(chunk);
    }
  }, [sendPcmBytes]);

  const stopMicCapture = useCallback((sendAudioEnd = true) => {
    wantMicRef.current = false;
    setMicActive(false);
    setMicLevel(0);

    if (sendAudioEnd) {
      flushPcmBuffer(true);
    } else {
      pcmAccumRef.current = [];
      pcmAccumBytesRef.current = 0;
    }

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
    if (silentGainRef.current) {
      try {
        silentGainRef.current.disconnect();
      } catch {
        // Ignore
      }
      silentGainRef.current = null;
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
      captureAnalyserRef.current = null;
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
  }, [flushPcmBuffer]);

  const playPcmBufferOnRunningCtx = useCallback((ctx, arrayBuffer, sampleRate) => {
    const float32 = pcm16ToFloat32(arrayBuffer);
    if (float32.length === 0) return;

    const audioBuffer = ctx.createBuffer(1, float32.length, sampleRate);
    audioBuffer.copyToChannel(float32, 0);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    if (playbackAnalyserRef.current) {
      source.connect(playbackAnalyserRef.current);
    } else {
      source.connect(ctx.destination);
    }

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

  const flushPendingPlayback = useCallback(() => {
    const ctx = playbackCtxRef.current;
    if (!ctx || ctx.state !== 'running' || speakerMutedRef.current) return;
    const queued = pendingPlaybackFramesRef.current.splice(0);
    for (const frame of queued) {
      if (frame.generation >= minValidGenerationRef.current) {
        playPcmBufferOnRunningCtx(ctx, frame.arrayBuffer, frame.sampleRate);
      }
    }
  }, [playPcmBufferOnRunningCtx]);

  const ensurePlaybackContext = useCallback(() => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!playbackCtxRef.current || playbackCtxRef.current.state === 'closed') {
      playbackCtxRef.current = new AudioCtx();
      const analyser = playbackCtxRef.current.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      analyser.connect(playbackCtxRef.current.destination);
      playbackAnalyserRef.current = analyser;
      nextPlayTimeRef.current = playbackCtxRef.current.currentTime;
    }
    if (playbackCtxRef.current.state === 'suspended') {
      playbackCtxRef.current.resume().then(flushPendingPlayback).catch(() => {});
    }
    return playbackCtxRef.current;
  }, [flushPendingPlayback]);

  const schedulePcmPlayback = useCallback((arrayBuffer, sampleRate, generation = activeGenerationRef.current) => {
    if (speakerMutedRef.current) return;
    const ctx = ensurePlaybackContext();
    if (!ctx) return;

    if (ctx.state !== 'running') {
      pendingPlaybackFramesRef.current.push({ arrayBuffer, sampleRate, generation });
      ctx.resume().then(flushPendingPlayback).catch(() => {});
      return;
    }

    flushPendingPlayback();
    playPcmBufferOnRunningCtx(ctx, arrayBuffer, sampleRate);
  }, [ensurePlaybackContext, flushPendingPlayback, playPcmBufferOnRunningCtx]);

  const mergeTranscript = useCallback((role, text, finished) => {
    if (!text) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      const canMerge = last && last.role === role && !last.finished;

      if (canMerge) {
        const nextText = combineTranscript(last.text, text);
        if (nextText === last.text && last.finished === Boolean(finished)) return prev;
        const updated = [...prev];
        updated[updated.length - 1] = {
          ...last,
          text: nextText,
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
            candidateId: item.candidate_id || '',
            durationMs: item.duration_ms ?? null,
            ts: Date.now(),
          });
        }
      }
      return next.slice(-40);
    });
  }, []);

  const settleDraft = useCallback((candidateId, phase) => {
    const waiting = (step) => step.candidateId === candidateId && step.phase === 'confirmation_required';
    setToolTraces((prev) => (prev.some(waiting)
      ? prev.map((step) => (waiting(step) ? { ...step, tool: 'draft', phase } : step))
      : prev));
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
      // Read now: a message being sent with this connection is not history yet.
      const turns = historyTurns(transcriptsRef.current);
      const ws = new WebSocket(buildLiveWebSocketUrl(turns.length > 0));
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      let settled = false;

      ws.onopen = () => {
        reconnectAttemptRef.current = 0;
        if (turns.length) ws.send(JSON.stringify({ type: 'session.history', turns }));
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
          schedulePcmPlayback(event.data, rate, meta.generation);
          photoResponse(meta.photoId, 'Audio');
          return;
        }

        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        switch (msg.type) {
          case 'photo.received': {
            const current = photoActivityRef.current;
            if (current?.id === msg.request_id && !['error', 'stopped'].includes(current.phase)) {
              const receivedAt = performance.now();
              updatePhoto(msg.request_id, { phase: msg.replayed ? 'replayed' : current.totalMs == null ? 'reading' : current.phase,
                receivedAt, receivedBytes: current.byteCount,
                uploadMs: Math.round(receivedAt - current.uploadStartedAt),
                serverUploadMs: msg.server_upload_ms ?? null, validationMs: msg.validation_ms ?? null });
            }
            if (photoRequestRef.current?.id === msg.request_id) photoRequestRef.current.resolve();
            break;
          }
          case 'photo.progress': {
            if (photoActivityRef.current?.phase === 'uploading') updatePhoto(msg.request_id,
              { receivedBytes: Math.min(msg.received_bytes, photoActivityRef.current.byteCount) });
            break;
          }
          case 'photo.processing': {
            if (['reading', 'checking', 'preparing'].includes(photoActivityRef.current?.phase)
                && ['checking', 'preparing'].includes(msg.phase)) updatePhoto(msg.request_id, { phase: msg.phase });
            break;
          }
          case 'photo.interrupted': {
            if (photoActivityRef.current?.phase !== 'done') updatePhoto(msg.request_id, { phase: 'stopped' });
            break;
          }
          case 'session.ready': {
            binaryProtocolRef.current = msg.binary_protocol || 1;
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
              photoId: msg.photo_request_id,
            };
            break;
          }
          case 'audio.interrupted': {
            stopPlayback(true);
            setConnectionState(wantMicRef.current ? 'listening' : 'idle');
            break;
          }
          case 'transcript': {
            if (msg.role === 'agent') {
              photoResponse(msg.photo_request_id, 'Text');
              mergeTranscript('agent', msg.text, false);
            } else {
              awaitingReplyRef.current = true;
              mergeTranscript('user', msg.text, msg.finished);
            }
            if (msg.role === 'user' && msg.finished) {
              setConnectionState((curr) => (['listening', 'idle'].includes(curr) ? 'processing' : curr));
            }
            break;
          }
          case 'turn.complete': {
            awaitingReplyRef.current = false;
            if (photoActivityRef.current?.id === msg.photo_request_id
                && !['error', 'stopped'].includes(photoActivityRef.current.phase)) updatePhoto(msg.photo_request_id, { phase: 'done' });
            setTranscripts((prev) => {
              const last = prev[prev.length - 1];
              if (!last || last.role !== 'agent' || last.finished) return prev;
              const updated = [...prev];
              updated[updated.length - 1] = { ...last, finished: true };
              return updated;
            });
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
          case 'inventory.updated':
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
            if (msg.code === 'PHOTO_INVALID' && photoRequestRef.current?.id === msg.request_id) {
              awaitingReplyRef.current = false;
              updatePhoto(msg.request_id, { phase: 'error' });
              setConnectionState(wantMicRef.current ? 'listening' : 'idle');
              photoRequestRef.current.reject(new Error('PHOTO_INVALID'));
              break;
            }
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
        awaitingReplyRef.current = false;
        photoRequestRef.current?.reject(new Error('PHOTO_DISCONNECTED'));
        const currentPhoto = photoActivityRef.current;
        if (currentPhoto && !['done', 'error', 'stopped', 'replayed'].includes(currentPhoto.phase)) {
          updatePhoto(currentPhoto.id, { phase: 'error' });
        }
        wsRef.current = null;
        connectPromiseRef.current = null;
        stopPlayback();

        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed (${event.code})`));
        }

        if (manualCloseRef.current || event.code === 1000 || event.code === 1013) {
          stopMicCapture(false);
          setConnectionState((curr) => (curr === 'not_configured' ? 'not_configured' : 'ended'));
          return;
        }

        stopMicCapture(false);
        callbacksRef.current.onRecoveryNeeded?.();

        if (event.code === 1008) {
          setErrorCode('disconnected');
          setConnectionState('unavailable');
          return;
        }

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
    photoResponse,
    updatePhoto,
  ]);

  const startMicrophone = useCallback(async () => {
    if (micActive) return;
    setErrorCode('');
    ensurePlaybackContext();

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
    const capAnalyser = ctx.createAnalyser();
    capAnalyser.fftSize = 64;
    capAnalyser.smoothingTimeConstant = 0.72;
    source.connect(capAnalyser);
    captureAnalyserRef.current = capAnalyser;

    const silentGain = ctx.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(ctx.destination);
    silentGainRef.current = silentGain;

    pcmAccumRef.current = [];
    pcmAccumBytesRef.current = 0;

    const processFloatFrame = (float32) => {
      if (!wantMicRef.current || wsRef.current?.readyState !== WebSocket.OPEN) return;
      const { pcmBytes, rms } = downsampleToInt16Pcm(float32, ctx.sampleRate, negotiatedFormat.inputRate);
      setMicLevel(rms);
      if (pcmBytes.byteLength > 0) {
        pcmAccumRef.current.push(pcmBytes);
        pcmAccumBytesRef.current += pcmBytes.byteLength;
        flushPcmBuffer(false);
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
        workletNode.connect(silentGain);
        workletNodeRef.current = workletNode;
      } catch {
        const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
        scriptNode.onaudioprocess = (e) => processFloatFrame(e.inputBuffer.getChannelData(0));
        source.connect(scriptNode);
        scriptNode.connect(silentGain);
        scriptNodeRef.current = scriptNode;
      }
    } else {
      const scriptNode = ctx.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (e) => processFloatFrame(e.inputBuffer.getChannelData(0));
      source.connect(scriptNode);
      scriptNode.connect(silentGain);
      scriptNodeRef.current = scriptNode;
    }

    setMicActive(true);
    setConnectionState('listening');
  }, [
    connectSocket,
    ensurePlaybackContext,
    flushPcmBuffer,
    micActive,
    negotiatedFormat.inputRate,
    stopMicCapture,
    stopPlayback,
  ]);

  const stopMicrophone = useCallback(() => {
    stopMicCapture(true);
    setConnectionState((curr) => (curr !== 'listening' ? curr : awaitingReplyRef.current ? 'processing' : 'idle'));
  }, [stopMicCapture]);

  const endSession = useCallback(() => {
    const currentPhoto = photoActivityRef.current;
    if (currentPhoto && !['done', 'error', 'replayed'].includes(currentPhoto.phase)) updatePhoto(currentPhoto.id, { phase: 'stopped' });
    if (photoRequestRef.current) {
      photoRequestRef.current.failed = new Error('PHOTO_STOPPED');
      photoRequestRef.current.reject(photoRequestRef.current.failed);
    }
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
  }, [stopMicCapture, stopPlayback, updatePhoto]);

  const sendTextCommand = useCallback(async (text) => {
    const trimmed = String(text || '').trim();
    if (!trimmed) return false;
    ensurePlaybackContext();
    stopPlayback();
    mergeTranscript('user', trimmed, true);

    try {
      await connectSocket();
    } catch {
      return false;
    }

    const ok = sendJson({ type: 'text', text: trimmed });
    if (ok) {
      awaitingReplyRef.current = true;
      setConnectionState('processing');
    }
    return ok;
  }, [connectSocket, ensurePlaybackContext, mergeTranscript, sendJson, stopPlayback]);

  const sendCandidateCommand = useCallback((type, candidateId, revision, requestId) => {
    return sendJson({
      type,
      candidate_id: candidateId,
      revision,
      request_id: requestId,
    });
  }, [sendJson]);

  const sendPhotoCommand = useCallback(async (photo, text, requestId) => {
    if (photoRequestRef.current) throw new Error('PHOTO_IN_PROGRESS');
    if (photoActivityRef.current && !['done', 'error', 'stopped', 'replayed'].includes(photoActivityRef.current.phase)) {
      throw new Error('PHOTO_REPLY_PENDING');
    }
    ensurePlaybackContext();
    stopPlayback();
    const startedAt = performance.now();
    const activity = { id: requestId, phase: 'connecting', byteCount: photo.byteCount, receivedBytes: 0,
      originalBytes: photo.originalBytes, prepareMs: photo.prepareMs, startedAt,
      connectionMs: null, uploadMs: null, responseMs: null, totalMs: null,
      firstTextMs: null, firstAudioMs: null };
    photoActivityRef.current = activity;
    setPhotoActivity(activity);
    setTranscripts((prev) => [...prev.filter((entry) => entry.id !== requestId), {
      id: requestId, role: 'user', text, photo: photo.dataUrl, photoPhase: 'connecting', finished: true,
    }].slice(-60));
    let timeout;
    let operation;
    const acknowledged = new Promise((resolve, reject) => {
      operation = { id: requestId, resolve, reject, failed: null };
      photoRequestRef.current = operation;
      timeout = setTimeout(() => {
        operation.failed = new Error('PHOTO_ACK_TIMEOUT');
        reject(operation.failed);
      }, 30000);
    });
    acknowledged.catch(() => {});
    let ws;
    let photoStarted = false;
    let photoAccepted = false;
    try {
      ws = await connectSocket();
      if (binaryProtocolRef.current !== 2) throw new Error('PHOTO_PROTOCOL_UNAVAILABLE');
      if (operation.failed) throw operation.failed;
      const buffer = await photo.blob.arrayBuffer();
      updatePhoto(requestId, { phase: 'uploading', connectionMs: Math.round(performance.now() - startedAt),
        uploadStartedAt: performance.now() });
      photoStarted = true;
      ws.send(JSON.stringify({ type: 'photo.start', request_id: requestId, byte_count: photo.byteCount, text }));
      for (const frame of photoFrames(buffer)) {
        while (ws.bufferedAmount > 65536 && ws.readyState === WebSocket.OPEN && !operation.failed) {
          await new Promise((resolve) => setTimeout(resolve, 8));
        }
        if (operation.failed) throw operation.failed;
        if (ws.readyState !== WebSocket.OPEN) throw new Error('PHOTO_DISCONNECTED');
        ws.send(frame);
        // Yield between photo frames so microphone callbacks keep their place on the socket.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      ws.send(JSON.stringify({ type: 'photo.end', request_id: requestId }));
      awaitingReplyRef.current = true;
      setConnectionState('processing');
      await acknowledged;
      photoAccepted = true;
    } catch (error) {
      if (photoActivityRef.current?.phase !== 'stopped') updatePhoto(requestId, { phase: 'error' });
      if (photoStarted && !photoAccepted && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'photo.cancel', request_id: requestId }));
      }
      throw error;
    } finally {
      clearTimeout(timeout);
      operation.reject(new Error('PHOTO_DISCONNECTED'));
      photoRequestRef.current = null;
    }
  }, [connectSocket, ensurePlaybackContext, stopPlayback, updatePhoto]);

  const toggleSpeakerMute = useCallback(() => {
    setSpeakerMuted((prev) => {
      const next = !prev;
      if (next) stopPlayback();
      return next;
    });
  }, [stopPlayback]);

  useEffect(() => {
    return () => {
      photoRequestRef.current?.reject(new Error('PHOTO_DISCONNECTED'));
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
        playbackAnalyserRef.current = null;
        playbackCtxRef.current.close().catch(() => {});
        playbackCtxRef.current = null;
      }
    };
  }, [stopMicCapture, stopPlayback]);

  const sampleAudioFrame = useCallback((outBands) => {
    const isSpeaking = activeSourcesRef.current.size > 0 && !speakerMutedRef.current;
    const isListening = wantMicRef.current;
    const analyser = isSpeaking
      ? playbackAnalyserRef.current
      : isListening
      ? captureAnalyserRef.current
      : null;

    if (!analyser) {
      if (outBands) {
        for (let i = 0; i < outBands.length; i += 1) outBands[i] = 0;
      }
      return { overall: 0, isSpeaking, isListening };
    }

    const buf = freqScratchRef.current;
    if (buf.length !== analyser.frequencyBinCount) {
      freqScratchRef.current = new Uint8Array(analyser.frequencyBinCount);
    }
    analyser.getByteFrequencyData(freqScratchRef.current);

    const bins = freqScratchRef.current;
    let sum = 0;
    const targetLen = outBands ? outBands.length : 16;
    const step = Math.max(1, Math.floor(bins.length / targetLen));

    for (let i = 0; i < targetLen; i += 1) {
      const val = bins[Math.min(bins.length - 1, i * step)] / 255;
      if (outBands) outBands[i] = val;
      sum += val;
    }

    return {
      overall: Math.min(1, sum / Math.max(1, targetLen)),
      isSpeaking,
      isListening,
    };
  }, []);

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
    photoActivity,
    appendAgentMessage: (text) => mergeTranscript('agent', text, true),
    sampleAudioFrame,
    startMicrophone,
    stopMicrophone,
    endSession,
    clearChat,
    settleDraft,
    reconnect: connectSocket,
    sendTextCommand,
    sendPhotoCommand,
    sendCandidateCommand,
    toggleSpeakerMute,
  };
}
