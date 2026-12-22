// Negócios › Documentações (só gestão): as documentações que chegam do CRM pelo webhook (n8n → doc_n8n_receber) entram
// sem vendedor; aqui a gestão vincula o vendedor e só então ela anda na Corrida da documentação.
// Também mostra, por vendedor, quantas documentações viraram venda e o tempo médio até o fechamento — o cruzamento com
// as vendas do administrativo é feito no banco (doc_documentacoes, sql/035): mesmo vendedor, venda a partir da data da
// documentação, pelo telefone (8 últimos dígitos) ou pelo nome do cliente.
let ddDados = null;
let ddCanal = null, ddRecarga = null, ddAcaoLocal = 0;
let ddPeriodo = "mes";
let ddAberto = null; // vendedor com a lista aberta
let ddPrevAberta = null; // documentação com o painel de previsão aberto

const ddMoeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const ddDias = (n) => (n === 0 ? "no mesmo dia" : n === 1 ? "1 dia" : `${n} dias`);
const ddDiasAte = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const ddTel = (t) => {
  const d = String(t || "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : t || "";
};
const ddDataCurta = (s) => { const [a, m, d] = String(s).slice(0, 10).split("-"); return `${d}/${m}/${a.slice(2)}`; };

// início do mês em Fortaleza (UTC-3), em ms
function ddInicioMes(deslocamento) {
  const local = new Date(Date.now() - DC_OFFSET);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + deslocamento, 1) + DC_OFFSET;
}
// início do dia em Fortaleza (UTC-3), em ms
function ddInicioDia() {
  const local = new Date(Date.now() - DC_OFFSET);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) + DC_OFFSET;
}
function ddFaixaPeriodo() {
  if (ddPeriodo === "hoje") return [ddInicioDia(), Infinity];
  if (ddPeriodo === "mes") return [ddInicioMes(0), Infinity];
  if (ddPeriodo === "passado") return [ddInicioMes(-1), ddInicioMes(0)];
  if (ddPeriodo === "90") return [Date.now() - 90 * 86400000, Infinity];
  return [0, Infinity];
}

async function carregarDocumentacoes() {
  const raiz = document.getElementById("sx-documentacoes");
  ddAoVivo();
  if (!raiz.childElementCount) raiz.appendChild(el("div", { class: "px-carregando" }, "Abrindo as documentações…"));
  const [d, f, v, en] = await Promise.all([
    sb.rpc("doc_documentacoes", { p_desde: null }),
    sb.from("vendedor_fotos").select("vendedor, foto_url"),
    sb.from("administrativo_vendedores").select("nome, ativo").order("nome"),
    ddBuscarEntradas(),
  ]);
  const erro = [d, f, v, en].find((r) => r.error);
  if (erro) {
    raiz.innerHTML = "";
    raiz.appendChild(el("div", { class: "empty-state" }, "Não foi possível carregar as documentações: " + erro.error.message));
    return;
  }
  ddDados = {
    docs: ddMarcarEntradas(d.data || [], en.data),
    fotos: new Map(f.data.map((x) => [x.vendedor, x.foto_url])),
    vendedores: v.data.filter((x) => x.ativo !== false && !DC_FORA.includes(x.nome)).map((x) => x.nome),
  };
  desenharDocumentacoes(raiz);
}

// "Levantando entrada" (sql/059): o cliente está juntando a entrada · "Aprovado" (sql/071): o vendedor aprovou no card do Pipeline
const ddBuscarEntradas = () => sb.from("doc_corrida").select("id, levantando_entrada, aprovado_em").or("levantando_entrada.eq.true,aprovado_em.not.is.null").range(0, 4999);
function ddMarcarEntradas(lista, linhas) {
  const por = new Map((linhas || []).map((x) => [x.id, x]));
  lista.forEach((x) => { const l = por.get(x.id); x.entrada = !!(l && l.levantando_entrada); x.aprovado_em = (l && l.aprovado_em) || null; });
  return lista;
}
// nome do cliente abre o card dele no Pipeline (sql/073: card ligado à documentação ou do mesmo celular)
const ddNomeCliente = (x) => el("button", { type: "button", class: "dd-nome-cliente", title: "Abrir o card no Pipeline",
  onclick: (e) => ddAbrirCard(x, e.currentTarget) }, x.cliente || "Cliente sem nome");
async function ddAbrirCard(x, botao) {
  if (botao) botao.disabled = true;
  try {
    const { data: id, error } = await sb.rpc("doc_card", { p_id: x.id });
    if (error) throw error;
    if (!id) { showToast(`${x.cliente || "Este cliente"} não tem card no Pipeline.`); return; }
    if (!pp || !pp.cards.some((c) => c.id === id)) await carregarPipeline(); // monta o Pipeline por trás, sem sair desta aba
    const card = pp && pp.cards.find((c) => c.id === id);
    if (card) ppModalCard(card); else showToast("Você não tem acesso a esse card no Pipeline.");
  } catch (err) {
    showToast("Não foi possível abrir o card: " + (err.message || err));
  } finally {
    if (botao) botao.disabled = false;
  }
}
const ddSeloAprovado = (x) => x.aprovado_em ? el("span", { class: "dd-chip aprovado", title: "Aprovado no Pipeline em " + dcDataHora(x.aprovado_em) }, "✅ Aprovado") : null;
const ddDiaAprovado = (iso) => ddDiaMes(new Date(new Date(iso).getTime() - DC_OFFSET).toISOString());

