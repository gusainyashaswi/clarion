export type ClassifierErrorCode = "AI_TIMEOUT" | "AI_REQUEST_FAILED" | "AI_INVALID_OUTPUT" | "AI_NOT_CONFIGURED";

export class ClassifierError extends Error {
  constructor(public readonly code: ClassifierErrorCode, status?: number) {
    super(code === "AI_REQUEST_FAILED" && Number.isInteger(status) ? String(status) : code);
    this.name = "ClassifierError";
  }
}
