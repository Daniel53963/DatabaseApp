// One error type for every expected failure, so responses always look the same:
// { "error": { "code": "...", "message": "...", "details": [...] } }
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = { AppError };