function ddResumo(lista) {
  const fechadas = lista.filter((x) => x.venda_id);
  const dias = fechadas.map((x) => x.dias).filter((n) => n !== null && n !== undefined);
  const media = dias.length ? dias.reduce((a, n) => a + n, 0) / dias.length : null;
  const ordenados = dias.slice().sort((a, b) => a - b);
  const mediana = ordenados.length ? ordenados[Math.floor((ordenados.length - 1) / 2)] : null;
  return { total: lista.length, fechadas: fechadas.length, conversao: lista.length ? fechadas.length / lista.length : null, media, mediana };
}
const ddMediaTxt = (m) => (m === null ? "—" : m < 1 ? "< 1 dia" : m === 1 ? "1 dia" : `${m.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} dias`);
const ddPct = (p) => (p === null ? "—" : `${Math.round(p * 100)}%`);

function desenharDocumentacoes(raiz) {
  const { docs, vendedores } = ddDados;
  const [ini, fim] = ddFaixaPeriodo();
  const semVendedor = docs.filter((x) => !x.vendedor).sort((a, b) => new Date(a.em) - new Date(b.em));
  const doPeriodo = docs.filter((x) => { const t = new Date(x.em).getTime(); return x.vendedor && t >= ini && t < fim; });
  const geral = ddResumo(doPeriodo);

  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "px-topo dd-topo" }, [
    el("div", {}, [
      el("h1", {}, "Documentações"),
      el("p", { class: "px-sub" }, "Recebidas do CRM e lançadas à mão. Vincule o vendedor para a documentação contar na corrida; o fechamento é encontrado sozinho nas vendas do administrativo."),
    ]),
    el("div", { class: "dd-topo-acoes" }, [
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => { if (!dcDados) { dcDados = { vendedores: ddDados.vendedores, fotos: ddDados.fotos, casas: 10, lancamentos: [] }; } dcModalLancar(); } }, "＋ Lançar documentação"),
    ]),
  ]));

  // aguardando vendedor
  const bloco = el("section", { class: "dd-bloco dd-espera" + (semVendedor.length ? " tem" : "") }, [
    el("div", { class: "dd-bloco-cab" }, [
      el("h2", { class: "dd-h2" }, semVendedor.length ? `⏳ Aguardando vendedor (${semVendedor.length})` : "✅ Nenhuma documentação aguardando vendedor"),
      semVendedor.length ? el("small", {}, "Só contam na corrida depois de vinculadas") : null,
    ]),
  ]);
  if (semVendedor.length) bloco.appendChild(el("div", { class: "dd-espera-lista" }, semVendedor.map((x) => el("div", { class: "dd-espera-item" }, [
    el("div", { class: "dd-espera-info" }, [
      el("strong", {}, x.cliente || "Cliente sem nome"),
      el("small", {}, [
        x.tipo ? x.tipo.charAt(0).toUpperCase() + x.tipo.slice(1) : null,
        x.valor ? ddMoeda.format(x.valor) : null,
        x.cidade ? x.cidade + (x.estado ? "/" + x.estado : "") : null,
        x.telefone ? "📞 " + ddTel(x.telefone) : null,
      ].filter(Boolean).join(" · ")),
      el("small", { class: "dd-quando" }, `Recebida ${dcDataHora(x.em)}${ddDiasAte(x.em) ? ` · há ${ddDias(ddDiasAte(x.em))}` : ""}${x.origem === "crm" ? " · CRM" : ""}`),
      x.ja_contado_para && x.ja_contado_para.length
        ? el("small", { class: "dd-repetido" }, `🔁 Este negócio já contou para ${x.ja_contado_para.join(", ")}. Vincule só se for outro vendedor; se não, descarte.`)
        : null,
    ]),
    el("div", { class: "dd-espera-acoes" }, [
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => ddVincular(x) }, "Vincular vendedor"),
      el("button", { type: "button", class: "icon-btn", title: "Editar nome e celular", "aria-label": `Editar ${x.cliente || "documentação"}`, onclick: () => ddEditar(x) }, "✏️"),
      el("button", { type: "button", class: "icon-btn", title: "Descartar", "aria-label": `Descartar documentação de ${x.cliente || "cliente"}`, onclick: () => ddDescartar(x) }, "🗑"),
    ]),
  ]))));
  raiz.appendChild(bloco);
  raiz.appendChild(ddBlocoPrevisao(docs, raiz));

  // período + números
  const periodos = [["hoje", "Hoje"], ["mes", "Este mês"], ["passado", "Mês passado"], ["90", "Últimos 90 dias"], ["tudo", "Tudo"]];
  raiz.appendChild(el("div", { class: "dd-periodo", role: "tablist", "aria-label": "Período" }, periodos.map(([k, t]) =>
    el("button", { type: "button", role: "tab", "aria-selected": String(ddPeriodo === k), class: "dd-periodo-bt" + (ddPeriodo === k ? " sel" : ""), onclick: () => { ddPeriodo = k; desenharDocumentacoes(raiz); } }, t))));
  raiz.appendChild(el("div", { class: "dc-kpis" }, [
    // total do período + quantas ainda estão em aberto (não viraram venda e o cliente não desistiu)
    dcKpi("📄", "Documentações · em aberto", geral.total ? `${geral.total} · ${doPeriodo.filter((x) => !x.venda_id && !x.desistiu).length} em aberto` : "0"),
    dcKpi("🤝", "Viraram venda", geral.total ? `${geral.fechadas} · ${ddPct(geral.conversao)}` : "—"),
    dcKpi("⏱", "Tempo médio até fechar", ddMediaTxt(geral.media)),
    dcKpi("📍", "Metade fecha em até", geral.mediana === null ? "—" : ddDias(geral.mediana)),
  ]));

  // por vendedor
  const porVendedor = new Map(vendedores.map((n) => [n, []]));
  doPeriodo.forEach((x) => { if (!porVendedor.has(x.vendedor)) porVendedor.set(x.vendedor, []); porVendedor.get(x.vendedor).push(x); });
  const linhas = [...porVendedor.entries()].map(([nome, lista]) => ({ nome, lista, r: ddResumo(lista) }))
    .sort((a, b) => b.r.total - a.r.total || b.r.fechadas - a.r.fechadas || a.nome.localeCompare(b.nome, "pt-BR"));
  const grade = el("div", { class: "dd-vendedores" });
  linhas.forEach(({ nome, lista, r }) => {
    const aberto = ddAberto === nome;
    const abertas = lista.filter((x) => !x.venda_id && !x.desistiu);
    const card = el("div", { class: "dd-vend" + (aberto ? " aberto" : "") + (r.total ? "" : " vazio") }, [
      el("button", { type: "button", class: "dd-vend-cab", "aria-expanded": String(aberto), disabled: r.total ? null : "disabled",
        onclick: () => { ddAberto = aberto ? null : nome; desenharDocumentacoes(raiz); } }, [
        avatarPerfil(nome, ddDados.fotos.get(nome), "dd-vend-foto"),
        el("div", { class: "dd-vend-nome" }, [el("strong", {}, nome), el("small", {}, r.total ? `${r.total} ${r.total === 1 ? "documentação" : "documentações"}` : "Nenhuma no período")]),
        el("div", { class: "dd-vend-num conv" }, [el("strong", {}, r.total ? ddPct(r.conversao) : "—"), el("small", {}, "viraram venda")]),
        el("div", { class: "dd-vend-num tempo" }, [el("strong", {}, ddMediaTxt(r.media)), el("small", {}, "até fechar")]),
        el("div", { class: "dd-vend-num abertas", title: `${abertas.length} em aberto de ${r.total} pegas no período` }, [el("strong", {}, r.total ? `${abertas.length}/${r.total}` : "—"), el("small", {}, "em aberto / pegas")]),
        r.total ? el("span", { class: "dd-seta", "aria-hidden": "true" }, aberto ? "▴" : "▾") : null,
      ]),
      aberto ? el("ul", { class: "dd-docs" }, lista.slice().sort((a, b) => new Date(b.em) - new Date(a.em)).map((x) => el("li", {}, [
        el("div", { class: "dd-doc-info" }, [
          el("strong", {}, [ddNomeCliente(x), ddSeloAprovado(x)]),
          el("small", {}, [dcDataHora(x.em), x.telefone ? ddTel(x.telefone) : null, x.valor ? ddMoeda.format(x.valor) : null, x.origem === "crm" ? "CRM" : "manual"].filter(Boolean).join(" · ")),
        ]),
        x.venda_id
          ? el("span", { class: "dd-chip ok", title: `Venda de ${x.venda_cliente || ""} em ${ddDataCurta(x.venda_data)}${x.venda_valor ? " · " + ddMoeda.format(x.venda_valor) : ""}` },
            `✓ Fechou ${x.dias === 0 ? "no mesmo dia" : "em " + ddDias(x.dias)} · ${ddDataCurta(x.venda_data)}`)
          : ddChipPrevisao(x, raiz),
        el("button", { type: "button", class: "icon-btn", title: "Comentários do card no Pipeline", "aria-label": `Comentários de ${x.cliente || "documentação"}`, onclick: () => ddComentarios(x) }, "💬"),
        el("button", { type: "button", class: "icon-btn", title: "Editar nome e celular", "aria-label": `Editar ${x.cliente || "documentação"}`, onclick: () => ddEditar(x) }, "✏️"),
        el("button", { type: "button", class: "icon-btn", title: "Desvincular (volta para Aguardando vendedor)", "aria-label": `Desvincular ${x.cliente || "documentação"}`, onclick: () => ddDesvincular(x) }, "↩"),
        !x.venda_id && ddPrevAberta === x.id ? ddPainelPrevisao(x, raiz) : null,
      ]))) : null,
    ]);
    grade.appendChild(card);
  });
  raiz.appendChild(el("section", { class: "dd-bloco" }, [
    el("div", { class: "dd-bloco-cab" }, [el("h2", { class: "dd-h2" }, "Por vendedor"), el("small", {}, "Toque no vendedor para ver as documentações")]),
    grade,
  ]));
  raiz.appendChild(el("p", { class: "atd-rodape" }, "🔎 O fechamento é a primeira venda do mesmo vendedor no administrativo, a partir da data da documentação, com o mesmo telefone ou o mesmo nome do cliente. Documentação em aberto há 15 dias ou mais aparece em vermelho."));
}

