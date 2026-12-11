const { AppError } = require('./errors');

// Validates untrusted input against a zod schema and returns only the cleaned data.
// Schemas are .strict(), so unknown fields (e.g. a sneaky "orgId") are rejected.
function parse(schema, data) {
  const result = schema.safeParse(data ?? {});
  if (!result.success) {
    throw new AppError(
      400,
      'VALIDATION_ERROR',
      'The request is not valid.',
      result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
    );
  }
  return result.data;
}

module.exports = { parse };
