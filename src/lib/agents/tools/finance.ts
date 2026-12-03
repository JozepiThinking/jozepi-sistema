import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, readPeriod, readPositiveInt } from "@/lib/agents/tools/dates";
import type { AgentTool, AgentToolContext } from "@/lib/agents/types";
import { accountBalance, isPaidCashStatus } from "@/lib/finance/cash";
import { dueDateOrFallback, isOpenPaymentStatus, isOverdue } from "@/lib/finance/due";
import {
  cashDate,
  toMoneyNumber,
  type FinancialAccount,
  type FinancialTransfer,
} from "@/lib/finance/types";

const TRANSACTION_COLUMNS =
  "id, type, description, amount, payment_status, effective_date, transaction_date, due_date, category, account_id, supplier_id";

export interface FinanceRow {
  id: string;
  type: string;
  description: string | null;
  amount: number | string;
  payment_status: string | null;
  effective_date: string | null;
  transaction_date: string;
  due_date: string | null;
  category: string | null;
  account_id: string | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

/**
 * A data pela qual o lançamento conta nas listas: pagamento quando já pago,
 * vencimento enquanto não. É a mesma regra das telas de Receitas e Despesas,
 * para o agente e a tela nunca darem números diferentes.
 */
export function commitmentDate(row: FinanceRow) {
  if (isPaidCashStatus(row.payment_status)) return cashDate(row);
  return dueDateOrFallback({
    due_date: row.due_date,
    transaction_date: row.transaction_date,
  });
}

function inRange(date: string, inicio: string, fim: string) {
  return Boolean(date) && date >= inicio && date <= fim;
}

function isCancelled(row: FinanceRow) {
  return row.payment_status === "cancelado";
}

/**
 * Resumo de caixa do período + saldo das contas + o que está em aberto.
 *
 * Três regras de data convivem aqui de propósito, cada uma certa no seu
 * lugar: o caixa conta pelo dia em que o dinheiro se moveu, o que está em
 * aberto conta pelo vencimento, e a lista conta pelo compromisso. Por isso
 * `recebido` e `a_receber` não somam o total da lista — e isso não é erro.
 */
export function summarizeFinance(input: {
  rows: FinanceRow[];
  accounts: FinancialAccount[];
  transfers: FinancialTransfer[];
  inicio: string;
  fim: string;
  today: string;
  truncado?: boolean;
}) {
  const { rows, accounts, transfers, inicio, fim, today } = input;

  let recebido = 0;
  let pago = 0;
  let aReceber = 0;
  let aPagar = 0;
  let aReceberVencido = 0;
  let aPagarVencido = 0;
  let lancamentosNoPeriodo = 0;
  const despesaPorCategoria = new Map<string, number>();

  for (const row of rows) {
    if (isCancelled(row)) continue;
    const amount = toMoneyNumber(row.amount);
    const liquidado = isPaidCashStatus(row.payment_status);
    const aberto = isOpenPaymentStatus(row.payment_status);

    if (liquidado && inRange(cashDate(row), inicio, fim)) {
      if (row.type === "receita") recebido += amount;
      if (row.type === "despesa") {
        pago += amount;
        const key = row.category?.trim() || "Sem categoria";
        despesaPorCategoria.set(key, (despesaPorCategoria.get(key) ?? 0) + amount);
      }
    }

    if (aberto) {
      const vencimento = dueDateOrFallback({
        due_date: row.due_date,
        transaction_date: row.transaction_date,
      });
      if (inRange(vencimento, inicio, fim)) {
        if (row.type === "receita") aReceber += amount;
        if (row.type === "despesa") aPagar += amount;
      }
      const vencido = isOverdue(
        {
          payment_status: row.payment_status,
          due_date: row.due_date,
          transaction_date: row.transaction_date,
        },
        today
      );
      if (vencido) {
        if (row.type === "receita") aReceberVencido += amount;
        if (row.type === "despesa") aPagarVencido += amount;
      }
    }

    if (inRange(commitmentDate(row), inicio, fim)) lancamentosNoPeriodo += 1;
  }

  const contasAtivas = accounts.filter((account) => account.active);
  const saldoPorConta = contasAtivas.map((account) => ({
    conta: account.name,
    tipo: account.type,
    saldo: round(accountBalance(account, rows, transfers)),
    padrao: account.is_default,
  }));

  const categorias = [...despesaPorCategoria.entries()]
    .map(([categoria, valor]) => ({ categoria, valor: round(valor) }))
    .sort((a, b) => b.valor - a.valor)
    .slice(0, 8);

  return {
    periodo: { inicio, fim },
    caixa_do_periodo: {
      regra: "só lançamentos pagos, pelo dia em que o dinheiro se moveu",
      recebido: round(recebido),
      pago: round(pago),
      resultado: round(recebido - pago),
    },
    em_aberto: {
      regra: "pendente ou parcial, pelo vencimento (sem vencimento vale a data do lançamento)",
      a_receber_no_periodo: round(aReceber),
      a_pagar_no_periodo: round(aPagar),
      a_receber_vencido_total: round(aReceberVencido),
      a_pagar_vencido_total: round(aPagarVencido),
    },
    saldo_das_contas: {
      total: round(saldoPorConta.reduce((sum, item) => sum + item.saldo, 0)),
      contas: saldoPorConta,
    },
    despesas_por_categoria: categorias,
    lancamentos_no_periodo: lancamentosNoPeriodo,
    truncado: Boolean(input.truncado),
    observacoes: [
      "Transação parcial entra pelo valor total: o sistema ainda não guarda quanto já foi pago.",
      "O sistema não tem campo de forma de pagamento (pix, cartão, dinheiro). O mais próximo é a conta do lançamento.",
    ],
  };
}

/** O que vence na janela pedida, e tudo que já venceu e segue em aberto. */
export function listDueItems(input: {
  rows: FinanceRow[];
  today: string;
  dias: number;
  limite?: number;
}) {
  const { rows, today, dias } = input;
  const limite = input.limite ?? 50;
  const fimJanela = addDays(today, dias);

  const abertos = rows
    .filter((row) => isOpenPaymentStatus(row.payment_status))
    .map((row) => {
      const vencimento = dueDateOrFallback({
        due_date: row.due_date,
        transaction_date: row.transaction_date,
      });
      return {
        id: row.id,
        descricao: row.description ?? "",
        tipo: row.type,
        valor: round(toMoneyNumber(row.amount)),
        vencimento,
        sem_vencimento_proprio: !row.due_date,
        vencido: Boolean(vencimento) && vencimento < today,
        status: row.payment_status,
      };
    })
    .filter((item) => item.vencimento && (item.vencido || item.vencimento <= fimJanela))
    .sort((a, b) => a.vencimento.localeCompare(b.vencimento));

  const soma = (tipo: string, apenasVencido: boolean) =>
    round(
      abertos
        .filter((item) => item.tipo === tipo && (!apenasVencido || item.vencido))
        .reduce((sum, item) => sum + item.valor, 0)
    );

  return {
    hoje: today,
    janela_dias: dias,
    totais: {
      a_pagar: soma("despesa", false),
      a_receber: soma("receita", false),
      a_pagar_vencido: soma("despesa", true),
      a_receber_vencido: soma("receita", true),
    },
    quantidade: abertos.length,
    itens: abertos.slice(0, limite),
    mostrando: Math.min(abertos.length, limite),
  };
}

function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Lançamentos do período, pela data do compromisso — a ordem que a tela usa. */
export function listEntries(input: {
  rows: FinanceRow[];
  inicio: string;
  fim: string;
  tipo?: string;
  limite: number;
}) {
  const { rows, inicio, fim, tipo, limite } = input;

  const itens = rows
    .filter((row) => !isCancelled(row))
    .filter((row) => !tipo || row.type === tipo)
    .map((row) => ({
      id: row.id,
      data: commitmentDate(row),
      descricao: row.description ?? "",
      tipo: row.type,
      valor: round(toMoneyNumber(row.amount)),
      categoria: row.category ?? null,
      status: row.payment_status ?? "pago",
    }))
    .filter((item) => inRange(item.data, inicio, fim))
    .sort((a, b) => b.data.localeCompare(a.data));

  return {
    periodo: { inicio, fim },
    regra_da_data: "pagamento quando pago, vencimento enquanto não",
    quantidade: itens.length,
    total: round(itens.reduce((sum, item) => sum + item.valor, 0)),
    mostrando: Math.min(itens.length, limite),
    itens: itens.slice(0, limite),
  };
}

async function loadFinanceRows(ctx: AgentToolContext) {
  return fetchAllRows<FinanceRow>(() =>
    ctx.supabase
      .from("financial_transactions")
      .select(TRANSACTION_COLUMNS)
      .eq("workshop_id", ctx.workshopId)
      .order("transaction_date", { ascending: false })
  );
}

async function loadAccountsAndTransfers(ctx: AgentToolContext) {
  const [accounts, transfers] = await Promise.all([
    ctx.supabase
      .from("financial_accounts")
      .select("id, workshop_id, name, type, initial_balance, active, is_default, created_at, updated_at")
      .eq("workshop_id", ctx.workshopId),
    ctx.supabase
      .from("financial_transfers")
      .select("id, workshop_id, from_account_id, to_account_id, amount, transfer_date, description, created_at")
      .eq("workshop_id", ctx.workshopId),
  ]);

  if (accounts.error) throw new Error(accounts.error.message);
  if (transfers.error) throw new Error(transfers.error.message);

  return {
    accounts: ((accounts.data ?? []) as Record<string, unknown>[]).map((row) => ({
      ...row,
      initial_balance: toMoneyNumber(row.initial_balance as number | string | null),
      active: Boolean(row.active ?? true),
    })) as unknown as FinancialAccount[],
    transfers: ((transfers.data ?? []) as Record<string, unknown>[]).map((row) => ({
      ...row,
      amount: toMoneyNumber(row.amount as number | string | null),
    })) as unknown as FinancialTransfer[],
  };
}

export const resumoFinanceiroTool: AgentTool = {
  name: "resumo_financeiro",
  description:
    "Caixa do período (recebido, pago e resultado), saldo atual de cada conta, o que está em aberto a receber e a pagar, o que já venceu, e as maiores categorias de despesa. Use para qualquer pergunta sobre como está o dinheiro.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const [{ rows, truncado }, { accounts, transfers }] = await Promise.all([
      loadFinanceRows(ctx),
      loadAccountsAndTransfers(ctx),
    ]);

    return summarizeFinance({
      rows,
      accounts,
      transfers,
      inicio: periodo.inicio,
      fim: periodo.fim,
      today: ctx.today,
      truncado,
    });
  },
};

