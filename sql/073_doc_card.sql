-- 073: aba Documentações → clicar no nome do cliente abre o card dele no Pipeline.
-- doc_card(p_id): o card ligado à documentação ou, se não houver, o do mesmo celular (mesma regra do doc_comentar).
create or replace function public.doc_card(p_id bigint)
returns bigint language plpgsql stable security definer set search_path to 'public' as $$
declare v_tel text; v_card bigint;
begin
  if not private.doc_gestor() and not private.pipe_acesso()
     and not exists (select 1 from doc_corrida where id = p_id and vendedor is not null and vendedor = private.vendedor_logado()) then
    raise exception 'Você só pode abrir as suas documentações.';
  end if;
  select right(regexp_replace(coalesce(telefone, ''), '\D', '', 'g'), 8) into v_tel from doc_corrida_detalhes where doc_id = p_id;
  select c.id into v_card from pipe_cards c
   where c.doc_id = p_id
      or (length(coalesce(v_tel, '')) = 8 and right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 8) = v_tel)
   order by (c.doc_id = p_id) desc nulls last, (c.etapa not in ('perdido', 'fechado')) desc, c.atualizado_em desc nulls last
   limit 1;
  return v_card;
end $$;
revoke all on function public.doc_card(bigint) from public, anon;
grant execute on function public.doc_card(bigint) to authenticated;
