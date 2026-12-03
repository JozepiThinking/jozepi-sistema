import { fetchAllRows } from "@/lib/agents/rows";
import { DATE_PROPERTY, daysInPeriod, readPeriod } from "@/lib/agents/tools/dates";
import type { AgentTool, AgentToolContext } from "@/lib/agents/types";
import { toMoneyNumber } from "@/lib/finance/types";

const ORDER_COLUMNS =
  "id, status, payment_status, scheduled_date, scheduled_end_date, scheduled_start, scheduled_end, total_amount, opened_at, completed_at, clients(name), service_order_items(services(name, duration_minutes))";

export interface AgendaRow {
  id: string;
  status: string;
  payment_status: string | null;
  scheduled_date: string | null;
  scheduled_end_date: string | null;
  scheduled_start: string | null;
  scheduled_end: string | null;
  total_amount: number | string | null;
  clients?: { name?: string | null } | { name?: string | null }[] | null;
  service_order_items?:
    | { services?: { name?: string | null; duration_minutes?: number | null } | null }[]
    | null;
}

const WEEKDAYS = [
  "domingo",
  "segunda",
  "terça",
  "quarta",
  "quinta",
  "sexta",
  "sábado",
];

function round(value: number) {
  return Math.round(value * 100) / 100;
}

function clientName(row: AgendaRow) {
  const clients = row.clients;
  if (!clients) return "";
  if (Array.isArray(clients)) return clients[0]?.name ?? "";
  return clients.name ?? "";
}

function serviceNames(row: AgendaRow) {
  return (row.service_order_items ?? [])
    .map((item) => item.services?.name)
    .filter((name): name is string => Boolean(name));
}

function plannedMinutes(row: AgendaRow) {
  const fromServices = (row.service_order_items ?? []).reduce(
    (sum, item) => sum + (item.services?.duration_minutes ?? 0),
    0
  );
  if (fromServices > 0) return fromServices;
  if (row.scheduled_start && row.scheduled_end) {
    const start = minutesFromTime(row.scheduled_start);
    const end = minutesFromTime(row.scheduled_end);
    if (start !== null && end !== null && end > start) return end - start;
  }
  return 0;
}

function minutesFromTime(value: string) {
  const [hour, minute] = value.split(":").map(Number);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return hour * 60 + minute;
}

export function weekdayOf(dateKey: string) {
  const day = new Date(`${dateKey}T00:00:00Z`).getUTCDay();
  return WEEKDAYS[day] ?? "";
}

function eachDay(inicio: string, fim: string) {
  const days: string[] = [];
  const cursor = new Date(`${inicio}T00:00:00Z`);
  const end = new Date(`${fim}T00:00:00Z`);
  while (cursor <= end) {
    days.push(cursor.toISOString().slice(0, 10));
    cursor.setUTCDate(cursor.getUTCDate() + 1);
  }
  return days;
}

/** Os dias que o agendamento ocupa: um serviço de dois dias ocupa os dois. */
function occupiedDays(row: AgendaRow) {
  if (!row.scheduled_date) return [];
  const fim = row.scheduled_end_date && row.scheduled_end_date > row.scheduled_date
    ? row.scheduled_end_date
    : row.scheduled_date;
  return eachDay(row.scheduled_date, fim);
}

export function listAppointments(input: {
  rows: AgendaRow[];
  inicio: string;
  fim: string;
}) {
  const itens = input.rows
    .filter((row) => row.scheduled_date)
    .map((row) => ({
      id: row.id,
      data: row.scheduled_date,
      dia_da_semana: weekdayOf(row.scheduled_date as string),
      termina_em: row.scheduled_end_date ?? null,
      inicio: row.scheduled_start ?? null,
      fim: row.scheduled_end ?? null,
      cliente: clientName(row),
      servicos: serviceNames(row),
      status: row.status,
      pagamento: row.payment_status,
      valor: round(toMoneyNumber(row.total_amount)),
      duracao_prevista_min: plannedMinutes(row),
    }))
    .sort((a, b) =>
      `${a.data}${a.inicio ?? ""}`.localeCompare(`${b.data}${b.inicio ?? ""}`)
    );

  const porStatus = itens.reduce<Record<string, number>>((acc, item) => {
    acc[item.status] = (acc[item.status] ?? 0) + 1;
    return acc;
  }, {});

  return {
    periodo: { inicio: input.inicio, fim: input.fim },
    quantidade: itens.length,
    por_status: porStatus,
    valor_total: round(itens.reduce((sum, item) => sum + item.valor, 0)),
    itens,
  };
}

/**
 * Ocupação por dia e por dia da semana.
 *
 * Capacidade é `workshops.agenda_capacity` — quantos atendimentos cabem num
 * dia. Cancelado não ocupa vaga. Serviço de vários dias ocupa cada dia.
 */
