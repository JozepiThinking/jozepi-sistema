import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, readPeriod, readPositiveInt } from "@/lib/agents/tools/dates";
import { loadRevenueByOrder } from "@/lib/agents/tools/orders";
import type { AgentTool, AgentToolContext } from "@/lib/agents/types";

export interface ClientRow {
  id: string;
  name: string;
  phone: string | null;
  created_at: string;
}

export interface ClientOrderRow {
  id: string;
  client_id: string | null;
  status: string;
  scheduled_date: string | null;
  completed_at: string | null;
  opened_at: string | null;
}

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function dayOf(value: string | null) {
  return value ? value.slice(0, 10) : "";
}

/** O dia em que o carro passou pela oficina. */
export function visitDate(order: ClientOrderRow) {
  return dayOf(order.completed_at) || order.scheduled_date || dayOf(order.opened_at) || "";
}

export function summarizeClients(input: {
  clients: ClientRow[];
  orders: ClientOrderRow[];
  revenueByOrder: Map<string, number>;
  inicio: string;
  fim: string;
}) {
  const { clients, orders, revenueByOrder, inicio, fim } = input;
  const porId = new Map(clients.map((client) => [client.id, client]));

  const atendimentos = orders.filter((order) => {
    if (order.status === "cancelada") return false;
    const dia = visitDate(order);
    return dia && dia >= inicio && dia <= fim;
  });

  const porCliente = new Map<string, { visitas: number; receita: number }>();
  for (const order of atendimentos) {
    if (!order.client_id) continue;
    const atual = porCliente.get(order.client_id) ?? { visitas: 0, receita: 0 };
    porCliente.set(order.client_id, {
      visitas: atual.visitas + 1,
      receita: atual.receita + (revenueByOrder.get(order.id) ?? 0),
    });
  }

  // Já tinha vindo antes do período? É o que separa novo de recorrente.
  const primeiraVisita = new Map<string, string>();
  for (const order of orders) {
    if (order.status === "cancelada" || !order.client_id) continue;
    const dia = visitDate(order);
    if (!dia) continue;
    const atual = primeiraVisita.get(order.client_id);
    if (!atual || dia < atual) primeiraVisita.set(order.client_id, dia);
  }

  const atendidos = [...porCliente.entries()].map(([id, dados]) => ({
    cliente: porId.get(id)?.name ?? "Cliente removido",
    visitas: dados.visitas,
    receita: round(dados.receita),
    primeira_vez: (primeiraVisita.get(id) ?? "") >= inicio,
  }));

  const receitaTotal = atendidos.reduce((sum, item) => sum + item.receita, 0);
  const novosCadastros = clients.filter((client) => {
    const dia = dayOf(client.created_at);
    return dia >= inicio && dia <= fim;
  });

  return {
    periodo: { inicio, fim },
    cadastros_novos: novosCadastros.length,
    clientes_atendidos: atendidos.length,
    clientes_de_primeira_vez: atendidos.filter((item) => item.primeira_vez).length,
    clientes_recorrentes: atendidos.filter((item) => !item.primeira_vez).length,
    atendimentos: atendimentos.length,
    receita_total: round(receitaTotal),
    ticket_medio_por_atendimento: atendimentos.length
      ? round(receitaTotal / atendimentos.length)
      : 0,
    ticket_medio_por_cliente: atendidos.length ? round(receitaTotal / atendidos.length) : 0,
    visitas_por_cliente: atendidos.length
      ? round(atendimentos.length / atendidos.length)
      : 0,
    melhores_clientes: [...atendidos].sort((a, b) => b.receita - a.receita).slice(0, 10),
    observacoes: [
      "O cadastro de cliente não tem data de nascimento: não dá para avisar de aniversário.",
      "Receita é a que entrou de fato por cada OS no período, não o valor de tabela.",
    ],
  };
}

