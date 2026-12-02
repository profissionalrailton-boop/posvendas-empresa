-- 072: botão "📷 Minha foto" no menu: qualquer pessoa troca a própria foto de perfil (antes a gestão só trocava pelo Rouba Prêmio).
-- meu_nome_perfil(): o nome com que a pessoa aparece nos comentários (mesmo de nome_do_email).
create or replace function public.meu_nome_perfil()
returns text language sql stable security definer set search_path to 'public'
as $$ select private.nome_do_email(auth.jwt() ->> 'email') $$;
revoke all on function public.meu_nome_perfil() from public, anon;
grant execute on function public.meu_nome_perfil() to authenticated;

-- gestão do Pipeline (ex.: Maria Aline) grava a própria foto pelo nome dela
drop policy if exists "fotos: gestao grava a propria" on public.vendedor_fotos;
create policy "fotos: gestao grava a propria" on public.vendedor_fotos for all to authenticated
  using ((select private.pipe_acesso()) and vendedor = (select private.nome_do_email(auth.jwt() ->> 'email')))
  with check ((select private.pipe_acesso()) and vendedor = (select private.nome_do_email(auth.jwt() ->> 'email')));
