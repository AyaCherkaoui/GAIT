/**
 * Logs an error as a short fixed line: where, error name and HTTP status (ours or the provider's). Never the message, the stack,
 * a request body, a prompt, model output or provider response text: any of those can echo a student's words.
 */
export function logError(where: string, e: unknown) {
  const err = e as { name?: unknown; status?: unknown } | null;
  const name = typeof err?.name === "string" ? err.name : typeof e;
  const status = typeof err?.status === "number" ? ` status=${err.status}` : "";
  console.error(`[ink] error ${where} ${name}${status}`);
}
