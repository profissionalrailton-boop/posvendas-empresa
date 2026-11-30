-- 057 — Lead redistribuído vai para o topo da coluna: guarda quando foi distribuído; a coluna ordena pelo mais
-- recente entre criado_em e distribuido_em (pipeline.js).
alter table public.pipe_cards add column if not exists distribuido_em timestamptz;

do $$
declare d text := pg_get_functiondef('public.pipe_redistribuir(bigint[], text[], text)'::regprocedure);
  a text := $q$           atividade_em = now()
     where id = c;$q$;
begin
  if position(a in d) = 0 then raise exception 'pipe_redistribuir mudou; revisar 057'; end if;
  d := replace(d, a, $q$           atividade_em = now(),
           distribuido_em = clock_timestamp()
     where id = c;$q$);
  execute d;
end $$;

-- leads já redistribuídos antes: última troca de vendedor do histórico
update pipe_cards c set distribuido_em = h.em
from (select card_id, max(em) em from pipe_historico where detalhe like 'Vendedor:%' group by card_id) h
where h.card_id = c.id and c.distribuido_em is null;

-- troca de vendedor por qualquer caminho (Distribuir ou Editar do card) também conta como redistribuição
do $$
declare d text := pg_get_functiondef('private.pipe_cards_hist'::regproc);
  a text := $q$  if new.vendedor is distinct from old.vendedor then
    new.atividade_em := now();$q$;
begin
  if position(a in d) = 0 then raise exception 'pipe_cards_hist mudou; revisar 057'; end if;
  d := replace(d, a, $q$  if new.vendedor is distinct from old.vendedor then
    new.atividade_em := now();
    new.distribuido_em := clock_timestamp();$q$);
  execute d;
end $$;
