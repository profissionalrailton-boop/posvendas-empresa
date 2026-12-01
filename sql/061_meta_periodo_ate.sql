-- 061 — Meta de período menor que o mês (ex.: 1ª quinzena). metas_coletivas.ate (da linha da Infinity no mês) corta o
-- realizado: painel_metas conta as vendas de mes até "ate" (inclusive) e devolve "ate" para o painel escrever o período.
-- Sem "ate" continua o mês inteiro. Dezembro/2026: meta de 2 milhões (e 200 mil cada) é só da 1ª quinzena (01–15/12).
alter table public.metas_coletivas add column if not exists ate date;
alter table public.metas_coletivas drop constraint if exists metas_coletivas_ate_check;
alter table public.metas_coletivas add constraint metas_coletivas_ate_check
  check (ate is null or (ate >= mes and ate < (date_trunc('month', mes) + interval '1 month')::date));

do $$
declare d text := pg_get_functiondef('public.painel_metas'::regproc);
  a1 text := $q$  v_equipe := coalesce(v_sup, private.equipe_na_data(v_vend, v_mes));$q$;
  a2 text := $q$    'mes', v_mes,$q$;
begin
  if position(a1 in d) = 0 or position(a2 in d) = 0 then raise exception 'painel_metas mudou; revisar 061'; end if;
  d := replace(d, a1, $q$  v_equipe := coalesce(v_sup, private.equipe_na_data(v_vend, v_mes));
  -- meta de período menor (ex.: quinzena): o realizado vai só até o "ate" da meta da Infinity no mês
  v_fim := coalesce((select mc.ate + 1 from metas_coletivas mc where mc.alvo = 'Infinity' and mc.mes = v_mes and mc.ate is not null), v_fim);$q$);
  d := replace(d, a2, $q$    'mes', v_mes,
    'ate', v_fim - 1,$q$);
  execute d;
end $$;

update public.metas_coletivas set ate = '2026-12-15' where alvo = 'Infinity' and mes = '2026-12-01';
