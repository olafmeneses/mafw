"""One private pipe per companion. No network, temporary recordings or transcript logs."""
import glob
import json
import os
import sys

# cuDNN loads cuBLAS at runtime. Pick up libraries installed in the same venv.
if sys.argv[1] == "cuda" and not os.environ.get("MAFW_LIBS_READY"):
    libs = glob.glob(sys.prefix + "/lib/python*/site-packages/nvidia/*/lib")
    os.environ["LD_LIBRARY_PATH"] = ":".join(libs + [os.environ.get("LD_LIBRARY_PATH", "")]).rstrip(":")
    os.environ["MAFW_LIBS_READY"] = "1"
    os.execv(sys.executable, [sys.executable, *sys.argv])

# Leave room for the browser, including on laptops with a restricted CPU set.
cpus = len(os.sched_getaffinity(0)) if hasattr(os, "sched_getaffinity") else os.cpu_count() or 1
threads = max(1, min(3, cpus // 2))
os.environ["OPENBLAS_NUM_THREADS"] = "1"
os.environ["OMP_NUM_THREADS"] = str(threads)

import numpy as np


def whisper(model, device):
    from faster_whisper import WhisperModel

    engine = WhisperModel(model, local_files_only=True, device=device, cpu_threads=threads,
                          compute_type="float16" if device == "cuda" else "int8")

    def recognize(samples):
        segments, _ = engine.transcribe(samples, beam_size=2, vad_filter=True,
                                         condition_on_previous_text=False)
        return " ".join(part.text.strip() for part in segments)

    return recognize


def parakeet(model, device, quantization):
    import onnx_asr
    import onnxruntime as rt

    if not os.path.isdir(model):
        raise FileNotFoundError(model)
    provider = "CUDAExecutionProvider" if device == "cuda" else "CPUExecutionProvider"
    if provider not in rt.get_available_providers():
        raise RuntimeError("Missing execution provider")
    options = rt.SessionOptions()
    options.intra_op_num_threads = threads
    if device == "cpu":
        # Sleep between kernels and release temporary buffers after long clips.
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        options.enable_cpu_mem_arena = False
    engine = onnx_asr.load_model(path=model, quantization=quantization,
                                 sess_options=options, providers=[provider])
    return engine.recognize


def serve(recognize):
    stream = sys.stdin.buffer
    while header := stream.read(4):
        size = int.from_bytes(header, "little")
        if len(header) != 4 or size % 2 or not 0 < size <= 16000 * 2 * 60:
            raise ValueError("Invalid recording size")
        samples = np.frombuffer(stream.read(size), dtype="<i2").astype(np.float32) / 32768
        if samples.size * 2 != size:
            raise EOFError("Incomplete recording")
        print(json.dumps(recognize(samples).strip()), flush=True)
        del samples


if __name__ == "__main__":
    device, model, engine = sys.argv[1:]
    if engine == "whisper":
        serve(whisper(model, device))
    elif engine in ("parakeet", "parakeet-int8"):
        serve(parakeet(model, device, "int8" if engine == "parakeet-int8" else None))
    else:
        raise ValueError("Unknown voice engine")
