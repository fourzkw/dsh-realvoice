"""Synthetic DSP checks. No models, network, personal media or GPU required."""
from pathlib import Path
import sys
import unittest
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "media"))
import music


class MusicAnalysis(unittest.TestCase):
    def test_rhythm(self):
        t = np.arange(12 * 16000) / 16000
        clicks = np.exp(-30 * (t % .5)) * np.sin(t * 2 * np.pi * 320)
        tempo = [r for r in music.rhythm(clicks, []) if r["kind"] == "tempo"]
        self.assertTrue(tempo)
        self.assertTrue(all(r["bpm"] == 120 for r in tempo))
        self.assertGreater(sum(len(r["beats"]) for r in tempo), 14)
        self.assertFalse(music.rhythm(np.zeros_like(clicks), []))
        self.assertFalse(music.rhythm(np.sin(2 * np.pi * 440 * t), []))

    def test_structure(self):
        t = np.arange(10 * 16000) / 16000
        music_tag = [{"startMs": 0, "endMs": 10000, "labels": [{"label": "Music", "score": .95}]}]
        source = np.sin(2 * np.pi * 660 * t) * (t >= 4)
        rows = music.rhythm(source, music_tag)
        changes = [r for r in rows if r["kind"] == "change"]
        self.assertEqual(len(changes), 1)
        self.assertLess(abs(changes[0]["startMs"] - 4000), 300)
        self.assertLessEqual(changes[0]["deltaDb"], 80)

    def test_masking(self):
        t = np.arange(8000) / 16000
        voice = np.sin(2 * np.pi * 800 * t) * .1
        bass = np.sin(2 * np.pi * 160 * t) * .65
        self.assertFalse(music.masking(np.stack([voice * 0, bass])))
        for bed, risk in [(voice * .1, "low"), (voice * .7, "medium"), (voice * 3, "high"), (bass, "low")]:
            row = music.masking(np.stack([voice, bed]))[0]
            self.assertEqual(row["risk"], risk)
            self.assertEqual(len(row["bandsDb"]), 5)
            self.assertIsNone(row["bandsDb"][0])
        self.assertAlmostEqual(music.masking(np.stack([voice, voice * 2]))[0]["bandsDb"][1], 6., places=1)

    def test_overlap_add(self):
        class Fake:
            def run(self, names, batch):
                x = batch["mix"]
                return [np.stack([x * .5, x * 0, x * 0, x * .5], axis=1)]
        t = np.arange(16 * 16000) / 16000
        x = np.sin(2 * np.pi * 440 * t).astype("float32")
        stems = music.separate(x, Fake())
        self.assertEqual(stems.shape, (2, len(t)))
        self.assertLess(float(np.max(np.abs(stems.sum(axis=0)[100:-100] - x[100:-100]))), .01)


if __name__ == "__main__":
    unittest.main()
