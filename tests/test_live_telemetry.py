from app.services.live_telemetry import TurnTelemetry


def test_turn_latency_is_measured_once_from_server_marker():
    ticks=iter([10,10.25,11,11.5])
    telemetry=TurnTelemetry(lambda:next(ticks))
    assert telemetry.first_audio() is None
    telemetry.speech_end('client_vad_end_received')
    event=telemetry.first_audio()
    assert event['latency_ms']==250 and event['turn_id']==1
    assert telemetry.first_audio() is None
    telemetry.speech_end('audio_stream_end_received')
    assert telemetry.first_audio()['latency_ms']==500


def test_interruption_drops_old_pending_turn():
    telemetry=TurnTelemetry(lambda: 10)
    telemetry.speech_end('client_vad_end_received')
    event=telemetry.interrupt()
    assert event['interrupted'] and event['latency_ms'] is None
    assert telemetry.first_audio() is None


def test_provider_audio_offset_includes_detection_delay():
    ticks=iter([10,10.2,10.5])
    telemetry=TurnTelemetry(lambda:next(ticks))
    telemetry.audio_received(32000)
    telemetry.provider_end('0.9s')
    event=telemetry.first_audio()
    assert event['latency_ms']==600
    assert event['latency_basis']=='provider_audio_offset_at_server_ingress'


def test_invalid_provider_offset_falls_back_to_signal_receipt():
    ticks=iter([10,10.1])
    telemetry=TurnTelemetry(lambda:next(ticks))
    telemetry.provider_end('nans')
    event=telemetry.first_audio()
    assert event['latency_ms']==100 and event['latency_basis']=='provider_vad_end_received'
