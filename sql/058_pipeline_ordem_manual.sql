-- 058 — Ordem da coluna = posicao (maior em cima). Criar, mudar de etapa ou trocar de vendedor joga o card para o
-- topo (posicao = agora); o vendedor pode arrastar o card para cima/baixo dentro da coluna (o front grava uma posicao
-- entre os vizinhos). Comentário não mexe na ordem.

-- trigger: etapa ou vendedor mudou e ninguém mandou posicao nova → topo
do $$
declare d text := pg_get_functiondef('private.pipe_cards_hist'::regproc);
  a text := $q$  new.atualizado_em := now();$q$;
begin
  if position(a in d) = 0 then raise exception 'pipe_cards_hist mudou; revisar 058'; end if;
  d := replace(d, a, $q$  new.atualizado_em := now();
  if tg_op = 'UPDATE' and (new.etapa is distinct from old.etapa or new.vendedor is distinct from old.vendedor)
     and new.posicao is not distinct from old.posicao then
    new.posicao := extract(epoch from clock_timestamp());
  end if;$q$);
  execute d;
end $$;

-- cards de hoje: posicao = última atualização (criado, redistribuído ou mudou de etapa) — a mesma ordem que a tela já mostrava
update pipe_cards set posicao = extract(epoch from greatest(criado_em, coalesce(distribuido_em, criado_em), coalesce(etapa_desde, criado_em)));
