import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  splitRevenueByService,
  summarizeServices,
  type OrderRow,
} from "../src/lib/agents/tools/services.ts";
import {
  breakEven,
  buildDre,
  compareDre,
} from "../src/lib/agents/tools/controladoria.ts";
import type { FinanceRow } from "../src/lib/agents/tools/finance.ts";
import {
  listStaleQuotes,
  summarizeQuotes,
  type QuoteRow,
} from "../src/lib/agents/tools/quotes.ts";
import {
  listLapsedClients,
  summarizeClients,
  type ClientOrderRow,
  type ClientRow,
} from "../src/lib/agents/tools/clients.ts";
import {
  estimateConsumption,
  summarizeStock,
} from "../src/lib/agents/tools/products.ts";
import type { ProductItem } from "../src/lib/products/catalog.ts";
import type { PricedService } from "../src/lib/agents/tools/pricing.ts";

const HOJE = "2026-12-03";

describe("receita rateada entre os serviços", () => {
  const orders: OrderRow[] = [
    {
      id: "os1",
      total_amount: 300,
      service_order_items: [
        { service_id: "s1", quantity: 1, unit_price: 200, services: { name: "Polimento", price: 200 } },
        { service_id: "s2", quantity: 1, unit_price: 100, services: { name: "Lavagem", price: 100 } },
      ],
    },
    { id: "os2", total_amount: 80, service_order_items: [] },
  ];

  it("divide pelo peso de cada item, usando o dinheiro que entrou", () => {
    // entrou 150 numa OS de 300 de tabela: cada serviço leva metade do seu peso
    const porServico = splitRevenueByService({
      orders,
      revenueByOrder: new Map([["os1", 150]]),
    });
    assert.equal(porServico.get("Polimento")?.receita, 100);
    assert.equal(porServico.get("Lavagem")?.receita, 50);
  });

  it("joga a OS sem itens num balde genérico em vez de perder a receita", () => {
    const porServico = splitRevenueByService({
      orders,
      revenueByOrder: new Map([["os2", 80]]),
    });
    assert.equal(porServico.get("Serviços")?.receita, 80);
  });

  it("ignora OS que não recebeu nada no período", () => {
    const porServico = splitRevenueByService({ orders, revenueByOrder: new Map() });
    assert.equal(porServico.size, 0);
  });
});

describe("desempenho dos serviços", () => {
  const precificados: PricedService[] = [
    { id: "s1", nome: "Polimento", preco: 200, custo: 30, margem: 170, margem_pct: 85, precificado: true, categoria: null, duracao_min: 120, ativo: true },
    { id: "s2", nome: "Lavagem", preco: 100, custo: 0, margem: 100, margem_pct: 100, precificado: false, categoria: null, duracao_min: 60, ativo: true },
    { id: "s3", nome: "Vitrificação", preco: 900, custo: 200, margem: 700, margem_pct: 77.78, precificado: true, categoria: null, duracao_min: 480, ativo: true },
  ];

  const resumo = summarizeServices({
    precificados,
    porServico: new Map([
      ["Polimento", { receita: 400, quantidade: 2 }],
      ["Lavagem", { receita: 100, quantidade: 1 }],
    ]),
    inicio: "2026-12-01",
    fim: "2026-12-31",
  });

  it("não inventa custo para serviço sem precificação", () => {
    const lavagem = resumo.mais_vendidos.find((item) => item.servico === "Lavagem");
    assert.equal(lavagem?.custo_estimado, null);
    assert.equal(lavagem?.margem_estimada, null);
    assert.deepEqual(resumo.sem_precificacao, ["Lavagem"]);
  });

  it("multiplica o custo unitário pela quantidade vendida", () => {
    const polimento = resumo.mais_vendidos.find((item) => item.servico === "Polimento");
    assert.equal(polimento?.custo_estimado, 60);
    assert.equal(polimento?.margem_estimada, 340);
  });

  it("lista o que não saiu no período", () => {
    assert.deepEqual(resumo.nao_vendidos_no_periodo, ["Vitrificação"]);
  });
});

