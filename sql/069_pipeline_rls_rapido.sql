-- 069: Pipeline mais rápido. As regras de acesso (RLS) chamavam funções linha por linha (ex.: pipe_card_meu para cada etiqueta).
-- Agora cada função é calculada uma vez por consulta: (select f()) e card_id in (cards do vendedor). Mesmo acesso de antes.
begin;
alter policy "pipe dono" on public.pipe_anexos using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor cria" on public.pipe_anexos with check ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))));
alter policy "pipe vendedor ve" on public.pipe_anexos using ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))));
alter policy "aviso: vendedor vê os seus" on public.pipe_avisos_comentario using ((vendedor = (select private.vendedor_logado())));
alter policy "pipe acesso" on public.pipe_card_etiquetas using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor etiqueta card" on public.pipe_card_etiquetas using ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor())))) with check ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))));
alter policy "pipe acesso" on public.pipe_cards using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor cria" on public.pipe_cards with check (((vendedor IS NOT NULL) AND (vendedor = (select private.pipe_vendedor()))));
alter policy "pipe vendedor edita" on public.pipe_cards using (((vendedor IS NOT NULL) AND (vendedor = (select private.pipe_vendedor())))) with check (((vendedor IS NOT NULL) AND (vendedor = (select private.pipe_vendedor()))));
alter policy "pipe vendedor ve" on public.pipe_cards using (((vendedor IS NOT NULL) AND (vendedor = (select private.pipe_vendedor()))));
alter policy "pipe acesso" on public.pipe_comentarios using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor comentarios cria" on public.pipe_comentarios with check (((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))) AND (autor = lower(COALESCE(((select auth.jwt()) ->> 'email'::text), ''::text)))));
alter policy "pipe vendedor comentarios edita" on public.pipe_comentarios using (((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))) AND (autor = lower(COALESCE(((select auth.jwt()) ->> 'email'::text), ''::text))))) with check (((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))) AND (autor = lower(COALESCE(((select auth.jwt()) ->> 'email'::text), ''::text)))));
alter policy "pipe vendedor comentarios ve" on public.pipe_comentarios using ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))));
alter policy "pipe dono" on public.pipe_dist_vez using ((select private.pipe_acesso()));
alter policy "pipe dono" on public.pipe_distribuicao using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe acesso" on public.pipe_etiquetas using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor le etiquetas" on public.pipe_etiquetas using (((select private.pipe_vendedor()) IS NOT NULL));
alter policy "pipe acesso" on public.pipe_historico using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe vendedor historico" on public.pipe_historico using ((card_id in (select c.id from public.pipe_cards c where c.vendedor = (select private.pipe_vendedor()))));
alter policy "pipe liberados dono" on public.pipe_liberados using ((select private.pipe_acesso())) with check ((select private.pipe_acesso()));
alter policy "pipe liberados leitura" on public.pipe_liberados using (true);
alter policy "pipe dono" on public.pipe_reunioes using ((select private.pipe_acesso()));
alter policy "pipe vendedor ve" on public.pipe_reunioes using (((vendedor IS NOT NULL) AND (vendedor = (select private.pipe_vendedor()))));
commit;
