-- 052 — (a) SDR Instagram e formulários também contam como "Tráfego Whats" na captação (051).
--       (b) Quem escreveu o comentário no card pode editá-lo (só o texto; fica marcado "editado").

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
    when exists (select 1 from t where k in ('trafegowhatsapp', 'followupatlas', 'sdratlas', 'sdrinstagram',
                                             'trafegoformulario', 'formulariometa')) then 'Tráfego Whats'
    else 'Orgânico' end
$$;

alter table public.pipe_comentarios add column if not exists editado_em timestamptz;

-- vendedor liberado: edita só os próprios comentários, nos próprios cards
drop policy if exists "pipe vendedor comentarios edita" on public.pipe_comentarios;
create policy "pipe vendedor comentarios edita" on public.pipe_comentarios for update to authenticated
  using (private.pipe_card_meu(card_id) and autor = lower(coalesce(auth.jwt() ->> 'email', '')))
  with check (private.pipe_card_meu(card_id) and autor = lower(coalesce(auth.jwt() ->> 'email', '')));

-- na edição só o texto muda; autor, card e data ficam; marca editado_em
create or replace function private.pipe_comentario_editar()
returns trigger language plpgsql set search_path to 'public' as $$
begin
  if old.autor <> lower(coalesce(auth.jwt() ->> 'email', '')) and auth.role() = 'authenticated' then
    raise exception 'Só quem escreveu pode editar o comentário.';
  end if;
  if btrim(coalesce(new.texto, '')) = '' then raise exception 'O comentário não pode ficar vazio.'; end if;
  new.card_id := old.card_id; new.autor := old.autor; new.autor_nome := old.autor_nome; new.em := old.em;
  new.editado_em := case when new.texto is distinct from old.texto then now() else old.editado_em end;
  return new;
end $$;
drop trigger if exists pipe_comentario_editar on public.pipe_comentarios;
create trigger pipe_comentario_editar before update on public.pipe_comentarios
  for each row execute function private.pipe_comentario_editar();