// ---------- previsão de fechamento (o que o vendedor disse) ----------
function ddHojeIso() {
  const d = new Date(Date.now() - DC_OFFSET);
  return d.toISOString().slice(0, 10);
}
const ddDiaMes = (iso) => { const [, m, d] = String(iso).slice(0, 10).split("-"); return `${d}/${m}`; };

function ddChipPrevisao(x, raiz, redesenhar = () => desenharDocumentacoes(raiz)) {
  const hoje = ddHojeIso();
  let cls, txt, dica;
  if (x.desistiu) { cls = "desistiu"; txt = "🚫 Cliente desistiu"; dica = "Marcado como desistência"; }
  else if (x.entrada) { cls = "entrada"; txt = "💰 Levantando entrada" + (x.previsao ? ` · prev. ${ddDiaMes(x.previsao)}` : ""); dica = "O cliente está juntando a entrada"; }
  else if (x.previsao) {
    if (x.previsao < hoje) { cls = "parada"; txt = `⚠ Previsão era ${ddDiaMes(x.previsao)}`; dica = "A data prevista passou e a venda não apareceu no administrativo"; }
    else { cls = "prevista"; txt = x.previsao === hoje ? "📅 Previsto para hoje" : `📅 Previsto ${ddDiaMes(x.previsao)}`; dica = "Previsão de fechamento informada pelo vendedor"; }
  } else { cls = ddDiasAte(x.em) >= 15 ? "parada" : "aberta"; txt = `Em aberto há ${ddDias(ddDiasAte(x.em))}`; dica = "Sem previsão de fechamento — toque para marcar"; }
  const aberto = ddPrevAberta === x.id;
  return el("button", { type: "button", class: `dd-chip dd-chip-prev ${cls}`, title: dica, "aria-expanded": String(aberto),
    "aria-label": `Previsão de fechamento de ${x.cliente || "cliente"}: ${txt}`,
    onclick: () => { ddPrevAberta = aberto ? null : x.id; redesenhar(); } }, `${txt} ${aberto ? "▴" : "▾"}`);
}

