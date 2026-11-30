-- 054 — Pipeline: "Perdeu" não vai mais para a Reciclagem do vendedor; vai para a etapa oculta "perdido" (some do
-- quadro). A Reciclagem passa a ser a etapa onde o DONO coloca leads para follow-up (pela tela "Distribuir leads"
-- ou arrastando). Vendedor não manda card para a Reciclagem.
--   • etapa nova 'perdido' (motivo/obs/data/quem continuam nos campos perdido_*; ficam também se o dono mandar
--     o perdido para a Reciclagem, para quem for fazer o follow-up saber o motivo)
--   • pipe_redistribuir ganhou p_etapa: 'reciclagem' ou 'oportunidade' (perdidos/reciclagem sem p_etapa → oportunidade)
--   • lead perdido que volta a chamar no SDR/formulário (mesmo telefone) volta para Oportunidade, como já acontecia
--     com a Reciclagem
--   • os cards que os vendedores marcaram como perdidos desde a importação (estavam na Reciclagem deles) vão para 'perdido';
--     os leads importados da Reciclagem do Convex continuam na Reciclagem

alter table public.pipe_cards drop constraint if exists pipe_cards_etapa_check;
alter table public.pipe_cards add constraint pipe_cards_etapa_check check (etapa = any (array['perdido', 'reciclagem', 'oportunidade',
  'contato', 'agendamento', 'reuniao', 'documentacao', 'negociacao', 'fechado']));

create or replace function private.pipe_cards_hist()
returns trigger language plpgsql security definer set search_path to 'public' as $$
begin
  new.atualizado_em := now();
  if tg_op = 'INSERT' then
    insert into pipe_historico (card_id, de, para, detalhe) values (new.id, null, new.etapa, 'Card criado' || coalesce(' · ' || new.vendedor, ''));
    return new;
  end if;
  if new.etapa is distinct from old.etapa then
    -- só o dono põe card na Reciclagem (o vendedor usa "Perdeu")
    if new.etapa = 'reciclagem' and coalesce(auth.role(), '') = 'authenticated' and not private.pipe_acesso() then
      raise exception 'A Reciclagem é preenchida pela gestão. Se o lead foi perdido, use o botão “Perdeu”.';
    end if;
    new.etapa_desde := now();
    new.atividade_em := now();
    if new.etapa = 'fechado' and new.fechado_em is null then new.fechado_em := now(); end if;
    if new.etapa not in ('perdido', 'reciclagem') then new.perdido_motivo := null; new.perdido_obs := null; new.perdido_em := null; new.perdido_por := null; end if;
    insert into pipe_historico (card_id, de, para, detalhe)
    values (new.id, old.etapa, new.etapa, case when new.etapa = 'perdido' and new.perdido_motivo is not null then 'Perdido: ' || new.perdido_motivo end);
  end if;
  if new.vendedor is distinct from old.vendedor then
    new.atividade_em := now();
    insert into pipe_historico (card_id, de, para, detalhe)
    values (new.id, new.etapa, new.etapa, 'Vendedor: ' || coalesce(old.vendedor, '—') || ' → ' || coalesce(new.vendedor, '—'));
  end if;
  return new;
end $$;

drop function if exists public.pipe_redistribuir(bigint[], text[]);
create or replace function public.pipe_redistribuir(p_cards bigint[], p_vendedores text[], p_etapa text default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare i int := 0; c bigint; n int := coalesce(array_length(p_vendedores, 1), 0);
begin
  if not private.pipe_acesso() then raise exception 'Sem acesso ao pipeline.'; end if;
  if n = 0 then raise exception 'Escolha pelo menos um vendedor.'; end if;
  if p_etapa is not null and p_etapa not in ('reciclagem', 'oportunidade') then raise exception 'Etapa inválida.'; end if;
  foreach c in array p_cards loop
    update pipe_cards
       set vendedor = p_vendedores[(i % n) + 1],
           etapa = case when p_etapa is not null then p_etapa
                        when etapa in ('perdido', 'reciclagem') then 'oportunidade' else etapa end,
           posicao = case when p_etapa is not null or etapa in ('perdido', 'reciclagem') then extract(epoch from now()) + i else posicao end,
           atividade_em = now()
     where id = c and etapa <> 'fechado';
    if found then i := i + 1; end if;
  end loop;
  return i;
end $$;
revoke all on function public.pipe_redistribuir(bigint[], text[], text) from public, anon;
grant execute on function public.pipe_redistribuir(bigint[], text[], text) to authenticated;

-- lead do n8n: perdido que volta a chamar volta para Oportunidade (troca só o trecho da reabertura)
do $$
declare d text := pg_get_functiondef('public.pipe_n8n_lead'::regproc);
begin
  if position($q$etapa = case when etapa = 'reciclagem' then 'oportunidade' else etapa end$q$ in d) = 0 then
    raise exception 'pipe_n8n_lead mudou; revisar 054';
  end if;
  d := replace(d, $q$etapa = case when etapa = 'reciclagem' then 'oportunidade' else etapa end$q$,
                  $q$etapa = case when etapa in ('reciclagem', 'perdido') then 'oportunidade' else etapa end$q$);
  d := replace(d, $q$posicao = case when etapa = 'reciclagem' then extract(epoch from now()) else posicao end$q$,
                  $q$posicao = case when etapa in ('reciclagem', 'perdido') then extract(epoch from now()) else posicao end$q$);
  execute d;
end $$;

-- cards que os vendedores marcaram como perdidos (última ida para a Reciclagem feita por um login) → 'perdido'
update pipe_cards c set etapa = 'perdido'
where c.etapa = 'reciclagem'
  and (select h.por from pipe_historico h where h.card_id = c.id and h.para = 'reciclagem' and h.de is distinct from 'reciclagem'
       order by h.em desc limit 1) like '%@%';
