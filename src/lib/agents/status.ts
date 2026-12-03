import { ocupacaoAgendaTool } from "@/lib/agents/tools/agenda";
import { clientesInativosTool } from "@/lib/agents/tools/clients";
import { dreTool } from "@/lib/agents/tools/controladoria";
import { resumoFinanceiroTool } from "@/lib/agents/tools/finance";
import { estoqueAtualTool } from "@/lib/agents/tools/products";
import { orcamentosParadosTool } from "@/lib/agents/tools/quotes";
import { catalogoDeServicosTool } from "@/lib/agents/tools/services";
import type { AgentKey, AgentToolContext } from "@/lib/agents/types";
import { addDaysToDateKey, monthRangeKeys } from "@/lib/timezone";

export type StatusColor = "verde" | "amarelo" | "vermelho" | "neutro";

export interface AgentStatus {
  cor: StatusColor;
  numeros: { rotulo: string; valor: string }[];
  alerta: string | null;
}

function money(value: number) {
  return value.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
  });
}

function pct(value: number | null) {
  return value === null ? "—" : `${Math.round(value)}%`;
}

/**
 * O estado de cada área para os cards da Central.
 *
 * Roda **sem modelo**: chama as mesmas ferramentas que os gestores usam e lê
 * os números direto. Um card que custasse uma chamada de API por carregamento
 * de página seria caro e lento, e a cor não precisa de julgamento — precisa de
 * um limite escrito, que dá para discutir e mudar.
 */