// card "Previsão de vendas · próximos 3 dias" (hoje, amanhã e depois de amanhã), independe do filtro de período
function ddBlocoPrevisao(docs, raiz) {
  const hoje = ddHojeIso();
  const dias = [0, 1, 2].map((n) => { const d = new Date(hoje + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); });
  const semana = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
  const rotulo = (iso, i) => i === 0 ? "Hoje" : i === 1 ? "Amanhã" : `${semana[new Date(iso + "T12:00:00Z").getUTCDay()]}, ${ddDiaMes(iso)}`;
  const entrada = docs.filter((x) => x.vendedor && !x.venda_id && !x.desistiu && x.entrada).sort((a, b) => (Number(b.valor) || 0) - (Number(a.valor) || 0));
  const aprovados = docs.filter((x) => x.vendedor && !x.venda_id && !x.desistiu && x.aprovado_em).sort((a, b) => new Date(b.aprovado_em) - new Date(a.aprovado_em));
  const abertas = docs.filter((x) => x.vendedor && !x.venda_id && !x.desistiu && !x.entrada && x.previsao);
  const prox = abertas.filter((x) => x.previsao >= dias[0] && x.previsao <= dias[2]);
  const vencidas = abertas.filter((x) => x.previsao < hoje);
  const soma = (l) => l.reduce((a, x) => a + (Number(x.valor) || 0), 0);
  const total = soma(prox);

  const itemPrev = (x, extra) => el("li", {}, [
    avatarPerfil(x.vendedor, ddDados.fotos.get(x.vendedor), "dd-prev-foto"),
    el("div", {}, [el("strong", {}, ddNomeCliente(x)), el("small", {}, [dcPrimeiro(x.vendedor), x.valor ? ddMoeda.format(x.valor) : null, extra].filter(Boolean).join(" · "))]),
  ]);
  const colEntrada = el("div", { class: "dd-prev-dia dd-prev-entrada-col" + (entrada.length ? "" : " vazio") }, [
    el("div", { class: "dd-prev-dia-cab" }, [
      el("strong", {}, "💰 Levantando entrada"),
      el("small", {}, entrada.length ? `${entrada.length} · ${ddMoeda.format(soma(entrada))}` : "nenhuma"),
    ]),
    entrada.length
      ? el("ul", { class: "dd-prev-lista" }, entrada.map((x) => itemPrev(x, x.previsao ? "prev. " + ddDiaMes(x.previsao) : null)))
      : el("p", { class: "dd-prev-nada" }, "Ninguém juntando entrada agora"),
  ]);
  const colAprovados = el("div", { class: "dd-prev-dia dd-prev-aprovado-col" + (aprovados.length ? "" : " vazio") }, [
    el("div", { class: "dd-prev-dia-cab" }, [
      el("strong", {}, "✅ Aprovados"),
      el("small", {}, aprovados.length ? `${aprovados.length} · ${ddMoeda.format(soma(aprovados))}` : "nenhum"),
    ]),
    aprovados.length
      ? el("ul", { class: "dd-prev-lista" }, aprovados.map((x) => itemPrev(x, "aprovado " + ddDiaAprovado(x.aprovado_em))))
      : el("p", { class: "dd-prev-nada" }, "Nenhum cliente aprovado esperando fechar"),
  ]);
  const colunas = el("div", { class: "dd-prev-dias" }, dias.map((iso, i) => {
    const doDia = prox.filter((x) => x.previsao === iso).sort((a, b) => (Number(b.valor) || 0) - (Number(a.valor) || 0));
    return el("div", { class: "dd-prev-dia" + (doDia.length ? "" : " vazio") }, [
      el("div", { class: "dd-prev-dia-cab" }, [
        el("strong", {}, rotulo(iso, i)),
        el("small", {}, doDia.length ? `${doDia.length} · ${ddMoeda.format(soma(doDia))}` : "nenhuma"),
      ]),
      doDia.length
        ? el("ul", { class: "dd-prev-lista" }, doDia.map((x) => itemPrev(x)))
        : el("p", { class: "dd-prev-nada" }, "Sem previsão para este dia"),
    ]);
  }).concat([colEntrada, colAprovados]));

  return el("section", { class: "dd-bloco dd-prev-bloco" }, [
    el("div", { class: "dd-bloco-cab" }, [
      el("h2", { class: "dd-h2" }, "📅 Previsão de vendas · próximos 3 dias"),
      el("small", {}, "Pela data que o vendedor informou em cada documentação"),
    ]),
    el("div", { class: "dd-prev-resumo" }, [
      el("div", {}, [el("strong", {}, String(prox.length)), el("small", {}, prox.length === 1 ? "cliente previsto" : "clientes previstos")]),
      el("div", {}, [el("strong", {}, total ? ddMoeda.format(total) : "—"), el("small", {}, "em valor de bem")]),
      el("div", { class: "entrada" }, [el("strong", {}, String(entrada.length)), el("small", {}, "levantando entrada")]),
      el("div", { class: "aprovado" }, [el("strong", {}, String(aprovados.length)), el("small", {}, aprovados.length === 1 ? "aprovado" : "aprovados")]),
      vencidas.length
        ? el("div", { class: "alerta" }, [el("strong", {}, String(vencidas.length)), el("small", {}, vencidas.length === 1 ? "previsão vencida sem venda" : "previsões vencidas sem venda")])
        : null,
    ]),
    colunas,
  ]);
}

