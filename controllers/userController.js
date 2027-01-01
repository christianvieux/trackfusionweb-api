// controllers/userController.js
import { queryToDatabase } from '../services/dbService.js';
import { authorizeMediaReference } from '../services/mediaUrlService.js';
import { saveAvatarForUser, validateAvatarConfig } from '../services/avatarService.js';

export async function getPublicUserInfoFromId(userId) {
  const query = `
    SELECT users.id,
           users.username,
           users.profile_picture_url,
           users.updated_at,
           users.created_at,
           CASE
             WHEN user_avatars.user_id IS NULL THEN NULL
             ELSE json_build_object(
               'shape', user_avatars.shape,
               'expression', user_avatars.expression,
               'color', user_avatars.color,
               'seed', user_avatars.seed
             )
           END AS avatar
      FROM users
      LEFT JOIN user_avatars ON user_avatars.user_id = users.id
     WHERE users.id = $1`;
  const { rows: [user] } = await queryToDatabase(query, [userId]);
  if (user?.profile_picture_url) {
    user.profile_picture_url = await authorizeMediaReference(user.profile_picture_url);
  }
  return user;
}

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
