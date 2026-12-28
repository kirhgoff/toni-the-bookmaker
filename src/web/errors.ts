/** A failure whose message is safe to show to API clients. Anything else is reported as a generic 500. */
export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = "RequestError";
  }
}
