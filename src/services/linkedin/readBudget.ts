// BI_SERVER_LI_READ_BUDGET_v1 - a daily allowance of LinkedIn reads per linked account.
// profile: a profile opened or a people search (visits, lookups, finding someone's LinkedIn)
// search:  people returned by a Sales Navigator search
// relations: pages of the account's own connections (100 a page)
// The first 14 days after an account is linked, or after LinkedIn restricted it, use the smaller numbers.
type Db = { query: (sql: string, params?: unknown[]) => Promise<{ rows: any[]; rowCount?: number | null }> };
export type ReadKind = "profile" | "search" | "relations";

export const LIMITS: Record<ReadKind, { warm: number; normal: number }> = {
  profile: { warm: 40, normal: 120 },
  search: { warm: 100, normal: 400 },
  relations: { warm: 4, normal: 10 }, // BI_SERVER_LI_ACCEPTANCES_v1 - own connections, newest first: enough to see acceptances every 2 hours
};
export const WARM_DAYS = 14;

export class ReadBudgetSpent extends Error {
  constructor(kind: ReadKind) { super(`LinkedIn daily ${kind} allowance used`); this.name = "ReadBudgetSpent"; }
}

const DAY = `(now() AT TIME ZONE 'America/Regina')::date`;

export async function limitFor(db: Db, accountId: string, kind: ReadKind): Promise<number> {
  const r = (await db.query(`SELECT warm_from FROM bi_li_unipile_accounts WHERE account_id = $1`, [accountId])).rows[0];
  const warmFrom = r?.warm_from ? new Date(r.warm_from).getTime() : 0;
  const warm = Date.now() - warmFrom < WARM_DAYS * 86_400_000;
  return warm ? LIMITS[kind].warm : LIMITS[kind].normal;
}

/** How many of `want` reads may happen now (0..want); the ones granted are counted as used. */
export async function takeReads(db: Db, accountId: string, kind: ReadKind, want = 1): Promise<number> {
  const limit = await limitFor(db, accountId, kind);
  if (limit <= 0 || want <= 0) return 0;
  await db.query(
    `INSERT INTO bi_li_read_budget (account_id, day, kind, used) VALUES ($1, ${DAY}, $2, 0)
     ON CONFLICT (account_id, day, kind) DO NOTHING`, [accountId, kind]);
  const u = await db.query(
    `UPDATE bi_li_read_budget b SET used = b.used + LEAST($3::int, $4::int - b.used)
       FROM (SELECT used AS old FROM bi_li_read_budget WHERE account_id = $1 AND day = ${DAY} AND kind = $2) o
      WHERE b.account_id = $1 AND b.day = ${DAY} AND b.kind = $2 AND b.used < $4
      RETURNING (b.used - o.old)::int AS granted`, [accountId, kind, want, limit]);
  return Math.max(0, Math.min(want, Number(u.rows[0]?.granted ?? 0)));
}

/** One read or throw ReadBudgetSpent. */
export async function needRead(db: Db, accountId: string, kind: ReadKind): Promise<void> {
  if ((await takeReads(db, accountId, kind, 1)) < 1) throw new ReadBudgetSpent(kind);
}