describe("DRE e ponto de equilíbrio", () => {
  const rows: FinanceRow[] = [
    { id: "1", type: "receita", description: "", amount: 1000, payment_status: "pago", effective_date: "2026-12-02", transaction_date: "2026-12-02", due_date: null, category: null, account_id: null },
    { id: "2", type: "despesa", description: "", amount: 300, payment_status: "pago", effective_date: "2026-12-02", transaction_date: "2026-12-02", due_date: null, category: "Custo Fixo", account_id: null },
    { id: "3", type: "despesa", description: "", amount: 200, payment_status: "pago", effective_date: "2026-12-02", transaction_date: "2026-12-02", due_date: null, category: "Insumos", account_id: null },
    { id: "4", type: "despesa", description: "", amount: 5000, payment_status: "pendente", effective_date: null, transaction_date: "2026-12-02", due_date: "2026-12-20", category: "Insumos", account_id: null },
    { id: "5", type: "receita", description: "", amount: 700, payment_status: "pago", effective_date: "2026-11-15", transaction_date: "2026-11-15", due_date: null, category: null, account_id: null },
  ];

  const atual = buildDre({ rows, inicio: "2026-12-01", fim: "2026-12-31" });

  it("separa custo fixo de despesa variável", () => {
    assert.equal(atual.custo_fixo, 300);
    assert.equal(atual.despesa_variavel, 200);
    assert.equal(atual.despesa_total, 500);
  });

  it("deixa o que não foi pago fora do resultado", () => {
    assert.equal(atual.receita, 1000);
    assert.equal(atual.lucro, 500);
    assert.equal(atual.margem_pct, 50);
  });

  it("compara com o período anterior", () => {
    const anterior = buildDre({ rows, inicio: "2026-11-01", fim: "2026-11-30" });
    assert.equal(anterior.receita, 700);
    const variacao = compareDre(atual, anterior);
    assert.equal(variacao.receita_pct, 42.86);
  });

  it("não calcula equilíbrio sem margem e diz por quê", () => {
    const sem = breakEven({ custoFixoMensal: 3000, margemMediaPct: null, ticketMedio: 150 });
    assert.equal(sem.faturamento_de_equilibrio, null);
    assert.ok(sem.motivo?.includes("precificado"));
  });

  it("calcula o faturamento de equilíbrio pela margem média", () => {
    const com = breakEven({ custoFixoMensal: 3000, margemMediaPct: 50, ticketMedio: 200 });
    assert.equal(com.faturamento_de_equilibrio, 6000);
    assert.equal(com.servicos_por_mes, 30);
  });
});

