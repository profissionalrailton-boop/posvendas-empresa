-- 065 — Mapa de comissão: Parcelinha paga comissão até a 12ª (0,333% cada) → comissao_parcelas aceita 1 a 12.
-- Quem vê o mapa de comissão lê as parcelas que o pós-vendas marcou como pagas (viram "a receber" no Recebimento mês a mês).
alter table public.comissao_parcelas drop constraint if exists comissao_parcelas_numero_check;
alter table public.comissao_parcelas add constraint comissao_parcelas_numero_check check (numero between 1 and 12);

drop policy if exists "comissao le pagamentos" on public.posvendas_pagamentos;
create policy "comissao le pagamentos" on public.posvendas_pagamentos for select to authenticated using (private.can_see_comissao());
