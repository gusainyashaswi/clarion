export class AppError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number,
    public readonly code: string,
    public readonly expose: boolean,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export function notFound(message = "Route not found"): AppError {
  return new AppError(message, 404, "NOT_FOUND", true);
}
