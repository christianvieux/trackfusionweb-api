export function resolveCookieNames(environment = process.env) {
  const session = environment.SESSION_COOKIE_NAME || "sessionId";
  const token = environment.JWT_COOKIE_NAME || "token";
  const names = [session, token];
  if (names.some((name) => !/^[A-Za-z0-9_.-]+$/.test(name)) || session === token) {
    throw new Error("SESSION_COOKIE_NAME and JWT_COOKIE_NAME must be distinct cookie names");
  }

  if (names.some((name) => name.toLowerCase().startsWith("__host-")) && (
    environment.COOKIE_SECURE !== "true" ||
    environment.COOKIE_SAME_SITE?.toLowerCase() !== "lax" ||
    environment.COOKIE_DOMAIN
  )) {
    throw new Error("__Host- cookies require COOKIE_SECURE=true, COOKIE_SAME_SITE=lax, and no COOKIE_DOMAIN");
  }
  if (names.some((name) => name.toLowerCase().startsWith("__secure-")) && environment.COOKIE_SECURE !== "true") {
    throw new Error("__Secure- cookies require COOKIE_SECURE=true");
  }

  return { session, token };
}
