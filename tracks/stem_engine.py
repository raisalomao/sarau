"""Demucs residente no worker; nunca importar Torch durante uma requisição web."""
import logging
import os
import threading
import time
from functools import lru_cache
from pathlib import Path

from django.conf import settings

logger = logging.getLogger(__name__)
_engine_lock = threading.RLock()


@lru_cache(maxsize=1)
def _load_model(model_name, requested_device, threads):
    import torch
    from demucs.pretrained import get_model

    device = requested_device
    if device == 'auto':
        device = 'cuda' if torch.cuda.is_available() else 'cpu'
    if device.startswith('cuda') and not torch.cuda.is_available():
        raise RuntimeError('CUDA foi solicitada, mas não está disponível no PyTorch deste worker.')
    torch.set_num_threads(threads)
    started = time.monotonic()
    model = get_model(model_name)
    if set(model.sources) != {'vocals', 'drums', 'bass', 'other'}:
        raise ValueError('O modelo precisa gerar vocals, drums, bass e other.')
    model.eval()
    model.to(device)
    logger.info('stems model=%s device=%s threads=%s load_seconds=%.3f',
                model_name, device, threads, time.monotonic() - started)
    return model, device


def _configured_model():
    return _load_model(settings.SARAU_STEMS_MODEL, settings.SARAU_STEMS_DEVICE,
                       max(1, settings.SARAU_STEMS_CPU_THREADS))


def warm_stem_model():
    """Carrega os pesos no mesmo processo que atenderá os próximos pedidos."""
    with _engine_lock:
        model, device = _configured_model()
        return {'model': settings.SARAU_STEMS_MODEL, 'device': device,
                'sources': list(model.sources), 'pid': os.getpid()}


def separate_to_directory(source_path, output_dir):
    """Uma inferência por worker, preservando pesos entre músicas e limitando RAM.

    Usa as primitivas presentes também no Demucs 4.0.1 do PyPI (sem depender
    de demucs.api, que só existe em versões posteriores do repositório).
    """
    if not 0 <= settings.SARAU_STEMS_OVERLAP < 1 or settings.SARAU_STEMS_SHIFTS < 0:
        raise ValueError('Configuração de overlap/shifts inválida para stems.')
    started = time.monotonic()
    timeout = settings.SARAU_STEMS_TIMEOUT
    if not _engine_lock.acquire(timeout=timeout):
        raise TimeoutError('O separador está ocupado. Tente novamente em instantes.')
    try:
        import torch
        from demucs.apply import apply_model
        from demucs.audio import AudioFile, save_audio

        model, device = _configured_model()
        loaded = time.monotonic()
        wav = AudioFile(Path(source_path)).read(
            streams=0, samplerate=model.samplerate, channels=model.audio_channels)
        if wav.shape[-1] < 2 or not torch.isfinite(wav).all():
            raise ValueError('O arquivo não contém áudio válido para separar.')
        ref = wav.mean(0)
        mean, std = ref.mean(), ref.std().clamp_min(1e-8)
        decoded = time.monotonic()

        def check_deadline(_module, _inputs):
            if time.monotonic() - started >= timeout:
                raise TimeoutError('A separação excedeu o tempo limite do worker.')

        # Verifica entre trechos, inclusive no pool solo usado em Windows.
        # O limite rígido da task também protege workers prefork em Linux.
        submodels = list(model.models) if hasattr(model, 'models') else [model]
        hooks = [item.register_forward_pre_hook(check_deadline) for item in submodels]
        try:
            with torch.inference_mode():
                sources = apply_model(
                    model, ((wav - mean) / std)[None], device=device,
                    shifts=settings.SARAU_STEMS_SHIFTS,
                    overlap=settings.SARAU_STEMS_OVERLAP, split=True,
                    progress=False, num_workers=0,
                )[0]
                sources.mul_(std).add_(mean)
        finally:
            for hook in hooks:
                hook.remove()
        inferred = time.monotonic()
        out = Path(output_dir)
        out.mkdir(parents=True, exist_ok=True)
        paths = []
        for name, audio in zip(model.sources, sources):
            path = out / f'{name}.wav'
            save_audio(audio.cpu(), str(path), samplerate=model.samplerate,
                       bits_per_sample=16, clip='rescale')
            paths.append(path)
        if set(path.stem for path in paths) != {'vocals', 'drums', 'bass', 'other'}:
            raise RuntimeError('O modelo configurado precisa gerar vocals, drums, bass e other.')
        logger.info(
            'stems device=%s audio_seconds=%.3f load_seconds=%.3f decode_seconds=%.3f '
            'inference_seconds=%.3f export_seconds=%.3f', device,
            wav.shape[-1] / model.samplerate, loaded - started, decoded - loaded,
            inferred - decoded, time.monotonic() - inferred,
        )
        return paths
    finally:
        _engine_lock.release()
