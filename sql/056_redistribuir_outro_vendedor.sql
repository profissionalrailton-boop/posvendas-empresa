-- 056 — Redistribuir nunca devolve o lead para o mesmo vendedor: pula quem está com o card agora e quem o perdeu
-- (perdido_por). Continua dividindo por igual entre os escolhidos. Se o único escolhido for o próprio vendedor do
-- card, o card fica como está e não conta no retorno (a tela avisa quantos ficaram de fora).
create or replace function public.pipe_redistribuir(p_cards bigint[], p_vendedores text[], p_etapa text default null)
returns integer language plpgsql security definer set search_path to 'public' as $$
declare i int := 0; feitos int := 0; c bigint; k int; idx int; v text;
  n int := coalesce(array_length(p_vendedores, 1), 0); r record;
begin
  if not private.pipe_acesso() then raise exception 'Sem acesso ao pipeline.'; end if;
  if n = 0 then raise exception 'Escolha pelo menos um vendedor.'; end if;
  if p_etapa is not null and p_etapa not in ('reciclagem', 'oportunidade') then raise exception 'Etapa inválida.'; end if;
  foreach c in array p_cards loop
    select id, vendedor, perdido_por into r from pipe_cards where id = c and etapa <> 'fechado';
    if not found then continue; end if;
    v := null;
    for k in 0 .. n - 1 loop
      idx := ((i + k) % n) + 1;
      if p_vendedores[idx] is distinct from r.vendedor and p_vendedores[idx] is distinct from r.perdido_por then
        v := p_vendedores[idx]; i := i + k + 1; exit;
      end if;
    end loop;
    if v is null then continue; end if;   -- só sobrou o próprio vendedor: não mexe
    update pipe_cards
       set vendedor = v,
           etapa = case when p_etapa is not null then p_etapa
                        when etapa in ('perdido', 'reciclagem') then 'oportunidade' else etapa end,
           posicao = case when p_etapa is not null or etapa in ('perdido', 'reciclagem') then extract(epoch from now()) + feitos else posicao end,
           atividade_em = now()
     where id = c;
    feitos := feitos + 1;
  end loop;
  return feitos;
end $$;
revoke all on function public.pipe_redistribuir(bigint[], text[], text) from public, anon;
grant execute on function public.pipe_redistribuir(bigint[], text[], text) to authenticated;
