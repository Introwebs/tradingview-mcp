/**
 * Shared MCP response formatting helper.
 * All tool files use this instead of manually constructing MCP responses.
 */
export function jsonResult(obj, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }],
    ...(isError && { isError: true }),
  };
}

/** Risposta d'errore di uno strumento: il `kind` dell'errore (window_hidden, panel_not_open...) non si perde. */
export function rispostaErrore(err, messaggio = err.message) {
  return jsonResult({ success: false, error: messaggio, ...(err.kind && { kind: err.kind }) }, true);
}