function ddPainelPrevisao(x, raiz, recarregar = carregarDocumentacoes) {
  const data = el("input", { type: "date", class: "ap-input dd-prev-data", value: x.previsao || "", "aria-label": "Data prevista para o fechamento" });
  const salvar = async (p_data, p_desistiu, msg) => {
    painel.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
    const { error } = await sb.rpc("doc_previsao", { p_id: x.id, p_data, p_desistiu });
    if (error) { showToast("Não foi possível salvar a previsão: " + error.message); painel.querySelectorAll("button, input").forEach((b) => (b.disabled = false)); return; }
    ddPrevAberta = null;
    ddAcaoLocal = Date.now();
    showToast(msg);
    recarregar();
  };
  const painel = el("div", { class: "dd-prev-painel" }, [
    el("div", { class: "dd-prev-linha" }, [
      el("label", { class: "atd-rot" }, "Previsão de fechamento"),
      data,
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => {
        if (!data.value) { showToast("Escolha a data prevista para o fechamento."); data.focus(); return; }
        salvar(data.value, false, `Previsão marcada para ${ddDiaMes(data.value)}.`);
      } }, "Salvar data"),
      el("button", { type: "button", class: "btn btn-secondary btn-sm dd-prev-desistiu", disabled: x.desistiu ? "disabled" : null,
        onclick: () => ddModalDesistiu(x, recarregar) }, "🚫 Cliente desistiu"),
      el("button", { type: "button", class: "btn btn-secondary btn-sm dd-prev-entrada" + (x.entrada ? " ligado" : ""), "aria-pressed": String(!!x.entrada),
        onclick: async () => {
          painel.querySelectorAll("button, input").forEach((b) => (b.disabled = true));
          const { error } = await sb.rpc("doc_entrada", { p_id: x.id, p_ligado: !x.entrada });
          if (error) { showToast("Não foi possível salvar: " + error.message); painel.querySelectorAll("button, input").forEach((b) => (b.disabled = false)); return; }
          ddPrevAberta = null; ddAcaoLocal = Date.now();
          showToast(x.entrada ? `${x.cliente || "Cliente"}: tirado de “Levantando entrada”.` : `${x.cliente || "Cliente"} está levantando a entrada.`);
          recarregar();
        } }, x.entrada ? "💰 Tirar “Levantando entrada”" : "💰 Levantando entrada"),
      el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => ddComentarios(x) }, "💬 Comentários"),
      x.previsao || x.desistiu || x.entrada
        ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => salvar(null, false, "Previsão removida.") }, "Limpar")
        : null,
    ]),
    x.previsao_em ? el("small", { class: "dd-prev-quando" }, `Marcado em ${dcDataHora(x.previsao_em)}`) : null,
  ]);
  return painel;
}

