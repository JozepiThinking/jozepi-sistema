import { DATE_PROPERTY, readPeriod } from "@/lib/agents/tools/dates";
import { loadOrdersByIds, loadRevenueByOrder } from "@/lib/agents/tools/orders";
import { loadPricedServices, type PricedService } from "@/lib/agents/tools/pricing";
import type { AgentTool } from "@/lib/agents/types";
import { toMoneyNumber } from "@/lib/finance/types";

export interface OrderItemRow {
  service_id: string | null;
  quantity: number | string | null;
  unit_price: number | string | null;
  services?: { name?: string | null; price?: number | string | null } | null;
}

export interface OrderRow {
  id: string;
  total_amount: number | string | null;
  service_order_items?: OrderItemRow[] | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function itemWeight(item: OrderItemRow) {
  const stored = toMoneyNumber(item.unit_price);
  const catalogo = toMoneyNumber(item.services?.price ?? 0);
  const unit = stored > 0 ? stored : catalogo;
  const qty = Number(item.quantity) || 1;
  return unit * qty;
}

/**
 * Divide a receita recebida de cada OS entre os serviços dela.
 *
 * Parte do dinheiro que entrou, não do preço de tabela: se a OS saiu com
 * desconto, o serviço leva a parte proporcional do que foi pago de verdade.
 * Assim a soma por serviço fecha com a receita do período em vez de ser uma
 * segunda contabilidade.
 */
export function splitRevenueByService(input: {
  orders: OrderRow[];
  revenueByOrder: Map<string, number>;
}) {
  const porServico = new Map<string, { receita: number; quantidade: number }>();

  for (const order of input.orders) {
    const receita = input.revenueByOrder.get(order.id);
    if (!receita) continue;

    const itens = order.service_order_items ?? [];
    const pesos = itens.map(itemWeight);
    const total = pesos.reduce((sum, peso) => sum + peso, 0);

    if (itens.length === 0 || total <= 0) {
      const atual = porServico.get("Serviços") ?? { receita: 0, quantidade: 0 };
      porServico.set("Serviços", {
        receita: atual.receita + receita,
        quantidade: atual.quantidade + 1,
      });
      continue;
    }

    itens.forEach((item, index) => {
      const nome = item.services?.name ?? "Serviço";
      const atual = porServico.get(nome) ?? { receita: 0, quantidade: 0 };
      porServico.set(nome, {
        receita: atual.receita + (receita * pesos[index]) / total,
        quantidade: atual.quantidade + (Number(item.quantity) || 1),
      });
    });
  }

  return porServico;
}

export function summarizeServices(input: {
  precificados: PricedService[];
  porServico: Map<string, { receita: number; quantidade: number }>;
  inicio: string;
  fim: string;
}) {
  const { precificados, porServico } = input;
  const porNome = new Map(precificados.map((service) => [service.nome, service]));

  const vendidos = [...porServico.entries()]
    .map(([nome, dados]) => {
      const ficha = porNome.get(nome);
      const custoUnitario = ficha?.custo ?? 0;
      const custoTotal = round(custoUnitario * dados.quantidade);
      return {
        servico: nome,
        quantidade: round(dados.quantidade),
        receita: round(dados.receita),
        custo_estimado: ficha?.precificado ? custoTotal : null,
        margem_estimada: ficha?.precificado ? round(dados.receita - custoTotal) : null,
        precificado: Boolean(ficha?.precificado),
      };
    })
    .sort((a, b) => b.receita - a.receita);

  const vendidosNomes = new Set(vendidos.map((item) => item.servico));

  return {
    periodo: { inicio: input.inicio, fim: input.fim },
    regra: "receita recebida no período, rateada entre os serviços de cada OS pelo peso de cada item",
    receita_total: round(vendidos.reduce((sum, item) => sum + item.receita, 0)),
    mais_vendidos: vendidos.slice(0, 10),
    nao_vendidos_no_periodo: precificados
      .filter((service) => service.ativo && !vendidosNomes.has(service.nome))
      .map((service) => service.nome),
    sem_precificacao: precificados
      .filter((service) => service.ativo && !service.precificado)
      .map((service) => service.nome),
    observacoes: [
      "Custo e margem só existem para serviço precificado. Sem precificação, os campos vêm nulos — não trate como margem cheia.",
      "A margem não desconta custo fixo nem mão de obra: é preço menos insumo.",
    ],
  };
}

export const desempenhoDosServicosTool: AgentTool = {
  name: "desempenho_dos_servicos",
  description:
    "O que cada serviço vendeu e rendeu no período: quantidade, receita recebida, custo de insumo e margem, mais os serviços que não saíram e os que ainda não têm precificação.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const revenueByOrder = await loadRevenueByOrder(ctx, periodo.inicio, periodo.fim);
    const [orders, { precificados }] = await Promise.all([
      loadOrdersByIds<OrderRow>(
        ctx,
        [...revenueByOrder.keys()],
        "id, total_amount, service_order_items(service_id, quantity, unit_price, services(name, price))"
      ),
      loadPricedServices(ctx),
    ]);

    return summarizeServices({
      precificados,
      porServico: splitRevenueByService({ orders, revenueByOrder }),
      inicio: periodo.inicio,
      fim: periodo.fim,
    });
  },
};

export const catalogoDeServicosTool: AgentTool = {
  name: "catalogo_de_servicos",
  description:
    "A tabela de serviços como está hoje: preço, custo de insumo, margem em reais e em %, duração e categoria. Use para pergunta de preço, de margem ou de combo, sem precisar de período.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
  async run(ctx) {
    const { precificados } = await loadPricedServices(ctx);
    const ativos = precificados.filter((service) => service.ativo);
    const comMargem = ativos.filter((service) => service.precificado);

    return {
      quantidade_ativos: ativos.length,
      servicos: ativos.sort((a, b) => (b.margem_pct ?? -1) - (a.margem_pct ?? -1)),
      margem_media_pct: comMargem.length
        ? round(
            comMargem.reduce((sum, service) => sum + (service.margem_pct ?? 0), 0) /
              comMargem.length
          )
        : null,
      sem_precificacao: ativos.filter((s) => !s.precificado).length,
      observacoes: [
        "Margem aqui é preço menos insumo. Não entra mão de obra, nem rateio de custo fixo.",
      ],
    };
  },
};

export const servicesTools: AgentTool[] = [
  desempenhoDosServicosTool,
  catalogoDeServicosTool,
];
