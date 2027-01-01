const mockQueryToDatabase = jest.fn();

jest.mock("../services/dbService.js", () => ({
  queryToDatabase: (...args) => mockQueryToDatabase(...args),
}));
import { getPublicUserProfile, getUserInfo } from "./userService.js";

beforeEach(() => {
  jest.clearAllMocks();
});

test("loads only the account row needed for authentication", async () => {
  const user = {
    id: 7,
    username: "listener",
    email: "listener@example.com",
    password_hash: "password-hash",
  };
  mockQueryToDatabase.mockResolvedValue({ rows: [user] });

  await expect(getUserInfo(" Listener@Example.com ")).resolves.toBe(user);

  expect(mockQueryToDatabase).toHaveBeenCalledTimes(1);
  expect(mockQueryToDatabase).toHaveBeenCalledWith(
    "SELECT id, username, email, password_hash FROM users WHERE LOWER(email) = $1 LIMIT 1",
    ["listener@example.com"],
  );
  expect(user).not.toHaveProperty("favoriteTracks");
  expect(user).not.toHaveProperty("ownedTracks");
});

test("returns null without making related-track queries for an unknown account", async () => {
  mockQueryToDatabase.mockResolvedValue({ rows: [] });

  await expect(getUserInfo("missing@example.com")).resolves.toBeNull();
  expect(mockQueryToDatabase).toHaveBeenCalledTimes(1);
});

test("includes a saved avatar in the existing public user response", async () => {
  const avatar = {
    shape: "heart",
    expression: "happy",
    color: "#EC4899",
    seed: "abc123",
  };
  mockQueryToDatabase.mockResolvedValue({
    rows: [{ id: 42, username: "listener", avatar }],
  });

  await expect(getPublicUserProfile(42)).resolves.toEqual({
    id: 42,
    username: "listener",
    avatar,
  });
  expect(mockQueryToDatabase).toHaveBeenCalledWith(
    expect.stringContaining("LEFT JOIN user_avatars"),
    [42],
  );
});

test("keeps existing users without a saved avatar compatible", async () => {
  mockQueryToDatabase.mockResolvedValue({
    rows: [{ id: 43, username: "new-listener", avatar: null }],
  });

  await expect(getPublicUserProfile(43)).resolves.toMatchObject({
    id: 43,
    avatar: null,
  });
});