// ---------- cliente desistiu → marca a documentação e o card do Pipeline como perdido, com o motivo (sql/085) ----------
function ddModalDesistiu(x, recarregar = carregarDocumentacoes) {
  const motivos = typeof PIPE_MOTIVOS !== "undefined" ? PIPE_MOTIVOS : ["Sem entrada", "Não quer consórcio", "Quer à vista", "Já comprou", "Outro"];
  let motivo = null;
  const grade = el("div", { class: "pp-motivos" });
  const pintar = () => {
    grade.innerHTML = "";
    motivos.forEach((m) => grade.appendChild(el("button", { type: "button", class: "pp-motivo" + (motivo === m ? " sel" : ""), "aria-pressed": String(motivo === m), onclick: () => { motivo = m; pintar(); } }, m)));
  };
  pintar();
  const obs = el("textarea", { class: "ap-input", rows: "2", maxlength: "500", placeholder: "Detalhe (opcional)" });
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, "🚫 Confirmar desistência");
  const fechar = dcModal(`Cliente desistiu: ${x.cliente || "cliente"}`, "Por que o cliente desistiu? O card dele no Pipeline vai para Perdido com esse motivo.", [el("div", { class: "field" }, [grade]), el("div", { class: "field" }, [obs]), erro, ok]);
  ok.addEventListener("click", async () => {
    if (!motivo) { erro.textContent = "Escolha o motivo."; erro.classList.remove("hidden"); return; }
    ok.disabled = true;
    const { data, error } = await sb.rpc("doc_desistiu", { p_id: x.id, p_motivo: motivo, p_obs: obs.value.trim() || null });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível salvar: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    ddPrevAberta = null; ddAcaoLocal = Date.now();
    showToast(`${x.cliente || "Cliente"} marcado como desistência${data ? " e perdido no Pipeline" : " (sem card aberto no Pipeline)"}.`);
    recarregar();
  });
}

// ---------- comentários do card do cliente no Pipeline (sql/059: card ligado à documentação ou mesmo telefone) ----------
async function ddComentarios(x) {
  const lista = el("div", { class: "dd-coments" }, el("p", { class: "pv-muted" }, "Carregando comentários…"));
  // comentar daqui grava no card do Pipeline (sql/060)
  const texto = el("textarea", { class: "ap-input dd-coment-txt", rows: "2", maxlength: "2000", placeholder: "Escreva um comentário para o card do cliente…" });
  const enviar = el("button", { type: "button", class: "btn btn-primary btn-sm" }, "Comentar");
  const novo = el("div", { class: "dd-coment-novo" }, [texto, enviar]);
  dcModal(`💬 Comentários: ${x.cliente || "cliente"}`, "Tudo o que foi comentado no card do cliente no Pipeline", [novo, lista]);
  const pintar = (data) => {
    lista.innerHTML = "";
    if (!data.length) { lista.appendChild(el("p", { class: "px-vazio" }, "Nenhum comentário no Pipeline para este cliente.")); return; }
    const cards = [...new Set(data.map((m) => m.card_id))];
    data.forEach((m) => {
      // mais de um card com o mesmo telefone: cada comentário diz de qual card veio
      const robo = !String(m.autor || "").includes("@");
      const nome = (m.autor_nome || String(m.autor || "").split("@")[0]).replace(" 🤖", "");
      lista.appendChild(el("div", { class: "dd-coment" }, [
        el("div", { class: "dd-coment-cab" }, [
          el("strong", {}, (robo ? "🤖 " : "") + nome),
          el("small", {}, dcDataHora(m.em) + (m.editado_em ? " · editado" : "") + (cards.length > 1 ? ` · card ${m.card_nome}${m.card_vendedor ? " (" + dcPrimeiro(m.card_vendedor) + ")" : ""}` : "")),
        ]),
        el("p", {}, m.texto),
      ]));
    });
  };
  const comentar = async () => {
    const t = texto.value.trim();
    if (!t) { texto.focus(); return; }
    enviar.disabled = true; texto.disabled = true;
    const { data, error } = await sb.rpc("doc_comentar", { p_id: x.id, p_texto: t });
    enviar.disabled = false; texto.disabled = false;
    if (error) { showToast("Não foi possível comentar: " + error.message); return; }
    texto.value = "";
    showToast("Comentário salvo no card do Pipeline.");
    pintar(data || []);
  };
  enviar.addEventListener("click", comentar);
  texto.addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) comentar(); });
  const { data, error } = await sb.rpc("doc_comentarios", { p_id: x.id });
  if (error) { lista.innerHTML = ""; lista.appendChild(el("p", { class: "auth-error" }, "Não foi possível carregar: " + error.message)); return; }
  pintar(data || []);
}

