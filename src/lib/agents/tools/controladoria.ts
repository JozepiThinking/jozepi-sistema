import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, daysInPeriod, readPeriod } from "@/lib/agents/tools/dates";
import type { FinanceRow } from "@/lib/agents/tools/finance";
import { loadPricedServices } from "@/lib/agents/tools/pricing";
import type { AgentTool, AgentToolContext } from "@/lib/agents/types";
import { isPaidCashStatus } from "@/lib/finance/cash";
import { FIXED_COST_CATEGORY_NAME, cashDate, toMoneyNumber } from "@/lib/finance/types";

export interface FixedCostRow {
  name: string;
  kind: string;
  amount: number | string;
  active: boolean;
  payment_day: number | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function addDays(dateKey: string, days: number) {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/**
 * DRE simples do período, em regime de caixa.
 *
 * Caixa, e não competência, porque é o regime que o resto do sistema usa —
 * misturar os dois daria um lucro que não bate com nenhuma tela. A despesa
 * sai separada entre custo fixo (a categoria que o gerador de mensalidades
 * usa) e o resto, que é o que varia com o movimento.
 */
export function buildDre(input: {
  rows: FinanceRow[];
  inicio: string;
  fim: string;
  rotulo?: string;
}) {
  const { rows, inicio, fim } = input;
  let receita = 0;
  let custoFixo = 0;
  let despesaVariavel = 0;
  const porCategoria = new Map<string, number>();

  for (const row of rows) {
    if (row.payment_status === "cancelado") continue;
    if (!isPaidCashStatus(row.payment_status)) continue;
    const data = cashDate(row);
    if (data < inicio || data > fim) continue;

    const valor = toMoneyNumber(row.amount);
    if (row.type === "receita") {
      receita += valor;
      continue;
    }
    if (row.type !== "despesa") continue;

    const categoria = row.category?.trim() || "Sem categoria";
    porCategoria.set(categoria, (porCategoria.get(categoria) ?? 0) + valor);
    if (categoria === FIXED_COST_CATEGORY_NAME) custoFixo += valor;
    else despesaVariavel += valor;
  }

  const despesaTotal = custoFixo + despesaVariavel;
  const lucro = receita - despesaTotal;

  return {
    rotulo: input.rotulo ?? `${inicio} a ${fim}`,
    periodo: { inicio, fim, dias: daysInPeriod(inicio, fim) },
    receita: round(receita),
    custo_fixo: round(custoFixo),
    despesa_variavel: round(despesaVariavel),
    despesa_total: round(despesaTotal),
    lucro: round(lucro),
    margem_pct: receita > 0 ? round((lucro / receita) * 100) : null,
    despesas_por_categoria: [...porCategoria.entries()]
      .map(([categoria, valor]) => ({ categoria, valor: round(valor) }))
      .sort((a, b) => b.valor - a.valor),
  };
}

export function compareDre(
  atual: ReturnType<typeof buildDre>,
  anterior: ReturnType<typeof buildDre>
) {
  const variacao = (agora: number, antes: number) =>
    antes === 0 ? null : round(((agora - antes) / Math.abs(antes)) * 100);

  return {
    receita_pct: variacao(atual.receita, anterior.receita),
    despesa_pct: variacao(atual.despesa_total, anterior.despesa_total),
    lucro_pct: variacao(atual.lucro, anterior.lucro),
  };
}

/**
 * Ponto de equilíbrio: quanto precisa entrar no mês para pagar o custo fixo.
 *
 * Usa a margem média dos serviços precificados — preço menos insumo. Como ela
 * ignora mão de obra e qualquer outro custo variável que não seja produto, o
 * número sai otimista, e o agente precisa dizer isso.
 */
export function breakEven(input: {
  custoFixoMensal: number;
  margemMediaPct: number | null;
  ticketMedio: number | null;
}) {
  const { custoFixoMensal, margemMediaPct, ticketMedio } = input;

  if (!margemMediaPct || margemMediaPct <= 0) {
    return {
      custo_fixo_mensal: round(custoFixoMensal),
      faturamento_de_equilibrio: null,
      servicos_por_mes: null,
      motivo: "Sem serviço precificado não dá para calcular: falta a margem média.",
    };
  }

  const faturamento = custoFixoMensal / (margemMediaPct / 100);
  return {
    custo_fixo_mensal: round(custoFixoMensal),
    margem_media_pct: round(margemMediaPct),
    faturamento_de_equilibrio: round(faturamento),
    servicos_por_mes:
      ticketMedio && ticketMedio > 0 ? Math.ceil(faturamento / ticketMedio) : null,
    ticket_medio_usado: ticketMedio ? round(ticketMedio) : null,
  };
}

async function loadRows(ctx: AgentToolContext) {
  return fetchAllRows<FinanceRow>(() =>
    ctx.supabase
      .from("financial_transactions")
      .select("id, type, description, amount, payment_status, effective_date, transaction_date, due_date, category, account_id")
      .eq("workshop_id", ctx.workshopId)
  );
}

export const dreTool: AgentTool = {
  name: "dre_do_periodo",
  description:
    "Demonstrativo simples do período: receita, custo fixo, despesa variável, lucro e margem, com as despesas por categoria e a comparação com o período anterior de mesmo tamanho.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const dias = daysInPeriod(periodo.inicio, periodo.fim);
    const anteriorFim = addDays(periodo.inicio, -1);
    const anteriorInicio = addDays(anteriorFim, -(dias - 1));

    const { rows, truncado } = await loadRows(ctx);
    const atual = buildDre({ rows, inicio: periodo.inicio, fim: periodo.fim, rotulo: "período pedido" });
    const anterior = buildDre({ rows, inicio: anteriorInicio, fim: anteriorFim, rotulo: "período anterior" });

    return {
      atual,
      anterior,
      variacao: compareDre(atual, anterior),
      truncado,
      observacoes: [
        "Regime de caixa: só o que foi pago, pela data em que o dinheiro se moveu.",
        "Custo fixo aqui é a categoria dos lançamentos gerados pelos custos fixos, não a tabela de custos fixos.",
      ],
    };
  },
};

export const pontoDeEquilibrioTool: AgentTool = {
  name: "ponto_de_equilibrio",
  description:
    "Quanto precisa faturar por mês para cobrir o custo fixo, e quantos serviços isso dá no ticket médio atual. Traz também a lista de custos fixos ativos.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
  async run(ctx) {
    const [fixos, { precificados }] = await Promise.all([
      ctx.supabase
        .from("fixed_costs")
        .select("name, kind, amount, active, payment_day")
        .eq("workshop_id", ctx.workshopId)
        .eq("active", true),
      loadPricedServices(ctx),
    ]);

    if (fixos.error) throw new Error(fixos.error.message);

    const ativos = ((fixos.data ?? []) as unknown as FixedCostRow[]).map((row) => ({
      nome: row.name,
      valor: round(toMoneyNumber(row.amount)),
      tipo: row.kind === "estimated" ? "estimado" : "real",
      dia_do_pagamento: row.payment_day,
    }));
    const custoFixoMensal = ativos.reduce((sum, cost) => sum + cost.valor, 0);

    const comMargem = precificados.filter((service) => service.ativo && service.precificado);
    const margemMedia = comMargem.length
      ? comMargem.reduce((sum, service) => sum + (service.margem_pct ?? 0), 0) / comMargem.length
      : null;
    const ativosComPreco = precificados.filter((service) => service.ativo && service.preco > 0);
    const ticketMedio = ativosComPreco.length
      ? ativosComPreco.reduce((sum, service) => sum + service.preco, 0) / ativosComPreco.length
      : null;

    return {
      custos_fixos_ativos: ativos,
      ...breakEven({ custoFixoMensal, margemMediaPct: margemMedia, ticketMedio }),
      servicos_precificados: comMargem.length,
      servicos_sem_precificacao: precificados.filter((s) => s.ativo && !s.precificado).length,
      observacoes: [
        "A margem média só considera preço menos insumo: não desconta mão de obra. O ponto de equilíbrio real é mais alto.",
        "O ticket médio aqui é a média dos preços de tabela, não do que foi vendido.",
      ],
    };
  },
};

export const controladoriaTools: AgentTool[] = [dreTool, pontoDeEquilibrioTool];
