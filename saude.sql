-- ============================================================
-- Aba "Saúde" — cache dos dados do Intervals.icu (dados de saúde)
-- Rodar no Supabase: SQL Editor → colar tudo → Run.
-- Cada usuário só enxerga as PRÓPRIAS linhas (RLS).
-- Quem grava é a Edge Function "intervals-saude" (service role).
-- ============================================================

create table if not exists public.saude_wellness (
  usuario_id    uuid        not null references auth.users(id) on delete cascade,
  dia           date        not null,
  dados         jsonb       not null,          -- linha crua devolvida pelo Intervals
  atualizado_em timestamptz not null default now(),
  primary key (usuario_id, dia)
);

create table if not exists public.saude_atividades (
  usuario_id    uuid        not null references auth.users(id) on delete cascade,
  id_ext        text        not null,          -- id da atividade no Intervals
  dia           date        not null,
  dados         jsonb       not null,          -- atividade crua
  atualizado_em timestamptz not null default now(),
  primary key (usuario_id, id_ext)
);
create index if not exists saude_atividades_dia_idx
  on public.saude_atividades (usuario_id, dia);

create table if not exists public.saude_sync (
  usuario_id   uuid primary key references auth.users(id) on delete cascade,
  ultimo_sync  timestamptz,
  janela_dias  int
);

alter table public.saude_wellness   enable row level security;
alter table public.saude_atividades enable row level security;
alter table public.saude_sync       enable row level security;

-- leitura: só o dono
drop policy if exists "saude_wellness_select"   on public.saude_wellness;
drop policy if exists "saude_atividades_select" on public.saude_atividades;
drop policy if exists "saude_sync_select"       on public.saude_sync;
create policy "saude_wellness_select"   on public.saude_wellness   for select using (auth.uid() = usuario_id);
create policy "saude_atividades_select" on public.saude_atividades for select using (auth.uid() = usuario_id);
create policy "saude_sync_select"       on public.saude_sync       for select using (auth.uid() = usuario_id);

-- o dono pode APAGAR os próprios dados (botão "Apagar meus dados de saúde")
drop policy if exists "saude_wellness_delete"   on public.saude_wellness;
drop policy if exists "saude_atividades_delete" on public.saude_atividades;
drop policy if exists "saude_sync_delete"       on public.saude_sync;
create policy "saude_wellness_delete"   on public.saude_wellness   for delete using (auth.uid() = usuario_id);
create policy "saude_atividades_delete" on public.saude_atividades for delete using (auth.uid() = usuario_id);
create policy "saude_sync_delete"       on public.saude_sync       for delete using (auth.uid() = usuario_id);

-- Sem policy de INSERT/UPDATE: o navegador não consegue gravar nada
-- (só a Edge Function, que usa a service role e ignora a RLS).
