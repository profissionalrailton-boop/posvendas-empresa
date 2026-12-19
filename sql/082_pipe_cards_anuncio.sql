-- 082: campo "Origem" no card do lead = de qual anúncio o lead veio (campanha/criativo).
-- A coluna antiga "origem" (SDR Atlas, Follow-up, Lista manual…) continua e aparece como "Canal".
alter table public.pipe_cards add column if not exists anuncio text;
alter table public.pipe_cards drop constraint if exists pipe_cards_anuncio_tam;
alter table public.pipe_cards add constraint pipe_cards_anuncio_tam check (anuncio is null or char_length(anuncio) <= 200);
comment on column public.pipe_cards.anuncio is 'Origem do lead: de qual anúncio veio (mostrado como "Origem" no card)';
