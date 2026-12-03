import { askAgent } from "@/lib/agents/run";
import type { AgentTool } from "@/lib/agents/types";
import { AGENT_KEYS, isAgentKey } from "@/lib/agents/types";

const AREAS = AGENT_KEYS.filter((key) => key !== "gerente");

/**
 * O Gerente Geral perguntando a um colega.
 *
 * As definições entram por import dinâmico de propósito: `agents.ts` monta o
 * Gerente com esta ferramenta, então importar de lá no topo fecharia um ciclo.
 * Como a busca só acontece quando a ferramenta roda, carregar na hora resolve.
 *
 * Cada chamada aqui é uma conversa inteira com outro gestor — ferramentas,
 * tokens e tudo. Por isso a descrição pede para o Gerente consultar só as
 * áreas que a pergunta exige, e não a mesa toda por via das dúvidas.
 */
export const perguntarAoGestorTool: AgentTool = {
  name: "perguntar_ao_gestor",
  description:
    "Faz uma pergunta ao gestor de uma área e devolve a resposta dele, já com os números consultados. Pergunte só às áreas que a dúvida exige: cada consulta é uma conversa inteira com o colega. Áreas: " +
    AREAS.join(", ") +
    ".",
  input_schema: {
    type: "object",
    properties: {
      area: { type: "string", enum: AREAS, description: "Qual gestor consultar." },
      pergunta: {
        type: "string",
        description:
          "A pergunta, completa e com o período, como se você estivesse falando com ele. Ele não vê a conversa com o Jozemar.",
      },
    },
    required: ["area", "pergunta"],
    additionalProperties: false,
  },
  async run(ctx, input) {
    const area = input.area;
    const pergunta = typeof input.pergunta === "string" ? input.pergunta.trim() : "";

    if (!isAgentKey(area) || area === "gerente") {
      return { erro: `Área desconhecida. Use uma destas: ${AREAS.join(", ")}.` };
    }
    if (!pergunta) {
      return { erro: "Escreva a pergunta que você quer fazer ao gestor." };
    }

    const { AGENT_DEFINITIONS } = await import("@/lib/agents/agents");
    const agent = AGENT_DEFINITIONS[area];

    if (!agent.enabled || agent.tools.length === 0) {
      return { erro: `O gestor de ${agent.name} ainda não entrou no ar.` };
    }

    const { texto, ferramentas } = await askAgent({
      agent,
      question: pergunta,
      toolContext: ctx,
      workshopName: "a oficina",
    });

    return {
      area: agent.name,
      resposta: texto,
      consultou: [...new Set(ferramentas)],
    };
  },
};

export const managerTools: AgentTool[] = [perguntarAoGestorTool];
