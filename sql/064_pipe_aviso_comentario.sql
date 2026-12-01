-- 064 — Aviso grande para o vendedor quando a GESTÃO comenta num card dele (pelo Pipeline ou pela aba Documentações).
-- O aviso fica pendente até ele apertar "Ler comentário" (pipe_aviso_lido). Vendedor comentando no próprio card e robôs
-- (autor sem @) não geram aviso.
create table if not exists public.pipe_avisos_comentario (
  id bigserial primary key,
  comentario_id bigint not null references public.pipe_comentarios(id) on delete cascade,
  card_id bigint not null references public.pipe_cards(id) on delete cascade,
  vendedor text not null,
  criado_em timestamptz not null default now(),
  lido_em timestamptz
);
create index if not exists pipe_avisos_comentario_pend on public.pipe_avisos_comentario (vendedor) where lido_em is null;
alter table public.pipe_avisos_comentario enable row level security;
drop policy if exists "aviso: vendedor vê os seus" on public.pipe_avisos_comentario;
create policy "aviso: vendedor vê os seus" on public.pipe_avisos_comentario for select to authenticated
  using (vendedor = private.vendedor_logado());
grant select on public.pipe_avisos_comentario to authenticated;

create or replace function private.pipe_aviso_comentario()
returns trigger language plpgsql security definer set search_path to 'public' as $$
declare v_vend text;
begin
  if position('@' in coalesce(new.autor, '')) = 0 then return new; end if;            -- robô
  if not (private.pipe_acesso() or private.doc_gestor()) then return new; end if;      -- só a gestão gera aviso
  select vendedor into v_vend from pipe_cards where id = new.card_id;
  if v_vend is null or v_vend is not distinct from private.vendedor_logado() then return new; end if;
  insert into pipe_avisos_comentario (comentario_id, card_id, vendedor) values (new.id, new.card_id, v_vend);
  return new;
end $$;
drop trigger if exists pipe_aviso_comentario on public.pipe_comentarios;
create trigger pipe_aviso_comentario after insert on public.pipe_comentarios
  for each row execute function private.pipe_aviso_comentario();

create or replace function public.pipe_aviso_lido(p_id bigint)
returns void language sql security definer set search_path to 'public' as $$
  update pipe_avisos_comentario set lido_em = now()
   where id = p_id and lido_em is null and vendedor = private.vendedor_logado();
$$;
revoke all on function public.pipe_aviso_lido(bigint) from public, anon;
grant execute on function public.pipe_aviso_lido(bigint) to authenticated;

-- avisos pendentes do vendedor logado, com o comentário e o nome do cliente
create or replace function public.pipe_avisos_pendentes()
returns table (id bigint, card_id bigint, cliente text, autor_nome text, texto text, em timestamptz)
language sql stable security definer set search_path to 'public' as $$
  select a.id, a.card_id, c.nome, coalesce(m.autor_nome, split_part(m.autor, '@', 1)), m.texto, m.em
    from pipe_avisos_comentario a
    join pipe_comentarios m on m.id = a.comentario_id
    join pipe_cards c on c.id = a.card_id
   where a.lido_em is null and a.vendedor = private.vendedor_logado()
   order by a.criado_em;
$$;
revoke all on function public.pipe_avisos_pendentes() from public, anon;
grant execute on function public.pipe_avisos_pendentes() to authenticated;

do $$ begin
  alter publication supabase_realtime add table public.pipe_avisos_comentario;
exception when duplicate_object then null; end $$;
