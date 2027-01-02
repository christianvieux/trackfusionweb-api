import { logDiagnostic, sendSafeError } from "../utils/apiErrors.js";

export const errorHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);

  const candidate = err.status || err.statusCode;
  const status = Number.isInteger(candidate) && candidate >= 400 && candidate <= 599
    ? candidate : 500;
  let code = "REQUEST_FAILED";
  let message = "The request could not be completed.";
  if (status >= 500) {
    code = "INTERNAL_ERROR";
    message = "Something went wrong. Please try again.";
  } else if (err.code === "CORS_ORIGIN_DENIED") {
    code = err.code;
    message = "Origin not allowed by CORS";
  } else if (status === 413) {
    message = "Request body is too large.";
  } else if (err.type === "entity.parse.failed") {
    message = "Invalid request body.";
  }

  // Parser errors may quote the body, and reset URLs contain credentials.
  logDiagnostic(err, { code, referenceId: req.referenceId, context: req.method });
  return sendSafeError(req, res, status, { code, message });
};
