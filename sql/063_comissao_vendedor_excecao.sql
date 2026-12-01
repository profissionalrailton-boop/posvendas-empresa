-- 063 — Comissão do VENDEDOR na exceção estendidoSo1a (sql/062): 0,10% (igual à Parcelinha), em vez dos 0,85% do Estendido.
create or replace function private.calc_comissao_vendedor()
returns trigger language plpgsql set search_path to 'public', 'pg_temp' as $function$
DECLARE
  t text := lower(coalesce(NEW.tabela, ''));
  pct numeric := NULL;
BEGIN
  IF NEW.comissao_regra = 'estendidoSo1a' THEN
    pct := 0.10;  -- adesão sem as parcelas antecipadas: só a 1ª parcela (sql/062)
  ELSIF NEW.parcelinha THEN
    pct := 0.10;
  ELSIF NEW.administradora = 'Âncora' THEN
    pct := 0.75;
  ELSIF NEW.administradora = 'Embracon' THEN
    IF t LIKE '%select%' THEN
      pct := 0.90;
    ELSIF t LIKE '%estendid%' THEN
      pct := 0.85;
    END IF;
  END IF;

  NEW.comissao_vendedor_pct := pct;
  NEW.comissao_vendedor_valor := CASE
    WHEN pct IS NOT NULL AND NEW.valor_venda IS NOT NULL THEN round(NEW.valor_venda * pct / 100, 2)
    ELSE NULL
  END;
  RETURN NEW;
END;
$function$;

drop trigger if exists trg_calc_comissao_vendedor on public.administrativo_vendas;
create trigger trg_calc_comissao_vendedor before insert or update of administradora, tabela, parcelinha, valor_venda, comissao_regra
  on public.administrativo_vendas for each row execute function private.calc_comissao_vendedor();

-- recalcula as duas vendas marcadas (Danilene e Silmara)
update public.administrativo_vendas set comissao_regra = comissao_regra where comissao_regra is not null;

-- folha de novembro da Yarine (ainda sem pagamento): a Silmara já tinha sido puxada na linha "Embracon 0,85%" junto de
-- outras 3 vendas. Feito em 01/12/2026: essa linha perdeu R$ 120.000 / R$ 1.020,00 e a Silmara ganhou linha própria
-- "Embracon 0,10%" (R$ 120.000 → R$ 120,00), com a origem movida para ela. A Danilene ainda não tinha sido puxada.