// ---------- ações ----------
function ddVincular(x) {
  let escolhido = null;
  const grade = el("div", { class: "dc-escolha" });
  const pintar = () => {
    grade.innerHTML = "";
    // mesmo negócio já contado para um vendedor: ele não pode receber de novo (outro vendedor pode)
    const jaContado = new Set(x.ja_contado_para || []);
    ddDados.vendedores.forEach((n) => grade.appendChild(el("button", { type: "button", class: "dc-escolha-item" + (n === escolhido ? " sel" : "") + (jaContado.has(n) ? " bloqueado" : ""),
      disabled: jaContado.has(n) ? "disabled" : null, title: jaContado.has(n) ? "Este negócio já foi contado para " + n : null,
      onclick: () => { escolhido = n; pintar(); } }, [
      avatarPerfil(n, ddDados.fotos.get(n), "dc-escolha-foto"),
      el("span", {}, jaContado.has(n) ? "já contou" : dcPrimeiro(n)),
    ])));
  };
  pintar();
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, "Vincular e avançar na corrida");
  const fechar = dcModal("Vincular vendedor", `${x.cliente || "Cliente sem nome"}${x.telefone ? " · " + ddTel(x.telefone) : ""} · recebida ${dcDataHora(x.em)}`, [
    el("div", { class: "field" }, [grade]),
    erro, ok,
  ]);
  ok.addEventListener("click", async () => {
    erro.classList.add("hidden");
    if (!escolhido) { erro.textContent = "Escolha o vendedor."; erro.classList.remove("hidden"); return; }
    ok.disabled = true;
    const { error } = await sb.rpc("doc_vincular", { p_id: x.id, p_vendedor: escolhido });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível vincular: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    ddAcaoLocal = Date.now();
    dcAcaoLocal = Date.now();
    showToast(`🏃 ${dcPrimeiro(escolhido)} avançou uma casa na corrida!`);
    carregarDocumentacoes();
  });
}
function ddEditar(x) {
  const nome = el("input", { type: "text", class: "ap-input", maxlength: "120", placeholder: "Nome do cliente", autocomplete: "off" });
  nome.value = x.cliente || "";
  const tel = el("input", { type: "tel", class: "ap-input", maxlength: "20", placeholder: "(88) 99999-9999", autocomplete: "off", inputmode: "tel" });
  tel.value = x.telefone ? ddTel(x.telefone) : "";
  const valor = dcCampoValor(x.valor);
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, "Salvar");
  const fechar = dcModal("Editar documentação", `${x.vendedor ? x.vendedor + " · " : ""}${dcDataHora(x.em)}`, [
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Cliente"), nome]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Celular"), tel]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Valor do bem"), valor]),
    el("p", { class: "atd-dica" }, "Com o nome completo e o celular, o sistema encontra sozinho a venda desse cliente no administrativo e calcula o tempo até o fechamento."),
    erro, ok,
  ]);
  setTimeout(() => nome.focus(), 50);
  ok.addEventListener("click", async () => {
    erro.classList.add("hidden");
    const digitos = tel.value.replace(/\D/g, "");
    if (tel.value.trim() && digitos.length < 10) { erro.textContent = "Celular incompleto: use DDD + número."; erro.classList.remove("hidden"); return; }
    const v = dcLerValor(valor.value);
    if (valor.value.trim() && v === null) { erro.textContent = "Valor do bem inválido."; erro.classList.remove("hidden"); return; }
    ok.disabled = true;
    const { error } = await sb.rpc("doc_editar", { p_id: x.id, p_cliente: nome.value.trim() || null, p_telefone: digitos || null, p_valor: v });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível salvar: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    ddAcaoLocal = Date.now();
    showToast("Documentação atualizada.");
    carregarDocumentacoes();
  });
}
async function ddDesvincular(x) {
  if (!confirm(`Desvincular ${x.cliente || "esta documentação"} de ${x.vendedor}?\n\nEla volta para "Aguardando vendedor" e ${dcPrimeiro(x.vendedor)} volta uma casa na corrida.`)) return;
  const { error } = await sb.rpc("doc_desvincular", { p_id: x.id });
  if (error) { showToast("Não foi possível desvincular: " + error.message); return; }
  ddAcaoLocal = Date.now();
  carregarDocumentacoes();
}
async function ddDescartar(x) {
  if (!confirm(`Descartar a documentação de ${x.cliente || "cliente sem nome"}?\n\nUse quando ela chegou repetida ou por engano. Não dá para desfazer.`)) return;
  const { error } = await sb.rpc("doc_remover", { p_id: x.id });
  if (error) { showToast("Não foi possível descartar: " + error.message); return; }
  ddAcaoLocal = Date.now();
  showToast("Documentação descartada.");
  carregarDocumentacoes();
}

