"""Per-turn server latency; timestamps are server monotonic, never client wall clocks."""
from time import perf_counter
from collections import deque
import math

class TurnTelemetry:
    def __init__(self, clock=perf_counter):
        self.clock, self.turn, self.pending = clock, 0, None
        self.generation, self.traces = 0, []
        self.audio_seconds, self.frames = 0.0, deque(maxlen=128)
    def audio_received(self, byte_count):
        start = self.audio_seconds
        self.audio_seconds += byte_count / 32000
        self.frames.append((start,self.audio_seconds,self.clock()))
    def provider_end(self, audio_offset):
        if self.pending is not None:
            return
        ended, source = self.clock(), 'provider_vad_end_received'
        try:
            if not isinstance(audio_offset,str) or not audio_offset.endswith('s'):
                raise ValueError('No duration offset')
            offset = float(audio_offset[:-1])
            if not math.isfinite(offset) or offset < 0:
                raise ValueError('Invalid offset')
            for start,end,received in self.frames:
                if start <= offset <= end:
                    ended, source = received-(end-offset), 'provider_audio_offset_at_server_ingress'
                    break
        except (ValueError,TypeError):
            pass
        self.turn += 1
        self.pending = (ended,source,self.turn)
    def tool_trace(self, event):
        self.traces.append({k:event[k] for k in ('tool','phase','duration_ms') if k in event})
        self.traces = self.traces[-32:]
    def speech_end(self, source):
        if self.pending is not None:
            return
        self.turn += 1
        self.pending = (self.clock(), source, self.turn)
    def first_audio(self):
        if self.pending is None:
            return None
        ended, source, turn = self.pending
        self.pending = None
        traces, self.traces = self.traces, []
        return {'type': 'telemetry', 'turn_id': turn,'tool_trace':traces,'interrupted':False,
            'latency_ms': round(max(0, self.clock() - ended) * 1000, 2),
            'latency_basis': source, 'measurement': 'server_audio_ingress_end_estimate_to_first_audio_write'
            if source == 'provider_audio_offset_at_server_ingress' else 'server_end_marker_to_first_audio_write'}
    def interrupt(self):
        event = None
        if self.pending:
            _,source,turn = self.pending
            event = {'type':'telemetry','turn_id':turn,'latency_ms':None,'interrupted':True,
                     'tool_trace':self.traces[:],'latency_basis':source,
                     'measurement':'interrupted_before_first_audio'}
        self.pending = None
        self.generation += 1
        self.traces.clear()
        return event
