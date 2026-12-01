-- 067: distribuição com peso — vendedor com peso 2 recebe o dobro de leads daquele tipo.
-- Rodízio em voltas: 1ª volta passa por todos os marcados; 2ª volta só pelos de peso 2 (e 3ª pelos de peso 3).
alter table public.pipe_distribuicao add column if not exists peso smallint not null default 1;
alter table public.pipe_distribuicao drop constraint if exists pipe_distribuicao_peso_check;
alter table public.pipe_distribuicao add constraint pipe_distribuicao_peso_check check (peso between 1 and 3);
grant update (peso) on public.pipe_distribuicao to authenticated;

alter table public.pipe_dist_vez add column if not exists pos int;

create or replace function private.pipe_proximo_vendedor(p_tipo text)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare lista text[]; ult text; p int; escolhido text;
begin
  insert into pipe_dist_vez (tipo) values (coalesce(p_tipo, 'Outro')) on conflict do nothing;
  select ultimo, pos into ult, p from pipe_dist_vez where tipo = coalesce(p_tipo, 'Outro') for update;
  select array_agg(x.vendedor order by x.volta, x.vendedor) into lista
    from (select d.vendedor, v.volta
            from pipe_distribuicao d join pipe_liberados l on l.vendedor = d.vendedor
            cross join generate_series(1, 3) v(volta)
           where d.tipo = coalesce(p_tipo, 'Outro') and v.volta <= d.peso) x;
  if lista is null then
    select array_agg(vendedor order by vendedor) into lista from pipe_liberados;
  end if;
  if lista is null then return null; end if;
  -- posição guardada; se não houver (versão antiga), parte do último sorteado
  p := coalesce(p, array_position(lista, ult), 0);
  p := (p % array_length(lista, 1)) + 1;
  escolhido := lista[p];
  update pipe_dist_vez set ultimo = escolhido, pos = p, em = now() where tipo = coalesce(p_tipo, 'Outro');
  return escolhido;
end $$;

update public.pipe_distribuicao set peso = 2
 where tipo in ('Automóvel', 'Moto') and vendedor in ('Sislândia Oliveira', 'Lucas Gomes', 'Cibelly Almeida');
