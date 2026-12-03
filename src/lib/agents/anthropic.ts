import Anthropic from "@anthropic-ai/sdk";

/** Análise na Central de Gestores. */
export const DEFAULT_AGENT_MODEL = "claude-opus-5-5";

/** Rotinas simples (resumo diário, alertas) — entra na Fase 4. */
export const DEFAULT_ROUTINE_MODEL = "claude-haiku-5-5";

/**
 * Teto de resposta por volta. Baixo de propósito: a resposta do gestor é
 * curta por desenho (ele lê no celular) e cada token é dinheiro. Se um dia
 * uma análise sair cortada, é esse número que sobe.
 */
export const MAX_TOKENS_POR_VOLTA = 8_000;

/** Quantas idas e voltas de ferramenta antes de desistir da pergunta. */
export const MAX_VOLTAS_DE_FERRAMENTA = 8;

export function agentModel() {
  return process.env.AGENT_MODEL?.trim() || DEFAULT_AGENT_MODEL;
}

export function routineModel() {
  return process.env.AGENT_MODEL_ROTINA?.trim() || DEFAULT_ROUTINE_MODEL;
}

export function hasAnthropicKey() {
  return Boolean(process.env.ANTHROPIC_API_KEY?.trim());
}

/**
 * Só o servidor chama isso. A chave fala com a Anthropic em nome da oficina,
 * então nunca vai para o navegador — é o mesmo cuidado da chave da Notaas.
 */
export function createAnthropicClient() {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      "ANTHROPIC_API_KEY não está configurada no servidor. Sem ela os gestores não respondem."
    );
  }
  return new Anthropic({ apiKey });
}

export type { Anthropic };
