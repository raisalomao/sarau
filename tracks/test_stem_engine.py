"""Integração local de Torch/Demucs/FFmpeg sem baixar pesos ou usar músicas reais."""
import math
import struct
import tempfile
import wave
from pathlib import Path
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from tracks import stem_engine


@override_settings(SARAU_STEMS_MODEL='htdemucs', SARAU_STEMS_DEVICE='cpu',
                   SARAU_STEMS_CPU_THREADS=2, SARAU_STEMS_SHIFTS=0,
                   SARAU_STEMS_OVERLAP=0.1, SARAU_STEMS_TIMEOUT=30)
class StemEngineTests(SimpleTestCase):
    def setUp(self):
        import torch

        class TinySeparator(torch.nn.Module):
            samplerate = 8000
            audio_channels = 2
            segment = 0.25
            sources = ['drums', 'bass', 'other', 'vocals']

            def forward(self, audio):
                return audio[:, None].repeat(1, 4, 1, 1) / 4

        stem_engine._load_model.cache_clear()
        self.addCleanup(stem_engine._load_model.cache_clear)
        self.model = TinySeparator()
        loader = patch('demucs.pretrained.get_model', return_value=self.model)
        self.loader = loader.start()
        self.addCleanup(loader.stop)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.source = self.root / 'source.wav'
        self.write_audio()

    def write_audio(self, silent=False):
        with wave.open(str(self.source), 'wb') as stream:
            stream.setnchannels(2)
            stream.setsampwidth(2)
            stream.setframerate(8000)
            samples = [0 if silent else round(8000 * math.sin(2 * math.pi * 440 * i / 8000))
                       for i in range(4000)]
            stream.writeframes(b''.join(struct.pack('<hh', x, x) for x in samples))

    def test_warmup_and_two_files_load_model_only_once(self):
        info = stem_engine.warm_stem_model()
        self.assertEqual(info['device'], 'cpu')
        for index in range(2):
            paths = stem_engine.separate_to_directory(self.source, self.root / str(index))
            self.assertEqual({p.stem for p in paths}, set(self.model.sources))
            for path in paths:
                with wave.open(str(path), 'rb') as stream:
                    self.assertEqual(stream.getnframes(), 4000)
                    self.assertEqual(stream.getnchannels(), 2)
                    self.assertEqual(stream.getframerate(), 8000)
                    samples = struct.unpack('<' + 'h' * 8000, stream.readframes(4000))
                    self.assertGreater(max(samples), 1900)
                    self.assertLess(max(samples), 2100)
        self.loader.assert_called_once_with('htdemucs')
        self.assertFalse(self.model._forward_pre_hooks)

    def test_silence_does_not_produce_nans_or_noise(self):
        self.write_audio(silent=True)
        paths = stem_engine.separate_to_directory(self.source, self.root / 'silent')
        for path in paths:
            with wave.open(str(path), 'rb') as stream:
                self.assertEqual(set(stream.readframes(4000)), {0})

    @override_settings(SARAU_STEMS_TIMEOUT=0)
    def test_timeout_removes_hook_and_releases_model(self):
        with self.assertRaises(TimeoutError):
            stem_engine.separate_to_directory(self.source, self.root / 'timeout')
        self.assertFalse(self.model._forward_pre_hooks)
        with override_settings(SARAU_STEMS_TIMEOUT=30):
            self.assertEqual(len(stem_engine.separate_to_directory(self.source, self.root / 'retry')), 4)

    @override_settings(SARAU_STEMS_DEVICE='auto')
    @patch('torch.cuda.is_available', return_value=True)
    def test_auto_selects_cuda_when_available(self, available):
        with patch.object(self.model, 'to') as move:
            self.assertEqual(stem_engine.warm_stem_model()['device'], 'cuda')
            move.assert_called_once_with('cuda')

    @override_settings(SARAU_STEMS_DEVICE='cuda')
    @patch('torch.cuda.is_available', return_value=False)
    def test_explicit_gpu_fails_instead_of_silently_using_cpu(self, available):
        with self.assertRaisesMessage(RuntimeError, 'CUDA'):
            stem_engine.warm_stem_model()
        self.loader.assert_not_called()
