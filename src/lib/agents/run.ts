import {
  MAX_TOKENS_POR_VOLTA,
  MAX_VOLTAS_DE_FERRAMENTA,
  agentModel,
  createAnthropicClient,
  type Anthropic,
} from "@/lib/agents/anthropic";
import { buildSystemPrompt } from "@/lib/agents/prompt";
import type { AgentDefinition, AgentToolContext } from "@/lib/agents/types";

/** O que o navegador recebe, um evento por linha. */
export type AgentEvent =
  | { tipo: "pensando" }
  | { tipo: "ferramenta"; nome: string; input: Record<string, unknown> }
  | { tipo: "texto"; delta: string }
  | {
      tipo: "fim";
      texto: string;
      ferramentas: ToolCallRecord[];
      uso: TokenUsage;
      modelo: string;
    }
  | { tipo: "erro"; mensagem: string };

export interface ToolCallRecord {
  nome: string;
  input: Record<string, unknown>;
}

export interface TokenUsage {
  entrada: number;
  saida: number;
  cache_lido: number;
}

export interface RunAgentInput {
  agent: AgentDefinition;
  /** Histórico já no formato da API, do mais antigo para o mais novo. */
  history: Anthropic.Beta.BetaMessageParam[];
  question: string;
  toolContext: AgentToolContext;
  workshopName: string;
}

function toAnthropicTools(agent: AgentDefinition): Anthropic.Beta.BetaTool[] {
  return agent.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema as Anthropic.Beta.BetaTool["input_schema"],
  }));
}

/**
 * Roda uma pergunta até o gestor responder, emitindo evento a evento.
 *
 * É um laço escrito à mão em vez do tool runner do SDK porque cada passo vai
 * para o navegador como Server-Sent Event — o Jozemar vê "consultando o
 * caixa..." enquanto espera — e porque o laço fica fora do beta.
 *
 * A ferramenta roda com a sessão do próprio usuário (`toolContext.supabase`),
 * então o RLS é que limita o que o agente alcança. O modelo nunca recebe a
 * oficina como parâmetro: não há como ele pedir dado de outra.
 */
export async function* runAgent(
  input: RunAgentInput
): AsyncGenerator<AgentEvent, void, undefined> {
  const { agent, toolContext, question } = input;

  if (agent.tools.length === 0) {
    yield {
      tipo: "erro",
      mensagem: `O gestor de ${agent.name} ainda não entrou no ar. Nesta fase respondem o Financeiro e a Agenda.`,
    };
    return;
  }

  let client: Anthropic;
  try {
    client = createAnthropicClient();
  } catch (error) {
    yield { tipo: "erro", mensagem: messageOf(error) };
    return;
  }

  const { stable, volatile } = buildSystemPrompt({
    agent,
    workshopName: input.workshopName,
    today: toolContext.today,
    timeZone: toolContext.timeZone,
  });

  const tools = toAnthropicTools(agent);
  const byName = new Map(agent.tools.map((tool) => [tool.name, tool]));

  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...input.history,
    { role: "user", content: question },
  ];

  const model = agentModel();
  const ferramentas: ToolCallRecord[] = [];
  const uso: TokenUsage = { entrada: 0, saida: 0, cache_lido: 0 };
  let texto = "";

  for (let volta = 0; volta < MAX_VOLTAS_DE_FERRAMENTA; volta += 1) {
    yield { tipo: "pensando" };

    let final: Anthropic.Beta.BetaMessage;
    try {
      const stream = client.beta.messages.stream({
        model,
        max_tokens: MAX_TOKENS_POR_VOLTA,
        // A parte estável do prompt vem primeiro e com cache: o começo é
        // igual em toda mensagem da conversa, e assim não se paga de novo.
        system: [
          { type: "text", text: stable, cache_control: { type: "ephemeral" } },
          { type: "text", text: volatile },
        ],
        tools,
        messages,
        output_config: { effort: "medium" },
        // Se um classificador recusar a pergunta, a própria chamada continua
        // num modelo de reserva em vez de devolver nada.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      for await (const event of stream) {
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta" &&
          event.delta.text
        ) {
          texto += event.delta.text;
          yield { tipo: "texto", delta: event.delta.text };
        }
      }

      final = await stream.finalMessage();
    } catch (error) {
      yield { tipo: "erro", mensagem: apiErrorMessage(error) };
      return;
    }

    uso.entrada += final.usage.input_tokens ?? 0;
    uso.saida += final.usage.output_tokens ?? 0;
    uso.cache_lido += final.usage.cache_read_input_tokens ?? 0;

    if (final.stop_reason === "refusal") {
      yield {
        tipo: "erro",
        mensagem: "A pergunta foi recusada por segurança. Tente reformular.",
      };
      return;
    }

    if (final.stop_reason === "max_tokens") {
      texto += "\n\n_(resposta cortada no limite de tamanho)_";
      yield { tipo: "texto", delta: "\n\n_(resposta cortada no limite de tamanho)_" };
      break;
    }

    if (final.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: final.content });
      continue;
    }

    if (final.stop_reason !== "tool_use") break;

    const chamadas = final.content.filter(
      (block): block is Anthropic.Beta.BetaToolUseBlock => block.type === "tool_use"
    );

    messages.push({ role: "assistant", content: final.content });

    // Todos os resultados voltam numa única mensagem: separá-los ensina o
    // modelo a parar de pedir ferramentas em paralelo.
    const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];

    for (const chamada of chamadas) {
      const entrada = (chamada.input ?? {}) as Record<string, unknown>;
      ferramentas.push({ nome: chamada.name, input: entrada });
      yield { tipo: "ferramenta", nome: chamada.name, input: entrada };

      const tool = byName.get(chamada.name);
      if (!tool) {
        resultados.push({
          type: "tool_result",
          tool_use_id: chamada.id,
          is_error: true,
          content: `Ferramenta desconhecida: ${chamada.name}.`,
        });
        continue;
      }

      try {
        const resultado = await tool.run(toolContext, entrada);
        resultados.push({
          type: "tool_result",
          tool_use_id: chamada.id,
          content: JSON.stringify(resultado),
        });
      } catch (error) {
        // O erro volta para o modelo em vez de derrubar a conversa: ele
        // explica ao Jozemar o que não deu para consultar.
        resultados.push({
          type: "tool_result",
          tool_use_id: chamada.id,
          is_error: true,
          content: `Não foi possível consultar: ${messageOf(error)}`,
        });
      }
    }

    messages.push({ role: "user", content: resultados });
  }

  yield { tipo: "fim", texto, ferramentas, uso, modelo: model };
}

