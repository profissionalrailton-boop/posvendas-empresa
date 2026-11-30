-- 055 — Lead PERDIDO que volta a chamar (SDR, follow-up, formulário, lista — mesmo telefone) entra no RODÍZIO de
-- novo: vira um card novo em Oportunidade para o próximo vendedor do tipo do bem (com aviso de lead novo), em vez
-- de reabrir o card antigo com o mesmo vendedor (054). O card perdido fica como estava, nos Perdidos; o card novo
-- ganha um comentário dizendo quem perdeu, quando e o motivo.

do $$
declare d text := pg_get_functiondef('public.pipe_n8n_lead'::regproc);
  a1 text := $q$where c.etapa <> 'fechado' and right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 8) = right(v_tel, 8)$q$;
  a2 text := $q$  if v_card.id is null then
    insert into pipe_cards (nome, telefone, tipo_bem, vendedor, etapa, origem, criado_por, crm_id)$q$;
  a3 text := $q$  insert into pipe_etiquetas (nome, cor)$q$;
begin
  if position(a1 in d) = 0 or position(a2 in d) = 0 or position(a3 in d) = 0 then raise exception 'pipe_n8n_lead mudou; revisar 055'; end if;
  -- perdido não conta como card aberto: o lead vira card novo, no rodízio
  d := replace(d, a1, $q$where c.etapa not in ('fechado', 'perdido') and right(regexp_replace(coalesce(c.telefone, ''), '\D', '', 'g'), 8) = right(v_tel, 8)$q$);
  -- o id do lead no CRM fica com o card novo (o perdido solta o crm_id para não travar o insert)
  d := replace(d, a2, $q$  if v_card.id is null then
    update pipe_cards set crm_id = null where crm_id = nullif(p->>'lead_id', '') and etapa = 'perdido';
    insert into pipe_cards (nome, telefone, tipo_bem, vendedor, etapa, origem, criado_por, crm_id)$q$);
  -- card novo de lead que já foi perdido: conta a história
  d := replace(d, a3, $q$  if v_novo and v_tel is not null and length(v_tel) >= 8 then
    insert into pipe_comentarios (card_id, autor, texto)
    select v_card.id, v_autor, '♻ Este lead já tinha sido perdido' || coalesce(' por ' || o.vendedor, '')
           || coalesce(' em ' || to_char(o.perdido_em at time zone 'America/Fortaleza', 'DD/MM/YYYY'), '')
           || coalesce(' (motivo: ' || o.perdido_motivo || ')', '') || '. Voltou a chamar e entrou no rodízio de novo.'
      from pipe_cards o
     where o.etapa = 'perdido' and o.id <> v_card.id
       and right(regexp_replace(coalesce(o.telefone, ''), '\D', '', 'g'), 8) = right(v_tel, 8)
     order by o.perdido_em desc nulls last limit 1;
  end if;

  insert into pipe_etiquetas (nome, cor)$q$);
  execute d;
end $$;
