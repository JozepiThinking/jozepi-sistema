"use client";

import { useEffect, useRef, useState } from "react";
import { ChatsCircle, Lightning, WarningCircle } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import type { AgentStatus, StatusColor } from "@/lib/agents/status";
import type { AgentKey } from "@/lib/agents/types";

export interface ManagerMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools: string[];
}

export interface ManagerView {
  key: AgentKey;
  name: string;
  role: string;
  watches: string[];
  enabled: boolean;
  tools: string[];
  status: AgentStatus | null;
  threadId: string | null;
  messages: ManagerMessage[];
}

/** Como a tela chama cada ferramenta enquanto o gestor consulta. */
const TOOL_LABEL: Record<string, string> = {
  resumo_financeiro: "consultando o caixa",
  contas_a_vencer: "olhando o que vence",
  lancamentos: "lendo os lançamentos",
  agenda_periodo: "abrindo a agenda",
  ocupacao_agenda: "medindo a ocupação",
  dre_do_periodo: "fechando o resultado",
  ponto_de_equilibrio: "calculando o equilíbrio",
  orcamentos_do_periodo: "revendo os orçamentos",
  orcamentos_parados: "procurando orçamento parado",
  clientes_do_periodo: "olhando os clientes",
  clientes_inativos: "procurando quem sumiu",
  desempenho_dos_servicos: "medindo os serviços",
  catalogo_de_servicos: "abrindo a tabela de serviços",
  estoque_atual: "conferindo o estoque",
  consumo_de_insumos: "medindo o consumo",
  perguntar_ao_gestor: "consultando outro gestor",
};

const COR_DO_PONTO: Record<StatusColor, string> = {
  verde: "bg-success",
  amarelo: "bg-warning",
  vermelho: "bg-danger",
  neutro: "bg-muted",
};

const COR_DO_ALERTA: Record<StatusColor, string> = {
  verde: "text-muted",
  amarelo: "text-warning",
  vermelho: "text-danger",
  neutro: "text-muted",
};

function toolLabel(name: string) {
  return TOOL_LABEL[name] ?? `consultando ${name.replace(/_/g, " ")}`;
}

/**
 * Markdown mínimo: negrito, lista e parágrafo. É de propósito que não haja
 * mais que isso — o prompt do gestor pede exatamente esse formato, então o
 * que ele escreve é o que esta função sabe desenhar.
 */
function renderRich(text: string) {
  return text.split(/\n{2,}/).map((paragraph, index) => {
    const lines = paragraph.split("\n");
    const isList = lines.every((line) => /^\s*[-*]\s+/.test(line)) && lines.length > 0;

    if (isList) {
      return (
        <ul key={index} className="list-disc space-y-1 pl-5">
          {lines.map((line, i) => (
            <li key={i}>{renderBold(line.replace(/^\s*[-*]\s+/, ""))}</li>
          ))}
        </ul>
      );
    }

    return (
      <p key={index} className="whitespace-pre-wrap">
        {renderBold(paragraph)}
      </p>
    );
  });
}

function renderBold(text: string) {
  return text.split(/(\*\*[^*]+\*\*)/g).map((part, index) =>
    part.startsWith("**") && part.endsWith("**") ? (
      <strong key={index} className="font-bold text-foreground">
        {part.slice(2, -2)}
      </strong>
    ) : (
      <span key={index}>{part}</span>
    )
  );
}

