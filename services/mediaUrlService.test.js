const mockGenerateSecureUrl = jest.fn();

jest.mock("./s3Service.js", () => ({
  s3Service: {
    generateSecureUrl: (...args) => mockGenerateSecureUrl(...args),
  },
}));

import {
  authorizeMediaReference,
  authorizeTrackArtwork,
  authorizeTrackArtworkList,
} from "./mediaUrlService.js";

beforeEach(() => {
  mockGenerateSecureUrl.mockReset();
});

function tracksWithArtwork(count) {
  return Array.from({ length: count }, (_, id) => ({
    id,
    image_url: `covers/7/${id}.webp`,
  }));
}

test("resolves a stored cover key through the configured storage signer", async () => {
  const signedUrl =
    "http://127.0.0.1:9000/bucket/covers/36/cover.webp?X-Amz-Signature=abc";
  mockGenerateSecureUrl.mockResolvedValue(signedUrl);

  await expect(
    authorizeMediaReference("covers/36/30-cover.webp"),
  ).resolves.toBe(signedUrl);
  expect(mockGenerateSecureUrl).toHaveBeenCalledWith(
    "covers/36/30-cover.webp",
    3600,
  );
});

test("authorizes artwork without mutating the source track", async () => {
  const track = { id: 30, image_url: "covers/36/30-cover.webp" };
  mockGenerateSecureUrl.mockResolvedValue("https://media.example/signed-cover");

  await expect(authorizeTrackArtwork(track)).resolves.toEqual({
    ...track,
    image_url: "https://media.example/signed-cover",
  });
  expect(track.image_url).toBe("covers/36/30-cover.webp");
});

test("leaves missing artwork untouched and does not call storage", async () => {
  const track = { id: 30, image_url: null };

  await expect(authorizeTrackArtwork(track)).resolves.toBe(track);
  expect(mockGenerateSecureUrl).not.toHaveBeenCalled();
});

test("limits simultaneous signatures and yields between batches without reordering tracks", async () => {
  const tracks = tracksWithArtwork(101);
  tracks[50].image_url = null;
  let active = 0;
  let peak = 0;
  mockGenerateSecureUrl.mockImplementation(async key => {
    active += 1;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active -= 1;
    return `signed/${key}`;
  });

  const firstTurn = new Promise(resolve => {
    setImmediate(() => resolve(mockGenerateSecureUrl.mock.calls.length));
  });
  const signed = await authorizeTrackArtworkList(tracks);

  expect(peak).toBeLessThanOrEqual(32);
  expect(await firstTurn).toBeLessThan(100);
  expect(mockGenerateSecureUrl).toHaveBeenCalledTimes(100);
  expect(signed).toEqual(tracks.map(track => ({
    ...track,
    image_url: track.image_url && `signed/${track.image_url}`,
  })));
});

test("stops starting new batches after a signing failure", async () => {
  const tracks = tracksWithArtwork(100);
  mockGenerateSecureUrl.mockRejectedValueOnce(new Error("Signing failed"));

  await expect(authorizeTrackArtworkList(tracks)).rejects.toThrow("Signing failed");
  expect(mockGenerateSecureUrl.mock.calls.length).toBeLessThan(tracks.length);
});