describe("orçamentos", () => {
  const rows: QuoteRow[] = [
    { id: "q1", status: "convertido", total_amount: 500, valid_until: null, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-03T10:00:00Z", guest_name: null, service_order_id: "os1", clients: { name: "Ana" } },
    { id: "q2", status: "pendente", total_amount: 300, valid_until: "2026-12-01", created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-01T10:00:00Z", guest_name: null, service_order_id: null, clients: { name: "Bruno" } },
    { id: "q3", status: "pendente", total_amount: 200, valid_until: "2027-01-01", created_at: "2026-12-02T10:00:00Z", updated_at: "2026-12-02T10:00:00Z", guest_name: "Visitante", service_order_id: null, clients: null },
    { id: "q4", status: "expirado", total_amount: 900, valid_until: "2026-11-20", created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", guest_name: null, service_order_id: null, clients: { name: "Célia" } },
  ];

  it("conta a conversão só dos criados no período", () => {
    const resumo = summarizeQuotes({ rows, inicio: "2026-12-01", fim: "2026-12-31", hoje: HOJE });
    assert.equal(resumo.criados, 3);
    assert.equal(resumo.convertidos_em_os, 1);
    assert.equal(resumo.taxa_de_conversao_pct, 33.33);
    assert.equal(resumo.dias_ate_fechar_media, 2);
  });

  it("avisa que não existe status de recusado", () => {
    const resumo = summarizeQuotes({ rows, inicio: "2026-12-01", fim: "2026-12-31", hoje: HOJE });
    assert.ok(resumo.observacoes.some((obs) => obs.includes("recusado")));
  });

  it("acha o parado antigo e o de validade vencida, e deixa o recente de fora", () => {
    const parados = listStaleQuotes({ rows, hoje: HOJE, dias: 7 });
    assert.deepEqual(parados.itens.map((item) => item.id), ["q2"]);
    assert.equal(parados.itens[0].validade_vencida, true);
    assert.equal(parados.itens[0].cliente, "Bruno");
  });

  it("pega o pendente recente quando a janela é curta", () => {
    const parados = listStaleQuotes({ rows, hoje: HOJE, dias: 1 });
    assert.deepEqual(parados.itens.map((item) => item.id).sort(), ["q2", "q3"]);
  });
});

describe("clientes", () => {
  const clients: ClientRow[] = [
    { id: "c1", name: "Ana", phone: "11999", created_at: "2026-01-10T00:00:00Z" },
    { id: "c2", name: "Bruno", phone: "11888", created_at: "2026-12-02T00:00:00Z" },
    { id: "c3", name: "Célia", phone: "11777", created_at: "2025-05-01T00:00:00Z" },
  ];
  const orders: ClientOrderRow[] = [
    { id: "o1", client_id: "c1", status: "finalizada", scheduled_date: "2026-12-01", completed_at: null, opened_at: null },
    { id: "o2", client_id: "c1", status: "finalizada", scheduled_date: "2026-06-01", completed_at: null, opened_at: null },
    { id: "o3", client_id: "c2", status: "finalizada", scheduled_date: "2026-12-02", completed_at: null, opened_at: null },
    { id: "o4", client_id: "c3", status: "finalizada", scheduled_date: "2026-05-01", completed_at: null, opened_at: null },
    { id: "o5", client_id: "c1", status: "cancelada", scheduled_date: "2026-12-03", completed_at: null, opened_at: null },
  ];
  const receita = new Map([["o1", 200], ["o3", 150], ["o4", 900]]);

  it("separa quem veio pela primeira vez de quem já vinha", () => {
    const resumo = summarizeClients({
      clients, orders, revenueByOrder: receita,
      inicio: "2026-12-01", fim: "2026-12-31",
    });
    assert.equal(resumo.clientes_atendidos, 2);
    assert.equal(resumo.clientes_de_primeira_vez, 1); // Bruno
    assert.equal(resumo.clientes_recorrentes, 1); // Ana, que já veio em junho
    assert.equal(resumo.cadastros_novos, 1);
  });

  it("não deixa atendimento cancelado contar", () => {
    const resumo = summarizeClients({
      clients, orders, revenueByOrder: receita,
      inicio: "2026-12-01", fim: "2026-12-31",
    });
    assert.equal(resumo.atendimentos, 2);
    assert.equal(resumo.ticket_medio_por_atendimento, 175);
  });

  it("acha quem sumiu e ordena pelo que já trouxe", () => {
    const sumidos = listLapsedClients({
      clients, orders, revenueByOrder: receita, hoje: HOJE, dias: 90,
    });
    assert.deepEqual(sumidos.itens.map((item) => item.cliente), ["Célia"]);
    assert.equal(sumidos.itens[0].receita_no_total, 900);
    assert.equal(sumidos.itens[0].telefone, "11777");
  });
});

function produto(over: Partial<ProductItem> & { id: string; name: string }): ProductItem {
  return {
    type: "liquid",
    volumeMl: "",
    usagePerWashMl: "",
    quantity: "",
    durabilityWashes: "",
    totalCost: "0",
    ...over,
  } as ProductItem;
}

describe("estoque", () => {
  const products: ProductItem[] = [
    produto({ id: "p1", name: "Cera", kind: "liquido", onHand: 2, minOnHand: 3, packageVolumeMl: 500, totalCost: "100", unitLabel: "frasco" }),
    produto({ id: "p2", name: "Pano", kind: "utensilio", onHand: 0, minOnHand: 5, totalCost: "70" }),
    produto({ id: "p3", name: "Politriz", kind: "patrimonio", onHand: 1, resaleValue: 650, acquiredOn: "2025-02-01", totalCost: "650" }),
    produto({ id: "p4", name: "Shampoo", kind: "liquido", onHand: 10, minOnHand: null, packageVolumeMl: 1000, totalCost: "50" }),
  ];

  it("separa patrimônio do que acaba", () => {
    const resumo = summarizeStock(products);
    assert.equal(resumo.itens_em_estoque, 3);
    assert.deepEqual(resumo.patrimonio.map((item) => item.item), ["Politriz"]);
    assert.equal(resumo.patrimonio[0].vale_hoje, 650);
  });

  it("aponta abaixo do mínimo, zerado e sem mínimo", () => {
    const resumo = summarizeStock(products);
    assert.deepEqual(resumo.abaixo_do_minimo.map((item) => item.produto), ["Cera", "Pano"]);
    assert.deepEqual(resumo.zerados, ["Pano"]);
    assert.deepEqual(resumo.sem_minimo_definido, ["Shampoo"]);
  });

  it("calcula consumo por tipo e prevê quantos dias o estoque aguenta", () => {
    const consumo = estimateConsumption({
      orders: [
        { id: "o1", client_id: "c1", status: "finalizada", scheduled_date: "2026-12-01", completed_at: null, opened_at: null, service_order_items: [{ service_id: "s1", quantity: 10 }] },
      ],
      usagesByService: {
        // líquido: 50 ml por serviço. utensílio: uma unidade atende 100 serviços.
        s1: [
          { id: "u1", productId: "p1", amount: "50" },
          { id: "u2", productId: "p2", amount: "100" },
        ],
      },
      products,
      inicio: "2026-12-01",
      fim: "2026-12-10",
    });

    const cera = consumo.consumo.find((item) => item.produto === "Cera");
    assert.equal(cera?.consumo_no_periodo, 500); // 50 ml x 10 serviços
    assert.equal(cera?.unidade, "ml");
    assert.equal(cera?.disponivel_hoje, 1000); // 2 frascos de 500 ml
    assert.equal(cera?.dias_de_estoque, 20); // 50 ml/dia

    const pano = consumo.consumo.find((item) => item.produto === "Pano");
    assert.equal(pano?.consumo_no_periodo, 0.1); // 10 serviços / 100 por pano
    assert.equal(consumo.atendimentos_considerados, 1);
  });

  it("avisa que o consumo é calculado, não medido", () => {
    const consumo = estimateConsumption({
      orders: [], usagesByService: {}, products,
      inicio: "2026-12-01", fim: "2026-12-10",
    });
    assert.ok(consumo.observacoes.some((obs) => obs.includes("não dá baixa automática")));
  });
});
