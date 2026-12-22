-- 085: "Cliente desistiu" na aba Documentação também marca o card do cliente no Pipeline como PERDIDO,
-- com o motivo escolhido (mesma lista do "✕ Perdeu" do Pipeline). Card achado como em doc_card (doc_id ou telefone).
create or replace function public.doc_desistiu(p_id bigint, p_motivo text, p_obs text default null)
returns bigint language plpgsql security definer set search_path to 'public' as $$
declare v_card bigint; v_motivo text := nullif(btrim(coalesce(p_motivo, '')), ''); v_obs text := nullif(btrim(coalesce(p_obs, '')), '');
begin
  if v_motivo is null then raise exception 'Escolha o motivo da desistência.'; end if;
  if length(v_motivo) > 100 or length(coalesce(v_obs, '')) > 500 then raise exception 'Motivo ou detalhe grande demais.'; end if;
  -- mesma permissão de doc_previsao (gestão ou o vendedor da documentação)
  perform public.doc_previsao(p_id, null, true);
  v_card := public.doc_card(p_id);
  if v_card is not null then
    update pipe_cards
       set etapa = 'perdido', perdido_motivo = v_motivo, perdido_obs = v_obs, perdido_em = now(), perdido_por = vendedor
     where id = v_card and etapa not in ('perdido', 'fechado');
    if not found then v_card := null; end if;
  end if;
  return v_card; -- null = não havia card aberto para marcar
end $$;
revoke all on function public.doc_desistiu(bigint, text, text) from public, anon;
grant execute on function public.doc_desistiu(bigint, text, text) to authenticated;
