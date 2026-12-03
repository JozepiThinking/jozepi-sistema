import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  commitmentDate,
  listDueItems,
  listEntries,
  summarizeFinance,
  type FinanceRow,
} from "../src/lib/agents/tools/finance.ts";
import {
  listAppointments,
  summarizeOccupancy,
  weekdayOf,
  type AgendaRow,
} from "../src/lib/agents/tools/agenda.ts";
import { parseDateKey, readPeriod, readPositiveInt } from "../src/lib/agents/tools/dates.ts";
import type { FinancialAccount } from "../src/lib/finance/types.ts";

const HOJE = "2026-12-03";

function lancamento(over: Partial<FinanceRow> & { id: string }): FinanceRow {
  return {
    type: "despesa",
    description: "",
    amount: 0,
    payment_status: "pendente",
    effective_date: null,
    transaction_date: "2026-12-01",
    due_date: null,
    category: null,
    account_id: "conta-1",
    ...over,
  };
}

function conta(over: Partial<FinancialAccount> = {}): FinancialAccount {
  return {
    id: "conta-1",
    workshop_id: "of-1",
    name: "Caixa",
    type: "dinheiro",
    initial_balance: 0,
    active: true,
    is_default: true,
    created_at: "",
    updated_at: "",
    ...over,
  };
}

describe("datas das ferramentas", () => {
  it("recusa data que não existe no calendário", () => {
    assert.equal(parseDateKey("2026-02-31"), null);
    assert.equal(parseDateKey("2026-13-01"), null);
    assert.equal(parseDateKey("03/12/2026"), null);
    assert.equal(parseDateKey("2026-12-03"), "2026-12-03");
  });

  it("explica o período invertido em português", () => {
    const resultado = readPeriod({ inicio: "2026-12-10", fim: "2026-12-01" });
    assert.ok("erro" in resultado && resultado.erro.includes("invertido"));
  });

  it("prende o limite entre 1 e o máximo", () => {
    assert.equal(readPositiveInt(0, 7, 180), 1);
    assert.equal(readPositiveInt(999, 7, 180), 180);
    assert.equal(readPositiveInt(undefined, 7, 180), 7);
    assert.equal(readPositiveInt("30", 7, 180), 30);
  });
});

describe("data pela qual o lançamento conta", () => {
  it("usa o pagamento quando já pago", () => {
    const row = lancamento({
      id: "a",
      payment_status: "pago",
      effective_date: "2026-11-20",
      transaction_date: "2026-10-01",
      due_date: "2026-11-15",
    });
    assert.equal(commitmentDate(row), "2026-11-20");
  });

  it("usa o vencimento enquanto não pago", () => {
    const row = lancamento({ id: "b", transaction_date: "2026-10-01", due_date: "2026-12-15" });
    assert.equal(commitmentDate(row), "2026-12-15");
  });

  it("cai na data do lançamento quando não há vencimento", () => {
    const row = lancamento({ id: "c", transaction_date: "2026-10-01" });
    assert.equal(commitmentDate(row), "2026-10-01");
  });
});

