-- 053 — Meus atendimentos: juntar 2 ou mais gravações feitas no sistema em uma só (ex.: a gravação parou e o
-- vendedor começou outra para o mesmo cliente). A primeira da lista fica; as partes das outras são COPIADAS pela
-- tela para a pasta dela, numeradas depois das que ela já tem (a análise junta tudo pela ordem dos nomes), e as
-- outras são apagadas. A gravação juntada volta para "incompleta" e o vendedor confirma cliente/tipo/resultado,
-- o que a manda de novo para a análise (como uma só).
--
-- Passos (a tela chama nesta ordem):
--   atd_juntar_preparar(destino, outras[])  → confere e coloca todas em "gravando" (libera copiar/apagar no storage)
--   [tela copia os arquivos das outras para a pasta do destino e apaga os das outras]
--   atd_juntar_concluir(destino, outras[], segmentos, partes, tamanho, duracao) → soma, limpa a análise antiga e apaga as outras
--   atd_juntar_cancelar(destino, outras[])  → se a cópia falhar, devolve cada uma ao estado de antes
-- Só o dono das gravações; não junta enquanto alguma está sendo analisada, sem áudio (apagado após 7 dias) ou
-- já enviada para a auditoria de fechamento.

alter table public.atendimentos_gravacoes add column if not exists status_antes_juntar text;

create or replace function public.atd_juntar_preparar(p_destino uuid, p_outras uuid[])
returns void language plpgsql security definer set search_path to 'public' as $$
declare v text := private.atd_vendedor(); g record; ids uuid[];
begin
  if v is null then raise exception 'Seu login não está ligado a um vendedor.'; end if;
  if p_outras is null or cardinality(p_outras) < 1 then raise exception 'Escolha pelo menos uma gravação para juntar.'; end if;
  if p_destino = any(p_outras) then raise exception 'A mesma gravação foi escolhida duas vezes.'; end if;
  ids := array_prepend(p_destino, p_outras);
  if (select count(distinct x) from unnest(ids) x) <> cardinality(ids) then raise exception 'Gravação repetida na lista.'; end if;
  for g in select * from atendimentos_gravacoes where id = any(ids) order by id for update loop
    if g.vendedor is distinct from v then raise exception 'Só dá para juntar gravações suas.'; end if;
    if g.status = 'processando' then raise exception 'A gravação de % está sendo analisada agora. Espere terminar (alguns minutos) e junte depois.', coalesce(g.cliente, 'sem nome'); end if;
    if g.audio_apagado_em is not null then raise exception 'O áudio da gravação de % já foi apagado (7 dias após a análise).', coalesce(g.cliente, 'sem nome'); end if;
    if g.auditoria_id is not null then raise exception 'A gravação de % já foi para a auditoria de fechamento e não pode ser juntada.', coalesce(g.cliente, 'sem nome'); end if;
    if g.partes < 1 then raise exception 'Uma das gravações não tem áudio.'; end if;
    if g.status_antes_juntar is not null and g.status = 'gravando' then continue; end if; -- tentativa anterior interrompida
    update atendimentos_gravacoes set status_antes_juntar = status, status = 'gravando', atualizado_em = now() where id = g.id;
  end loop;
  if (select count(*) from atendimentos_gravacoes where id = any(ids)) <> cardinality(ids) then raise exception 'Gravação não encontrada.'; end if;
end $$;

create or replace function public.atd_juntar_concluir(p_destino uuid, p_outras uuid[], p_segmentos int, p_partes int,
  p_tamanho bigint, p_duracao int)
returns void language plpgsql security definer set search_path to 'public' as $$
declare d public.atendimentos_gravacoes := private.atd_minha(p_destino);
begin
  if d.status <> 'gravando' or d.status_antes_juntar is null then raise exception 'Junção não foi preparada.'; end if;
  if exists (select 1 from atendimentos_gravacoes where id = any(p_outras)
             and (vendedor is distinct from d.vendedor or status <> 'gravando' or status_antes_juntar is null)) then
    raise exception 'Junção não foi preparada.';
  end if;
  update atendimentos_gravacoes set
    segmentos = p_segmentos, partes = p_partes, tamanho_bytes = p_tamanho, duracao_seg = p_duracao,
    arquivo_nome = left(concat_ws(' + ', nullif(arquivo_nome, ''),
      (select string_agg(coalesce(nullif(o.arquivo_nome, ''), o.cliente, 'gravação'), ' + ' order by array_position(p_outras, o.id))
       from atendimentos_gravacoes o where o.id = any(p_outras))), 300),
    transcricao = null, analise = null, nota = null, erro = null, analisado_em = null, tentativas = 0,
    processando_desde = null, status_antes_juntar = null, atualizado_em = now()
  where id = p_destino;
  delete from atendimentos_gravacoes where id = any(p_outras);
end $$;

create or replace function public.atd_juntar_cancelar(p_destino uuid, p_outras uuid[])
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  update atendimentos_gravacoes set status = status_antes_juntar, status_antes_juntar = null, atualizado_em = now()
  where id = any(array_prepend(p_destino, p_outras)) and vendedor = private.atd_vendedor() and status_antes_juntar is not null;
end $$;

revoke all on function public.atd_juntar_preparar(uuid, uuid[]) from public, anon;
revoke all on function public.atd_juntar_concluir(uuid, uuid[], int, int, bigint, int) from public, anon;
revoke all on function public.atd_juntar_cancelar(uuid, uuid[]) from public, anon;
grant execute on function public.atd_juntar_preparar(uuid, uuid[]) to authenticated;
grant execute on function public.atd_juntar_concluir(uuid, uuid[], int, int, bigint, int) to authenticated;
grant execute on function public.atd_juntar_cancelar(uuid, uuid[]) to authenticated;
