import { saveAvatarForUser, validateAvatarConfig } from '../services/avatarService.js';

export async function updateCurrentUserAvatar(req, res) {
  if (!req.user?.id) {
    return res.status(401).json({ error: "Authentication required" });
  }

  const validation = validateAvatarConfig(req.body);
  if (validation.error) {
    return res.status(400).json({ error: validation.error });
  }

  try {
    const avatar = await saveAvatarForUser(req.user.id, validation.value);
    return res.status(200).json({ avatar });
  } catch (error) {
    console.error("Error saving avatar", { code: error.code });
    return res.status(500).json({ error: "Unable to save avatar" });
  }
}