describe("resumo financeiro", () => {
  const rows: FinanceRow[] = [
    // paga dentro do período, pela data de caixa
    lancamento({
      id: "1",
      type: "receita",
      amount: 500,
      payment_status: "pago",
      effective_date: "2026-12-02",
      transaction_date: "2026-11-28",
    }),
    // paga, mas o dinheiro se moveu fora do período
    lancamento({
      id: "2",
      type: "receita",
      amount: 900,
      payment_status: "pago",
      effective_date: "2026-11-02",
      transaction_date: "2026-11-02",
    }),
    // despesa paga no período
    lancamento({
      id: "3",
      amount: 120,
      category: "Insumos",
      payment_status: "pago",
      effective_date: "2026-12-01",
      transaction_date: "2026-12-01",
    }),
    // em aberto, vence no período
    lancamento({ id: "4", amount: 300, due_date: "2026-12-20", transaction_date: "2026-12-01" }),
    // vencida em março e ainda aberta
    lancamento({ id: "5", amount: 80, due_date: "2026-03-10", transaction_date: "2026-03-01" }),
    // cancelada não entra em nada
    lancamento({
      id: "6",
      amount: 10_000,
      payment_status: "cancelado",
      effective_date: "2026-12-02",
      transaction_date: "2026-12-02",
    }),
  ];

  const resumo = summarizeFinance({
    rows,
    accounts: [conta({ initial_balance: 1000 })],
    transfers: [],
    inicio: "2026-12-01",
    fim: "2026-12-31",
    today: HOJE,
  });

  it("conta o caixa só do que se moveu no período", () => {
    assert.equal(resumo.caixa_do_periodo.recebido, 500);
    assert.equal(resumo.caixa_do_periodo.pago, 120);
    assert.equal(resumo.caixa_do_periodo.resultado, 380);
  });

  it("conta o que está em aberto pelo vencimento", () => {
    assert.equal(resumo.em_aberto.a_pagar_no_periodo, 300);
    assert.equal(resumo.em_aberto.a_pagar_vencido_total, 80);
  });

  it("não deixa lançamento cancelado entrar em nenhuma conta", () => {
    const tudo = JSON.stringify(resumo);
    assert.ok(!tudo.includes("10000"), "valor cancelado apareceu no resumo");
  });

  it("soma o saldo da conta com o que já se movimentou", () => {
    // 1000 inicial + 500 recebido + 900 recebido - 120 pago
    assert.equal(resumo.saldo_das_contas.total, 2280);
  });

  it("agrupa despesa paga por categoria", () => {
    assert.deepEqual(resumo.despesas_por_categoria, [{ categoria: "Insumos", valor: 120 }]);
  });

  it("avisa o que o sistema não guarda", () => {
    assert.ok(resumo.observacoes.some((obs) => obs.includes("forma de pagamento")));
  });
});

describe("contas a vencer", () => {
  const rows: FinanceRow[] = [
    lancamento({ id: "a", amount: 200, due_date: "2026-12-05", transaction_date: "2026-12-01" }),
    lancamento({ id: "b", amount: 400, due_date: "2027-03-01", transaction_date: "2026-12-01" }),
    lancamento({ id: "c", amount: 80, due_date: "2026-03-10", transaction_date: "2026-03-01" }),
    // sem vencimento próprio: vale a data do lançamento, que já passou
    lancamento({ id: "d", amount: 50, transaction_date: "2026-11-25" }),
    lancamento({
      id: "e",
      amount: 999,
      payment_status: "pago",
      effective_date: "2026-12-01",
      transaction_date: "2026-12-01",
    }),
  ];

  const lista = listDueItems({ rows, today: HOJE, dias: 7 });

  it("traz o que vence na janela e tudo que já venceu", () => {
    assert.deepEqual(
      lista.itens.map((item) => item.id),
      ["c", "d", "a"]
    );
  });

  it("não inventa vencimento para quem não tem e marca o caso", () => {
    const semVencimento = lista.itens.find((item) => item.id === "d");
    assert.equal(semVencimento?.vencimento, "2026-11-25");
    assert.equal(semVencimento?.sem_vencimento_proprio, true);
    assert.equal(semVencimento?.vencido, true);
  });

  it("deixa de fora o que vence longe e o que já está pago", () => {
    const ids = lista.itens.map((item) => item.id);
    assert.ok(!ids.includes("b"));
    assert.ok(!ids.includes("e"));
  });

  it("soma o vencido separado do total", () => {
    assert.equal(lista.totais.a_pagar, 330);
    assert.equal(lista.totais.a_pagar_vencido, 130);
  });
});

describe("lista de lançamentos", () => {
  const rows: FinanceRow[] = [
    lancamento({ id: "a", type: "receita", amount: 100, payment_status: "pago", effective_date: "2026-12-02", transaction_date: "2026-12-02" }),
    lancamento({ id: "b", amount: 70, due_date: "2026-12-10", transaction_date: "2026-11-01" }),
    lancamento({ id: "c", amount: 30, due_date: "2026-11-01", transaction_date: "2026-10-01" }),
  ];

  it("ordena pela data do compromisso, do mais novo para o mais velho", () => {
    const lista = listEntries({ rows, inicio: "2026-12-01", fim: "2026-12-31", limite: 30 });
    assert.deepEqual(lista.itens.map((item) => item.id), ["b", "a"]);
    assert.equal(lista.total, 170);
  });

  it("filtra por tipo e respeita o limite", () => {
    const lista = listEntries({
      rows,
      inicio: "2026-01-01",
      fim: "2026-12-31",
      tipo: "despesa",
      limite: 1,
    });
    assert.equal(lista.quantidade, 2);
    assert.equal(lista.mostrando, 1);
    assert.equal(lista.itens.length, 1);
  });
});

