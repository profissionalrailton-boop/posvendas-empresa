-- 060 — Comentar no card do Pipeline pela aba Documentações. Mesmo acesso do doc_comentarios (gestão ou o vendedor
-- da documentação). Card escolhido: o ligado à documentação; senão o do mesmo telefone (ativo antes de perdido/fechado,
-- o mais recente primeiro). Nome do autor e "atividade" do card saem dos gatilhos de pipe_comentarios.
create or replace function public.doc_comentar(p_id bigint, p_texto text)
returns table (card_id bigint, card_nome text, card_vendedor text, card_etapa text, autor text, autor_nome text, texto text, em timestamptz, editado_em timestamptz)
language plpgsql security definer set search_path to 'public' as $$
declare v_tel text; v_card bigint; v_txt text := nullif(btrim(coalesce(p_texto, '')), '');
begin
  if not private.doc_gestor()
     and not exists (select 1 from doc_corrida where id = p_id and vendedor is not null and vendedor = private.vendedor_logado()) then
    raise exception 'Você só pode comentar nas suas documentações.';
  end if;
  if v_txt is null then raise exception 'Escreva o comentário.'; end if;
  if length(v_txt) > 2000 then raise exception 'Comentário muito longo (máximo 2000 letras).'; end if;
  select right(regexp_replace(coalesce(telefone, ''), '\D', '', 'g'), 8) into v_tel from doc_corrida_detalhes where doc_id = p_id;
  select c.id into v_card from pipe_cards c
   where c.doc_id = p_id
      or (length(coalesce(v_tel, '')) = 8 and right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 8) = v_tel)
   order by (c.doc_id = p_id) desc nulls last, (c.etapa not in ('perdido', 'fechado')) desc, c.atualizado_em desc nulls last
   limit 1;
  if v_card is null then raise exception 'Este cliente não tem card no Pipeline para receber o comentário.'; end if;
  insert into pipe_comentarios (card_id, texto) values (v_card, v_txt);
  return query select * from public.doc_comentarios(p_id);
end $$;
revoke all on function public.doc_comentar(bigint, text) from public, anon;
grant execute on function public.doc_comentar(bigint, text) to authenticated;
