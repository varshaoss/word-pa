// Per-session registry of project roots known to the orchestrator. The files
// MCP holds the authoritative list (in its `roots` table), but the orchestrator
// keeps a local copy so future sub-agent delegates can be passed `roots` via
// their args without round-tripping through MCP first.

const _roots = new Set<string>();

export function registerRoot(absPath: string): boolean {
  if (_roots.has(absPath)) return false;
  _roots.add(absPath);
  return true;
}

export function listRoots(): string[] {
  return [..._roots];
}
