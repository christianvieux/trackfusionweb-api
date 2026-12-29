"""Compute bounded spectral blocks while keeping track-wide analysis statistics."""

import librosa
import numpy as np

HOP = 512
FFT = 2048
BLOCK = 512


def spectral_blocks(audio, sample_rate, feature):
    # Give each centered FFT frame its original samples, including at seams.
    # Only the two ends of the recording use zero padding.
    frames = 1 + len(audio) // HOP
    for first in range(0, frames, BLOCK):
        count = min(BLOCK, frames - first)
        start = first * HOP - FFT // 2
        end = start + (count - 1) * HOP + FFT
        samples = audio[max(0, start):end]
        if start < 0 or end > len(audio):
            samples = np.pad(samples, (max(0, -start), max(0, end - len(audio))))
        yield feature(y=samples, sr=sample_rate, n_fft=FFT, hop_length=HOP, center=False)


def estimate_tempo(audio, sample_rate, start_bpm):
    # Keep only the float32 Mel bands required by the global dB floor.
    mel = np.empty((128, 1 + len(audio) // HOP), dtype=np.float32)
    offset = 0
    for block in spectral_blocks(audio, sample_rate, librosa.feature.melspectrogram):
        mel[:, offset:offset + block.shape[1]] = block
        offset += block.shape[1]
    onset = librosa.onset.onset_strength(
        S=librosa.power_to_db(mel), sr=sample_rate, hop_length=HOP, aggregate=np.median
    )
    del mel
    if not onset.any():
        return 0.0

    # Match librosa's eight-second tempogram and its edge padding. Reduce the
    # autocorrelations before computing the global tempo, without keeping the
    # full tempogram or tracking beats that the caller never uses.
    length = int(librosa.time_to_frames(8, sr=sample_rate, hop_length=HOP))
    padded = np.pad(onset, length // 2, mode="linear_ramp")
    total = np.zeros(length, dtype=np.float64)
    for first in range(0, len(onset), BLOCK):
        count = min(BLOCK, len(onset) - first)
        correlations = librosa.feature.tempogram(
            onset_envelope=padded[first:first + count + length - 1],
            sr=sample_rate, hop_length=HOP, win_length=length, center=False,
        )
        total += correlations.sum(axis=1)
    return float(librosa.feature.tempo(
        tg=(total / len(onset))[:, None], sr=sample_rate, hop_length=HOP, start_bpm=start_bpm
    ).item())


def pitch_profile(audio, sample_rate):
    # Estimate tuning over the entire recording using the same detected peaks
    # and global magnitude median as librosa. Dense pitch maps are block-local.
    peaks, strengths = [], []
    for pitches, magnitudes in spectral_blocks(audio, sample_rate, librosa.piptrack):
        voiced = pitches > 0
        peaks.append(pitches[voiced])
        strengths.append(magnitudes[voiced])
    pitches = np.concatenate(peaks)
    magnitudes = np.concatenate(strengths)
    tuning = librosa.pitch_tuning(
        pitches[magnitudes >= np.median(magnitudes)] if magnitudes.size else pitches,
        bins_per_octave=36,
    )
    del peaks, strengths, pitches, magnitudes

    # CQT uses longer filters than the FFT. Keep four seconds on each side
    # of a block for filter and resampling context. Align all starts to the
    # hop grid and count each track frame once in the pitch-class average.
    frames = 1 + len(audio) // HOP
    context = int(np.ceil(4 * sample_rate / HOP))
    total = np.zeros(12, dtype=np.float64)
    for first in range(0, frames, 4 * BLOCK):
        end = min(frames, first + 4 * BLOCK)
        start_with_context = max(0, first - context)
        end_with_context = min(len(audio), (end + context) * HOP)
        chroma = librosa.feature.chroma_cqt(
            y=audio[start_with_context * HOP:end_with_context],
            sr=sample_rate, hop_length=HOP, tuning=tuning,
        )
        offset = first - start_with_context
        total += chroma[:, offset:offset + end - first].sum(axis=1)
    return total / frames
