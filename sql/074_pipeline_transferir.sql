-- 074: o vendedor envia um lead dele para outro vendedor (botão "Enviar para outro vendedor" no card).
-- Pode: a gestão (pipe_acesso) ou o vendedor dono do card. O destino precisa ter acesso ao Pipeline (pipe_liberados).
-- O card mantém a etapa; o trigger de vendedor já grava "Vendedor: X → Y" no histórico; o recado vira comentário.
-- distribuido_em = agora → o card sobe no topo da coluna e quem recebe ganha o aviso na tela (pipeline.js).
create or replace function public.pipe_transferir(p_card bigint, p_vendedor text, p_recado text default null)
returns text language plpgsql security definer set search_path = public as $$
declare r record; eu text := private.pipe_vendedor(); quem text;
begin
  select id, vendedor, etapa into r from pipe_cards where id = p_card;
  if not found then raise exception 'Card não encontrado.'; end if;
  if not (private.pipe_acesso() or (eu is not null and r.vendedor = eu)) then
    raise exception 'Você só pode enviar leads que são seus.';
  end if;
  if r.etapa = 'fechado' then raise exception 'Lead já fechado não pode ser enviado.'; end if;
  if not exists (select 1 from pipe_liberados where vendedor = p_vendedor) then
    raise exception 'Esse vendedor não tem acesso ao Pipeline.';
  end if;
  if p_vendedor is not distinct from r.vendedor then raise exception 'O lead já é desse vendedor.'; end if;

  update pipe_cards
     set vendedor = p_vendedor, atividade_em = now(), distribuido_em = clock_timestamp(),
         posicao = extract(epoch from now())
   where id = p_card;

  quem := coalesce(eu, private.nome_do_email(lower(auth.jwt() ->> 'email')), 'Gestão');
  insert into pipe_comentarios (card_id, texto, autor_nome)
  values (p_card, '🔁 Lead enviado por ' || quem || ' para ' || p_vendedor
                  || coalesce(nullif(': ' || btrim(p_recado), ': '), '.'), quem);
  return p_vendedor;
end $$;

revoke all on function public.pipe_transferir(bigint, text, text) from public, anon;
grant execute on function public.pipe_transferir(bigint, text, text) to authenticated;

-- o vendedor precisa ver a lista de colegas com acesso ao Pipeline para escolher o destino
-- (só o nome; já é visível para a gestão)