function agendamento(over: Partial<AgendaRow> & { id: string }): AgendaRow {
  return {
    status: "aberta",
    payment_status: "pendente",
    scheduled_date: "2026-12-03",
    scheduled_end_date: null,
    scheduled_start: "09:00",
    scheduled_end: "10:30",
    total_amount: 150,
    clients: { name: "Cliente" },
    service_order_items: [{ services: { name: "Polimento", duration_minutes: 90 } }],
    ...over,
  };
}

describe("ocupação da agenda", () => {
  const rows: AgendaRow[] = [
    agendamento({ id: "a", scheduled_date: "2026-12-03" }),
    agendamento({ id: "b", scheduled_date: "2026-12-03" }),
    agendamento({ id: "c", scheduled_date: "2026-12-04", status: "cancelada" }),
    // serviço de dois dias ocupa os dois
    agendamento({ id: "d", scheduled_date: "2026-12-05", scheduled_end_date: "2026-12-06" }),
  ];

  const resumo = summarizeOccupancy({
    rows,
    inicio: "2026-12-03",
    fim: "2026-12-06",
    capacidade: 2,
  });

  it("mede a ocupação do dia contra a capacidade", () => {
    const dia3 = resumo.por_dia.find((item) => item.dia === "2026-12-03");
    assert.equal(dia3?.agendamentos, 2);
    assert.equal(dia3?.ocupacao_pct, 100);
  });

  it("não deixa cancelado ocupar vaga", () => {
    const dia4 = resumo.por_dia.find((item) => item.dia === "2026-12-04");
    assert.equal(dia4?.agendamentos, 0);
    assert.equal(resumo.cancelados, 1);
    assert.ok(resumo.dias_vazios.includes("2026-12-04"));
  });

  it("conta o serviço de vários dias em cada dia que ele atravessa", () => {
    assert.equal(resumo.por_dia.find((item) => item.dia === "2026-12-05")?.agendamentos, 1);
    assert.equal(resumo.por_dia.find((item) => item.dia === "2026-12-06")?.agendamentos, 1);
  });

  it("agrupa por dia da semana para achar o dia ocioso", () => {
    assert.equal(weekdayOf("2026-12-03"), "quinta");
    // o de sábado é o serviço de dois dias; sexta só tinha o cancelado
    const sabado = resumo.por_dia_da_semana.find((item) => item.dia_da_semana === "sábado");
    assert.equal(sabado?.agendamentos, 1);
    const sexta = resumo.por_dia_da_semana.find((item) => item.dia_da_semana === "sexta");
    assert.equal(sexta?.agendamentos, 0);
    assert.equal(sexta?.ocupacao_pct, 0);
  });

  it("diz o que o sistema não sabe", () => {
    assert.ok(resumo.observacoes.some((obs) => obs.includes("Falta do cliente")));
  });
});

describe("lista da agenda", () => {
  it("ordena por data e hora e traz a duração prevista", () => {
    const lista = listAppointments({
      rows: [
        agendamento({ id: "tarde", scheduled_start: "14:00", scheduled_end: "15:00" }),
        agendamento({ id: "manha", scheduled_start: "08:00", scheduled_end: "09:00" }),
      ],
      inicio: "2026-12-03",
      fim: "2026-12-03",
    });

    assert.deepEqual(lista.itens.map((item) => item.id), ["manha", "tarde"]);
    assert.equal(lista.itens[0].duracao_prevista_min, 90);
    assert.equal(lista.itens[0].cliente, "Cliente");
    assert.deepEqual(lista.itens[0].servicos, ["Polimento"]);
    assert.equal(lista.valor_total, 300);
  });

  it("usa o intervalo agendado quando o serviço não tem duração", () => {
    const lista = listAppointments({
      rows: [
        agendamento({
          id: "sem-duracao",
          scheduled_start: "08:00",
          scheduled_end: "09:30",
          service_order_items: [{ services: { name: "Lavagem", duration_minutes: null } }],
        }),
      ],
      inicio: "2026-12-03",
      fim: "2026-12-03",
    });
    assert.equal(lista.itens[0].duracao_prevista_min, 90);
  });
});
