-- ============================================================
-- Agentes gestores: conversas e histórico por agente
--
-- Fase 1 usa só 'financeiro' e 'agenda', mas o CHECK já aceita os nove
-- agentes para as fases seguintes não precisarem de migration nova.
--
-- O custo do mês sai daqui: cada resposta guarda o modelo e os tokens que
-- gastou, então o painel de custo é uma soma, não uma tabela à parte.
-- ============================================================

CREATE TABLE IF NOT EXISTS agent_threads (
  id           UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workshop_id  UUID NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  agent        TEXT NOT NULL CHECK (agent IN (
                 'gerente', 'financeiro', 'controladoria', 'agenda',
                 'orcamentos', 'clientes', 'servicos', 'produtos', 'relatorios'
               )),
  title        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_messages (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  workshop_id    UUID NOT NULL REFERENCES workshops(id) ON DELETE CASCADE,
  thread_id      UUID NOT NULL REFERENCES agent_threads(id) ON DELETE CASCADE,
  role           TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content        TEXT NOT NULL DEFAULT '',
  -- O que o agente consultou para responder: [{ "tool": "...", "input": {...} }].
  -- É o que deixa a resposta auditável — sem isso não há como saber de onde
  -- veio o número.
  tool_calls     JSONB NOT NULL DEFAULT '[]'::JSONB,
  model          TEXT,
  input_tokens   INTEGER,
  output_tokens  INTEGER,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS agent_threads_workshop_agent_idx
  ON agent_threads (workshop_id, agent, updated_at DESC);

CREATE INDEX IF NOT EXISTS agent_messages_thread_idx
  ON agent_messages (thread_id, created_at);

ALTER TABLE agent_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_messages ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
  pol TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['agent_threads', 'agent_messages']
  LOOP
    FOREACH pol IN ARRAY ARRAY[
      tbl || '_select_own_workshop',
      tbl || '_insert_own_workshop',
      tbl || '_update_own_workshop',
      tbl || '_delete_own_workshop'
    ]
    LOOP
      IF EXISTS (
        SELECT 1 FROM pg_policies
        WHERE schemaname = 'public' AND tablename = tbl AND policyname = pol
      ) THEN
        EXECUTE format('DROP POLICY %I ON %I', pol, tbl);
      END IF;
    END LOOP;
  END LOOP;
END $$;

CREATE POLICY agent_threads_select_own_workshop
  ON agent_threads FOR SELECT TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_threads_insert_own_workshop
  ON agent_threads FOR INSERT TO authenticated
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_threads_update_own_workshop
  ON agent_threads FOR UPDATE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()))
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_threads_delete_own_workshop
  ON agent_threads FOR DELETE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_messages_select_own_workshop
  ON agent_messages FOR SELECT TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_messages_insert_own_workshop
  ON agent_messages FOR INSERT TO authenticated
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_messages_update_own_workshop
  ON agent_messages FOR UPDATE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()))
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY agent_messages_delete_own_workshop
  ON agent_messages FOR DELETE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));
