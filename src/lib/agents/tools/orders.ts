import { fetchAllRows } from "@/lib/agents/rows";
import type { AgentToolContext } from "@/lib/agents/types";
import { isPaidCashStatus } from "@/lib/finance/cash";
import { cashDate, toMoneyNumber } from "@/lib/finance/types";

/**
 * Quanto cada ordem de serviço trouxe de dinheiro no período.
 *
 * Parte dos lançamentos de receita amarrados à OS, já pagos e pela data em que
 * o dinheiro entrou — o mesmo regime de caixa do resto. É daqui que saem tanto
 * o ranking de serviços quanto o de clientes, para os dois contarem a mesma
 * receita.
 */
export async function loadRevenueByOrder(
  ctx: AgentToolContext,
  inicio: string,
  fim: string
) {
  const { rows } = await fetchAllRows<{
    service_order_id: string | null;
    amount: number | string;
    payment_status: string | null;
    effective_date: string | null;
    transaction_date: string;
  }>(() =>
    ctx.supabase
      .from("financial_transactions")
      .select("service_order_id, amount, payment_status, effective_date, transaction_date")
      .eq("workshop_id", ctx.workshopId)
      .eq("type", "receita")
      .not("service_order_id", "is", null)
  );

  const porOrdem = new Map<string, number>();
  for (const row of rows) {
    if (!row.service_order_id) continue;
    if (!isPaidCashStatus(row.payment_status)) continue;
    const data = cashDate(row);
    if (data < inicio || data > fim) continue;
    porOrdem.set(
      row.service_order_id,
      (porOrdem.get(row.service_order_id) ?? 0) + toMoneyNumber(row.amount)
    );
  }
  return porOrdem;
}

/** Busca as OS em lotes: o `in` do PostgREST vai na URL e tem limite. */
export async function loadOrdersByIds<T>(
  ctx: AgentToolContext,
  ids: string[],
  select: string
): Promise<T[]> {
  if (ids.length === 0) return [];
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await ctx.supabase
      .from("service_orders")
      .select(select)
      .eq("workshop_id", ctx.workshopId)
      .in("id", ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as T[]));
  }
  return rows;
}
