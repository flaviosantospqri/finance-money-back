import { BadRequestException, Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { ReportQueryDto } from './dto/report-query.dto.js';

@Injectable()
export class ReportsService {
  constructor(private readonly db: DatabaseService) {}

  async options() {
    const [accounts, categories] = await Promise.all([
      this.db.query(`SELECT id,name,type,institution,opening_balance::text AS "openingBalance",
        to_char(reference_date,'YYYY-MM-DD') AS "referenceDate",active FROM financial_accounts a
        WHERE NOT (a.name ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND NOT EXISTS (SELECT 1 FROM cash_book_entries e WHERE e.account_id=a.id AND e.deleted_at IS NULL))
        ORDER BY active DESC,name`),
      this.db.query(`SELECT c.id,c.name,c.nature,c.active,c.parent_category_id AS "parentCategoryId",
        parent.name AS "parentCategoryName" FROM financial_categories c
        LEFT JOIN financial_categories parent ON parent.id=c.parent_category_id
        WHERE NOT (c.name ~* '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND NOT EXISTS (SELECT 1 FROM cash_book_entries e WHERE e.category_id=c.id AND e.deleted_at IS NULL))
        ORDER BY c.active DESC,c.nature,parent.name NULLS FIRST,c.name`),
    ]);
    return {
      accounts: accounts.rows.map(row => ({ ...row, name: this.cleanLabel(row.name), institution: row.institution ? this.cleanLabel(row.institution) : null })),
      categories: categories.rows.map(row => ({ ...row, name: this.cleanLabel(row.name), parentCategoryName: row.parentCategoryName ? this.cleanLabel(row.parentCategoryName) : null })),
    };
  }

  async query(input: ReportQueryDto) {
    if (input.startDate > input.endDate) throw new BadRequestException('A data inicial deve ser anterior ou igual à data final.');
    const endExclusiveDate = new Date(`${input.endDate}T00:00:00Z`);
    endExclusiveDate.setUTCDate(endExclusiveDate.getUTCDate() + 1);
    const endExclusive = endExclusiveDate.toISOString().slice(0, 10);
    const accountIds = input.accountIds === undefined ? null : [...new Set(input.accountIds)];
    if (accountIds) {
      const accounts = await this.db.query<{ id: string }>('SELECT id FROM financial_accounts WHERE id=ANY($1::uuid[])', [accountIds]);
      if (accounts.rowCount !== accountIds.length) throw new BadRequestException('Uma ou mais contas selecionadas não estão disponíveis. Atualize a lista e tente novamente.');
    }
    const categories = input.categoryIds?.length ? [...new Set(input.categoryIds)] : null;
    const subcategories = input.subcategoryIds?.length ? [...new Set(input.subcategoryIds)] : null;
    if (categories || subcategories) {
      const categoryIds = [...new Set([...(categories ?? []), ...(subcategories ?? [])])];
      const matched = await this.db.query<{ id: string; parent_category_id: string | null }>(
        'SELECT id,parent_category_id FROM financial_categories WHERE id=ANY($1::uuid[])', [categoryIds],
      );
      if (matched.rowCount !== categoryIds.length) throw new BadRequestException('Uma ou mais categorias selecionadas não estão disponíveis. Atualize a lista e tente novamente.');
      const selectedSubs = matched.rows.filter(row => subcategories?.includes(row.id));
      if (selectedSubs.some(row => !row.parent_category_id || (categories && !categories.includes(row.parent_category_id)))) {
        throw new BadRequestException('As subcategorias devem pertencer às categorias selecionadas.');
      }
    }
    const parameters: unknown[] = [input.startDate, endExclusive, accountIds, categories, subcategories, input.search?.trim() || null];
    const entryResult = await this.db.query<{
      id: string; date: string; description: string; type: 'income' | 'expense' | 'transfer_debit' | 'transfer_credit';
      amount: string; accountId: string; account: string; categoryId: string | null; category: string | null;
      parentCategoryId: string | null; parentCategory: string | null; notes: string | null;
    }>(
      `SELECT e.id,to_char(e.occurred_at,'YYYY-MM-DD') AS date,e.description,e.entry_type AS type,e.amount::text AS amount,
         a.id AS "accountId",a.name AS account,c.id AS "categoryId",c.name AS category,
         parent.id AS "parentCategoryId",parent.name AS "parentCategory",e.notes
       FROM cash_book_entries e JOIN financial_accounts a ON a.id=e.account_id
       LEFT JOIN financial_categories c ON c.id=e.category_id
       LEFT JOIN financial_categories parent ON parent.id=c.parent_category_id
       WHERE e.deleted_at IS NULL AND e.occurred_at >= $1::date AND e.occurred_at < $2::date
         AND ($3::uuid[] IS NULL OR e.account_id=ANY($3::uuid[]))
         AND ($4::uuid[] IS NULL OR c.id=ANY($4::uuid[]) OR c.parent_category_id=ANY($4::uuid[]))
         AND ($5::uuid[] IS NULL OR c.id=ANY($5::uuid[]))
         AND ($6::text IS NULL OR e.description ILIKE '%'||$6||'%')
       ORDER BY e.occurred_at,e.created_at,e.id`, parameters,
    );
    const cleanedRows = entryResult.rows.map(row => ({
      ...row,
      description: this.cleanLabel(row.description),
      account: this.cleanLabel(row.account),
      category: row.category ? this.cleanLabel(row.category) : null,
      parentCategory: row.parentCategory ? this.cleanLabel(row.parentCategory) : null,
    }));
    const allRows = input.reportType === 'movement' && input.movementDirection && input.movementDirection !== 'all'
      ? cleanedRows.filter(row => input.movementDirection === 'income'
        ? row.type === 'income' || row.type === 'transfer_credit'
        : row.type === 'expense' || row.type === 'transfer_debit')
      : cleanedRows;
    const income = allRows.filter(row => row.type === 'income').reduce((sum, row) => sum + this.cents(row.amount), 0n);
    const expense = allRows.filter(row => row.type === 'expense').reduce((sum, row) => sum + this.cents(row.amount), 0n);
    const movement = allRows.reduce((sum, row) => sum + (row.type === 'income' || row.type === 'transfer_credit' ? this.cents(row.amount) : -this.cents(row.amount)), 0n);
    const accountResult = await this.db.query<{ opening: string; periodMovement: string }>(
      `WITH selected AS (
         SELECT a.id,a.opening_balance,a.reference_date
         FROM financial_accounts a WHERE ($1::uuid[] IS NULL OR a.id=ANY($1::uuid[]))
       ), opening AS (
         SELECT COALESCE(SUM(CASE WHEN $2::date < a.reference_date THEN 0::numeric ELSE a.opening_balance + COALESCE((
           SELECT SUM(CASE WHEN e.entry_type IN ('income','transfer_credit') THEN e.amount ELSE -e.amount END)
           FROM cash_book_entries e WHERE e.account_id=a.id AND e.deleted_at IS NULL
             AND e.occurred_at>=a.reference_date AND e.occurred_at<$2::date
         ),0) END),0)::text AS value FROM selected a
       ), period_move AS (
         SELECT COALESCE(SUM(CASE WHEN e.entry_type IN ('income','transfer_credit') THEN e.amount ELSE -e.amount END),0)::text AS value
         FROM cash_book_entries e JOIN selected a ON a.id=e.account_id
         WHERE e.deleted_at IS NULL AND e.occurred_at >= $2::date AND e.occurred_at < $3::date
       ) SELECT opening.value AS opening,period_move.value AS "periodMovement" FROM opening CROSS JOIN period_move`,
      [accountIds, input.startDate, endExclusive],
    );
    const opening = this.cents(accountResult.rows[0]?.opening ?? '0');
    const periodMovement = this.cents(accountResult.rows[0]?.periodMovement ?? '0');
    const categoryTotals = new Map<string, { categoryId: string | null; category: string; type: 'income' | 'expense'; total: bigint; count: number }>();
    for (const row of allRows) {
      if (row.type !== 'income' && row.type !== 'expense') continue;
      const key = `${row.type}:${row.categoryId ?? 'uncategorized'}`;
      const current = categoryTotals.get(key) ?? { categoryId: row.categoryId, category: [row.parentCategory, row.category].filter(Boolean).join(' / ') || 'Sem categoria', type: row.type, total: 0n, count: 0 };
      current.total += this.cents(row.amount); current.count += 1; categoryTotals.set(key, current);
    }
    const monthTotals = new Map<string, { income: bigint; expense: bigint; movement: bigint }>();
    for (const row of allRows) {
      const period = row.date.slice(0, 7);
      const current = monthTotals.get(period) ?? { income: 0n, expense: 0n, movement: 0n };
      if (row.type === 'income') current.income += this.cents(row.amount);
      if (row.type === 'expense') current.expense += this.cents(row.amount);
      current.movement += row.type === 'income' || row.type === 'transfer_credit' ? this.cents(row.amount) : -this.cents(row.amount);
      monthTotals.set(period, current);
    }
    return {
      generatedAt: new Date().toISOString(), startDate: input.startDate, endDate: input.endDate,
      entries: allRows,
      totals: { income: this.money(income), expense: this.money(expense), result: this.money(income - expense), openingBalance: this.money(opening), closingBalance: this.money(opening + periodMovement), movement: this.money(movement) },
      categoryTotals: [...categoryTotals.values()].map(row => ({ ...row, total: this.money(row.total) })).sort((a,b) => a.category.localeCompare(b.category,'pt-BR')),
      monthly: [...monthTotals.entries()].sort(([a],[b]) => a.localeCompare(b)).map(([period, values]) => ({ period, income: this.money(values.income), expense: this.money(values.expense), result: this.money(values.income - values.expense), balanceMovement: this.money(values.movement) })),
    };
  }

  private cents(value: string): bigint {
    const negative = value.startsWith('-');
    const [whole, fraction = ''] = value.replace('-', '').split('.');
    const amount = BigInt(whole || '0') * 100n + BigInt(fraction.padEnd(2, '0').slice(0, 2));
    return negative ? -amount : amount;
  }

  private money(value: bigint) {
    const negative = value < 0n;
    const absolute = negative ? -value : value;
    return `${negative ? '-' : ''}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
  }

  private cleanLabel(value: string) {
    return value
      .replace(/[-_\s]*[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')
      .replace(/\s*[-–:|]\s*$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }
}
