-- 079: Negócios › Reunião individual (só gestão): todos os números de cada vendedor num período
-- (mês de produção inteiro ou 1ª/2ª quinzena). Datas em America/Fortaleza.
-- reuniao_individual(p_ini date, p_fim date) -> jsonb { inicio, fim, vendedores: [ {vendedor, equipe, ativo, ...números} ] }
-- Todos os vendedores vêm juntos para a tela comparar o escolhido com a média da equipe.

create or replace function public.reuniao_individual(p_ini date, p_fim date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  t0 timestamptz := (p_ini::timestamp) at time zone 'America/Fortaleza';
  t1 timestamptz := ((p_fim + 1)::timestamp) at time zone 'America/Fortaleza';
  mes0 date := date_trunc('month', p_ini)::date;
  r jsonb;
begin
  if not private.doc_gestor() then raise exception 'sem permissão'; end if;
  if p_ini is null or p_fim is null or p_fim < p_ini then raise exception 'período inválido'; end if;

  with
  nomes as (
    select nome as vendedor, equipe, ativo, desligado_em from administrativo_vendedores
  ),
  -- leads recebidos no período (distribuídos para o vendedor; os antigos sem distribuição contam pela criação)
  recebidos as (
    select c.*, coalesce(c.distribuido_em, c.criado_em) as chegou
      from pipe_cards c
     where c.vendedor is not null and coalesce(c.distribuido_em, c.criado_em) >= t0 and coalesce(c.distribuido_em, c.criado_em) < t1
  ),
  primeiro_mov as (   -- primeira vez que o lead saiu de "oportunidade" (primeiro contato feito)
    select h.card_id, min(h.em) as em from pipe_historico h
     where h.de = 'oportunidade' and h.para is distinct from 'oportunidade' and h.para <> 'perdido' and h.para <> 'reciclagem'
     group by h.card_id
  ),
  leads as (
    select r.vendedor,
           count(*) as recebidos,
           count(*) filter (where r.etapa = 'oportunidade') as sem_contato,
           count(*) filter (where pm.em is not null) as contatados,
           round(avg(extract(epoch from (pm.em - r.chegou)) / 3600) filter (where pm.em is not null and pm.em >= r.chegou)::numeric, 1) as horas_1o_contato,
           count(*) filter (where r.etapa = 'perdido') as recebidos_perdidos,
           count(*) filter (where r.etapa = 'fechado') as recebidos_fechados
      from recebidos r
      left join primeiro_mov pm on pm.card_id = r.id
     group by r.vendedor
  ),
  origens as (
    select vendedor, jsonb_object_agg(origem, n) as origens from (
      select vendedor, coalesce(nullif(origem, ''), 'sem origem') origem, count(*) n from recebidos group by 1, 2) x group by 1
  ),
  -- avanços de etapa feitos no período (lead do vendedor entrou na etapa)
  avancos as (
    select c.vendedor,
           count(distinct h.card_id) filter (where h.para = 'contato') as contato,
           count(distinct h.card_id) filter (where h.para = 'agendamento') as agendamento,
           count(distinct h.card_id) filter (where h.para = 'reuniao') as reuniao,
           count(distinct h.card_id) filter (where h.para = 'negociacao') as negociacao,
           count(distinct h.card_id) filter (where h.para = 'documentacao') as documentacao,
           count(distinct h.card_id) filter (where h.para = 'fechado') as fechado,
           count(distinct h.card_id) filter (where h.de = 'reciclagem' and h.para not in ('perdido', 'reciclagem')) as reciclagem_reaproveitada
      from pipe_historico h join pipe_cards c on c.id = h.card_id
     where h.em >= t0 and h.em < t1 and c.vendedor is not null and h.de is distinct from h.para
     group by c.vendedor
  ),
  perdas_motivo as (
    select vendedor, sum(n) as total, jsonb_object_agg(motivo, n) as motivos from (
      select coalesce(perdido_por, vendedor) vendedor, coalesce(nullif(perdido_motivo, ''), 'sem motivo') motivo, count(*) n
        from pipe_cards where perdido_em >= t0 and perdido_em < t1 and coalesce(perdido_por, vendedor) is not null group by 1, 2) x group by 1
  ),
  perdas_etapa as (
    select vendedor, jsonb_object_agg(etapa, n) as etapas from (
      select coalesce(perdido_por, vendedor) vendedor, coalesce(perdido_etapa, '—') etapa, count(*) n
        from pipe_cards where perdido_em >= t0 and perdido_em < t1 and coalesce(perdido_por, vendedor) is not null group by 1, 2) x group by 1
  ),
  -- carteira de hoje (foto do momento, não depende do período)
  carteira as (
    select vendedor, jsonb_object_agg(etapa, n) as etapas, sum(n) as total, sum(parados) as parados from (
      select vendedor, etapa, count(*) n,
             count(*) filter (where coalesce(atividade_em, etapa_desde, criado_em) < now() - interval '3 days') parados
        from pipe_cards where vendedor is not null and etapa not in ('perdido', 'reciclagem', 'fechado') group by 1, 2) x group by 1
  ),
  reunioes as (
    select vendedor,
           count(*) filter (where criado_em >= t0 and criado_em < t1) as marcadas,
           count(*) filter (where quando >= t0 and quando < t1) as no_periodo,
           count(*) filter (where quando >= t0 and quando < t1 and status = 'realizada') as realizadas,
           count(*) filter (where quando >= t0 and quando < t1 and status = 'cancelada') as canceladas,
           count(*) filter (where quando >= t0 and quando < t1 and status = 'remarcada') as remarcadas,
           count(*) filter (where quando >= t0 and quando < t1 and status = 'agendada') as pendentes,
           count(*) filter (where quando >= t0 and quando < t1 and tipo = 'online') as online,
           count(*) filter (where quando >= t0 and quando < t1 and tipo = 'presencial') as presencial
      from pipe_reunioes where vendedor is not null group by vendedor
  ),
  docs as (
    select vendedor, count(*) as total,
           count(*) filter (where desistiu) as desistiu,
           count(*) filter (where aprovado_em is not null) as aprovadas,
           count(*) filter (where levantando_entrada) as levantando_entrada
      from doc_corrida where vendedor is not null and em >= t0 and em < t1 group by vendedor
  ),
  atend as (
    select vendedor, count(*) as total,
           count(*) filter (where tipo = 'atendimento') as atendimentos,
           count(*) filter (where tipo = 'fechamento') as fechamentos,
           count(*) filter (where resultado = 'vendeu') as vendeu,
           count(*) filter (where resultado = 'nao_fechou') as nao_fechou,
           count(*) filter (where resultado = 'documentacao') as gerou_doc,
           count(*) filter (where resultado = 'sem_documentacao') as sem_doc,
           round(avg(nota) filter (where status = 'pronta' and nota is not null), 1) as nota_media,
           count(*) filter (where status = 'pronta' and nota is not null) as avaliados,
           round(avg(duracao_seg) filter (where duracao_seg > 0) / 60.0, 1) as duracao_min
      from atendimentos_gravacoes where vendedor is not null and criado_em >= t0 and criado_em < t1 group by vendedor
  ),
  vendas as (
    select vendedor, count(*) as contratos, coalesce(sum(valor_venda), 0) as total,
           count(*) filter (where coalesce(parcelinha, false)) as parcelinha_qtd,
           coalesce(sum(valor_venda) filter (where coalesce(parcelinha, false)), 0) as parcelinha_total,
           count(*) filter (where not coalesce(parcelinha, false)) as normal_qtd,
           coalesce(sum(valor_venda) filter (where not coalesce(parcelinha, false)), 0) as normal_total,
           count(*) filter (where administradora = 'Embracon') as embracon,
           count(*) filter (where administradora = 'Âncora') as ancora,
           count(*) filter (where coalesce(parcela_antecipada, false)) as antecipadas,
           count(*) filter (where tipo_plano = 'Imóvel') as imovel,
           count(*) filter (where tipo_plano = 'Veículo') as veiculo,
           coalesce(sum(comissao_vendedor_valor), 0) as comissao
      from administrativo_vendas where data_venda between p_ini and p_fim group by vendedor
  ),
  analises as (
    select vendedor, count(*) as total from analises_fechamento where vendedor is not null and created_at >= t0 and created_at < t1 group by vendedor
  ),
  metas as (
    select distinct on (vendedor) vendedor, meta_parcelinha, meta_adesao from vendedor_metas where mes <= mes0 order by vendedor, mes desc
  ),
  todos as (
    select vendedor from nomes
    union select vendedor from leads union select vendedor from vendas union select vendedor from docs
    union select vendedor from atend union select vendedor from reunioes where marcadas > 0 or no_periodo > 0
  )
  select jsonb_build_object(
    'inicio', p_ini, 'fim', p_fim, 'gerado_em', now(),
    'vendedores', coalesce(jsonb_agg(jsonb_build_object(
      'vendedor', t.vendedor, 'equipe', n.equipe, 'ativo', coalesce(n.ativo, true), 'desligado_em', n.desligado_em,
      'leads', jsonb_build_object('recebidos', coalesce(l.recebidos, 0), 'sem_contato', coalesce(l.sem_contato, 0),
          'contatados', coalesce(l.contatados, 0), 'horas_1o_contato', l.horas_1o_contato,
          'perdidos', coalesce(l.recebidos_perdidos, 0), 'fechados', coalesce(l.recebidos_fechados, 0),
          'origens', coalesce(o.origens, '{}'::jsonb)),
      'avancos', jsonb_build_object('contato', coalesce(a.contato, 0), 'agendamento', coalesce(a.agendamento, 0), 'reuniao', coalesce(a.reuniao, 0),
          'negociacao', coalesce(a.negociacao, 0), 'documentacao', coalesce(a.documentacao, 0), 'fechado', coalesce(a.fechado, 0),
          'reciclagem', coalesce(a.reciclagem_reaproveitada, 0)),
      'perdas', jsonb_build_object('total', coalesce(pm.total, 0), 'motivos', coalesce(pm.motivos, '{}'::jsonb), 'etapas', coalesce(pe.etapas, '{}'::jsonb)),
      'carteira', jsonb_build_object('total', coalesce(ca.total, 0), 'parados', coalesce(ca.parados, 0), 'etapas', coalesce(ca.etapas, '{}'::jsonb)),
      'reunioes', jsonb_build_object('marcadas', coalesce(re.marcadas, 0), 'no_periodo', coalesce(re.no_periodo, 0), 'realizadas', coalesce(re.realizadas, 0),
          'canceladas', coalesce(re.canceladas, 0), 'remarcadas', coalesce(re.remarcadas, 0), 'pendentes', coalesce(re.pendentes, 0),
          'online', coalesce(re.online, 0), 'presencial', coalesce(re.presencial, 0)),
      'docs', jsonb_build_object('total', coalesce(d.total, 0), 'desistiu', coalesce(d.desistiu, 0), 'aprovadas', coalesce(d.aprovadas, 0),
          'levantando_entrada', coalesce(d.levantando_entrada, 0)),
      'atendimentos', jsonb_build_object('total', coalesce(at.total, 0), 'atendimentos', coalesce(at.atendimentos, 0), 'fechamentos', coalesce(at.fechamentos, 0),
          'vendeu', coalesce(at.vendeu, 0), 'nao_fechou', coalesce(at.nao_fechou, 0), 'gerou_doc', coalesce(at.gerou_doc, 0), 'sem_doc', coalesce(at.sem_doc, 0),
          'nota_media', at.nota_media, 'avaliados', coalesce(at.avaliados, 0), 'duracao_min', at.duracao_min),
      'vendas', jsonb_build_object('contratos', coalesce(v.contratos, 0), 'total', coalesce(v.total, 0),
          'parcelinha_qtd', coalesce(v.parcelinha_qtd, 0), 'parcelinha_total', coalesce(v.parcelinha_total, 0),
          'normal_qtd', coalesce(v.normal_qtd, 0), 'normal_total', coalesce(v.normal_total, 0),
          'embracon', coalesce(v.embracon, 0), 'ancora', coalesce(v.ancora, 0), 'antecipadas', coalesce(v.antecipadas, 0),
          'imovel', coalesce(v.imovel, 0), 'veiculo', coalesce(v.veiculo, 0), 'comissao', coalesce(v.comissao, 0)),
      'analises', coalesce(an.total, 0),
      'meta', case when m.vendedor is null then null else jsonb_build_object('parcelinha', m.meta_parcelinha, 'adesao', m.meta_adesao) end
    ) order by t.vendedor), '[]'::jsonb),
    'fotos', coalesce((select jsonb_object_agg(vendedor, foto_url) from vendedor_fotos where foto_url is not null), '{}'::jsonb)
  ) into r
  from todos t
  left join nomes n on n.vendedor = t.vendedor
  left join leads l on l.vendedor = t.vendedor
  left join origens o on o.vendedor = t.vendedor
  left join avancos a on a.vendedor = t.vendedor
  left join perdas_motivo pm on pm.vendedor = t.vendedor
  left join perdas_etapa pe on pe.vendedor = t.vendedor
  left join carteira ca on ca.vendedor = t.vendedor
  left join reunioes re on re.vendedor = t.vendedor
  left join docs d on d.vendedor = t.vendedor
  left join atend at on at.vendedor = t.vendedor
  left join vendas v on v.vendedor = t.vendedor
  left join analises an on an.vendedor = t.vendedor
  left join metas m on m.vendedor = t.vendedor
  where t.vendedor is not null;
  return r;
end $$;

revoke all on function public.reuniao_individual(date, date) from public, anon;
grant execute on function public.reuniao_individual(date, date) to authenticated;
