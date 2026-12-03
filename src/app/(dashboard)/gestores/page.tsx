import { Header } from "@/components/layout/header";
import { ManagersChat, type ManagerView } from "@/components/agents/managers-chat";
import { AGENT_DEFINITIONS } from "@/lib/agents/agents";
import { hasAnthropicKey } from "@/lib/agents/anthropic";
import { loadMessages, loadThreads } from "@/lib/agents/threads";
import { AGENT_KEYS } from "@/lib/agents/types";
import { createClient } from "@/lib/supabase/server";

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
