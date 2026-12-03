-- ============================================================
-- RLS em clients e vehicles
--
-- Essas duas nasceram na 001 sem RLS: hoje quem as protege é o filtro
-- `workshop_id` no código do app. Os agentes gestores consultam cliente e
-- veículo, então é melhor fechar antes de construir mais coisa em cima.
--
-- Mesmo padrão das outras 23 tabelas (014, por exemplo): a oficina sai do
-- `profiles` do usuário logado.
--
-- `profiles` ficou de fora de propósito: é a tabela que TODAS as outras
-- políticas consultam, e mexer nela merece uma mudança separada, com teste de
-- login. Ela segue protegida só pelo app.
-- ============================================================

ALTER TABLE clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE vehicles ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  tbl TEXT;
  pol TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['clients', 'vehicles']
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

CREATE POLICY clients_select_own_workshop
  ON clients FOR SELECT TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY clients_insert_own_workshop
  ON clients FOR INSERT TO authenticated
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY clients_update_own_workshop
  ON clients FOR UPDATE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()))
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY clients_delete_own_workshop
  ON clients FOR DELETE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY vehicles_select_own_workshop
  ON vehicles FOR SELECT TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY vehicles_insert_own_workshop
  ON vehicles FOR INSERT TO authenticated
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY vehicles_update_own_workshop
  ON vehicles FOR UPDATE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()))
  WITH CHECK (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));

CREATE POLICY vehicles_delete_own_workshop
  ON vehicles FOR DELETE TO authenticated
  USING (workshop_id IN (SELECT profiles.workshop_id FROM profiles WHERE profiles.id = auth.uid()));