// ---------- ao vivo: documentação nova do CRM aparece sozinha ----------
function ddAoVivo() {
  if (ddCanal) return;
  ddCanal = sb.channel("negocios-documentacoes")
    .on("postgres_changes", { event: "*", schema: "public", table: "doc_corrida" }, (msg) => {
      if (msg.eventType === "INSERT" && msg.new && !msg.new.vendedor && Date.now() - ddAcaoLocal > 4000) showToast("📄 Documentação nova do CRM aguardando vendedor");
      clearTimeout(ddRecarga);
      ddRecarga = setTimeout(() => {
        const raiz = document.getElementById("sx-documentacoes");
        if (raiz && !raiz.classList.contains("hidden")) carregarDocumentacoes();
      }, 600);
    })
    .subscribe();
}

// ---------- Minhas documentações (vendedor): só as dele, com a previsão de fechamento que ele mesmo marca ----------
let mdDados = null;
async function carregarMinhasDocs() {
  const raiz = document.getElementById("sx-minhas-docs");
  if (!raiz.childElementCount) raiz.appendChild(el("div", { class: "px-carregando" }, "Abrindo suas documentações…"));
  const [{ data, error }, en] = await Promise.all([sb.rpc("doc_minhas_documentacoes"), ddBuscarEntradas()]);
  if (error || en.error) { raiz.innerHTML = ""; raiz.appendChild(el("div", { class: "empty-state" }, "Não foi possível carregar: " + (error || en.error).message)); return; }
  mdDados = ddMarcarEntradas(data || [], en.data);
  desenharMinhasDocs(raiz);
}

function desenharMinhasDocs(raiz) {
  const [ini, fim] = ddFaixaPeriodo();
  const doPeriodo = mdDados.filter((x) => { const t = new Date(x.em).getTime(); return t >= ini && t < fim; });
  const r = ddResumo(doPeriodo);
  const abertas = mdDados.filter((x) => !x.venda_id && !x.desistiu);
  const semPrev = abertas.filter((x) => !x.previsao);
  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "px-topo dd-topo" }, [
    el("div", {}, [
      el("h1", {}, "Minhas documentações"),
      el("p", { class: "px-sub" }, "As documentações que você pegou. Marque a previsão de fechamento de cada cliente — o fechamento aparece sozinho quando o administrativo cadastra a venda."),
    ]),
  ]));
  if (semPrev.length) raiz.appendChild(el("div", { class: "md-aviso" }, `📅 ${semPrev.length} ${semPrev.length === 1 ? "documentação em aberto está" : "documentações em aberto estão"} sem previsão de fechamento. Toque em “Em aberto” para marcar a data.`));
  const periodos = [["hoje", "Hoje"], ["mes", "Este mês"], ["passado", "Mês passado"], ["90", "Últimos 90 dias"], ["tudo", "Tudo"]];
  raiz.appendChild(el("div", { class: "dd-periodo", role: "tablist", "aria-label": "Período" }, periodos.map(([k, t]) =>
    el("button", { type: "button", role: "tab", "aria-selected": String(ddPeriodo === k), class: "dd-periodo-bt" + (ddPeriodo === k ? " sel" : ""), onclick: () => { ddPeriodo = k; desenharMinhasDocs(raiz); } }, t))));
  raiz.appendChild(el("div", { class: "dc-kpis" }, [
    dcKpi("📄", "Documentações · em aberto", r.total ? `${r.total} · ${doPeriodo.filter((x) => !x.venda_id && !x.desistiu).length} em aberto` : "0"),
    dcKpi("🤝", "Viraram venda", r.total ? `${r.fechadas} · ${ddPct(r.conversao)}` : "—"),
    dcKpi("⏱", "Tempo médio até fechar", ddMediaTxt(r.media)),
    dcKpi("📂", "Em aberto / pegas (todas)", mdDados.length ? `${abertas.length}/${mdDados.length}` : "—"),
  ]));
  const lista = doPeriodo.slice().sort((a, b) => new Date(b.em) - new Date(a.em));
  raiz.appendChild(el("section", { class: "dd-bloco" }, [
    el("div", { class: "dd-bloco-cab" }, [el("h2", { class: "dd-h2" }, "Documentações do período"), el("small", {}, `${lista.length}`)]),
    lista.length ? el("ul", { class: "dd-docs md-docs" }, lista.map((x) => el("li", {}, [
      el("div", { class: "dd-doc-info" }, [
        el("strong", {}, [ddNomeCliente(x), ddSeloAprovado(x)]),
        el("small", {}, [dcDataHora(x.em), x.telefone ? ddTel(x.telefone) : null, x.valor ? ddMoeda.format(x.valor) : null].filter(Boolean).join(" · ")),
      ]),
      x.venda_id
        ? el("span", { class: "dd-chip ok" }, `✓ Fechou ${x.dias === 0 ? "no mesmo dia" : "em " + ddDias(x.dias)} · ${ddDataCurta(x.venda_data)}`)
        : ddChipPrevisao(x, raiz, () => desenharMinhasDocs(raiz)),
      el("button", { type: "button", class: "icon-btn", title: "Comentários do card no Pipeline", "aria-label": `Comentários de ${x.cliente || "documentação"}`, onclick: () => ddComentarios(x) }, "💬"),
      !x.venda_id && ddPrevAberta === x.id ? ddPainelPrevisao(x, raiz, carregarMinhasDocs) : null,
    ]))) : el("p", { class: "px-vazio" }, "Nenhuma documentação neste período."),
  ]));
}
