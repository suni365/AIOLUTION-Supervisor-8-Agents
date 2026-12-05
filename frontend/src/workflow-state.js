// HTTP responses and WebSocket frames may reach the browser out of order.
export function mergeRuns(current, incoming) {
  const byId = new Map(current.map(run => [run.id, run]));
  for (const run of incoming) {
    const previous = byId.get(run.id);
    if (!previous || previous.version <= run.version) byId.set(run.id, run);
  }
  return [...byId.values()].sort((a,b) => b.created.localeCompare(a.created));
}