export function summarizeOccupancy(input: {
  rows: AgendaRow[];
  inicio: string;
  fim: string;
  capacidade: number;
}) {
  const { inicio, fim } = input;
  const capacidade = Math.max(1, input.capacidade);
  const dias = eachDay(inicio, fim);

  const ocupados = new Map<string, number>();
  const minutosPorDia = new Map<string, number>();
  let cancelados = 0;
  let concluidos = 0;

  for (const row of input.rows) {
    if (row.status === "cancelada") {
      cancelados += 1;
      continue;
    }
    if (row.status === "finalizada") concluidos += 1;

    const minutos = plannedMinutes(row);
    for (const day of occupiedDays(row)) {
      if (day < inicio || day > fim) continue;
      ocupados.set(day, (ocupados.get(day) ?? 0) + 1);
      minutosPorDia.set(day, (minutosPorDia.get(day) ?? 0) + minutos);
    }
  }

  const porDia = dias.map((dia) => {
    const agendamentos = ocupados.get(dia) ?? 0;
    return {
      dia,
      dia_da_semana: weekdayOf(dia),
      agendamentos,
      capacidade,
      ocupacao_pct: round((agendamentos / capacidade) * 100),
      horas_previstas: round((minutosPorDia.get(dia) ?? 0) / 60),
    };
  });

  const porDiaDaSemana = WEEKDAYS.map((nome) => {
    const doDia = porDia.filter((item) => item.dia_da_semana === nome);
    const agendamentos = doDia.reduce((sum, item) => sum + item.agendamentos, 0);
    return {
      dia_da_semana: nome,
      dias_no_periodo: doDia.length,
      agendamentos,
      media_por_dia: doDia.length ? round(agendamentos / doDia.length) : 0,
      ocupacao_pct: doDia.length
        ? round((agendamentos / (doDia.length * capacidade)) * 100)
        : 0,
    };
  }).filter((item) => item.dias_no_periodo > 0);

  const totalAgendamentos = porDia.reduce((sum, item) => sum + item.agendamentos, 0);
  const vazios = porDia.filter((item) => item.agendamentos === 0);

  return {
    periodo: { inicio, fim, dias: daysInPeriod(inicio, fim) },
    capacidade_por_dia: capacidade,
    agendamentos: totalAgendamentos,
    concluidos,
    cancelados,
    ocupacao_media_pct: porDia.length
      ? round((totalAgendamentos / (porDia.length * capacidade)) * 100)
      : 0,
    dias_vazios: vazios.map((item) => item.dia),
    por_dia_da_semana: porDiaDaSemana,
    por_dia: porDia,
    observacoes: [
      "Falta do cliente e cancelamento não se distinguem: o sistema tem só o status 'cancelada'.",
      "A duração é a prevista (soma da duração dos serviços, ou o intervalo agendado). O sistema não cronometra o tempo real.",
    ],
  };
}

async function loadAgendaRows(ctx: AgentToolContext, inicio: string, fim: string) {
  // O filtro pega serviço de vários dias que começou antes do período.
  return fetchAllRows<AgendaRow>(() =>
    ctx.supabase
      .from("service_orders")
      .select(ORDER_COLUMNS)
      .eq("workshop_id", ctx.workshopId)
      .not("scheduled_date", "is", null)
      .lte("scheduled_date", fim)
      .or(`scheduled_end_date.gte.${inicio},scheduled_date.gte.${inicio}`)
      .order("scheduled_date", { ascending: true })
  );
}

async function loadCapacity(ctx: AgentToolContext) {
  const { data, error } = await ctx.supabase
    .from("workshops")
    .select("agenda_capacity")
    .eq("id", ctx.workshopId)
    .maybeSingle();

  if (error) throw new Error(error.message);
  const capacity = Number((data as { agenda_capacity?: number } | null)?.agenda_capacity);
  return Number.isFinite(capacity) && capacity > 0 ? capacity : 1;
}

export const agendaPeriodoTool: AgentTool = {
  name: "agenda_periodo",
  description:
    "Agendamentos do período, com cliente, serviços, horário, status e valor. Use para 'o que tem amanhã', 'como foi a semana' e para olhar atendimento por atendimento.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const { rows, truncado } = await loadAgendaRows(ctx, periodo.inicio, periodo.fim);
    const dentro = rows.filter((row) =>
      occupiedDays(row).some((day) => day >= periodo.inicio && day <= periodo.fim)
    );

    return {
      ...listAppointments({ rows: dentro, inicio: periodo.inicio, fim: periodo.fim }),
      truncado,
    };
  },
};

export const ocupacaoAgendaTool: AgentTool = {
  name: "ocupacao_agenda",
  description:
    "Taxa de ocupação da agenda no período: por dia, por dia da semana, dias vazios, cancelamentos e horas previstas. Use para achar horário ocioso e gargalo.",
  input_schema: {
    type: "object",
    properties: { inicio: DATE_PROPERTY, fim: DATE_PROPERTY },
    required: ["inicio", "fim"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const periodo = readPeriod(input);
    if ("erro" in periodo) return periodo;

    const [{ rows }, capacidade] = await Promise.all([
      loadAgendaRows(ctx, periodo.inicio, periodo.fim),
      loadCapacity(ctx),
    ]);

    return summarizeOccupancy({
      rows,
      inicio: periodo.inicio,
      fim: periodo.fim,
      capacidade,
    });
  },
};

export const agendaTools: AgentTool[] = [agendaPeriodoTool, ocupacaoAgendaTool];
