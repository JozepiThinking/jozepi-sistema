import { addDaysToDateKey, dueDateOrFallback } from "@/lib/finance/due";
import { cashDate, isPaidCashStatus } from "@/lib/finance/cash";
import {
  toMoneyNumber,
  type FinancialAccount,
  type FinancialTransfer,
  type PaymentStatus,
  type TransactionType,
} from "@/lib/finance/types";

export type ProjectionHorizon = 7 | 30 | 90;

export type ProjectionOpenItem = {
  id: string;
  description: string;
  amount: number;
  type: TransactionType;
  dueDate: string;
  accountName?: string;
  paymentStatus?: PaymentStatus | null;
};

export type BalancePoint = {
  date: string;
  balance: number;
  kind: "realized" | "projected";
};

export type CashMovement = {
  date: string;
  delta: number;
};

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

function signedCashAmount(type: TransactionType | string, amount: number) {
  if (type === "receita") return amount;
  if (type === "despesa") return -amount;
  return 0;
}

export function openItemDueDate(item: {
  due_date?: string | null;
  dueDate?: string | null;
  transaction_date?: string;
  date?: string;
}) {
  return (
    dueDateOrFallback({
      due_date: item.due_date,
      transaction_date: item.transaction_date,
    }) ||
    item.dueDate ||
    item.date ||
    ""
  );
}

/**
 * Soma as pendências que vencem até o fim do horizonte — inclusive as que já
 * venceram: é dinheiro que ainda vai se mover, e tirá-lo daqui deixaria a
 * projeção otimista. Em troca, a lista abaixo do KPI mostra as vencidas em
 * separado, para o número ser explicável.
 */
export function netOpenByHorizon(
  items: ProjectionOpenItem[],
  today: string,
  horizonDays: number
) {
  const end = addDaysToDateKey(today, horizonDays);
  return roundMoney(
    items.reduce((sum, item) => {
      if (!item.dueDate || item.dueDate > end) return sum;
      return sum + signedCashAmount(item.type, item.amount);
    }, 0)
  );
}

/**
 * O saldo que de fato já se moveu até `date`. O saldo da conta conta todo
 * lançamento pago, inclusive um com data de pagamento futura; aqui esse
 * lançamento só entra no dia em que ele cai.
 */
export function realizedBalanceAt(
  currentBalance: number,
  movements: CashMovement[],
  date: string
) {
  const afterDate = movements.reduce(
    (sum, movement) => (movement.date > date ? sum + movement.delta : sum),
    0
  );
  return roundMoney(currentBalance - afterDate);
}

export function projectedBalance(input: {
  currentBalance: number;
  movements: CashMovement[];
  openItems: ProjectionOpenItem[];
  today: string;
  horizonDays: number;
}) {
  const { currentBalance, movements, openItems, today, horizonDays } = input;
  const end = addDaysToDateKey(today, horizonDays);
  return roundMoney(
    realizedBalanceAt(currentBalance, movements, end) +
      netOpenByHorizon(openItems, today, horizonDays)
  );
}

function byDueDateThenDescription(a: ProjectionOpenItem, b: ProjectionOpenItem) {
  const byDue = a.dueDate.localeCompare(b.dueDate);
  if (byDue !== 0) return byDue;
  return a.description.localeCompare(b.description, "pt-BR");
}

export function futureOpenItems(items: ProjectionOpenItem[], today: string) {
  return items
    .filter((item) => item.dueDate && item.dueDate >= today)
    .sort(byDueDateThenDescription);
}

/** As que o KPI já está somando e a lista de futuras não mostra. */
export function overdueOpenItems(items: ProjectionOpenItem[], today: string) {
  return items
    .filter((item) => item.dueDate && item.dueDate < today)
    .sort(byDueDateThenDescription);
}

export function paidMovementsFromLedger(input: {
  transactions: Array<{
    type: TransactionType | string;
    amount: number | string;
    payment_status?: PaymentStatus | string | null;
    effective_date?: string | null;
    transaction_date: string;
    account_id?: string | null;
  }>;
  transfers: FinancialTransfer[];
  accounts: FinancialAccount[];
}): CashMovement[] {
  const activeIds = new Set(
    input.accounts.filter((account) => account.active).map((account) => account.id)
  );
  const movements: CashMovement[] = [];

  for (const row of input.transactions) {
    if (!row.account_id || !activeIds.has(row.account_id)) continue;
    if (!isPaidCashStatus(row.payment_status)) continue;
    const delta = signedCashAmount(row.type, toMoneyNumber(row.amount));
    if (!delta) continue;
    movements.push({ date: cashDate(row), delta });
  }

  for (const transfer of input.transfers) {
    const fromActive = activeIds.has(transfer.from_account_id);
    const toActive = activeIds.has(transfer.to_account_id);
    if (fromActive === toActive) continue;
    movements.push({
      date: transfer.transfer_date,
      delta: toActive ? transfer.amount : -transfer.amount,
    });
  }

  return movements;
}

export function balanceSeries(input: {
  currentBalance: number;
  movements: CashMovement[];
  openItems: ProjectionOpenItem[];
  today: string;
  horizonDays: number;
}): BalancePoint[] {
  const { currentBalance, movements, openItems, today, horizonDays } = input;
  const points: BalancePoint[] = [];

  for (let offset = -horizonDays; offset <= 0; offset += 1) {
    const date = addDaysToDateKey(today, offset);
    points.push({
      date,
      balance: realizedBalanceAt(currentBalance, movements, date),
      kind: "realized",
    });
  }

  // O que já venceu (ou vence hoje) e segue em aberto entra de uma vez no
  // primeiro ponto projetado: não tem dia futuro para cair.
  const overdueAndTodayNet = openItems.reduce((sum, item) => {
    if (!item.dueDate || item.dueDate > today) return sum;
    return sum + signedCashAmount(item.type, item.amount);
  }, 0);

  let running = roundMoney(
    realizedBalanceAt(currentBalance, movements, today) + overdueAndTodayNet
  );
  points.push({ date: today, balance: running, kind: "projected" });

  for (let offset = 1; offset <= horizonDays; offset += 1) {
    const date = addDaysToDateKey(today, offset);
    const openNet = openItems.reduce((sum, item) => {
      if (item.dueDate !== date) return sum;
      return sum + signedCashAmount(item.type, item.amount);
    }, 0);
    // Pagamento já lançado com data futura cai no dia dele, não hoje.
    const scheduledNet = movements.reduce(
      (sum, movement) => (movement.date === date ? sum + movement.delta : sum),
      0
    );
    running = roundMoney(running + openNet + scheduledNet);
    points.push({ date, balance: running, kind: "projected" });
  }

  return points;
}