/** Quem já veio e sumiu: última visita mais antiga que a janela pedida. */
export function listLapsedClients(input: {
  clients: ClientRow[];
  orders: ClientOrderRow[];
  revenueByOrder: Map<string, number>;
  hoje: string;
  dias: number;
}) {
  const { clients, orders, revenueByOrder, hoje, dias } = input;
  const limite = new Date(`${hoje}T00:00:00Z`);
  limite.setUTCDate(limite.getUTCDate() - dias);
  const corte = limite.toISOString().slice(0, 10);

  const ultima = new Map<string, { dia: string; visitas: number; receita: number }>();
  for (const order of orders) {
    if (order.status === "cancelada" || !order.client_id) continue;
    const dia = visitDate(order);
    if (!dia) continue;
    const atual = ultima.get(order.client_id);
    ultima.set(order.client_id, {
      dia: !atual || dia > atual.dia ? dia : atual.dia,
      visitas: (atual?.visitas ?? 0) + 1,
      receita: (atual?.receita ?? 0) + (revenueByOrder.get(order.id) ?? 0),
    });
  }

  const porId = new Map(clients.map((client) => [client.id, client]));
  const sumidos = [...ultima.entries()]
    .filter(([, dados]) => dados.dia < corte)
    .map(([id, dados]) => ({
      cliente: porId.get(id)?.name ?? "Cliente removido",
      telefone: porId.get(id)?.phone ?? null,
      ultima_visita: dados.dia,
      dias_sem_vir: Math.round(
        (Date.parse(`${hoje}T00:00:00Z`) - Date.parse(`${dados.dia}T00:00:00Z`)) / 86_400_000
      ),
      visitas_no_total: dados.visitas,
      receita_no_total: round(dados.receita),
    }))
    .sort((a, b) => b.receita_no_total - a.receita_no_total);

  return {
    hoje,
    sem_vir_ha_mais_de_dias: dias,
    quantidade: sumidos.length,
    receita_que_eles_ja_trouxeram: round(
      sumidos.reduce((sum, item) => sum + item.receita_no_total, 0)
    ),
    itens: sumidos.slice(0, 40),
  };
}

async function loadClientsAndOrders(ctx: AgentToolContext) {
  const [clients, orders] = await Promise.all([
    fetchAllRows<ClientRow>(() =>
      ctx.supabase
        .from("clients")
        .select("id, name, phone, created_at")
        .eq("workshop_id", ctx.workshopId)
    ),
    fetchAllRows<ClientOrderRow>(() =>
      ctx.supabase
        .from("service_orders")
        .select("id, client_id, status, scheduled_date, completed_at, opened_at")
        .eq("workshop_id", ctx.workshopId)
    ),
  ]);

  return { clients: clients.rows, orders: orders.rows };
}

export const clientesDoPeriodoTool: AgentTool = {
  name: "clientes_do_periodo",
  description:
    "Quem veio no período: cadastros novos, clientes de primeira vez, recorrentes, ticket médio, visitas por cliente e os melhores clientes por receita.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const [{ clients, orders }, revenueByOrder] = await Promise.all([
      loadClientsAndOrders(ctx),
      loadRevenueByOrder(ctx, periodo.inicio, periodo.fim),
    ]);

    return summarizeClients({
      clients,
      orders,
      revenueByOrder,
      inicio: periodo.inicio,
      fim: periodo.fim,
    });
  },
};

export const clientesInativosTool: AgentTool = {
  name: "clientes_inativos",
  description:
    "Clientes que já vieram e sumiram: há quantos dias não aparecem, quanto já trouxeram e o telefone para chamar de volta.",
  input_schema: {
    type: "object",
    properties: {
      dias: { type: "integer", description: "Sem vir há quantos dias. Padrão 90, máximo 1095." },
    },
    additionalProperties: false,
  },
  async run(ctx, input) {
    const [{ clients, orders }, revenueByOrder] = await Promise.all([
      loadClientsAndOrders(ctx),
      // Receita de sempre: aqui interessa o quanto o cliente já valeu.
      loadRevenueByOrder(ctx, "1900-01-01", ctx.today),
    ]);

    return listLapsedClients({
      clients,
      orders,
      revenueByOrder,
      hoje: ctx.today,
      dias: readPositiveInt(input.dias, 90, 1095),
    });
  },
};

export const clientsTools: AgentTool[] = [clientesDoPeriodoTool, clientesInativosTool];
