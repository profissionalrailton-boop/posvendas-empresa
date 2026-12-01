-- 068: lead de Moto entra no mesmo rodízio de Automóvel (mesmos vendedores e pesos). O card continua como Moto.
-- Iago passa a receber o dobro em Automóvel.
create or replace function private.pipe_proximo_vendedor(p_tipo text)
returns text language plpgsql security definer set search_path to 'public'
as $$
declare lista text[]; ult text; p int; escolhido text; v_tipo text;
begin
  v_tipo := case when p_tipo = 'Moto' then 'Automóvel' else coalesce(p_tipo, 'Outro') end;
  insert into pipe_dist_vez (tipo) values (v_tipo) on conflict do nothing;
  select ultimo, pos into ult, p from pipe_dist_vez where tipo = v_tipo for update;
  select array_agg(x.vendedor order by x.volta, x.vendedor) into lista
    from (select d.vendedor, v.volta
            from pipe_distribuicao d join pipe_liberados l on l.vendedor = d.vendedor
            cross join generate_series(1, 3) v(volta)
           where d.tipo = v_tipo and v.volta <= d.peso) x;
  if lista is null then
    select array_agg(vendedor order by vendedor) into lista from pipe_liberados;
  end if;
  if lista is null then return null; end if;
  p := coalesce(p, array_position(lista, ult), 0);
  p := (p % array_length(lista, 1)) + 1;
  escolhido := lista[p];
  update pipe_dist_vez set ultimo = escolhido, pos = p, em = now() where tipo = v_tipo;
  return escolhido;
end $$;

update public.pipe_distribuicao set peso = 2 where tipo = 'Automóvel' and vendedor = 'Iago Luis';
delete from public.pipe_distribuicao where tipo = 'Moto';
delete from public.pipe_dist_vez where tipo = 'Moto';
