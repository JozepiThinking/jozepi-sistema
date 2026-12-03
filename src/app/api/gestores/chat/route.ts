import { NextResponse } from "next/server";
import { AGENT_DEFINITIONS } from "@/lib/agents/agents";
import type { Anthropic } from "@/lib/agents/anthropic";
import { runAgent, type AgentEvent } from "@/lib/agents/run";
import {
  MIGRATION_PENDENTE,
  createThread,
  isMissingAgentTablesError,
  loadMessages,
  saveAssistantMessage,
  saveUserMessage,
  toApiHistory,
} from "@/lib/agents/threads";
import { isAgentKey } from "@/lib/agents/types";
import { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_TIME_ZONE,
  dateKeyInTimeZone,
  isMissingTimezoneError,
  resolveTimeZone,
} from "@/lib/timezone";

/**
 * Conversa com um gestor.
 *
 * O navegador manda o agente, a conversa e a pergunta — nada mais. Oficina,
 * data de hoje e todo dado do negócio são lidos aqui, com a sessão do próprio
 * usuário, igual à rota da NFS-e: ninguém consegue perguntar pelos dados de
 * outra oficina mexendo na requisição.
 *
 * A resposta volta em Server-Sent Events, um JSON por linha, para a tela
 * mostrar o texto chegando e dizer qual consulta o gestor está fazendo.
 */
export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Não autenticado." }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Corpo inválido." }, { status: 400 });
  }

  const { agent: agentKey, pergunta, threadId } = (body ?? {}) as {
    agent?: unknown;
    pergunta?: unknown;
    threadId?: unknown;
  };

  if (!isAgentKey(agentKey)) {
    return NextResponse.json({ error: "Gestor desconhecido." }, { status: 400 });
  }

  const agent = AGENT_DEFINITIONS[agentKey];
  if (!agent.enabled) {
    return NextResponse.json(
      { error: `O gestor de ${agent.name} ainda não entrou no ar.` },
      { status: 400 }
    );
  }

  const question = typeof pergunta === "string" ? pergunta.trim() : "";
  if (!question) {
    return NextResponse.json({ error: "Escreva a pergunta." }, { status: 400 });
  }
  if (question.length > 4_000) {
    return NextResponse.json({ error: "Pergunta muito longa." }, { status: 400 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("workshop_id")
    .eq("id", user.id)
    .maybeSingle();

  const workshopId = (profile as { workshop_id?: string } | null)?.workshop_id;
  if (!workshopId) {
    return NextResponse.json({ error: "Oficina não encontrada." }, { status: 400 });
  }

  let timeZone = DEFAULT_TIME_ZONE;
  let workshopName = "sua oficina";

  const { data: workshop, error: workshopError } = await supabase
    .from("workshops")
    .select("name, timezone")
    .eq("id", workshopId)
    .maybeSingle();

  if (!workshopError) {
    const row = workshop as { name?: string; timezone?: string | null } | null;
    timeZone = resolveTimeZone(row?.timezone);
    workshopName = row?.name?.trim() || workshopName;
  } else if (isMissingTimezoneError(workshopError)) {
    const fallback = await supabase
      .from("workshops")
      .select("name")
      .eq("id", workshopId)
      .maybeSingle();
    workshopName = (fallback.data as { name?: string } | null)?.name?.trim() || workshopName;
  }

  const today = dateKeyInTimeZone(new Date(), timeZone);

  let thread: string;
  let history: Anthropic.Beta.BetaMessageParam[];
  try {
    if (typeof threadId === "string" && threadId) {
      thread = threadId;
      history = toApiHistory(await loadMessages(supabase, thread));
    } else {
      thread = await createThread(supabase, workshopId, agentKey, question);
      history = [];
    }
    await saveUserMessage({ supabase, workshopId, threadId: thread, content: question });
  } catch (error) {
    if (isMissingAgentTablesError(error)) {
      return NextResponse.json({ error: MIGRATION_PENDENTE }, { status: 503 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Falha ao abrir a conversa." },
      { status: 500 }
    );
  }

  const encoder = new TextEncoder();
  const send = (event: AgentEvent | { tipo: "conversa"; threadId: string }) =>
    encoder.encode(`data: ${JSON.stringify(event)}\n\n`);

  const stream = new ReadableStream({
    async start(controller) {
      controller.enqueue(send({ tipo: "conversa", threadId: thread }));

      try {
        for await (const event of runAgent({
          agent,
          history,
          question,
          workshopName,
          toolContext: { supabase, workshopId, today, timeZone },
        })) {
          controller.enqueue(send(event));

          if (event.tipo === "fim" && event.texto.trim()) {
            await saveAssistantMessage({
              supabase,
              workshopId,
              threadId: thread,
              content: event.texto,
              toolCalls: event.ferramentas,
              model: event.modelo,
              usage: event.uso,
            });
          }
        }
      } catch (error) {
        controller.enqueue(
          send({
            tipo: "erro",
            mensagem: error instanceof Error ? error.message : "Falha inesperada.",
          })
        );
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
