-- 084: venda cadastrada no Administrativo FECHA o card do cliente no Pipeline (etapa "fechado") automaticamente.
-- Acha o card do mesmo vendedor (telefone, 8 últimos dígitos, ou nome — private.pipe_card_da_venda); se não achar,
-- procura pelo telefone em qualquer vendedor (card transferido). Roda no cadastro e quando vendedor/telefone/nome mudam.
create or replace function private.pipe_card_da_venda_qualquer(p_vendedor text, p_telefone text, p_cliente text)
returns bigint language sql stable security definer set search_path to 'public' as $$
  select coalesce(
    private.pipe_card_da_venda(p_vendedor, p_telefone, p_cliente),
    (select c.id from pipe_cards c
      where length(private.doc_digitos(p_telefone)) >= 8 and length(private.doc_digitos(c.telefone)) >= 8
        and right(private.doc_digitos(c.telefone), 8) = right(private.doc_digitos(p_telefone), 8)
      order by (c.etapa not in ('perdido', 'reciclagem')) desc, c.atividade_em desc nulls last
      limit 1))
$$;

create or replace function private.venda_fecha_card() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare v_card bigint;
begin
  v_card := private.pipe_card_da_venda_qualquer(new.vendedor, new.numero_contato, new.cliente);
  if v_card is not null then
    update pipe_cards set etapa = 'fechado' where id = v_card and etapa is distinct from 'fechado'; -- o histórico do card registra a mudança
  end if;
  return null;
exception when others then
  raise warning 'venda_fecha_card: %', sqlerrm; -- nunca impede salvar a venda
  return null;
end $$;
drop trigger if exists venda_fecha_card on public.administrativo_vendas;
create trigger venda_fecha_card after insert or update of vendedor, numero_contato, cliente on public.administrativo_vendas
  for each row execute function private.venda_fecha_card();
