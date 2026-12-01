// BI_SERVER_CRM_HISTORY_RECYCLE_v1 - who made a CRM change, for the field-history and recycle-bin triggers
// (src/db/migrations/2026_12_30_crm_history_recycle.sql). The setting is local to the statement's transaction, so a
// single statement carries it with  ... FROM <actorFrom(n)> ...  (UPDATE) or  USING <actorFrom(n)>  (DELETE).
export function crmActorId(req: unknown): string | null {
  const u = ((req as { user?: Record<string, unknown> })?.user ?? {}) as Record<string, unknown>;
  const id = u.staffUserId ?? u.id ?? u.sub ?? null;
  return id ? String(id).slice(0, 100) : null;
}

/** A FROM / USING item that sets the actor ($n) and the change source ($n+1) for the statement. */
export function actorFrom(n: number): string {
  return `(SELECT set_config('bi.actor_id', COALESCE($${n}::text, ''), true), set_config('bi.change_source', $${n + 1}::text, true)) _bi_actor`;
}

export function actorParams(req: unknown, source = "staff"): [string | null, string] {
  return [crmActorId(req), source];
}
