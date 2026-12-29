import unittest

import librosa
import numpy as np

from analysis_features import estimate_tempo, pitch_profile


class AnalysisFeaturesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rate = 22050
        # A changing test signal crosses both spectral and CQT block boundaries.
        time = np.arange(55 * cls.rate, dtype=np.float32) / cls.rate
        wave = (
            np.sin(2 * np.pi * 146.8324 * time)
            + np.sin(2 * np.pi * np.where(time < 44.25, 174.614, 164.814) * time)
            + np.sin(2 * np.pi * 220.0 * time)
        )
        cls.audio = (wave * np.exp(-16 * (time % (60 / 137)))).astype(np.float32)

    def test_tempo_matches_global_librosa_across_blocks(self):
        legacy, _ = librosa.beat.beat_track(y=self.audio, sr=self.rate, start_bpm=112.5)
        self.assertEqual(estimate_tempo(self.audio, self.rate, 112.5), legacy.item())

    def test_pitch_profile_matches_global_librosa_across_blocks(self):
        legacy = librosa.feature.chroma_cqt(y=self.audio, sr=self.rate).mean(axis=1)
        np.testing.assert_allclose(pitch_profile(self.audio, self.rate), legacy, atol=0.0005)

    def test_silence_has_no_tempo(self):
        self.assertEqual(estimate_tempo(np.zeros(self.rate, dtype=np.float32), self.rate, 110), 0.0)


if __name__ == "__main__":
    unittest.main()
