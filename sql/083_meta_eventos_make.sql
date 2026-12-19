-- 083: eventos do Meta (Conversions API) saem do Sistema em vez do Convex.
-- O Make continua mandando para o Meta; aqui só trocamos QUEM chama os webhooks dele:
--   • Lead qualificado → card do Pipeline ENTRA em "Documentação"   (cenário "3. CONVEX - API META (LEAD_QUALIFICADO)")
--   • Venda (Purchase) → venda cadastrada no Administrativo         (cenário "3. CONVEX - API META FECHAMENTO")
-- Mesmo formato que o Convex mandava: nome, telefone (sem 55), email, tipo (CARRO/IMOVEL…), valor (inteiro),
-- genero (M/F), cidade, estado, fbclid, _meta.
-- Os endereços dos webhooks ficam em private.integracoes (preenchidos fora do Git — são como senha).
create extension if not exists pg_net;

create table if not exists private.integracoes (chave text primary key, url text not null, ativo boolean not null default true);
revoke all on private.integracoes from public, anon, authenticated;

create or replace function private.meta_tipo(p text) returns text language sql immutable as $$
  select case
    when p is null then 'OUTRO'
    when lower(p) like 'im%vel%' then 'IMOVEL'
    when lower(p) like 'autom%' or lower(p) like 've%culo%' or lower(p) like 'carro%' then 'CARRO'
    when lower(p) like 'moto%' then 'MOTO'
    when lower(p) like 'pesad%' or lower(p) like 'caminh%' then 'CAMINHAO'
    else upper(p) end $$;

create or replace function private.meta_tel(p text) returns text language sql immutable as $$
  select case when length(d) >= 12 and left(d, 2) = '55' then substr(d, 3) else d end
  from (select regexp_replace(coalesce(p, ''), '\D', '', 'g') d) x $$;

-- manda para o webhook (pg_net: assíncrono, não trava a gravação; falha não desfaz nada)
create or replace function private.meta_enviar(p_chave text, p_corpo jsonb) returns void
language plpgsql security definer set search_path to 'public' as $$
declare v_url text;
begin
  select url into v_url from private.integracoes where chave = p_chave and ativo;
  if v_url is null then return; end if;
  perform net.http_post(url := v_url, body := p_corpo, headers := '{"Content-Type": "application/json"}'::jsonb, timeout_milliseconds := 10000);
exception when others then
  raise warning 'meta_enviar %: %', p_chave, sqlerrm; -- nunca impede salvar o card/venda
end $$;

create or replace function private.meta_corpo_card(c pipe_cards, p_valor numeric, p_evento text) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'nome', c.nome, 'telefone', private.meta_tel(c.telefone), 'email', nullif(btrim(coalesce(c.email, '')), ''),
    'tipo', private.meta_tipo(c.tipo_bem), 'valor', round(coalesce(p_valor, c.valor_credito, 0))::bigint,
    'genero', case c.genero when 'Masculino' then 'M' when 'Feminino' then 'F' end,
    'cidade', c.cidade, 'estado', c.estado, 'fbclid', null,
    '_meta', jsonb_build_object('event', p_evento, 'origem', 'sistema', 'card_id', c.id, 'timestamp', now())) $$;

-- Lead qualificado: card entra em Documentação (uma vez por card)
create or replace function private.pipe_card_meta_qualificado() returns trigger
language plpgsql security definer set search_path to 'public' as $$
begin
  if new.etapa = 'documentacao' and (tg_op = 'INSERT' or old.etapa is distinct from 'documentacao')
     and not exists (select 1 from pipe_historico h where h.card_id = new.id and h.para = 'documentacao' and h.em < now() - interval '1 second') then
    perform private.meta_enviar('meta_lead_qualificado', private.meta_corpo_card(new, null, 'LEAD_QUALIFICADO'));
  end if;
  return null;
end $$;
drop trigger if exists pipe_card_meta_qualificado on public.pipe_cards;
create trigger pipe_card_meta_qualificado after insert or update of etapa on public.pipe_cards
  for each row execute function private.pipe_card_meta_qualificado();

-- Venda: cadastrada no Administrativo (dados completados pelo card do Pipeline, se achar)
create or replace function private.venda_meta_purchase() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare v_card bigint; c pipe_cards; v_corpo jsonb;
begin
  v_card := private.pipe_card_da_venda(new.vendedor, new.numero_contato, new.cliente);
  if v_card is not null then select * into c from pipe_cards where id = v_card; end if;
  v_corpo := jsonb_build_object(
    'nome', new.cliente, 'telefone', private.meta_tel(coalesce(new.numero_contato, c.telefone)),
    'email', coalesce(nullif(btrim(coalesce(new.email, '')), ''), nullif(btrim(coalesce(c.email, '')), '')),
    'tipo', private.meta_tipo(coalesce(new.tipo_plano, c.tipo_bem)), 'valor', round(coalesce(new.valor_venda, c.valor_credito, 0))::bigint,
    'genero', case c.genero when 'Masculino' then 'M' when 'Feminino' then 'F' end,
    'cidade', coalesce(nullif(btrim(coalesce(new.endereco_cidade, '')), ''), c.cidade), 'estado', c.estado, 'fbclid', null,
    '_meta', jsonb_build_object('event', 'VENDA', 'origem', 'sistema', 'venda_id', new.id, 'card_id', v_card, 'timestamp', now()));
  perform private.meta_enviar('meta_venda', v_corpo);
  return null;
end $$;
drop trigger if exists venda_meta_purchase on public.administrativo_vendas;
create trigger venda_meta_purchase after insert on public.administrativo_vendas
  for each row execute function private.venda_meta_purchase();
