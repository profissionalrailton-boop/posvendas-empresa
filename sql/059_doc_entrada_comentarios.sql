-- 059 — Documentações: status "Levantando entrada" (ao lado de "Cliente desistiu") e comentários do card do Pipeline.
--   • doc_corrida.levantando_entrada: o cliente está juntando a entrada. "Cliente desistiu" e "Limpar" desligam.
--   • doc_entrada(p_id, p_ligado): mesmo controle do doc_previsao (gestão ou o vendedor da documentação)
--   • doc_comentarios(p_id): comentários dos cards do Pipeline desse cliente (card ligado à documentação ou mesmo
--     telefone), mais novos primeiro — para a gestão ou o vendedor da documentação.

alter table public.doc_corrida add column if not exists levantando_entrada boolean not null default false;

create or replace function public.doc_entrada(p_id bigint, p_ligado boolean default true)
returns void language plpgsql security definer set search_path to 'public' as $$
begin
  if not private.doc_gestor()
     and not exists (select 1 from doc_corrida where id = p_id and vendedor is not null and vendedor = private.vendedor_logado()) then
    raise exception 'Você só pode mexer nas suas documentações.';
  end if;
  update doc_corrida
     set levantando_entrada = coalesce(p_ligado, false),
         desistiu = case when coalesce(p_ligado, false) then false else desistiu end,
         previsao_em = now(),
         previsao_por = lower(coalesce(auth.jwt() ->> 'email', ''))
   where id = p_id;
  if not found then raise exception 'Documentação não encontrada.'; end if;
end $$;
revoke all on function public.doc_entrada(bigint, boolean) from public, anon;
grant execute on function public.doc_entrada(bigint, boolean) to authenticated;

-- desistiu ou limpar também desliga o "levantando entrada"
do $$
declare d text := pg_get_functiondef('public.doc_previsao'::regproc);
  a text := $q$desistiu = coalesce(p_desistiu, false),$q$;
begin
  if position(a in d) = 0 then raise exception 'doc_previsao mudou; revisar 059'; end if;
  d := replace(d, a, $q$desistiu = coalesce(p_desistiu, false),
          levantando_entrada = case when coalesce(p_desistiu, false) or p_data is null then false else levantando_entrada end,$q$);
  execute d;
end $$;

create or replace function public.doc_comentarios(p_id bigint)
returns table (card_id bigint, card_nome text, card_vendedor text, card_etapa text, autor text, autor_nome text, texto text, em timestamptz, editado_em timestamptz)
language plpgsql stable security definer set search_path to 'public' as $$
declare v_tel text;
begin
  if not private.doc_gestor()
     and not exists (select 1 from doc_corrida where id = p_id and vendedor is not null and vendedor = private.vendedor_logado()) then
    raise exception 'Você só pode ver as suas documentações.';
  end if;
  select right(regexp_replace(coalesce(telefone, ''), '\D', '', 'g'), 8) into v_tel from doc_corrida_detalhes where doc_id = p_id;
  return query
    select c.id, c.nome, c.vendedor, c.etapa, m.autor, m.autor_nome, m.texto, m.em, m.editado_em
      from pipe_cards c join pipe_comentarios m on m.card_id = c.id
     where c.doc_id = p_id
        or (length(coalesce(v_tel, '')) = 8 and right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 8) = v_tel)
     order by m.em desc;
end $$;
revoke all on function public.doc_comentarios(bigint) from public, anon;
grant execute on function public.doc_comentarios(bigint) to authenticated;
