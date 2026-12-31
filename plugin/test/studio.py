"""Offline tests for overlap-add, channel order and singing conversion."""
from contextlib import redirect_stdout
from io import BytesIO, StringIO
from pathlib import Path
import sys
from types import SimpleNamespace
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import wave

import numpy as np
import soundfile as sf

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "studio"))
import convert
import duet
import harmony
import phrases
import separate
import singer


class Studio(unittest.TestCase):
    def test_competing_singer_needs_power_and_distinct_identity(self):
        identity, rival = np.eye(3)[:2]
        pair = np.array([identity, rival])
        self.assertIsNone(duet.identify(pair, identity, .06, None)[3])
        # A near-duplicate in the second track must not become a new singer.
        close = np.array([[.6, .8, 0.], [.2, np.sqrt(.96), 0.]])
        self.assertIsNone(duet.identify(close, identity, .5, None)[3])
        _, first, _, other = duet.identify(pair[::-1], identity, .4, None)
        self.assertEqual(first, 1)
        np.testing.assert_array_equal(other, rival)
        unclear = np.array([[.48, .83, np.sqrt(.0807)], [.46, .1, np.sqrt(.7784)]])
        self.assertEqual(duet.identify(unclear, identity, .06, other)[1], 0)
        self.assertEqual(duet.identify(unclear, identity, .28, other)[1], 1)

    def test_singer_turns_follow_quiet_boundaries_and_keep_stable_solos(self):
        level = np.ones(1000)
        level[494:497] = 1.e-8
        own = np.full(35, .64)
        mask = duet.turn_mask(own, level, np)
        np.testing.assert_array_equal(mask, np.ones(1000))
        np.testing.assert_array_equal(duet.turn_mask(-own, level, np), np.zeros(1000))
        own[18:] = -.14
        mask = duet.turn_mask(own, level, np)
        self.assertTrue(np.all(mask[:490] == 1) and np.all(mask[501:] == 0))
        self.assertTrue(np.all(np.diff(mask) <= 0))
        self.assertLess(np.max(np.abs(np.diff(mask))), .3)

    def test_clean_stem_no_complement_and_finite_guard(self):
        sample = np.linspace(-.5, .5, 8842, dtype=np.float32).reshape(-1, 2)
        src, dry = BytesIO(), BytesIO()
        with wave.open(src, "wb") as out:
            out.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
            out.writeframes((sample * 32768).astype("<i2").tobytes())
        for valid in (True, False):
            src.seek(0)
            dry.seek(0)
            with wave.open(src) as audio, wave.open(dry, "wb") as target, redirect_stdout(StringIO()):
                if valid:
                    singer.split(audio, target, None, [0], lambda x: x / 2, np, 44100)
                else:
                    with self.assertRaises(ValueError):
                        singer.split(audio, target, None, [0], lambda x: x * np.nan, np, 44100)
            if valid:
                dry.seek(0)
                with wave.open(dry) as raw:
                    v = np.frombuffer(raw.readframes(len(sample)), dtype="<i2")
                    np.testing.assert_allclose(v, sample.ravel() * 16384, atol=1)

    def test_phrase_edges_fit_context_and_prefer_quiet_gaps(self):
        rate = 44100
        with TemporaryDirectory() as root:
            name = Path(root) / "source.wav"
            for prompt in (3, 12.72, 20):
                max_seconds = min(18, 28.8 - prompt)
                gap = round(.69 * max_seconds * rate)
                audio = np.ones(3 * gap + 413, dtype="float32") * .1
                for i in (gap, 2 * gap):
                    audio[i - 9000:i + 9000] = 0
                sf.write(name, audio, rate)
                with sf.SoundFile(name) as source:
                    cuts = phrases.boundaries(source, prompt)
                self.assertEqual([cuts[0], cuts[-1]], [0, len(audio)])
                self.assertTrue(np.all(np.diff(cuts) / rate + prompt + .9 < 30))
                self.assertEqual(len(cuts), 4)
                self.assertTrue(np.all(audio[cuts[1:-1]] == 0))

    def test_phrase_crossfade_and_exact_duration(self):
        with TemporaryDirectory() as root:
            q = SimpleNamespace(input=Path(root) / "in.wav", output=Path(root) / "out.wav",
                                reference=Path(root) / "ref.wav")
            sf.write(q.reference, np.ones(20 * 44100) * .1, 44100)
            for sr, rate, n in [(48000, 24000, 48000 * 28 + 179), (44100, 44100, 44100 * 21 + 43),
                                (44100, 24000, 4410), (48000, 44100, 48000 * 30 + 137)]:
                steps = []
                data = np.full(n, .375, np.float32)
                sf.write(q.input, data, sr)

                def predict(name, i):
                    source, fs = sf.read(name)
                    self.assertEqual(fs, sr)
                    self.assertLess(len(source) / sr + 20, 30)
                    return np.full(round(len(source) * rate / fs) - 60, .375, dtype=np.float32)

                phrases.render(q, rate, predict, steps.append)
                result, fs = sf.read(q.output)
                self.assertEqual(fs, rate)
                self.assertEqual(len(result), round(n * rate / sr))
                np.testing.assert_allclose(result, .375, atol=1 / 32768)
                self.assertEqual(steps, sorted(steps))
                self.assertEqual(steps[-1], 1)

            sf.write(q.input, np.zeros(sr), sr)
            phrases.render(q, sr, lambda *_: self.fail("Silence was synthesized"), steps.append)
            self.assertFalse(np.any(sf.read(q.output)[0]))
            sf.write(q.input, np.full(sr, .25), sr)
            for broken in (np.zeros(50), np.full(sr, np.nan)):
                with self.assertRaises(ValueError):
                    phrases.render(q, sr, lambda *_: broken, steps.append)

    def test_singer_enrollment_rejects_silence_and_pads_short_solos(self):
        for n, amplitude, valid in [(2 * 44100, 2000, False), (4 * 44100, 0, False),
                                    (3 * 44100, 1200, True), (11 * 44100, 1200, True)]:
            sample = BytesIO()
            with wave.open(sample, "wb") as audio:
                audio.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
                audio.writeframes(np.full((n, 2), amplitude, dtype="<i2").tobytes())
            sample.seek(0)
            with wave.open(sample) as audio:
                if not valid:
                    with self.assertRaises(ValueError):
                        singer.reference(audio, np)
                    continue
                ref = singer.reference(audio, np)
                self.assertEqual(ref.shape, (441000, 2))
                np.testing.assert_equal(ref[:n], 1)
                np.testing.assert_equal(ref[n:], 0)

    def test_singer_stereo_sum_short_and_overlapping_last_window(self):
        for size in (4410, singer.LENGTH, singer.LENGTH + 1, singer.LENGTH + 2 * singer.HOP + 5123):
            samples = np.random.default_rng(size).integers(-32768, 32768, (size, 2), dtype="<i2")
            src, fg, bg = BytesIO(), BytesIO(), BytesIO()
            with wave.open(src, "wb") as audio:
                audio.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
                audio.writeframes(samples.tobytes())
            src.seek(0)
            starts = list(range(0, size - singer.LENGTH, singer.HOP)) + [max(0, size - singer.LENGTH)]
            with wave.open(src) as audio, wave.open(fg, "wb") as a, wave.open(bg, "wb") as b:
                with redirect_stdout(StringIO()) as output:
                    singer.split(audio, a, b, starts, lambda x: x * .65, np, singer.LENGTH)
            progress = list(map(float, output.getvalue().splitlines()))
            self.assertEqual(progress, sorted(progress))
            self.assertEqual(progress[-1], 1)
            tracks = []
            for stream in (fg, bg):
                stream.seek(0)
                with wave.open(stream) as audio:
                    self.assertEqual(audio.getnframes(), size)
                    tracks.append(np.frombuffer(audio.readframes(size), dtype="<i2").reshape(-1, 2).astype(np.int32))
            np.testing.assert_array_equal(tracks[0] + tracks[1], samples)
            np.testing.assert_allclose(tracks[0], samples * .65, atol=1)

    def test_harmony_boundaries_and_exact_reconstruction(self):
        for n in (4410, harmony.CORE, harmony.CORE + 1, harmony.STEP * 3 + 17):
            with self.subTest(n=n):
                samples = np.random.default_rng(n).integers(-32768, 32768, (n, 2), dtype="<i2")
                src, lead, backing = BytesIO(), BytesIO(), BytesIO()
                with wave.open(src, "wb") as stream:
                    stream.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
                    stream.writeframes(samples.tobytes())
                src.seek(0)
                with wave.open(src) as audio, wave.open(lead, "wb") as a, wave.open(backing, "wb") as b:
                    with redirect_stdout(StringIO()) as output:
                        harmony.split(audio, a, b, lambda x: x * .25, np)
                progress = list(map(float, output.getvalue().splitlines()))
                self.assertEqual(progress, sorted(progress))
                self.assertEqual(progress[-1], 1)
                tracks = []
                for stream in (lead, backing):
                    stream.seek(0)
                    with wave.open(stream) as wav:
                        self.assertEqual(wav.getnframes(), n)
                        self.assertEqual(wav.getframerate(), 44100)
                        tracks.append(np.frombuffer(wav.readframes(n), dtype="<i2").reshape(n, 2).astype(np.int32))
                np.testing.assert_array_equal(tracks[0] + tracks[1], samples)
                np.testing.assert_allclose(tracks[1], samples * .25, atol=1)

    def test_karaoke_spectrum_preserves_stereo_and_rejects_invalid_output(self):
        class Echo:
            def run(self, outputs, inputs):
                self.features = inputs["input"]
                return [self.features / harmony.COMPENSATE]
        session = Echo()
        phase = np.arange(harmony.LENGTH) * 2 * np.pi / harmony.N_FFT
        audio = np.stack([np.sin(phase * 75), np.cos(phase * 124)], axis=1).astype(np.float32)
        result = harmony.separator(session, np)(audio)
        self.assertEqual(session.features.shape, (1, 4, 2048, 256))
        np.testing.assert_allclose(result[8192:-8192], audio[8192:-8192], atol=.00001)
        session.run = lambda *_: [np.full((1, 4, 2048, 256), np.nan, dtype=np.float32)]
        with self.assertRaises(ValueError):
            harmony.separator(session, np)(audio)

    def render(self, n):
        original = np.arange(2 * n, dtype="<i2").reshape(n, 2) % 20000 - 10000
        dry, bed, src = BytesIO(), BytesIO(), BytesIO()
        with wave.open(src, "wb") as writer:
            writer.setparams((2, 2, 44100, 0, "NONE", "not compressed"))
            writer.writeframes(original.tobytes())
        src.seek(0)

        def predict(batch):
            output = np.zeros((1, 4, 2, separate.LENGTH), dtype=np.float32)
            output[0, 3] = batch[0] * .75
            output[0, 2] = batch[0] * .25
            return output

        with wave.open(src) as reader, wave.open(dry, "wb") as voices, wave.open(bed, "wb") as backing:
            with redirect_stdout(StringIO()) as progress:
                separate.separate(reader, voices, backing, predict, np)
        self.assertEqual(float(progress.getvalue().splitlines()[-1]), 1)
        reconstructed = np.zeros_like(original, dtype=np.int32)
        for file, gain in [(dry, .75), (bed, .25)]:
            file.seek(0)
            with wave.open(file) as track:
                self.assertEqual(track.getnframes(), n)
                samples = np.frombuffer(track.readframes(n), dtype="<i2").reshape(n, 2)
                np.testing.assert_allclose(samples, original * gain, atol=1)
                reconstructed += samples
        np.testing.assert_array_equal(reconstructed, original)

    def test_short_and_overlapping_windows(self):
        for n in (12345, separate.LENGTH, separate.LENGTH + 1, 2 * separate.LENGTH + 583):
            with self.subTest(frames=n):
                self.render(n)

    def test_soulx_keeps_prompt_and_source_separate_and_uses_svc(self):
        inputs = {"ref.wav": .25, "in.wav": .5}
        config = SimpleNamespace(audio=SimpleNamespace(sample_rate=24000, hop_size=480),
                                 infer=SimpleNamespace(cfg=3))
        class Tensor:
            def __init__(self, x):
                self.x = x
            def unsqueeze(self, axis):
                return SimpleNamespace(to=lambda device: self.x[None, :])
            def squeeze(self):
                return SimpleNamespace(float=lambda: SimpleNamespace(cpu=lambda: SimpleNamespace(numpy=lambda: self.x)))
        def extractor(**kwargs):
            self.assertTrue(kwargs["model_path"].endswith("/rmvpe/rmvpe.pt"))
            self.assertGreaterEqual(kwargs["max_duration"], 30)
            return SimpleNamespace(process=lambda f: np.array([inputs[f] * 1000]))
        def infer(**kwargs):
            self.assertEqual((kwargs["pt_wav"].item(), kwargs["gt_wav"].item()), (.25, .5))
            self.assertEqual((kwargs["pt_f0"].item(), kwargs["gt_f0"].item()), (250, 500))
            self.assertEqual((kwargs["auto_shift"], kwargs["pitch_shift"], kwargs["n_steps"]), (False, 12, 32))
            return Tensor(np.array([.1, .2])), 12
        def load(filename, map_location, weights_only):
            self.assertTrue(filename.endswith("/model-svc.pt"))
            self.assertEqual((map_location, weights_only), ("cpu", True))
            return {"state_dict": "weights"}
        model = SimpleNamespace(infer=infer, eval=lambda: None, mel=SimpleNamespace(float=lambda: stages.append("mel")),
                                load_state_dict=lambda state, strict: stages.append((state, strict)),
                                to=lambda device, dtype: stages.append((device, dtype)) or model)
        modules = {
            "soulxsinger.models.soulxsinger_svc": SimpleNamespace(SoulXSingerSVC=lambda cfg: model),
            "preprocess.tools.f0_extraction": SimpleNamespace(F0Extractor=extractor),
            "soulxsinger.utils.file_utils": SimpleNamespace(load_config=lambda f: config),
            "librosa": SimpleNamespace(load=lambda f, sr, mono: (np.array([inputs[f]]), sr)),
            "torch": SimpleNamespace(from_numpy=Tensor, load=load, float16="fp16", float32="fp32",
                                     cuda=SimpleNamespace(is_available=lambda: True)),
        }
        with patch.dict(sys.modules, modules):
            for device, dtype in (("cpu", "fp32"), ("cuda", "fp16")):
                stages = []
                rate, infer_request = convert.soulx(SimpleNamespace(reference="ref.wav", device=device, pitch=12, steps=32))
                self.assertEqual(stages, [(device, dtype), ("weights", True)] + (["mel"] if device == "cuda" else []))
                self.assertEqual(rate, 24000)
                np.testing.assert_allclose(infer_request("in.wav"), [.1, .2])

    def test_seed_uses_singing_mode_and_controlled_output(self):
        calls = []
        waveform = np.array([[.1, .2, .3]], dtype=np.float32)
        tensor = SimpleNamespace(detach=lambda: tensor, cpu=lambda: tensor, numpy=lambda: waveform)
        audio = SimpleNamespace()

        def main(args):
            self.assertTrue(args.f0_condition)
            self.assertFalse(args.auto_f0_adjust)
            self.assertFalse(args.fp16)
            self.assertEqual((args.target, args.source, args.semi_tone_shift, args.diffusion_steps),
                             ("ref.wav", "in.wav", -12, 25))
            audio.save("generated.wav", tensor, 44100)

        with patch.dict(sys.modules, inference=SimpleNamespace(main=main, load_models=lambda args: calls.append(args)),
                        torchaudio=audio):
            rate, predict = convert.seed(SimpleNamespace(input="in.wav", output="out.wav", reference="ref.wav",
                                                         device="cpu", pitch=-12, steps=25))
            self.assertEqual(rate, 44100)
            for _ in range(2):
                np.testing.assert_array_equal(predict("in.wav"), waveform[0])
            self.assertEqual(len(calls), 1)


if __name__ == "__main__":
    unittest.main()