export const contasAVencerTool: AgentTool = {
  name: "contas_a_vencer",
  description:
    "Contas a pagar e a receber que vencem nos próximos dias, mais tudo que já venceu e segue em aberto. Use para cobrança, inadimplência e 'o que vence essa semana'.",
  input_schema: {
    type: "object",
    properties: {
      dias: {
        type: "integer",
        description: "Tamanho da janela à frente, em dias. Padrão 7, máximo 180.",
      },
    },
    additionalProperties: false,
  },
  async run(ctx, input) {
    const { rows } = await loadFinanceRows(ctx);
    return listDueItems({
      rows,
      today: ctx.today,
      dias: readPositiveInt(input.dias, 7, 180),
    });
  },
};

export const lancamentosTool: AgentTool = {
  name: "lancamentos",
  description:
    "Lista os lançamentos do período, do mais recente para o mais antigo, com descrição, valor, categoria e status. Use quando a pergunta é 'o que foi' e não 'quanto foi'.",
  input_schema: {
    type: "object",
    properties: {
      inicio: DATE_PROPERTY,
      fim: DATE_PROPERTY,
      tipo: {
        type: "string",
        enum: ["receita", "despesa"],
        description: "Opcional. Sem isso, traz os dois.",
      },
      limite: {
        type: "integer",
        description: "Quantos itens listar. Padrão 30, máximo 100.",
      },
    },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const tipo = input.tipo === "receita" || input.tipo === "despesa" ? input.tipo : undefined;
    const { rows } = await loadFinanceRows(ctx);

    return listEntries({
      rows,
      inicio: periodo.inicio,
      fim: periodo.fim,
      tipo,
      limite: readPositiveInt(input.limite, 30, 100),
    });
  },
};

export const financeTools: AgentTool[] = [
  resumoFinanceiroTool,
  contasAVencerTool,
  lancamentosTool,
];
