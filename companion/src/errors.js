/** An error with the HTTP status the API should answer with. */
export class HttpError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

/** The browser extension is missing, gone, slow, or answered with an error. */
export class ExtensionError extends HttpError {
  constructor(message) {
    super(message, 502);
  }
}
