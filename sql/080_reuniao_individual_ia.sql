-- 080: Reunião individual › "Gerar assuntos com IA".
-- A gestão pede (reuniao_ia_pedir): o banco tira a foto dos números do período (reuniao_individual, sql/079) e cria um
-- pedido "pendente". O n8n ("Sistema Infinity - Reunião individual (IA)") é chamado pelo webhook com o id, pega o pedido
-- (reuniao_ia_pegar, só service_role), manda para a OpenAI e grava o resumo e os pontos a abordar (reuniao_ia_salvar).
-- O resultado fica guardado: ao abrir o vendedor/período de novo, aparece o último gerado.

create table if not exists public.reuniao_ia (
  id uuid primary key default gen_random_uuid(),
  vendedor text not null,
  ini date not null,
  fim date not null,
  status text not null default 'pendente' check (status in ('pendente', 'processando', 'pronta', 'erro')),
  dados jsonb not null,
  resumo text,
  pontos jsonb,
  erro text,
  criado_em timestamptz not null default now(),
  criado_por text,
  processando_desde timestamptz,
  pronta_em timestamptz
);
create index if not exists reuniao_ia_vendedor_idx on public.reuniao_ia (vendedor, ini, fim, criado_em desc);

alter table public.reuniao_ia enable row level security;
drop policy if exists "gestao le" on public.reuniao_ia;
create policy "gestao le" on public.reuniao_ia for select to authenticated using (private.doc_gestor());
revoke all on public.reuniao_ia from anon;
grant select on public.reuniao_ia to authenticated;

-- gestão pede uma análise: guarda o vendedor escolhido + a média de quem teve movimento (o que a IA precisa)
create or replace function public.reuniao_ia_pedir(p_vendedor text, p_ini date, p_fim date)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  tudo jsonb;
  eu jsonb;
  equipe jsonb;
  novo uuid;
begin
  if not private.doc_gestor() then raise exception 'sem permissão'; end if;
  tudo := public.reuniao_individual(p_ini, p_fim);
  select v into eu from jsonb_array_elements(tudo->'vendedores') v where v->>'vendedor' = p_vendedor;
  if eu is null then raise exception 'vendedor sem números no período'; end if;
  -- os outros vendedores com movimento no período (para a IA comparar)
  select coalesce(jsonb_agg(v - 'origens'), '[]'::jsonb) into equipe from jsonb_array_elements(tudo->'vendedores') v
   where v->>'vendedor' <> p_vendedor
     and ((v->'leads'->>'recebidos')::int + (v->'vendas'->>'contratos')::int + (v->'docs'->>'total')::int
          + (v->'atendimentos'->>'total')::int + (v->'reunioes'->>'marcadas')::int + (v->'perdas'->>'total')::int) > 0;
  -- não deixa acumular pedidos em sequência do mesmo vendedor/período
  if exists (select 1 from reuniao_ia where vendedor = p_vendedor and ini = p_ini and fim = p_fim
              and status in ('pendente', 'processando') and criado_em > now() - interval '5 minutes') then
    raise exception 'já existe uma análise sendo gerada para esse vendedor e período';
  end if;
  insert into reuniao_ia (vendedor, ini, fim, dados, criado_por)
  values (p_vendedor, p_ini, p_fim, jsonb_build_object('inicio', p_ini, 'fim', p_fim, 'vendedor', eu, 'equipe', equipe),
          auth.jwt()->>'email')
  returning id into novo;
  return novo;
end $$;
revoke all on function public.reuniao_ia_pedir(text, date, date) from public, anon;
grant execute on function public.reuniao_ia_pedir(text, date, date) to authenticated;

-- n8n: pega o pedido pelo id (só se ainda estiver pendente, ou travado há mais de 10 min)
create or replace function public.reuniao_ia_pegar(p_id uuid)
returns table (id uuid, vendedor text, ini date, fim date, dados jsonb)
language plpgsql security definer set search_path = public as $$
begin
  return query
  update reuniao_ia r set status = 'processando', processando_desde = now(), erro = null
   where r.id = p_id and (r.status = 'pendente' or (r.status = 'processando' and r.processando_desde < now() - interval '10 minutes'))
  returning r.id, r.vendedor, r.ini, r.fim, r.dados;
end $$;

create or replace function public.reuniao_ia_salvar(p_id uuid, p_resumo text, p_pontos jsonb)
returns void language sql security definer set search_path = public as $$
  update reuniao_ia set status = 'pronta', resumo = p_resumo, pontos = p_pontos, pronta_em = now(), erro = null where id = p_id;
$$;

create or replace function public.reuniao_ia_erro(p_id uuid, p_erro text)
returns void language sql security definer set search_path = public as $$
  update reuniao_ia set status = 'erro', erro = left(coalesce(p_erro, 'Falha ao gerar'), 500) where id = p_id;
$$;

revoke all on function public.reuniao_ia_pegar(uuid) from public, anon, authenticated;
revoke all on function public.reuniao_ia_salvar(uuid, text, jsonb) from public, anon, authenticated;
revoke all on function public.reuniao_ia_erro(uuid, text) from public, anon, authenticated;
grant execute on function public.reuniao_ia_pegar(uuid) to service_role;
grant execute on function public.reuniao_ia_salvar(uuid, text, jsonb) to service_role;
grant execute on function public.reuniao_ia_erro(uuid, text) to service_role;
