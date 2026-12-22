/** An error that ends the current command line with a message. */
export class ShellError extends Error {
  constructor(
    message: string,
    readonly code = 1
  ) {
    super(message);
  }
}
