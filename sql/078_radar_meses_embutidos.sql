-- Radar: o vendedor informa quantos meses o cliente pagou embutido na venda; o administrativo usa no cadastro
alter table public.radar_cadastros_pendentes add column if not exists meses_embutidos integer
  check (meses_embutidos is null or meses_embutidos between 0 and 24);
