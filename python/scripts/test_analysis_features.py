import unittest
from unittest.mock import patch

import librosa
import numpy as np

from analysis_features import estimate_tempo, load_analysis_audio, pitch_profile
from bpm_analyzer import analyze_bpm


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

    @patch("analysis_features.librosa.load")
    def test_analyzers_keep_source_rate_unless_configured(self, load):
        for setting, expected in [("", None), ("22050", 22050)]:
            with patch.dict("os.environ", AUDIO_ANALYSIS_SAMPLE_RATE=setting):
                load_analysis_audio("track.wav")
                load.assert_called_with("track.wav", sr=expected, mono=True)

    @patch("bpm_analyzer.load_analysis_audio", return_value=(None, 22050))
    @patch("bpm_analyzer.estimate_tempo", return_value=160)
    def test_counts_double_time_in_the_requested_range(self, estimate, load):
        self.assertEqual(analyze_bpm("track.wav", 50, 100), 80)
        estimate.assert_called_once_with(None, 22050, 75)

    def test_silence_has_no_tempo(self):
        self.assertEqual(estimate_tempo(np.zeros(self.rate, dtype=np.float32), self.rate, 110), 0.0)


if __name__ == "__main__":
    unittest.main()