export async function loadAgentStatuses(
  ctx: AgentToolContext
): Promise<Partial<Record<AgentKey, AgentStatus>>> {
  const mes = monthRangeKeys(new Date(`${ctx.today}T12:00:00Z`), ctx.timeZone);
  const seteDias = { inicio: ctx.today, fim: addDaysToDateKey(ctx.today, 6) };

  const [financeiro, controladoria, agenda, orcamentos, clientes, servicos, produtos] =
    await Promise.allSettled([
      resumoFinanceiroTool.run(ctx, { inicio: mes.start, fim: mes.end }),
      dreTool.run(ctx, { inicio: mes.start, fim: mes.end }),
      ocupacaoAgendaTool.run(ctx, seteDias),
      orcamentosParadosTool.run(ctx, { dias: 7 }),
      clientesInativosTool.run(ctx, { dias: 90 }),
      catalogoDeServicosTool.run(ctx, {}),
      estoqueAtualTool.run(ctx, {}),
    ]);

  const status: Partial<Record<AgentKey, AgentStatus>> = {};
  const valor = <T>(resultado: PromiseSettledResult<T>) =>
    resultado.status === "fulfilled" ? resultado.value : null;

  const fin = valor(financeiro) as {
    caixa_do_periodo: { recebido: number; pago: number; resultado: number };
    em_aberto: { a_pagar_vencido_total: number; a_receber_vencido_total: number };
    saldo_das_contas: { total: number };
  } | null;
  if (fin) {
    const vencido = fin.em_aberto.a_pagar_vencido_total;
    status.financeiro = {
      cor: vencido > 0 ? "vermelho" : fin.caixa_do_periodo.resultado < 0 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Saldo", valor: money(fin.saldo_das_contas.total) },
        { rotulo: "Entrou no mês", valor: money(fin.caixa_do_periodo.recebido) },
        { rotulo: "Saiu no mês", valor: money(fin.caixa_do_periodo.pago) },
      ],
      alerta:
        vencido > 0
          ? `${money(vencido)} em contas vencidas`
          : fin.em_aberto.a_receber_vencido_total > 0
            ? `${money(fin.em_aberto.a_receber_vencido_total)} a receber vencido`
            : null,
    };
  }

  const dre = valor(controladoria) as {
    atual: { lucro: number; margem_pct: number | null; custo_fixo: number };
    variacao: { lucro_pct: number | null };
  } | null;
  if (dre) {
    const margem = dre.atual.margem_pct;
    status.controladoria = {
      cor: dre.atual.lucro < 0 ? "vermelho" : margem !== null && margem < 10 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Lucro do mês", valor: money(dre.atual.lucro) },
        { rotulo: "Margem", valor: pct(margem) },
        { rotulo: "Custo fixo", valor: money(dre.atual.custo_fixo) },
      ],
      alerta:
        dre.atual.lucro < 0
          ? "O mês está no vermelho"
          : dre.variacao.lucro_pct !== null && dre.variacao.lucro_pct < -20
            ? `Lucro ${Math.round(dre.variacao.lucro_pct)}% contra o período anterior`
            : null,
    };
  }

  const oc = valor(agenda) as {
    ocupacao_media_pct: number;
    agendamentos: number;
    dias_vazios: string[];
  } | null;
  if (oc) {
    status.agenda = {
      cor: oc.ocupacao_media_pct < 30 ? "vermelho" : oc.ocupacao_media_pct < 60 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Ocupação 7 dias", valor: pct(oc.ocupacao_media_pct) },
        { rotulo: "Agendamentos", valor: String(oc.agendamentos) },
        { rotulo: "Dias vazios", valor: String(oc.dias_vazios.length) },
      ],
      alerta: oc.dias_vazios.length > 0 ? `${oc.dias_vazios.length} dias sem nada marcado` : null,
    };
  }

  const parados = valor(orcamentos) as {
    quantidade: number;
    valor_parado: number;
    itens: { validade_vencida: boolean }[];
  } | null;
  if (parados) {
    const vencidos = parados.itens.filter((item) => item.validade_vencida).length;
    status.orcamentos = {
      cor: vencidos > 0 ? "vermelho" : parados.quantidade > 0 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Parados", valor: String(parados.quantidade) },
        { rotulo: "Valor parado", valor: money(parados.valor_parado) },
        { rotulo: "Validade vencida", valor: String(vencidos) },
      ],
      alerta:
        parados.quantidade > 0
          ? `${money(parados.valor_parado)} esperando um telefonema`
          : null,
    };
  }

  const sumidos = valor(clientes) as {
    quantidade: number;
    receita_que_eles_ja_trouxeram: number;
  } | null;
  if (sumidos) {
    status.clientes = {
      cor: sumidos.quantidade > 10 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Sumidos 90 dias", valor: String(sumidos.quantidade) },
        {
          rotulo: "Já trouxeram",
          valor: money(sumidos.receita_que_eles_ja_trouxeram),
        },
      ],
      alerta:
        sumidos.quantidade > 0
          ? `${sumidos.quantidade} clientes sem vir há 3 meses`
          : null,
    };
  }

  const catalogo = valor(servicos) as {
    quantidade_ativos: number;
    margem_media_pct: number | null;
    sem_precificacao: number;
  } | null;
  if (catalogo) {
    status.servicos = {
      cor: catalogo.sem_precificacao > 0 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Ativos", valor: String(catalogo.quantidade_ativos) },
        { rotulo: "Margem média", valor: pct(catalogo.margem_media_pct) },
        { rotulo: "Sem preço de custo", valor: String(catalogo.sem_precificacao) },
      ],
      alerta:
        catalogo.sem_precificacao > 0
          ? `${catalogo.sem_precificacao} serviços sem precificação`
          : null,
    };
  }

  const estoque = valor(produtos) as {
    itens_em_estoque: number;
    abaixo_do_minimo: { produto: string }[];
    zerados: string[];
  } | null;
  if (estoque) {
    status.produtos = {
      cor: estoque.zerados.length > 0 ? "vermelho" : estoque.abaixo_do_minimo.length > 0 ? "amarelo" : "verde",
      numeros: [
        { rotulo: "Itens", valor: String(estoque.itens_em_estoque) },
        { rotulo: "Abaixo do mínimo", valor: String(estoque.abaixo_do_minimo.length) },
        { rotulo: "Zerados", valor: String(estoque.zerados.length) },
      ],
      alerta:
        estoque.zerados.length > 0
          ? `${estoque.zerados.length} produtos zerados`
          : estoque.abaixo_do_minimo.length > 0
            ? `${estoque.abaixo_do_minimo.length} abaixo do mínimo`
            : null,
    };
  }

  // Relatórios não tem estado próprio: ele conta o do mês.
  if (fin) {
    status.relatorios = {
      cor: "neutro",
      numeros: [
        { rotulo: "Resultado do mês", valor: money(fin.caixa_do_periodo.resultado) },
      ],
      alerta: null,
    };
  }

  // O Gerente mostra o quanto as outras áreas estão pedindo atenção.
  const areas = Object.entries(status).filter(([key]) => key !== "relatorios");
  const vermelhos = areas.filter(([, item]) => item?.cor === "vermelho").length;
  const amarelos = areas.filter(([, item]) => item?.cor === "amarelo").length;
  status.gerente = {
    cor: vermelhos > 0 ? "vermelho" : amarelos > 0 ? "amarelo" : "verde",
    numeros: [
      { rotulo: "Áreas em alerta", valor: String(vermelhos) },
      { rotulo: "Pedindo atenção", valor: String(amarelos) },
      { rotulo: "Tranquilas", valor: String(areas.length - vermelhos - amarelos) },
    ],
    alerta:
      vermelhos > 0
        ? `${vermelhos} ${vermelhos === 1 ? "área precisa" : "áreas precisam"} de você hoje`
        : null,
  };

  return status;
}
