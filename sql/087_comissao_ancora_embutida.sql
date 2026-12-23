-- 087: parcela embutida → vendedor recebe 0,90% também na Âncora (sem embutida 0,75%); no Embracon Estendido 0,90% (sem 0,85%).
-- Conta como embutida qualquer venda marcada com parcela_antecipada (há cadastros com a marcação e meses 0/vazio).
CREATE OR REPLACE FUNCTION private.calc_comissao_vendedor()
 RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  t text := lower(coalesce(NEW.tabela, ''));
  emb boolean := coalesce(NEW.parcela_antecipada, false);
  pct numeric := NULL;
BEGIN
  IF NEW.comissao_regra = 'estendidoSo1a' THEN
    pct := 0.10;  -- adesão sem as parcelas antecipadas: só a 1ª parcela (sql/062)
  ELSIF NEW.parcelinha THEN
    pct := 0.10;
  ELSIF NEW.administradora = 'Âncora' THEN
    pct := CASE WHEN emb THEN 0.90 ELSE 0.75 END;
  ELSIF NEW.administradora = 'Embracon' THEN
    IF t LIKE '%select%' THEN
      pct := 0.90;
    ELSIF t LIKE '%estendid%' THEN
      pct := CASE WHEN emb THEN 0.90 ELSE 0.85 END;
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

UPDATE public.administrativo_vendas SET tabela = tabela
 WHERE administradora = 'Âncora' OR (administradora = 'Embracon' AND lower(coalesce(tabela,'')) LIKE '%estendid%');
