-- 086: Embracon Estendido com pelo menos 1 parcela embutida (vendas a partir de 16/12/2026) → vendedor recebe 0,90% (antes 0,85%).
CREATE OR REPLACE FUNCTION private.calc_comissao_vendedor()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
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
      pct := CASE WHEN NEW.data_venda >= DATE '2026-12-16' AND coalesce(NEW.parcela_antecipada, false)
                       AND coalesce(NEW.meses_antecipados, 0) >= 1 THEN 0.90 ELSE 0.85 END;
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

DROP TRIGGER IF EXISTS trg_calc_comissao_vendedor ON public.administrativo_vendas;
CREATE TRIGGER trg_calc_comissao_vendedor BEFORE INSERT OR UPDATE OF administradora, tabela, parcelinha, valor_venda, comissao_regra,
  data_venda, parcela_antecipada, meses_antecipados ON public.administrativo_vendas
  FOR EACH ROW EXECUTE FUNCTION private.calc_comissao_vendedor();

-- recalcula as vendas já cadastradas a partir de 16/12
UPDATE public.administrativo_vendas SET tabela = tabela
 WHERE administradora = 'Embracon' AND data_venda >= DATE '2026-12-16' AND lower(coalesce(tabela,'')) LIKE '%estendid%';
