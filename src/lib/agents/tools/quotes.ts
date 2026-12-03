import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, readPeriod, readPositiveInt } from "@/lib/agents/tools/dates";
import type { AgentTool, AgentToolContext } from "@/lib/agents/types";
import { toMoneyNumber } from "@/lib/finance/types";

export interface QuoteRow {
  id: string;
  status: string;
  total_amount: number | string | null;
  valid_until: string | null;
  created_at: string;
  updated_at: string;
  guest_name: string | null;
  service_order_id: string | null;
  clients?: { name?: string | null } | { name?: string | null }[] | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function dayOf(timestamp: string) {
  return timestamp.slice(0, 10);
}

function quoteName(row: QuoteRow) {
  const clients = row.clients;
  if (Array.isArray(clients)) return clients[0]?.name ?? row.guest_name ?? "";
  return clients?.name ?? row.guest_name ?? "";
}

function daysBetween(from: string, to: string) {
  return Math.round(
    (Date.parse(`${dayOf(to)}T00:00:00Z`) - Date.parse(`${dayOf(from)}T00:00:00Z`)) /
      86_400_000
  );
}

/**
 * Conversão do período, pelos orçamentos criados nele.
 *
 * "Perdido" não existe como status: o que há é `expirado`, que o sistema marca
 * quando passa da validade. Um orçamento que o cliente recusou na conversa
 * continua pendente para sempre, então a taxa de conversão aqui é o piso, não
 * o número exato.
 */
export function summarizeQuotes(input: {
  rows: QuoteRow[];
  inicio: string;
  fim: string;
  hoje: string;
}) {
  const doPeriodo = input.rows.filter((row) => {
    const dia = dayOf(row.created_at);
    return dia >= input.inicio && dia <= input.fim;
  });

  const porStatus = doPeriodo.reduce<Record<string, { quantidade: number; valor: number }>>(
    (acc, row) => {
      const atual = acc[row.status] ?? { quantidade: 0, valor: 0 };
      acc[row.status] = {
        quantidade: atual.quantidade + 1,
        valor: round(atual.valor + toMoneyNumber(row.total_amount)),
      };
      return acc;
    },
    {}
  );

  const convertidos = doPeriodo.filter((row) => row.status === "convertido");
  const aprovados = doPeriodo.filter((row) => row.status === "aprovado");
  const fechados = convertidos.length + aprovados.length;

  const temposDeResposta = [...convertidos, ...aprovados]
    .map((row) => daysBetween(row.created_at, row.updated_at))
    .filter((dias) => dias >= 0);

  return {
    periodo: { inicio: input.inicio, fim: input.fim },
    criados: doPeriodo.length,
    valor_criado: round(
      doPeriodo.reduce((sum, row) => sum + toMoneyNumber(row.total_amount), 0)
    ),
    por_status: porStatus,
    convertidos_em_os: convertidos.length,
    valor_convertido: round(
      convertidos.reduce((sum, row) => sum + toMoneyNumber(row.total_amount), 0)
    ),
    taxa_de_conversao_pct: doPeriodo.length
      ? round((convertidos.length / doPeriodo.length) * 100)
      : null,
    taxa_incluindo_aprovados_pct: doPeriodo.length
      ? round((fechados / doPeriodo.length) * 100)
      : null,
    dias_ate_fechar_media: temposDeResposta.length
      ? round(temposDeResposta.reduce((sum, dias) => sum + dias, 0) / temposDeResposta.length)
      : null,
    observacoes: [
      "Não existe status de recusado: o orçamento que o cliente dispensou segue pendente. A conversão é o piso.",
      "O sistema não guarda a data de envio, só a de criação e a da última alteração. 'Dias até fechar' usa essas duas.",
    ],
  };
}

/** Pendentes que já deveriam ter tido resposta, ou que estão perto de expirar. */
export function listStaleQuotes(input: { rows: QuoteRow[]; hoje: string; dias: number }) {
  const parados = input.rows
    .filter((row) => row.status === "pendente")
    .map((row) => ({
      id: row.id,
      cliente: quoteName(row),
      valor: round(toMoneyNumber(row.total_amount)),
      criado_em: dayOf(row.created_at),
      dias_parado: daysBetween(row.created_at, input.hoje),
      vale_ate: row.valid_until,
      validade_vencida: Boolean(row.valid_until && row.valid_until < input.hoje),
    }))
    .filter((item) => item.dias_parado >= input.dias || item.validade_vencida)
    .sort((a, b) => b.dias_parado - a.dias_parado);

  return {
    hoje: input.hoje,
    parados_ha_mais_de_dias: input.dias,
    quantidade: parados.length,
    valor_parado: round(parados.reduce((sum, item) => sum + item.valor, 0)),
    itens: parados.slice(0, 40),
  };
}

async function loadQuotes(ctx: AgentToolContext) {
  return fetchAllRows<QuoteRow>(() =>
    ctx.supabase
      .from("quotes")
      .select("id, status, total_amount, valid_until, created_at, updated_at, guest_name, service_order_id, clients(name)")
      .eq("workshop_id", ctx.workshopId)
      .order("created_at", { ascending: false })
  );
}

export const orcamentosPeriodoTool: AgentTool = {
  name: "orcamentos_do_periodo",
  description:
    "Orçamentos criados no período por status, valor, taxa de conversão em OS e quantos dias levam para fechar.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const { rows, truncado } = await loadQuotes(ctx);
    return {
      ...summarizeQuotes({ rows, inicio: periodo.inicio, fim: periodo.fim, hoje: ctx.today }),
      truncado,
    };
  },
};

export const orcamentosParadosTool: AgentTool = {
  name: "orcamentos_parados",
  description:
    "Orçamentos ainda pendentes que estão parados há dias ou com a validade vencida — a lista de quem precisa de follow-up.",
  input_schema: {
    type: "object",
    properties: {
      dias: { type: "integer", description: "Parado há quantos dias. Padrão 7, máximo 365." },
    },
    additionalProperties: false,
  },
  async run(ctx, input) {
    const { rows } = await loadQuotes(ctx);
    return listStaleQuotes({
      rows,
      hoje: ctx.today,
      dias: readPositiveInt(input.dias, 7, 365),
    });
  },
};

export const quotesTools: AgentTool[] = [orcamentosPeriodoTool, orcamentosParadosTool];
