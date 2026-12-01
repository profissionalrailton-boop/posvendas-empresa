-- 071: botão "✅ Aprovado" no card do Pipeline (liberado quando o card já entrou em Documentação).
-- Fica gravado na documentação ligada ao card (doc_corrida.aprovado_em) e aparece na aba Documentações.
alter table public.doc_corrida add column if not exists aprovado_em timestamptz;
alter table public.doc_corrida add column if not exists aprovado_por text;

create or replace function public.pipe_aprovar(p_card bigint, p_ligado boolean default true)
returns timestamptz language plpgsql security definer set search_path to 'public' as $$
declare c pipe_cards; v_quando timestamptz;
begin
  select * into c from pipe_cards where id = p_card;
  if not found then raise exception 'Card não encontrado.'; end if;
  if not private.pipe_acesso() and (c.vendedor is null or c.vendedor is distinct from private.pipe_vendedor()) then
    raise exception 'Você só pode aprovar os seus clientes.';
  end if;
  if c.doc_id is null or not exists (select 1 from doc_corrida where id = c.doc_id) then
    raise exception 'O botão Aprovado libera quando o card entra em Documentação.';
  end if;
  v_quando := case when coalesce(p_ligado, true) then now() end;
  update doc_corrida
     set aprovado_em = v_quando,
         aprovado_por = case when v_quando is null then null else lower(coalesce(auth.jwt() ->> 'email', '')) end
   where id = c.doc_id;
  insert into pipe_historico (card_id, de, para, detalhe)
  values (c.id, c.etapa, c.etapa, case when v_quando is null then 'Aprovação desfeita' else '✅ Aprovado' end);
  return v_quando;
end $$;
revoke all on function public.pipe_aprovar(bigint, boolean) from public, anon;
grant execute on function public.pipe_aprovar(bigint, boolean) to authenticated;
