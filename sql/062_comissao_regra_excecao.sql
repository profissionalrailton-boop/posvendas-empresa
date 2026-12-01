-- 062 — Exceção de regra no Mapa de comissão (comissão que a EMPRESA recebe), por venda.
-- administrativo_vendas.comissao_regra = chave de COMISSAO_REGRAS (administrativo-empresa/comissao-regras.js) que vence a
-- regra pela tabela. 'estendidoSo1a': adesão no Estendido 1% sem as parcelas antecipadas → só a 1ª parcela de
-- comissão (como a Parcelinha), com o percentual da 1ª parcela do Estendido (4%/6 ≈ 0,67%).
-- Não muda a comissão do vendedor (comissao_vendedor_pct) nem a produção/metas (continua Adesão).
alter table public.administrativo_vendas add column if not exists comissao_regra text;

update public.administrativo_vendas set comissao_regra = 'estendidoSo1a'
 where id in ('5637f023-4265-452e-bee4-a73d6ea265f1',  -- DANILENE OLIVEIRA FERRAZ DE CARVALHO (Walisson, 11/11)
              '215abcb1-6f1d-4906-9884-289c7ff643c4'); -- SILMARA PAIVA DA SILVA (Yarine, 17/11)
