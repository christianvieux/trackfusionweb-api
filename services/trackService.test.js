import { authorizeTrackUrl } from "./trackService.js";
import { queryToDatabase } from "./dbService.js";
import { s3Service } from "./s3Service.js";

jest.mock("./dbService.js", () => ({ queryToDatabase: jest.fn() }));
jest.mock("./s3Service.js", () => ({ s3Service: { generateSecureUrl: jest.fn() } }));

test("playback rechecks visibility and signs with the current credentials on every request", async () => {
  const visible = { rows: [{ url: "tracks/1/song.wav" }] };
  queryToDatabase.mockResolvedValueOnce(visible).mockResolvedValueOnce(visible).mockResolvedValueOnce({ rows: [] });
  s3Service.generateSecureUrl.mockResolvedValueOnce("first").mockResolvedValueOnce("second");

  await expect(authorizeTrackUrl(5, 2)).resolves.toBe("first");
  await expect(authorizeTrackUrl(5, 2)).resolves.toBe("second");
  await expect(authorizeTrackUrl(5, 2)).resolves.toBeUndefined();

  expect(s3Service.generateSecureUrl).toHaveBeenCalledTimes(2);
  expect(queryToDatabase).toHaveBeenLastCalledWith(expect.stringContaining("NOT is_private OR creator_id = $2"), [5, 2]);
});
