import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';

type ClosingLine = {
  id: string;
  date: string;
  description: string;
  category: string | null;
  account: string;
  type: 'income' | 'expense';
  amount: string;
};

type ClosingSnapshot = {
  period: string;
  generatedAt: string;
  responsible: string | null;
  openingBalance: string;
  incomeTotal: string;
  expenseTotal: string;
  netResult: string;
  closingBalance: string;
  entries: ClosingLine[];
  investments: { date: string; description: string; type: string; account: string; application: string; origin: string | null; notes: string | null; amount: string }[];
  distributions: { name: string; valueType: string; value: string }[];
};

@Injectable()
export class FinancialClosingsService {
  constructor(private readonly db: DatabaseService) {}

  private validatePeriod(period: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period))
      throw new BadRequestException('Informe a competência no formato AAAA-MM.');
  }

  private money(value: string) {
    const [whole, cents = ''] = value.split('.');
    return BigInt(whole) * 100n + BigInt(cents.padEnd(2, '0').slice(0, 2));
  }

  private formatMoney(value: bigint) {
    const negative = value < 0n;
    const absolute = negative ? -value : value;
    return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
  }

  private async snapshot(period: string, responsible: string | null = null): Promise<ClosingSnapshot> {
    this.validatePeriod(period);
    const [year, month] = period.split('-').map(Number);
    const start = `${period}-01`;
    const next = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
    const totals = await this.db.query<{ opening: string; income: string; expense: string }>(
      `SELECT
         COALESCE((SELECT SUM(CASE WHEN $1::date < a.reference_date THEN 0::numeric ELSE
           a.opening_balance + COALESCE((SELECT SUM(CASE WHEN e.entry_type IN ('income','transfer_credit') THEN e.amount ELSE -e.amount END)
             FROM cash_book_entries e WHERE e.account_id=a.id AND e.deleted_at IS NULL
               AND e.occurred_at>=a.reference_date AND e.occurred_at<$1::date),0) END)
           FROM financial_accounts a WHERE a.active=TRUE),0)::numeric(14,2)::text AS opening,
         COALESCE(SUM(e.amount) FILTER(WHERE e.entry_type='income'),0)::numeric(14,2)::text AS income,
         COALESCE(SUM(e.amount) FILTER(WHERE e.entry_type='expense'),0)::numeric(14,2)::text AS expense
       FROM cash_book_entries e JOIN financial_accounts a ON a.id=e.account_id AND a.active=TRUE
       WHERE e.deleted_at IS NULL AND e.occurred_at >= $2::date AND e.occurred_at < $3::date
         AND e.entry_type IN ('income','expense')`,
      [start, start, next],
    );
    const entries = await this.db.query<ClosingLine>(
      `SELECT e.id,to_char(e.occurred_at,'YYYY-MM-DD') AS date,e.description,
         concat_ws(' / ',parent.name,c.name) AS category,a.name AS account,e.entry_type AS type,e.amount::numeric(14,2)::text AS amount
       FROM cash_book_entries e JOIN financial_accounts a ON a.id=e.account_id AND a.active=TRUE
       LEFT JOIN financial_categories c ON c.id=e.category_id
       LEFT JOIN financial_categories parent ON parent.id=c.parent_category_id
       WHERE e.deleted_at IS NULL AND e.occurred_at >= $1::date AND e.occurred_at < $2::date
         AND e.entry_type IN ('income','expense')
       ORDER BY e.occurred_at,e.created_at,e.id`,
      [start, next],
    );
    const investments = await this.db.query<{ date: string; description: string; type: string; account: string; application: string; origin: string | null; notes: string | null; amount: string }>(
      `SELECT to_char(t.occurred_at,'YYYY-MM-DD') AS date,
         COALESCE(NULLIF(t.origin,''),NULLIF(t.notes,''),t.transaction_type) AS description,t.transaction_type AS type,
         a.name AS account,p.name AS application,t.origin,t.notes,t.amount::numeric(14,2)::text AS amount
       FROM investment_transactions t JOIN investment_applications p ON p.id=t.application_id AND p.deleted_at IS NULL
       JOIN financial_accounts a ON a.id=p.account_id AND a.active=TRUE
       WHERE t.deleted_at IS NULL AND t.occurred_at >= $1::date AND t.occurred_at < $2::date
       ORDER BY t.occurred_at,t.created_at,t.id`,
      [start, next],
    );
    const distributions = await this.db.query<{ name: string; valueType: string; value: string }>(
      `SELECT d.name,fd.value_type AS "valueType",fd.value::text AS value
       FROM forecast_distributions fd JOIN forecast_destinations d ON d.id=fd.destination_id
       WHERE fd.period=$1 ORDER BY d.name COLLATE "C"`,
      [period],
    );
    const opening = totals.rows[0]?.opening ?? '0.00';
    const income = totals.rows[0]?.income ?? '0.00';
    const expense = totals.rows[0]?.expense ?? '0.00';
    const net = this.money(income) - this.money(expense);
    return {
      period,
      generatedAt: new Date().toISOString(),
      responsible,
      openingBalance: opening,
      incomeTotal: income,
      expenseTotal: expense,
      netResult: this.formatMoney(net),
      closingBalance: this.formatMoney(this.money(opening) + net),
      entries: entries.rows,
      investments: investments.rows,
      distributions: distributions.rows,
    };
  }

  async list(year: string) {
    if (!/^\d{4}$/.test(year)) throw new BadRequestException('Informe um ano válido.');
    const persisted = await this.db.query<{
      id: string; period: string; status: string; current_version: number;
      snapshot: ClosingSnapshot | null; closed_at: string | null; closed_by: string | null;
    }>(
      `SELECT id,period,status,current_version,snapshot,closed_at,closed_by
       FROM financial_closings WHERE period >= $1 AND period <= $2 AND deleted_at IS NULL`,
      [`${year}-01`, `${year}-12`],
    );
    const saved = new Map(persisted.rows.map((row) => [row.period, row]));
    return Promise.all(Array.from({ length: 12 }, async (_, index) => {
      const period = `${year}-${String(index + 1).padStart(2, '0')}`;
      const row = saved.get(period);
      const snapshot = row?.status === 'closed' && row.snapshot ? row.snapshot : await this.snapshot(period);
      return {
        period, status: row?.status ?? 'open', version: row?.current_version ?? 0,
        closedAt: row?.closed_at ?? null, closedBy: row?.closed_by ?? null,
        openingBalance: snapshot.openingBalance, incomeTotal: snapshot.incomeTotal,
        expenseTotal: snapshot.expenseTotal, netResult: snapshot.netResult,
        closingBalance: snapshot.closingBalance, snapshot: row?.status === 'closed' ? snapshot : null,
      };
    }));
  }

  async preview(period: string) {
    this.validatePeriod(period);
    const existing = await this.db.query<{ status: string; snapshot: ClosingSnapshot | null; current_version: number }>(
      'SELECT status,snapshot,current_version FROM financial_closings WHERE period=$1 AND deleted_at IS NULL',
      [period],
    );
    const row = existing.rows[0];
    if (row?.status === 'closed' && row.snapshot)
      return { ...row.snapshot, status: 'closed', version: row.current_version };
    return { ...(await this.snapshot(period)), status: 'open', version: row?.current_version ?? 0 };
  }

  async versions(period: string) {
    this.validatePeriod(period);
    return (await this.db.query(
      `SELECT v.id,v.version,v.snapshot,v.closed_at AS "closedAt",v.closed_by AS "closedBy"
       FROM financial_closings c JOIN financial_closing_versions v ON v.closing_id=c.id
       WHERE c.period=$1 AND c.deleted_at IS NULL ORDER BY v.version DESC`,
      [period],
    )).rows;
  }

  async close(period: string, responsibleValue: string) {
    this.validatePeriod(period);
    const responsible = responsibleValue.trim();
    if (!responsible) throw new BadRequestException('Informe o responsável pelo fechamento.');
    const snapshot = await this.snapshot(period, responsible);
    return this.db.transaction(async (client) => {
      const inserted = await client.query<{ id: string; status: string; current_version: number }>(
        `INSERT INTO financial_closings(period) VALUES($1)
         ON CONFLICT(period) DO UPDATE SET deleted_at=NULL,updated_at=NOW()
         RETURNING id,status,current_version`,
        [period],
      );
      const closing = (await client.query<{ id: string; status: string; current_version: number }>(
        'SELECT id,status,current_version FROM financial_closings WHERE id=$1 FOR UPDATE',
        [inserted.rows[0].id],
      )).rows[0];
      if (closing.status === 'closed') throw new ConflictException('Esta competência já está fechada.');
      const version = closing.current_version + 1;
      const saved = await client.query<{ closed_at: string }>(
        `UPDATE financial_closings SET status='closed',current_version=$2,snapshot=$3::jsonb,
           closed_at=NOW(),closed_by=$4,reopened_at=NULL,reopen_reason=NULL,updated_at=NOW()
         WHERE id=$1 RETURNING closed_at`,
        [closing.id, version, JSON.stringify(snapshot), responsible],
      );
      await client.query(
        `INSERT INTO financial_closing_versions(closing_id,version,snapshot,closed_by)
         VALUES($1,$2,$3::jsonb,$4)`,
        [closing.id, version, JSON.stringify(snapshot), responsible],
      );
      await client.query(
        "INSERT INTO financial_closing_audit(closing_id,action,actor,version) VALUES($1,'closed',$2,$3)",
        [closing.id, responsible, version],
      );
      return { period, status: 'closed', version, closedAt: saved.rows[0].closed_at, closedBy: responsible, snapshot };
    });
  }

  async reopen(period: string, responsibleValue: string, reasonValue: string) {
    this.validatePeriod(period);
    const responsible = responsibleValue.trim();
    const reason = reasonValue.trim();
    if (!responsible || !reason) throw new BadRequestException('Informe responsável e justificativa da reabertura.');
    return this.db.transaction(async (client) => {
      const result = await client.query<{ id: string; status: string; current_version: number }>(
        'SELECT id,status,current_version FROM financial_closings WHERE period=$1 AND deleted_at IS NULL FOR UPDATE',
        [period],
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException('Fechamento não encontrado.');
      if (row.status !== 'closed') throw new ConflictException('A competência já está aberta.');
      await client.query(
        "UPDATE financial_closings SET status='open',closed_at=NULL,closed_by=NULL,reopened_at=NOW(),reopen_reason=$2,updated_at=NOW() WHERE id=$1",
        [row.id, reason],
      );
      await client.query(
        "INSERT INTO financial_closing_audit(closing_id,action,actor,reason,version) VALUES($1,'reopened',$2,$3,$4)",
        [row.id, responsible, reason, row.current_version],
      );
      return { period, status: 'open', preservedVersion: row.current_version };
    });
  }

  async remove(period: string, responsibleValue: string) {
    this.validatePeriod(period);
    const responsible = responsibleValue.trim();
    if (!responsible) throw new BadRequestException('Informe o responsável pela exclusão.');
    return this.db.transaction(async (client) => {
      const result = await client.query<{ id: string; status: string; current_version: number }>(
        'SELECT id,status,current_version FROM financial_closings WHERE period=$1 AND deleted_at IS NULL FOR UPDATE',
        [period],
      );
      const row = result.rows[0];
      if (!row) throw new NotFoundException('Fechamento não encontrado.');
      if (row.status === 'closed') throw new ConflictException('Reabra a competência antes de excluir o fechamento.');
      await client.query('UPDATE financial_closings SET deleted_at=NOW(),updated_at=NOW() WHERE id=$1', [row.id]);
      await client.query(
        "INSERT INTO financial_closing_audit(closing_id,action,actor,version) VALUES($1,'deleted',$2,$3)",
        [row.id, responsible, row.current_version],
      );
      return { deleted: true };
    });
  }
}
