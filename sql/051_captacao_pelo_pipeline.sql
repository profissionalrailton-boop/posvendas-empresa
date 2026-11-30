-- 051 — Captação da venda pelo Pipeline.
-- Quando o administrativo cadastra a venda SEM escolher a captação, o banco procura o card do cliente no Pipeline
-- (mesmo vendedor + 8 últimos dígitos do telefone; se não achar, mesmo vendedor + nome) e preenche pela etiqueta:
--   Indicação                                   → Indicação
--   Tráfego pessoal                             → Tráfego Vendedor
--   Tráfego WhatsApp / Follow-up Atlas / SDR Atlas → Tráfego Whats
--   Captação Orgânica, ou nenhuma dessas         → Orgânico
-- Prioridade nessa ordem (Indicação vence se o card tiver mais de uma). Sem card no Pipeline → fica em branco.
-- Captação escolhida à mão no cadastro sempre vale.

insert into public.pipe_etiquetas (nome, cor)
select 'Captação Orgânica', '#65a30d'
where not exists (select 1 from public.pipe_etiquetas where lower(nome) = lower('Captação Orgânica'));

-- nome da etiqueta sem acento, espaço nem pontuação: "Follow-up Atlas" → "followupatlas"
create or replace function private.pipe_etq_chave(t text)
returns text language sql immutable as $$
  select regexp_replace(private.doc_nome(t), '[^a-z]', '', 'g')
$$;

create or replace function private.pipe_captacao_do_card(p_card bigint)
returns text language sql stable security definer set search_path to 'public' as $$
  with t as (
    select private.pipe_etq_chave(e.nome) k
    from pipe_card_etiquetas ce join pipe_etiquetas e on e.id = ce.etiqueta_id
    where ce.card_id = p_card
  )
  select case
    when exists (select 1 from t where k = 'indicacao') then 'Indicação'
    when exists (select 1 from t where k = 'trafegopessoal') then 'Tráfego Vendedor'
    when exists (select 1 from t where k in ('trafegowhatsapp', 'followupatlas', 'sdratlas')) then 'Tráfego Whats'
    else 'Orgânico' end
$$;

-- card do Pipeline que corresponde à venda (o mais recente)
create or replace function private.pipe_card_da_venda(p_vendedor text, p_telefone text, p_cliente text)
returns bigint language sql stable security definer set search_path to 'public' as $$
  select c.id from pipe_cards c
  where c.vendedor = p_vendedor
    and (
      (length(private.doc_digitos(p_telefone)) >= 8 and length(private.doc_digitos(c.telefone)) >= 8
        and right(private.doc_digitos(c.telefone), 8) = right(private.doc_digitos(p_telefone), 8))
      or (length(private.doc_nome(p_cliente)) >= 5 and private.doc_nome(c.nome) = private.doc_nome(p_cliente))
    )
  order by (length(private.doc_digitos(p_telefone)) >= 8
            and right(private.doc_digitos(c.telefone), 8) = right(private.doc_digitos(p_telefone), 8)) desc,
           c.atividade_em desc
  limit 1
$$;

create or replace function private.venda_captacao_pipeline()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_card bigint;
begin
  if nullif(btrim(coalesce(new.captacao, '')), '') is null then
    v_card := private.pipe_card_da_venda(new.vendedor, new.numero_contato, new.cliente);
    if v_card is not null then new.captacao := private.pipe_captacao_do_card(v_card); end if;
  end if;
  return new;
end $$;

drop trigger if exists venda_captacao_pipeline on public.administrativo_vendas;
create trigger venda_captacao_pipeline before insert on public.administrativo_vendas
  for each row execute function private.venda_captacao_pipeline();
