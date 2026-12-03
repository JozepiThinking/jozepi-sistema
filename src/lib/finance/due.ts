import type { PaymentStatus } from "@/lib/finance/types";

export function todayDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function addDaysToDateKey(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00`);
  date.setDate(date.getDate() + days);
  return todayDateKey(date);
}

export function addMonthsToDateKey(dateKey: string, months: number) {
  const [yearRaw, monthRaw, dayRaw] = dateKey.split("-").map(Number);
  const year = yearRaw + Math.floor((monthRaw - 1 + months) / 12);
  const monthIndex = ((monthRaw - 1 + months) % 12 + 12) % 12;
  const lastDay = new Date(year, monthIndex + 1, 0).getDate();
  const day = Math.min(dayRaw, lastDay);
  return `${year}-${String(monthIndex + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function isOpenPaymentStatus(status?: string | null): status is PaymentStatus {
  return status === "pendente" || status === "parcial";
}

export type DatedTransaction = {
  payment_status?: string | null;
  due_date?: string | null;
  transaction_date?: string | null;
};

/**
 * A data pela qual a pendência cobra: o vencimento quando existe, a data do
 * lançamento quando não. A Projeção do Caixa sempre usou essa regra; quem
 * avisa ("Contas a vencer") tem de usar a mesma, senão a pendência sem
 * vencimento conta na projeção e desaparece do aviso.
 */
export function dueDateOrFallback(transaction: DatedTransaction) {
  return transaction.due_date || transaction.transaction_date || "";
}

/**
 * Vencido é estado derivado — não existe no enum payment_status.
 * Pendente/parcial cuja data de cobrança já passou.
 */
export function isOverdue(transaction: DatedTransaction, today = todayDateKey()) {
  if (!isOpenPaymentStatus(transaction.payment_status)) return false;
  const dueDate = dueDateOrFallback(transaction);
  if (!dueDate) return false;
  return dueDate < today;
}

export function daysUntilDue(dueDate: string, today = todayDateKey()) {
  const due = Date.parse(`${dueDate}T00:00:00`);
  const now = Date.parse(`${today}T00:00:00`);
  return Math.round((due - now) / 86_400_000);
}

export function dueRelativeLabel(dueDate: string, today = todayDateKey()) {
  const days = daysUntilDue(dueDate, today);
  if (days < 0) {
    const overdue = Math.abs(days);
    return overdue === 1 ? "Vencido há 1 dia" : `Vencido há ${overdue} dias`;
  }
  if (days === 0) return "Vence hoje";
  if (days === 1) return "Vence amanhã";
  return `Vence em ${days} dias`;
}

export function inDueAlertWindow(
  transaction: DatedTransaction,
  today = todayDateKey(),
  horizonDays = 7
) {
  if (!isOpenPaymentStatus(transaction.payment_status)) return false;
  const dueDate = dueDateOrFallback(transaction);
  if (!dueDate) return false;
  if (dueDate < today) return true;
  return dueDate <= addDaysToDateKey(today, horizonDays);
}

/** De quanto em quanto tempo vence a próxima parcela. */
export type InstallmentPeriod =
  | "semanal"
  | "quinzenal"
  | "mensal"
  | "bimestral"
  | "trimestral"
  | "semestral"
  | "anual";

export const INSTALLMENT_PERIODS: { value: InstallmentPeriod; label: string }[] = [
  { value: "semanal", label: "Semanal" },
  { value: "quinzenal", label: "Quinzenal" },
  { value: "mensal", label: "Mensal" },
  { value: "bimestral", label: "Bimestral" },
  { value: "trimestral", label: "Trimestral" },
  { value: "semestral", label: "Semestral" },
  { value: "anual", label: "Anual" },
];

/**
 * Soma `times` períodos à data. Semanal e quinzenal andam em dias; o resto
 * anda em meses, para o vencimento cair sempre no mesmo dia — e cair no
 * último dia quando o mês for curto, que é o que addMonthsToDateKey faz.
 */
export function addPeriodToDateKey(
  dateKey: string,
  period: InstallmentPeriod,
  times: number
) {
  if (times === 0) return dateKey;
  switch (period) {
    case "semanal":
      return addDaysToDateKey(dateKey, 7 * times);
    case "quinzenal":
      return addDaysToDateKey(dateKey, 15 * times);
    case "bimestral":
      return addMonthsToDateKey(dateKey, 2 * times);
    case "trimestral":
      return addMonthsToDateKey(dateKey, 3 * times);
    case "semestral":
      return addMonthsToDateKey(dateKey, 6 * times);
    case "anual":
      return addMonthsToDateKey(dateKey, 12 * times);
    default:
      return addMonthsToDateKey(dateKey, times);
  }
}

export function splitInstallmentAmounts(total: number, count: number) {
  const safeCount = Math.max(1, Math.round(count));
  const cents = Math.round(total * 100);
  const base = Math.floor(cents / safeCount);
  const remainder = cents - base * safeCount;
  return Array.from({ length: safeCount }, (_, index) =>
    (index === safeCount - 1 ? base + remainder : base) / 100
  );
}

export function installmentBaseDescription(description: string) {
  return description.replace(/\s*\(\d+\s*\/\s*\d+\)\s*$/, "").trim();
}
