/** What the API server says when it refuses something. */

export type Reason = "NotFound" | "AlreadyExists" | "Conflict" | "Forbidden" | "Invalid" | "BadRequest" | "TooManyRequests" | "InternalError" | "MethodNotAllowed";

export class ApiError extends Error {
  constructor(
    readonly reason: Reason,
    message: string
  ) {
    super(message);
  }

  /** As kubectl prints it. */
  get text(): string {
    return this.reason === "Invalid" ? this.message : `Error from server (${this.reason}): ${this.message}`;
  }
}

/** One thing that is wrong in an object, and where. */
export interface FieldError {
  path: string;
  problem: string;
}

export const invalid = (kind: string, name: string, errors: FieldError[]): ApiError => {
  const all = errors.map((e) => `${e.path}: ${e.problem}`);
  return new ApiError("Invalid", `The ${kind} "${name}" is invalid: ${all.length === 1 ? all[0] : `\n${all.map((l) => `* ${l}`).join("\n")}`}`);
};

export const notFound = (resource: string, name: string) => new ApiError("NotFound", `${resource} "${name}" not found`);