export function ManagersChat({
  managers,
  configured,
}: {
  managers: ManagerView[];
  configured: boolean;
}) {
  const firstEnabled = managers.find((manager) => manager.enabled)?.key;
  const [selected, setSelected] = useState<AgentKey | undefined>(firstEnabled);
  const [state, setState] = useState<Record<string, ManagerView>>(() =>
    Object.fromEntries(managers.map((manager) => [manager.key, manager]))
  );
  const [pergunta, setPergunta] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [parcial, setParcial] = useState("");
  const [passo, setPasso] = useState<string | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const fimDaLista = useRef<HTMLDivElement>(null);

  const atual = selected ? state[selected] : undefined;

  useEffect(() => {
    fimDaLista.current?.scrollIntoView({ block: "end" });
  }, [parcial, passo, atual?.messages.length]);

  async function enviar() {
    const texto = pergunta.trim();
    if (!texto || !atual || streaming) return;

    setErro(null);
    setPergunta("");
    setStreaming(true);
    setPasso("pensando");
    setParcial("");

    const pergunta_local: ManagerMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      content: texto,
      tools: [],
    };
    setState((prev) => ({
      ...prev,
      [atual.key]: { ...prev[atual.key], messages: [...prev[atual.key].messages, pergunta_local] },
    }));

    try {
      const response = await fetch("/api/gestores/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          agent: atual.key,
          pergunta: texto,
          threadId: atual.threadId,
        }),
      });

      if (!response.ok || !response.body) {
        const payload = await response.json().catch(() => null);
        throw new Error(payload?.error ?? "Não foi possível falar com o gestor.");
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let resposta = "";
      const usadas: string[] = [];

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const blocos = buffer.split("\n\n");
        buffer = blocos.pop() ?? "";

        for (const bloco of blocos) {
          const linha = bloco.replace(/^data: /, "").trim();
          if (!linha) continue;

          const evento = JSON.parse(linha);

          if (evento.tipo === "conversa") {
            setState((prev) => ({
              ...prev,
              [atual.key]: { ...prev[atual.key], threadId: evento.threadId },
            }));
          } else if (evento.tipo === "pensando") {
            setPasso("pensando");
          } else if (evento.tipo === "ferramenta") {
            usadas.push(evento.nome);
            setPasso(toolLabel(evento.nome));
          } else if (evento.tipo === "texto") {
            resposta += evento.delta;
            setPasso(null);
            setParcial(resposta);
          } else if (evento.tipo === "erro") {
            throw new Error(evento.mensagem);
          } else if (evento.tipo === "fim") {
            const final: ManagerMessage = {
              id: `resp-${Date.now()}`,
              role: "assistant",
              content: evento.texto || resposta,
              tools: usadas,
            };
            setState((prev) => ({
              ...prev,
              [atual.key]: {
                ...prev[atual.key],
                messages: [...prev[atual.key].messages, final],
              },
            }));
            setParcial("");
          }
        }
      }
    } catch (error) {
      setErro(error instanceof Error ? error.message : "Falha inesperada.");
      setParcial("");
    } finally {
      setStreaming(false);
      setPasso(null);
    }
  }

  function novaConversa() {
    if (!atual || streaming) return;
    setState((prev) => ({
      ...prev,
      [atual.key]: { ...prev[atual.key], threadId: null, messages: [] },
    }));
    setErro(null);
    setParcial("");
  }

  return (
    <div className="space-y-6">
      {!configured && (
        <p className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm text-foreground">
          <WarningCircle size={18} weight="fill" className="mt-0.5 shrink-0 text-warning" aria-hidden />
          <span>
            Falta a <strong>ANTHROPIC_API_KEY</strong> no servidor. Até ela entrar, os
            gestores não respondem — o resto do sistema segue normal.
          </span>
        </p>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-5">
        {managers.map((manager) => {
          const ativo = manager.key === selected;
          return (
            <button
              key={manager.key}
              type="button"
              onClick={() => manager.enabled && setSelected(manager.key)}
              disabled={!manager.enabled}
              aria-pressed={ativo}
              className={`rounded-lg border p-3 text-left transition-all ${
                ativo
                  ? "border-primary bg-card shadow-card"
                  : "border-border bg-card shadow-card hover:border-primary/40"
              } ${manager.enabled ? "" : "cursor-not-allowed opacity-55"}`}
            >
              <div className="flex items-center justify-between gap-1.5">
                <p className="truncate text-sm font-bold text-foreground">{manager.name}</p>
                {manager.status ? (
                  <span
                    className={`h-2 w-2 shrink-0 rounded-full ${COR_DO_PONTO[manager.status.cor]}`}
                    aria-hidden
                  />
                ) : manager.enabled ? (
                  <Lightning size={13} weight="fill" className="shrink-0 text-premium" aria-hidden />
                ) : null}
              </div>

              {manager.status ? (
                <>
                  <dl className="mt-2 space-y-0.5">
                    {manager.status.numeros.map((numero) => (
                      <div key={numero.rotulo} className="flex items-baseline justify-between gap-2">
                        <dt className="truncate text-[10px] text-muted">{numero.rotulo}</dt>
                        <dd className="shrink-0 text-[11px] font-bold tabular-nums text-foreground">
                          {numero.valor}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  {manager.status.alerta && (
                    <p
                      className={`mt-1.5 line-clamp-2 text-[10px] font-semibold leading-snug ${COR_DO_ALERTA[manager.status.cor]}`}
                    >
                      {manager.status.alerta}
                    </p>
                  )}
                </>
              ) : (
                <p className="mt-1 line-clamp-2 text-[11px] leading-snug text-muted">
                  {manager.role}
                </p>
              )}

              {!manager.enabled && (
                // Sem cadeado: não é trava de pagamento, é código que ainda
                // não escrevi. O cadeado fazia parecer que faltava crédito.
                <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                  Ainda não construído
                </p>
              )}
            </button>
          );
        })}
      </div>

      {atual && (
        <section className="rounded-lg border border-border bg-card shadow-card">
          <div className="flex flex-col gap-3 border-b border-border p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <h2 className="section-title">{atual.name}</h2>
              <p className="mt-0.5 text-sm text-muted">{atual.watches.join(" · ")}</p>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={novaConversa}
              disabled={streaming || (!atual.threadId && atual.messages.length === 0)}
              className="h-9 min-h-0 shrink-0 px-3 py-0 text-xs"
            >
              Nova conversa
            </Button>
          </div>

          <div className="max-h-[52vh] space-y-4 overflow-y-auto p-4">
            {atual.messages.length === 0 && !parcial && !passo && (
              <div className="py-6 text-center">
                <span className="icon-chip mx-auto mb-3 h-11 w-11">
                  <ChatsCircle size={20} weight="light" aria-hidden />
                </span>
                <p className="text-sm font-semibold text-foreground">
                  Pergunte como está a área
                </p>
                <p className="mx-auto mt-1 max-w-sm text-xs text-muted">
                  Ele consulta os dados reais antes de responder, e termina dizendo o que
                  está bom, o que preocupa e o que fazer agora.
                </p>
              </div>
            )}

            {atual.messages.map((message) => (
              <div
                key={message.id}
                className={message.role === "user" ? "flex justify-end" : ""}
              >
                {message.role === "user" ? (
                  <p className="max-w-[85%] rounded-lg rounded-br-sm bg-primary px-3 py-2 text-sm text-white">
                    {message.content}
                  </p>
                ) : (
                  <div className="max-w-[92%] space-y-2 text-sm leading-relaxed text-foreground">
                    {message.tools.length > 0 && (
                      <p className="flex flex-wrap gap-1.5">
                        {[...new Set(message.tools)].map((tool) => (
                          <span
                            key={tool}
                            className="rounded-full bg-background px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted"
                          >
                            {toolLabel(tool)}
                          </span>
                        ))}
                      </p>
                    )}
                    <div className="space-y-2">{renderRich(message.content)}</div>
                  </div>
                )}
              </div>
            ))}

            {parcial && (
              <div className="max-w-[92%] space-y-2 text-sm leading-relaxed text-foreground">
                {renderRich(parcial)}
              </div>
            )}

            {passo && (
              <p className="flex items-center gap-2 text-xs font-semibold text-muted">
                <span className="h-3 w-3 animate-spin rounded-full border-2 border-premium border-t-transparent" />
                {passo === "pensando" ? "Pensando..." : `${passo}...`}
              </p>
            )}

            {erro && (
              <p className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">
                {erro}
              </p>
            )}

            <div ref={fimDaLista} />
          </div>

          <div className="flex items-end gap-2 border-t border-border p-3">
            <textarea
              value={pergunta}
              onChange={(event) => setPergunta(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  void enviar();
                }
              }}
              rows={2}
              placeholder={`Pergunte ao gestor de ${atual.name.toLowerCase()}...`}
              disabled={streaming}
              className="min-h-11 flex-1 resize-none rounded-md border border-border bg-background px-3 py-2.5 text-base text-foreground placeholder:text-muted focus:border-primary focus:outline-none disabled:opacity-60 sm:text-sm"
            />
            <Button
              type="button"
              onClick={() => void enviar()}
              disabled={!pergunta.trim() || streaming}
              className="h-11 min-h-0 shrink-0 px-4 py-0"
            >
              Enviar
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
