-- 076: etapa em que o lead foi perdido + reativar perdidos (volta para o mesmo vendedor, na etapa em que foi perdido)

alter table public.pipe_cards add column if not exists perdido_etapa text;

-- preenche os que já estão perdidos com a etapa de onde saíram (último "→ perdido" do histórico)
update public.pipe_cards c
   set perdido_etapa = (select h.de from public.pipe_historico h where h.card_id = c.id and h.para = 'perdido' and h.de is distinct from 'perdido' order by h.em desc, h.id desc limit 1)
 where c.etapa in ('perdido', 'reciclagem') and c.perdido_etapa is null;

-- gatilho: ao perder, guarda a etapa anterior; ao voltar para o funil, limpa junto com o motivo
create or replace function private.pipe_cards_hist()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
begin
  new.atualizado_em := now();
  if tg_op = 'UPDATE' and (new.etapa is distinct from old.etapa or new.vendedor is distinct from old.vendedor)
     and new.posicao is not distinct from old.posicao then
    new.posicao := extract(epoch from clock_timestamp());
  end if;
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
    if new.etapa = 'perdido' then new.perdido_etapa := old.etapa; end if;
    if new.etapa not in ('perdido', 'reciclagem') then
      new.perdido_motivo := null; new.perdido_obs := null; new.perdido_em := null; new.perdido_por := null; new.perdido_etapa := null;
    end if;
    insert into pipe_historico (card_id, de, para, detalhe)
    values (new.id, old.etapa, new.etapa, case when new.etapa = 'perdido' and new.perdido_motivo is not null then 'Perdido: ' || new.perdido_motivo end);
  end if;
  if new.vendedor is distinct from old.vendedor then
    new.atividade_em := now();
    new.distribuido_em := clock_timestamp();
    insert into pipe_historico (card_id, de, para, detalhe)
    values (new.id, new.etapa, new.etapa, 'Vendedor: ' || coalesce(old.vendedor, '—') || ' → ' || coalesce(new.vendedor, '—'));
  end if;
  return new;
end $function$;

-- reativar (só a gestão): o lead perdido volta para o mesmo vendedor, na etapa em que foi perdido
-- (sem etapa registrada → Oportunidade). Vendedor que saiu do Pipeline: o lead fica perdido (use Redistribuir).
create or replace function public.pipe_reativar(p_cards bigint[])
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare c bigint; r record; v text; destino text; feitos int := 0;
begin
  if not private.pipe_acesso() then raise exception 'Sem acesso ao pipeline.'; end if;
  foreach c in array p_cards loop
    select id, vendedor, perdido_por, perdido_etapa into r from pipe_cards where id = c and etapa = 'perdido';
    if not found then continue; end if;
    v := coalesce(r.vendedor, r.perdido_por);
    if v is null or not exists (select 1 from pipe_liberados where vendedor = v) then continue; end if;
    destino := case when r.perdido_etapa in ('reciclagem', 'oportunidade', 'contato', 'agendamento', 'reuniao', 'documentacao', 'negociacao')
                    then r.perdido_etapa else 'oportunidade' end;
    update pipe_cards
       set vendedor = v, etapa = destino,
           posicao = extract(epoch from now()) + feitos,
           atividade_em = now()
     where id = c;
    update pipe_historico set detalhe = 'Reativado pela gestão'
     where id = (select max(id) from pipe_historico where card_id = c and de = 'perdido' and para = destino);
    feitos := feitos + 1;
  end loop;
  return feitos;
end $function$;

revoke all on function public.pipe_reativar(bigint[]) from public, anon;
grant execute on function public.pipe_reativar(bigint[]) to authenticated;
