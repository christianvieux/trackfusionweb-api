export const TRACK_CATEGORIES = [
  "Music",
  "Sound Effect",
  "Voice Over",
  "Ambience",
  "Other",
];

export const TRACK_GENRES = [
  "Pop",
  "Rock",
  "Hip Hop",
  "Electronic",
  "Classical",
  "Jazz",
  "R&B",
  "Country",
  "Folk",
  "Metal",
  "Blues",
  "Reggae",
  "World",
  "Latin",
  "Alternative",
  "Indie",
];

export const TRACK_MOODS = [
  "Happy",
  "Sad",
  "Energetic",
  "Calm",
  "Angry",
  "Romantic",
  "Dark",
  "Epic",
  "Funny",
  "Dramatic",
  "Mysterious",
  "Peaceful",
  "Tense",
];

export const trackAttributes = {
  mood: { allowMultiple: true, values: TRACK_MOODS },
  genre: { allowMultiple: true, values: TRACK_GENRES },
  category: { allowMultiple: false, values: TRACK_CATEGORIES },
};
