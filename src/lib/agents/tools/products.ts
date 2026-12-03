import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, daysInPeriod, readPeriod } from "@/lib/agents/tools/dates";
import { visitDate, type ClientOrderRow } from "@/lib/agents/tools/clients";
import type { AgentTool } from "@/lib/agents/types";
import {
  calculateProductUsageCost,
  type ProductItem,
  type ServiceProductUsage,
} from "@/lib/products/catalog";
import { loadSupabaseCatalog } from "@/lib/products/supabase-catalog";

interface OrderComItens extends ClientOrderRow {
  service_order_items?: { service_id: string | null; quantity: number | string | null }[] | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function isLiquid(product: ProductItem) {
  return product.kind ? product.kind === "liquido" : product.type === "liquid";
}

function packageSize(product: ProductItem) {
  const fromNew = product.packageVolumeMl ?? 0;
  if (fromNew > 0) return fromNew;
  const legacy = Number(product.volumeMl);
  return Number.isFinite(legacy) && legacy > 0 ? legacy : 0;
}

export function summarizeStock(products: ProductItem[]) {
  const consumiveis = products.filter((product) => product.kind !== "patrimonio");
  const patrimonio = products.filter((product) => product.kind === "patrimonio");

  const posicoes = consumiveis.map((product) => {
    const onHand = product.onHand ?? 0;
    const minimo = product.minOnHand ?? null;
    return {
      produto: product.name,
      tipo: product.kind ?? product.type,
      unidade: product.unitLabel ?? (isLiquid(product) ? "frasco" : "unidade"),
      em_estoque: round(onHand),
      minimo,
      abaixo_do_minimo: minimo !== null && onHand < minimo,
      zerado: onHand <= 0,
      custo_da_embalagem: round(Number(product.totalCost) || 0),
      tamanho_da_embalagem_ml: isLiquid(product) ? packageSize(product) || null : null,
    };
  });

  return {
    itens_em_estoque: posicoes.length,
    abaixo_do_minimo: posicoes.filter((item) => item.abaixo_do_minimo),
    zerados: posicoes.filter((item) => item.zerado).map((item) => item.produto),
    sem_minimo_definido: posicoes
      .filter((item) => item.minimo === null)
      .map((item) => item.produto),
    posicoes,
    patrimonio: patrimonio.map((product) => ({
      item: product.name,
      vale_hoje: product.resaleValue ?? null,
      comprado_em: product.acquiredOn ?? null,
    })),
    observacoes: [
      "O estoque só muda quando você lança entrada ou baixa: concluir um atendimento não dá baixa sozinho.",
      "Produto sem mínimo definido nunca dispara aviso de reposição.",
    ],
  };
}

/**
 * Quanto de insumo os atendimentos do período consumiram, pela receita de
 * cada serviço.
 *
 * É consumo **calculado**, não medido: a baixa automática de estoque não
 * existe (foi desligada de propósito quando a precificação entrou), então
 * `stock_movements` só tem o que foi lançado à mão. Os dois números vêm
 * separados aqui para dar para comparar.
 */
export function estimateConsumption(input: {
  orders: OrderComItens[];
  usagesByService: Record<string, ServiceProductUsage[]>;
  products: ProductItem[];
  inicio: string;
  fim: string;
}) {
  const { orders, usagesByService, products, inicio, fim } = input;
  const porProduto = new Map<string, { quantidade: number; custo: number }>();
  let atendimentos = 0;

  for (const order of orders) {
    if (order.status === "cancelada") continue;
    const dia = visitDate(order);
    if (!dia || dia < inicio || dia > fim) continue;
    atendimentos += 1;

    for (const item of order.service_order_items ?? []) {
      if (!item.service_id) continue;
      const vezes = Number(item.quantity) || 1;

      for (const usage of usagesByService[item.service_id] ?? []) {
        if (!usage.productId) continue;
        const product = products.find((p) => p.id === usage.productId);
        if (!product) continue;

        const amount = Number(usage.amount) || 0;
        if (amount <= 0) continue;

        // Líquido: `amount` são os ml gastos por serviço. O resto: quantos
        // serviços a unidade atende, então cada serviço gasta 1/amount dela.
        const quantidade = isLiquid(product) ? amount * vezes : vezes / amount;
        const custo = calculateProductUsageCost(product, usage.amount) * vezes;

        const atual = porProduto.get(product.id) ?? { quantidade: 0, custo: 0 };
        porProduto.set(product.id, {
          quantidade: atual.quantidade + quantidade,
          custo: atual.custo + custo,
        });
      }
    }
  }

  const dias = daysInPeriod(inicio, fim);
  const consumo = [...porProduto.entries()].map(([id, dados]) => {
    const product = products.find((p) => p.id === id);
    const liquido = product ? isLiquid(product) : false;
    const embalagem = product ? packageSize(product) : 0;
    const disponivel = liquido
      ? (product?.onHand ?? 0) * embalagem
      : product?.onHand ?? 0;
    const porDia = dados.quantidade / dias;

    return {
      produto: product?.name ?? "Produto removido",
      unidade: liquido ? "ml" : (product?.unitLabel ?? "unidade"),
      consumo_no_periodo: round(dados.quantidade),
      custo_no_periodo: round(dados.custo),
      consumo_por_dia: round(porDia),
      disponivel_hoje: round(disponivel),
      dias_de_estoque:
        porDia > 0 ? Math.floor(disponivel / porDia) : null,
    };
  });

  return {
    periodo: { inicio, fim, dias },
    atendimentos_considerados: atendimentos,
    custo_de_insumo_total: round(
      consumo.reduce((sum, item) => sum + item.custo_no_periodo, 0)
    ),
    custo_de_insumo_por_atendimento: atendimentos
      ? round(
          consumo.reduce((sum, item) => sum + item.custo_no_periodo, 0) / atendimentos
        )
      : 0,
    consumo: consumo.sort((a, b) => b.custo_no_periodo - a.custo_no_periodo),
    vai_faltar_antes_de_30_dias: consumo
      .filter((item) => item.dias_de_estoque !== null && item.dias_de_estoque < 30)
      .map((item) => ({ produto: item.produto, dias_de_estoque: item.dias_de_estoque }))
      .sort((a, b) => (a.dias_de_estoque ?? 0) - (b.dias_de_estoque ?? 0)),
    observacoes: [
      "Consumo calculado pela receita de cada serviço, não medido: o sistema não dá baixa automática ao concluir atendimento.",
      "Serviço sem precificação não consome nada nesta conta, mesmo tendo gasto produto de verdade.",
    ],
  };
}

export const estoqueAtualTool: AgentTool = {
  name: "estoque_atual",
  description:
    "Posição de estoque de cada insumo: quanto há, o mínimo, quem está abaixo dele ou zerado, e a lista de patrimônio com o valor de hoje.",
  input_schema: { type: "object", properties: {}, additionalProperties: false },
  async run(ctx) {
    const catalog = await loadSupabaseCatalog(ctx.supabase, ctx.workshopId);
    return summarizeStock(catalog.products);
  },
};

export const consumoDeInsumosTool: AgentTool = {
  name: "consumo_de_insumos",
  description:
    "Quanto de cada insumo os atendimentos do período consumiram, quanto isso custou por atendimento, e em quantos dias o estoque acaba nesse ritmo.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const [catalog, orders, movimentos] = await Promise.all([
      loadSupabaseCatalog(ctx.supabase, ctx.workshopId),
      fetchAllRows<OrderComItens>(() =>
        ctx.supabase
          .from("service_orders")
          .select("id, client_id, status, scheduled_date, completed_at, opened_at, service_order_items(service_id, quantity)")
          .eq("workshop_id", ctx.workshopId)
      ),
      fetchAllRows<{ kind: string; quantity: number | string; occurred_on: string }>(() =>
        ctx.supabase
          .from("stock_movements")
          .select("kind, quantity, occurred_on")
          .eq("workshop_id", ctx.workshopId)
          .gte("occurred_on", periodo.inicio)
          .lte("occurred_on", periodo.fim)
      ),
    ]);

    const porTipo = movimentos.rows.reduce<Record<string, number>>((acc, row) => {
      acc[row.kind] = (acc[row.kind] ?? 0) + 1;
      return acc;
    }, {});

    return {
      ...estimateConsumption({
        orders: orders.rows,
        usagesByService: catalog.serviceProductUsages,
        products: catalog.products,
        inicio: periodo.inicio,
        fim: periodo.fim,
      }),
      movimentos_lancados_a_mao: {
        total: movimentos.rows.length,
        por_tipo: porTipo,
      },
    };
  },
};

export const productsTools: AgentTool[] = [estoqueAtualTool, consumoDeInsumosTool];
