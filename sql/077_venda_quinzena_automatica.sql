-- quinzena sai sempre da data da venda: dia 1–15 = 1ª, dia 16 em diante = 2ª
create or replace function private.venda_quinzena()
 returns trigger language plpgsql set search_path to 'public' as $$
begin
  new.quinzena := case when extract(day from new.data_venda) <= 15 then 1 else 2 end;
  return new;
end $$;
drop trigger if exists trg_venda_quinzena on public.administrativo_vendas;
create trigger trg_venda_quinzena before insert or update of data_venda, quinzena on public.administrativo_vendas
  for each row execute function private.venda_quinzena();
update public.administrativo_vendas set quinzena = case when extract(day from data_venda) <= 15 then 1 else 2 end
 where quinzena is distinct from (case when extract(day from data_venda) <= 15 then 1 else 2 end);
