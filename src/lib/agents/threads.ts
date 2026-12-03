import type { SupabaseClient } from "@supabase/supabase-js";
import type { Anthropic } from "@/lib/agents/anthropic";
import type { ToolCallRecord, TokenUsage } from "@/lib/agents/run";
import type { AgentKey } from "@/lib/agents/types";

export interface AgentThread {
  id: string;
  agent: AgentKey;
  title: string | null;
  updated_at: string;
}

export interface AgentMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tool_calls: ToolCallRecord[];
  created_at: string;
}

/**
 * Verdadeiro quando o erro é "essa tabela não existe" — ou seja, a migration
 * 053 ainda não foi aplicada. Serve para a tela dizer isso em português em
 * vez de repetir o erro do Postgres.
 */
export function isMissingAgentTablesError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /agent_(threads|messages)/.test(message) && /schema cache|does not exist|não existe/i.test(message);
}

export const MIGRATION_PENDENTE =
  "As tabelas dos gestores ainda não existem no banco: falta aplicar a migration 053_agentes_gestores.sql no SQL Editor do Supabase.";

/** Quantas mensagens do histórico vão para a API. */
const HISTORY_LIMIT = 20;

export async function loadThreads(
  supabase: SupabaseClient,
  workshopId: string,
  agent: AgentKey
): Promise<AgentThread[]> {
  const { data, error } = await supabase
    .from("agent_threads")
    .select("id, agent, title, updated_at")
    .eq("workshop_id", workshopId)
    .eq("agent", agent)
    .order("updated_at", { ascending: false })
    .limit(30);

  if (error) throw new Error(error.message);
  return (data ?? []) as AgentThread[];
}

export async function loadMessages(
  supabase: SupabaseClient,
  threadId: string
): Promise<AgentMessage[]> {
  const { data, error } = await supabase
    .from("agent_messages")
    .select("id, role, content, tool_calls, created_at")
    .eq("thread_id", threadId)
    .order("created_at", { ascending: true });

  if (error) throw new Error(error.message);
  return (data ?? []) as AgentMessage[];
}

export async function createThread(
  supabase: SupabaseClient,
  workshopId: string,
  agent: AgentKey,
  firstQuestion: string
): Promise<string> {
  const title = firstQuestion.trim().slice(0, 60) || "Nova conversa";
  const { data, error } = await supabase
    .from("agent_threads")
    .insert({ workshop_id: workshopId, agent, title })
    .select("id")
    .single();

  if (error || !data) {
    throw new Error(error?.message ?? "Não foi possível abrir a conversa.");
  }
  return (data as { id: string }).id;
}

export async function saveUserMessage(input: {
  supabase: SupabaseClient;
  workshopId: string;
  threadId: string;
  content: string;
}) {
  const { error } = await input.supabase.from("agent_messages").insert({
    workshop_id: input.workshopId,
    thread_id: input.threadId,
    role: "user",
    content: input.content,
  });
  if (error) throw new Error(error.message);
}

export async function saveAssistantMessage(input: {
  supabase: SupabaseClient;
  workshopId: string;
  threadId: string;
  content: string;
  toolCalls: ToolCallRecord[];
  model: string;
  usage: TokenUsage;
}) {
  const { error } = await input.supabase.from("agent_messages").insert({
    workshop_id: input.workshopId,
    thread_id: input.threadId,
    role: "assistant",
    content: input.content,
    tool_calls: input.toolCalls,
    model: input.model,
    input_tokens: input.usage.entrada,
    output_tokens: input.usage.saida,
  });
  if (error) throw new Error(error.message);

  await input.supabase
    .from("agent_threads")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", input.threadId);
}

/**
 * Histórico no formato da API.
 *
 * Vai só o texto das respostas, sem repetir as chamadas de ferramenta de
 * voltas anteriores: o que o gestor consultou fica guardado para auditoria,
 * mas remandar aquilo a cada pergunta encareceria a conversa sem melhorar a
 * resposta — se ele precisar do dado de novo, consulta de novo e vem fresco.
 */
export function toApiHistory(
  messages: AgentMessage[]
): Anthropic.Beta.BetaMessageParam[] {
  return messages
    .filter((message) => message.content.trim().length > 0)
    .slice(-HISTORY_LIMIT)
    .map((message) => ({
      role: message.role,
      content: message.content,
    }));
}
