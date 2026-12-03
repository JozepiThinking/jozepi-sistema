import type { SupabaseClient } from "@supabase/supabase-js";

/** Um agente por área do negócio. A Fase 1 liga só o financeiro e a agenda. */
export type AgentKey =
  | "gerente"
  | "financeiro"
  | "controladoria"
  | "agenda"
  | "orcamentos"
  | "clientes"
  | "servicos"
  | "produtos"
  | "relatorios";

export const AGENT_KEYS: AgentKey[] = [
  "gerente",
  "financeiro",
  "controladoria",
  "agenda",
  "orcamentos",
  "clientes",
  "servicos",
  "produtos",
  "relatorios",
];

export function isAgentKey(value: unknown): value is AgentKey {
  return typeof value === "string" && (AGENT_KEYS as string[]).includes(value);
}

/**
 * O que toda ferramenta recebe. A `supabase` é a sessão do próprio usuário —
 * é o RLS que garante que o agente só vê a oficina dele, não um filtro que
 * eu poderia esquecer de escrever.
 */
export interface AgentToolContext {
  supabase: SupabaseClient;
  workshopId: string;
  /** Hoje no fuso da oficina, em AAAA-MM-DD. */
  today: string;
  timeZone: string;
}

/** O que a ferramenta devolve para o modelo, já resumido. */
export type AgentToolResult = Record<string, unknown>;

export interface AgentTool {
  name: string;
  description: string;
  input_schema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
    additionalProperties: false;
  };
  /**
   * Valida a entrada e consulta o banco. Devolver `{ erro: "..." }` é
   * resposta válida: o modelo lê e corrige a chamada.
   */
  run(ctx: AgentToolContext, input: Record<string, unknown>): Promise<AgentToolResult>;
}

export interface AgentDefinition {
  key: AgentKey;
  /** Como aparece na tela. */
  name: string;
  /** Uma linha sobre o papel. */
  role: string;
  /** O que ele acompanha, para o card e para o prompt. */
  watches: string[];
  /** Vazio enquanto o agente não entrou em produção (fases 2+). */
  tools: AgentTool[];
  /** Instruções específicas da área, somadas às regras comuns. */
  instructions: string;
  /** Liga o agente na Central. Fase 1: financeiro e agenda. */
  enabled: boolean;
}
