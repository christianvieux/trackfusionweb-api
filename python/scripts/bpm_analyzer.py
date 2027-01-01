import json
import sys

from analysis_features import load_analysis_audio, estimate_tempo


def analyze_bpm(file_path, min_bpm=50, max_bpm=200):
    if min_bpm <= 0 or max_bpm <= min_bpm:
        raise ValueError("BPM range must contain positive values with min below max")

    audio, sample_rate = load_analysis_audio(file_path)
    midpoint = (min_bpm + max_bpm) / 2
    detected_bpm = estimate_tempo(audio, sample_rate, midpoint)

    # The same pulse can be counted at half or double speed. For example,
    # 160 BPM fits the 50–100 range when counted as 80 BPM.
    octave_candidates = []
    for octave in range(-4, 5):
        candidate = detected_bpm * (2 ** octave)
        if min_bpm <= candidate <= max_bpm:
            octave_candidates.append(candidate)

    if octave_candidates:
        detected_bpm = min(octave_candidates, key=lambda bpm: abs(bpm - midpoint))

    return round(detected_bpm, 3)


if __name__ == "__main__":
    input_file = sys.argv[1]
    minimum_bpm = int(sys.argv[2]) if len(sys.argv) > 2 else 50
    maximum_bpm = int(sys.argv[3]) if len(sys.argv) > 3 else 200
    print(json.dumps({"bpm": analyze_bpm(input_file, minimum_bpm, maximum_bpm)}))
