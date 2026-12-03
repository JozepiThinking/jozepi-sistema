import { Header } from "@/components/layout/header";
import { ManagersChat, type ManagerView } from "@/components/agents/managers-chat";
import { AGENT_DEFINITIONS } from "@/lib/agents/agents";
import { hasAnthropicKey } from "@/lib/agents/anthropic";
import { loadAgentStatuses, type AgentStatus } from "@/lib/agents/status";
import { loadMessages, loadThreads } from "@/lib/agents/threads";
import { AGENT_KEYS } from "@/lib/agents/types";
import { createClient } from "@/lib/supabase/server";
import {
  DEFAULT_TIME_ZONE,
  dateKeyInTimeZone,
  isMissingTimezoneError,
  resolveTimeZone,
} from "@/lib/timezone";

/**
 * Central de Gestores.
 *
 * A página é server component: carrega a última conversa de cada gestor com a
 * sessão do usuário e entrega pronta. A conversa em si é client, porque o
 * texto chega em streaming.
 */
export default async function GestoresPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  let workshopId: string | null = null;
  if (user) {
    const { data } = await supabase
      .from("profiles")
      .select("workshop_id")
      .eq("id", user.id)
      .maybeSingle();
    workshopId = (data as { workshop_id?: string } | null)?.workshop_id ?? null;
  }

  // Os cards mostram o estado de cada área sem chamar o modelo: são as
  // mesmas ferramentas dos gestores, lidas direto. Se alguma falhar, o card
  // fica sem número em vez de derrubar a página.
  let statuses: Partial<Record<string, AgentStatus>> = {};
  if (workshopId) {
    let timeZone = DEFAULT_TIME_ZONE;
    const { data: workshop, error } = await supabase
      .from("workshops")
      .select("timezone")
      .eq("id", workshopId)
      .maybeSingle();
    if (!error) {
      timeZone = resolveTimeZone((workshop as { timezone?: string | null } | null)?.timezone);
    } else if (!isMissingTimezoneError(error)) {
      timeZone = DEFAULT_TIME_ZONE;
    }

    try {
      statuses = await loadAgentStatuses({
        supabase,
        workshopId,
        today: dateKeyInTimeZone(new Date(), timeZone),
        timeZone,
      });
    } catch {
      statuses = {};
    }
  }

  const managers: ManagerView[] = [];

  for (const key of AGENT_KEYS) {
    const agent = AGENT_DEFINITIONS[key];
    const view: ManagerView = {
      key: agent.key,
      name: agent.name,
      role: agent.role,
      watches: agent.watches,
      enabled: agent.enabled,
      tools: agent.tools.map((tool) => tool.name),
      status: statuses[agent.key] ?? null,
      threadId: null,
      messages: [],
    };

    if (agent.enabled && workshopId) {
      try {
        const [thread] = await loadThreads(supabase, workshopId, agent.key);
        if (thread) {
          view.threadId = thread.id;
          view.messages = (await loadMessages(supabase, thread.id)).map((message) => ({
            id: message.id,
            role: message.role,
            content: message.content,
            tools: message.tool_calls?.map((call) => call.nome) ?? [],
          }));
        }
      } catch {
        // Sem a migration 053 as tabelas não existem: a tela abre vazia e o
        // aviso de configuração explica o que falta.
        view.threadId = null;
        view.messages = [];
      }
    }

    managers.push(view);
  }

  return (
    <>
      <Header
        title="Central de Gestores"
        description="Converse com o gestor de cada área. Ele lê os dados reais do sistema."
      />
      <ManagersChat managers={managers} configured={hasAnthropicKey()} />
    </>
  );
}