function messageOf(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

/** Erro da API em português, sem vazar corpo de requisição para a tela. */
function apiErrorMessage(error: unknown) {
  const Sdk = (error as { constructor?: { name?: string } })?.constructor?.name;
  const status = (error as { status?: number })?.status;

  if (status === 401 || Sdk === "AuthenticationError") {
    return "A chave da Anthropic foi recusada. Confira ANTHROPIC_API_KEY no servidor.";
  }
  if (status === 429 || Sdk === "RateLimitError") {
    return "Limite de uso da API atingido. Tente de novo em alguns instantes.";
  }
  if (status === 400) {
    return `A API recusou a chamada: ${messageOf(error)}`;
  }
  if (status && status >= 500) {
    return "A API da Anthropic está instável agora. Tente de novo.";
  }
  return `Falha ao falar com a API: ${messageOf(error)}`;
}

/**
 * Pergunta a um gestor e espera a resposta inteira, sem streaming.
 *
 * É por aqui que o Gerente Geral consulta os outros: ele não precisa ver o
 * texto chegando, só do que o colega concluiu. O teto de voltas é menor que o
 * da conversa principal porque cada pergunta do Gerente já roda dentro de
 * outra chamada ao modelo — duas camadas, duas contas.
 */
export async function askAgent(input: {
  agent: AgentDefinition;
  question: string;
  toolContext: AgentToolContext;
  workshopName: string;
  maxVoltas?: number;
}): Promise<{ texto: string; ferramentas: string[]; uso: TokenUsage }> {
  const { agent, toolContext } = input;
  const client = createAnthropicClient();
  const { stable, volatile } = buildSystemPrompt({
    agent,
    workshopName: input.workshopName,
    today: toolContext.today,
    timeZone: toolContext.timeZone,
  });

  const byName = new Map(agent.tools.map((tool) => [tool.name, tool]));
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: input.question },
  ];
  const ferramentas: string[] = [];
  const uso: TokenUsage = { entrada: 0, saida: 0, cache_lido: 0 };
  let texto = "";

  for (let volta = 0; volta < (input.maxVoltas ?? 4); volta += 1) {
    const resposta = await client.beta.messages.create({
      model: agentModel(),
      max_tokens: MAX_TOKENS_POR_VOLTA,
      system: [
        { type: "text", text: stable, cache_control: { type: "ephemeral" } },
        { type: "text", text: volatile },
      ],
      tools: toAnthropicTools(agent),
      messages,
      output_config: { effort: "medium" },
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });

    uso.entrada += resposta.usage.input_tokens ?? 0;
    uso.saida += resposta.usage.output_tokens ?? 0;
    uso.cache_lido += resposta.usage.cache_read_input_tokens ?? 0;

    texto += resposta.content
      .filter((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")
      .map((block) => block.text)
      .join("");

    if (resposta.stop_reason !== "tool_use") break;

    messages.push({ role: "assistant", content: resposta.content });
    const resultados: Anthropic.Beta.BetaToolResultBlockParam[] = [];

    for (const bloco of resposta.content) {
      if (bloco.type !== "tool_use") continue;
      ferramentas.push(bloco.name);
      const tool = byName.get(bloco.name);
      if (!tool) {
        resultados.push({
          type: "tool_result",
          tool_use_id: bloco.id,
          is_error: true,
          content: `Ferramenta desconhecida: ${bloco.name}.`,
        });
        continue;
      }
      try {
        const dados = await tool.run(toolContext, (bloco.input ?? {}) as Record<string, unknown>);
        resultados.push({
          type: "tool_result",
          tool_use_id: bloco.id,
          content: JSON.stringify(dados),
        });
      } catch (error) {
        resultados.push({
          type: "tool_result",
          tool_use_id: bloco.id,
          is_error: true,
          content: `Não foi possível consultar: ${messageOf(error)}`,
        });
      }
    }

    messages.push({ role: "user", content: resultados });
  }

  return { texto, ferramentas, uso };
}
