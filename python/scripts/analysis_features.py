"""Compute bounded spectral blocks while keeping track-wide analysis statistics."""

import os

import librosa
import numpy as np

HOP = 512
FFT = 2048
BLOCK = 512


def load_analysis_audio(file_path):
    # librosa defaults to resampling. Passing None preserves the source rate.
    target_rate = os.getenv("AUDIO_ANALYSIS_SAMPLE_RATE")
    sample_rate = int(target_rate) if target_rate else None
    return librosa.load(file_path, sr=sample_rate, mono=True)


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


def onset_strength(audio, sample_rate):
    # Keep only the float32 Mel bands required by the global dB floor.
    mel = np.empty((128, 1 + len(audio) // HOP), dtype=np.float32)
    offset = 0
    for block in spectral_blocks(audio, sample_rate, librosa.feature.melspectrogram):
        mel[:, offset:offset + block.shape[1]] = block
        offset += block.shape[1]
    return librosa.onset.onset_strength(
        S=librosa.power_to_db(mel), sr=sample_rate, hop_length=HOP, aggregate=np.median
    )


def estimate_tempo(audio, sample_rate, start_bpm):
    onset = onset_strength(audio, sample_rate)
    if not onset.any():
        return 0.0

    # Match librosa's eight-second tempogram and its edge padding. Reduce the
    # autocorrelations before computing the global tempo, without keeping the
    # full tempogram or tracking beats that the caller never uses.
    window_frames = int(librosa.time_to_frames(8, sr=sample_rate, hop_length=HOP))
    padded = np.pad(onset, window_frames // 2, mode="linear_ramp")
    total = np.zeros(window_frames, dtype=np.float64)
    for first in range(0, len(onset), BLOCK):
        count = min(BLOCK, len(onset) - first)
        correlations = librosa.feature.tempogram(
            onset_envelope=padded[first:first + count + window_frames - 1],
            sr=sample_rate, hop_length=HOP, win_length=window_frames, center=False,
        )
        total += correlations.sum(axis=1)
    # librosa expects a column for each time step. Our single column holds
    # the track-wide mean for each possible delay between beats.
    mean_tempogram = (total / len(onset))[:, None]
    tempo = librosa.feature.tempo(
        tg=mean_tempogram, sr=sample_rate, hop_length=HOP, start_bpm=start_bpm
    )
    return float(tempo.item())


def estimate_tuning(audio, sample_rate):
    # Estimate tuning over the entire recording using the same detected peaks
    # and global magnitude median as librosa. Dense pitch maps are block-local.
    peaks, strengths = [], []
    for pitches, magnitudes in spectral_blocks(audio, sample_rate, librosa.piptrack):
        voiced = pitches > 0
        peaks.append(pitches[voiced])
        strengths.append(magnitudes[voiced])
    pitches = np.concatenate(peaks)
    magnitudes = np.concatenate(strengths)
    if magnitudes.size:
        pitches = pitches[magnitudes >= np.median(magnitudes)]
    return librosa.pitch_tuning(pitches, bins_per_octave=36)


def pitch_profile(audio, sample_rate):
    tuning = estimate_tuning(audio, sample_rate)

    # The constant-Q transform uses longer filters than the FFT. Keep four seconds on each side
    # of a block for filter and resampling context. Align all starts to the
    # hop grid and count each track frame once in the pitch-class average.
    frames = 1 + len(audio) // HOP
    context_frames = int(np.ceil(4 * sample_rate / HOP))
    total = np.zeros(12, dtype=np.float64)
    block_frames = 4 * BLOCK
    for first in range(0, frames, block_frames):
        end = min(frames, first + block_frames)
        start_frame = max(0, first - context_frames)
        end_sample = min(len(audio), (end + context_frames) * HOP)
        chroma = librosa.feature.chroma_cqt(
            y=audio[start_frame * HOP:end_sample],
            sr=sample_rate, hop_length=HOP, tuning=tuning,
        )
        offset = first - start_frame
        frame_count = end - first
        total += chroma[:, offset:offset + frame_count].sum(axis=1)
    return total / frames
