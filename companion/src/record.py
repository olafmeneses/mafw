"""Send default microphone audio to the companion as mono 16 kHz PCM."""
import audioop
import sys
import sounddevice as sd

rate = int(sd.query_devices(kind="input")["default_samplerate"])
state = None
with sd.RawInputStream(samplerate=rate, channels=1, dtype="int16") as mic:
    while True:
        data, _overflow = mic.read(max(1, rate // 25))
        pcm, state = audioop.ratecv(bytes(data), 2, 1, rate, 16000, state)
        sys.stdout.buffer.write(pcm)
        sys.stdout.buffer.flush()
