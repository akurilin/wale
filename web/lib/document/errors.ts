/**
 * Thrown when an operation targets a document that does not exist, such as
 * deleting or renaming a missing file. API routes map it to 404.
 */
export class DocumentNotFoundError extends Error {
  constructor(filename: string) {
    super(`File "${filename}" does not exist.`);
    this.name = "DocumentNotFoundError";
  }
}

/**
 * Thrown when a rename would collide with an existing document. API routes
 * map it to 409.
 */
export class DocumentAlreadyExistsError extends Error {
  constructor(filename: string) {
    super(`File "${filename}" already exists.`);
    this.name = "DocumentAlreadyExistsError";
  }
}
