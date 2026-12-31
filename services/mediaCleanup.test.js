import { mediaReviewState } from "./mediaCleanup.js";
import { deleteTrack } from "../controllers/trackController.js";
import { queryToDatabase } from "./dbService.js";
import { s3Service } from "./s3Service.js";

jest.mock("./dbService.js", () => ({ queryToDatabase: jest.fn() }));
jest.mock("./s3Service.js", () => ({
  s3Service: {
    getKeyFromPublicUrl: (reference) => reference.replace("https://fixture.test/", ""),
    deleteFile: jest.fn(),
  },
}));

const track = { url: "tracks/7/demo.wav", image_url: "covers/7/demo.webp" };
beforeEach(() => jest.resetAllMocks());

test("deletes the owned row first and leaves a referenced cover intact if audio cleanup fails", async () => {
  queryToDatabase
    .mockResolvedValueOnce({ rows: [track] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ reference: "https://fixture.test/covers/7/demo.webp" }] });
  s3Service.deleteFile.mockRejectedValueOnce(new Error("fixture S3 unavailable"));
  const log = jest.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(deleteTrack(12, 7)).resolves.toEqual(track);
    expect(queryToDatabase).toHaveBeenNthCalledWith(1,
      "DELETE FROM tracks WHERE id = $1 AND creator_id = $2 RETURNING *", [12, 7]);
    expect(s3Service.deleteFile.mock.calls).toEqual([[track.url]]);
    expect(log).toHaveBeenCalled();
  } finally {
    log.mockRestore();
  }
});

test("leaves media alone when the database deletion fails or the track belongs to someone else", async () => {
  queryToDatabase
    .mockRejectedValueOnce(new Error("fixture database unavailable"))
    .mockResolvedValueOnce({ rows: [] });
  await expect(deleteTrack(12, 7)).rejects.toThrow("fixture database unavailable");
  await expect(deleteTrack(12, 8)).resolves.toBeUndefined();
  expect(s3Service.deleteFile).not.toHaveBeenCalled();
});

test("only old unreferenced objects are reconciliation candidates when recovery is clear", () => {
  const old = { Key: "uploads/7/staged.wav", LastModified: new Date(1000) };
  const empty = new Set();
  expect(mediaReviewState(old, empty, false, 2000)).toBe("candidate");
  expect(mediaReviewState(old, empty, true, 2000)).toBe("held");
  expect(mediaReviewState(old, new Set([old.Key]), false, 2000)).toBe("referenced");
  expect(mediaReviewState({ ...old, LastModified: new Date(3000) }, empty, false, 2000)).toBe("recent");
  expect(mediaReviewState({ Key: old.Key }, empty, false, 2000)).toBe("recent");
});
