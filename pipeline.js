// Negócios › Pipeline — quadro de negócios (substituto do quadro do CRM). Banco: sql/041_pipeline.sql.
// Acesso (sql/043): o dono vê tudo; vendedor em pipe_liberados vê/mexe só nos próprios cards; os outros veem "em breve".
// Etapas na ordem do funil. Reciclagem (1ª coluna) = leads que a GESTÃO coloca para follow-up; "Perdeu" manda o card
// para a etapa oculta "perdido" (some do quadro; sql/054). A aba Distribuir (dono) marca vários e redistribui em lote.
const PIPE_ETAPAS = [
  { id: "reciclagem", nome: "Reciclagem", dica: "Leads para follow-up (a gestão coloca aqui)" },
  { id: "oportunidade", nome: "Oportunidade", dica: "Lead novo" },
  { id: "contato", nome: "1º contato", dica: "Conseguiu falar com o lead" },
  { id: "agendamento", nome: "Agendamento", dica: "Reunião marcada" },
  { id: "reuniao", nome: "Reunião", dica: "Reunião feita" },
  { id: "documentacao", nome: "Documentação", dica: "Pegou a documentação" },
  { id: "negociacao", nome: "Em negociação", dica: "Documentação entregue, mas demorando a fechar" },
  { id: "fechado", nome: "Fechado", dica: "Venda feita" },
];
const PIPE_NOME_ETAPA = { perdido: "Perdido", reciclagem: "Reciclagem", ...Object.fromEntries(PIPE_ETAPAS.map((e) => [e.id, e.nome])) };
const PIPE_MOTIVOS = ["Não respondeu às 3 tentativas", "Sumiu sem proposta", "Sumiu com proposta", "Curioso", "Já comprou", "Sem entrada", "Não quer consórcio", "Quer à vista", "Número errado", "Outro"]; // mesmos do Convex
const PIPE_TIPOS = ["Imóvel", "Automóvel", "Moto", "Pesados", "Serviços", "Outro"];
const PIPE_CORES = ["#111827", "#dc2626", "#ea580c", "#ca8a04", "#65a30d", "#059669", "#0891b2", "#2563eb", "#7c3aed", "#db2777"];

let pp = null;                 // { cards, etiquetas, cardEtiq: Map(card → Set(etiqueta)), vendedores, fotos }
let ppVista = "quadro";        // "quadro" | "reciclagem"
let ppFiltro = null;           // ver ppFiltrosVazios
let ppFiltrosAberto = false;
let ppRecSel = new Set();      // cards marcados na reciclagem
let ppCanal = null, ppRecarga = null;

const ppMoeda = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const ppDiasDesde = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const ppTelDigitos = (t) => String(t || "").replace(/\D/g, "");
const ppWhats = (t) => { const d = ppTelDigitos(t); return d ? `https://wa.me/${d.length <= 11 ? "55" + d : d}` : null; };
let ppAcesso = null;           // { dono: bool, vendedor: nome | null } — vem do banco (pipe_meu_acesso)
const ppDono = () => !!(ppAcesso && ppAcesso.dono);

// datetime-local (horário de Fortaleza) <-> ISO
const ppParaLocal = (iso) => (iso ? new Date(new Date(iso).getTime() - DC_OFFSET).toISOString().slice(0, 16) : "");
const ppDeLocal = (v) => (v ? new Date(new Date(v + ":00Z").getTime() + DC_OFFSET).toISOString() : null);

// o banco devolve no máximo 1000 linhas por consulta: busca de 1000 em 1000 até acabar,
// 4 páginas por vez em paralelo (antes era uma atrás da outra)
async function ppTudo(consulta) {
  const tudo = [];
  for (let ini = 0; ; ini += 4000) {
    const paginas = await Promise.all([0, 1, 2, 3].map((k) => consulta().range(ini + k * 1000, ini + k * 1000 + 999)));
    for (const { data, error } of paginas) {
      if (error) return { data: null, error };
      tudo.push(...data);
      if (data.length < 1000) return { data: tudo, error: null };
    }
  }
}

async function carregarPipeline() {
  const raiz = document.getElementById("sx-pipeline");
  if (ppAcesso && ppAcesso.email !== perms.email) ppAcesso = null; // trocou de usuário sem recarregar
  if (!ppAcesso) {
    const { data, error } = await sb.rpc("pipe_meu_acesso");
    ppAcesso = { ...(error ? { dono: false, vendedor: null } : data), email: perms.email };
  }
  if (!ppAcesso.dono && !ppAcesso.vendedor) { desenharPipelineEmBreve(raiz); return; }
  if (!ppDono()) ppVista = "quadro";
  ppAoVivo();
  if (!raiz.childElementCount) raiz.appendChild(el("div", { class: "px-carregando" }, "Abrindo o pipeline…"));
  if (!ppFiltro) ppFiltro = ppFiltrosVazios();
  const [c, e, ce, f, v, cm, ap] = await Promise.all([
    ppTudo(() => sb.from("pipe_cards").select("*").order("id")),
    sb.from("pipe_etiquetas").select("*").order("nome"),
    ppTudo(() => sb.from("pipe_card_etiquetas").select("card_id, etiqueta_id").order("card_id").order("etiqueta_id")),
    sb.from("vendedor_fotos").select("vendedor, foto_url"),
    sb.from("administrativo_vendedores").select("nome, ativo").order("nome"),
    ppTudo(() => sb.from("pipe_comentarios").select("card_id").order("id")),
    ppTudo(() => sb.from("doc_corrida").select("id, aprovado_em").not("aprovado_em", "is", null).order("id")),
  ]);
  const erro = [c, e, ce, f, v, cm, ap].find((r) => r.error);
  if (erro) { raiz.innerHTML = ""; raiz.appendChild(el("div", { class: "empty-state" }, "Não foi possível abrir o pipeline: " + erro.error.message)); return; }
  const cardEtiq = new Map();
  ce.data.forEach((x) => { if (!cardEtiq.has(x.card_id)) cardEtiq.set(x.card_id, new Set()); cardEtiq.get(x.card_id).add(x.etiqueta_id); });
  const comentarios = new Map();
  cm.data.forEach((x) => comentarios.set(x.card_id, (comentarios.get(x.card_id) || 0) + 1));
  pp = {
    cards: c.data,
    comentarios,
    aprovados: new Map(ap.data.map((x) => [x.id, x.aprovado_em])), // doc_id → quando foi aprovado
    etiquetas: e.data,
    cardEtiq,
    fotos: new Map(f.data.map((x) => [x.vendedor, x.foto_url])),
    vendedores: v.data.filter((x) => x.ativo !== false && !DC_FORA.includes(x.nome)).map((x) => x.nome),
  };
  // quem tem card mas não é vendedor ativo (veio do Convex, já saiu): aparece no filtro para redistribuir
  pp.antigos = [...new Set(c.data.map((x) => x.vendedor).filter((n) => n && !pp.vendedores.includes(n)))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  desenharPipeline(raiz);
}

function desenharPipelineEmBreve(raiz) {
  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "pp-embreve" }, [
    el("div", { class: "pp-embreve-ic", "aria-hidden": "true" }, "🚧"),
    el("h1", {}, "Pipeline · em breve"),
    el("p", {}, "Aqui vai ficar o quadro dos seus clientes, etapa por etapa, no lugar do CRM. Assim que estiver pronto, a gente avisa."),
  ]));
}

const PIPE_EMOJI_BEM = { "Imóvel": "🏠", "Automóvel": "🚗", "Moto": "🏍️", "Pesados": "🚚", "Serviços": "🛠️", "Outro": "📦" };
const ppEmojiBem = (t) => PIPE_EMOJI_BEM[t] || "❔";
// dias sem atividade (mudança de etapa, comentário ou troca de vendedor zeram)
// ordem da coluna = posicao, maior em cima (sql/058): criar, mudar de etapa ou redistribuir joga para o topo;
// o vendedor pode arrastar o card para cima/baixo na mesma coluna
const ppOrdem = (x) => Number(x.posicao) || 0;
const ppParado = (x) => ppDiasDesde(x.atividade_em || x.etapa_desde);

// opções de etapa: Reciclagem só para o dono (ou se o card já está lá); Perdido só aparece se o card já está perdido
const ppOpcoesEtapa = (atual) => [
  ...(atual === "perdido" ? [el("option", { value: "perdido" }, "Perdido")] : []),
  ...PIPE_ETAPAS.filter((e) => e.id !== "reciclagem" || ppDono() || atual === "reciclagem").map((e) => el("option", { value: e.id }, e.nome)),
];
const PP_SO_GESTAO_REC = "A Reciclagem é preenchida pela gestão. Se o lead foi perdido, use “Perdeu” no card.";

function ppFiltrosVazios() {
  return { vendedor: "", etiqueta: "", busca: "", criadoDe: "", criadoAte: "", paradoMin: "", status: "perdidos", etapas: new Set(), motivos: new Set(), bens: new Set() };
}
// quantos filtros estão ligados (para o número no botão Filtros)
function ppQtdFiltros() {
  const f = ppFiltro;
  let n = [f.etiqueta, f.criadoDe, f.criadoAte, f.paradoMin].filter(Boolean).length;
  if (ppVista === "reciclagem") n += (f.motivos.size ? 1 : 0) + (f.bens.size ? 1 : 0);
  return n;
}

// telefone para busca: sem 55 e sem o 9 do celular (no banco tem número com e sem o 9; o vendedor digita de qualquer jeito)
function ppTelBusca(d, digitado) {
  if (d.length >= 12 && d.startsWith("55")) d = d.slice(2);
  if (d.length === 11 && d[2] === "9") d = d.slice(0, 2) + d.slice(3);
  else if (digitado && d.length === 9 && d[0] === "9") d = d.slice(1); // digitou sem DDD
  return d;
}

// filtros comuns (quadro e reciclagem)
function ppVisiveis(lista) {
  const f = ppFiltro;
  const b = f.busca.trim().toLowerCase();
  const bDig = ppTelDigitos(b), bTel = ppTelBusca(bDig, true);
  const de = f.criadoDe ? new Date(f.criadoDe + "T00:00:00-03:00").getTime() : -Infinity;
  const ate = f.criadoAte ? new Date(f.criadoAte + "T23:59:59-03:00").getTime() : Infinity;
  const min = f.paradoMin === "" ? 0 : Number(f.paradoMin);
  return lista.filter((x) => {
    const criado = new Date(x.criado_em).getTime();
    return (!f.vendedor || (f.vendedor === "—" ? !x.vendedor : x.vendedor === f.vendedor)) &&
      (!f.etiqueta || (pp.cardEtiq.get(x.id) || new Set()).has(Number(f.etiqueta))) &&
      (!b || (x.nome || "").toLowerCase().includes(b) || (bDig.length >= 4 && (ppTelDigitos(x.telefone).includes(bDig) || ppTelBusca(ppTelDigitos(x.telefone)).includes(bTel)))) &&
      criado >= de && criado <= ate &&
      (!min || ppParado(x) >= min);
  });
}

function ppPainelFiltros(raiz) {
  const f = ppFiltro;
  const redesenhar = () => desenharPipeline(raiz);
  const campo = (rot, controle) => el("div", { class: "field" }, [el("label", { class: "atd-rot" }, rot), controle]);
  const sel = (valor, opcoes, aoMudar, rot) => { const s = el("select", { class: "ap-input", "aria-label": rot, onchange: (e) => { aoMudar(e.target.value); redesenhar(); } }, opcoes.map(([v, t]) => el("option", { value: v }, t))); s.value = valor; return s; };
  const data = (valor, aoMudar, rot) => el("input", { type: "date", class: "ap-input", value: valor, "aria-label": rot, onchange: (e) => { aoMudar(e.target.value); redesenhar(); } });
  const chips = (lista, conjunto, rotulo) => el("div", { class: "pp-motivos" }, lista.map(([v, txt]) => el("button", { type: "button", class: "pp-motivo" + (conjunto.has(v) ? " sel" : ""), "aria-pressed": String(conjunto.has(v)),
    onclick: () => { conjunto.has(v) ? conjunto.delete(v) : conjunto.add(v); redesenhar(); } }, txt)));

  const rec = ppVista === "reciclagem";
  const motivosExistentes = [...new Set(pp.cards.filter(ppComMotivo).map((x) => x.perdido_motivo || "Sem motivo"))];
  const ordemBem = ["Imóvel", "Automóvel", "Moto", "Pesados", "Outro", "Sem tipo"];
  const bensExistentes = [...new Set(pp.cards.filter((x) => x.etapa !== "fechado").map(ppBemDe))]
    .sort((a, b) => (ordemBem.indexOf(a) + 1 || 99) - (ordemBem.indexOf(b) + 1 || 99));
  return el("div", { class: "pp-filtros-painel" }, [
    el("div", { class: "pp-filtros-grade" }, [
      campo("Etiqueta", sel(f.etiqueta, [["", "Todas"], ...pp.etiquetas.map((e) => [String(e.id), e.nome])], (v) => (f.etiqueta = v), "Etiqueta")),
      campo("Parado há", sel(f.paradoMin, [["", "Qualquer tempo"], ["1", "1 dia ou mais"], ["3", "3 dias ou mais"], ["7", "7 dias ou mais"], ["15", "15 dias ou mais"], ["30", "30 dias ou mais"]], (v) => (f.paradoMin = v), "Dias parado")),
      campo("Criado de", data(f.criadoDe, (v) => (f.criadoDe = v), "Criado a partir de")),
      campo("Criado até", data(f.criadoAte, (v) => (f.criadoAte = v), "Criado até")),
    ]),
    rec && bensExistentes.length ? campo("Tipo do bem", chips(bensExistentes.map((b) => [b, b === "Sem tipo" ? b : `${ppEmojiBem(b)} ${b}`]), f.bens)) : null,
    rec && f.status !== "ativos" && motivosExistentes.length ? campo("Motivo da perda", chips(motivosExistentes.map((m) => [m, m]), f.motivos)) : null,
    el("div", { class: "pp-filtros-pe" }, [
      el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => { ppFiltro = ppFiltrosVazios(); redesenhar(); } }, "Limpar filtros"),
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => { ppFiltrosAberto = false; redesenhar(); } }, "Fechar"),
    ]),
  ]);
}

// lupa: busca rápida por nome ou telefone, sempre visível na barra (vale para o quadro e para Distribuir)
function ppCampoBusca(raiz) {
  const f = ppFiltro;
  const busca = el("input", { type: "search", class: "ap-input pp-busca", placeholder: "Nome ou telefone…", value: f.busca, "aria-label": "Buscar cliente por nome ou telefone", autocomplete: "off", enterkeyhint: "search" });
  let t = null;
  busca.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => {
    f.busca = busca.value; const pos = busca.selectionStart; desenharPipeline(raiz);
    const nb = raiz.querySelector(".pp-busca"); if (nb) { nb.focus(); nb.setSelectionRange(pos, pos); }
  }, 250); });
  return el("label", { class: "pp-lupa" }, [el("span", { "aria-hidden": "true" }, "🔎"), busca]);
}

// filtro de vendedor fica fora do botão Filtros
function ppSelVendedor(raiz) {
  // campo de digitar com sugestões: digita parte do nome e escolhe; vazio = todos
  const opcoes = [...pp.vendedores.map((n) => [n, n]), ...(pp.antigos || []).map((n) => [n, n + " (saiu)"]), ["—", "Sem vendedor"]];
  const rotuloDe = (v) => (opcoes.find(([val]) => val === v) || [null, ""])[1];
  const lista = el("datalist", { id: "pp-vend-lista" }, opcoes.map(([, t]) => el("option", { value: t })));
  const campo = el("input", { type: "search", class: "ap-input pp-filtro pp-sel-vend", list: "pp-vend-lista", placeholder: "👤 Todos os vendedores",
    value: rotuloDe(ppFiltro.vendedor), "aria-label": "Filtrar por vendedor (digite o nome)", autocomplete: "off" });
  // digitou número aqui (no lugar da busca de cliente): manda para a busca
  const virouBusca = () => {
    const bruto = campo.value.trim();
    if (!/^[\d\s()+.-]+$/.test(bruto) || ppTelDigitos(bruto).length < 3) return false;
    ppFiltro.busca = bruto;
    desenharPipeline(raiz);
    const nb = raiz.querySelector(".pp-busca"); if (nb) { nb.focus(); nb.setSelectionRange(bruto.length, bruto.length); }
    return true;
  };
  campo.addEventListener("input", () => { virouBusca(); });
  const aplicar = () => {
    if (virouBusca()) return;
    const txt = campo.value.trim().toLowerCase();
    let v = "";
    if (txt) {
      const exato = opcoes.find(([, t]) => t.toLowerCase() === txt);
      const parcial = opcoes.filter(([, t]) => t.toLowerCase().includes(txt));
      v = exato ? exato[0] : parcial.length === 1 ? parcial[0][0] : null;
      if (v === null) return; // ainda ambíguo: espera escolher
    }
    if (v === ppFiltro.vendedor) return;
    ppFiltro.vendedor = v;
    desenharPipeline(raiz);
    const novo = raiz.querySelector(".pp-sel-vend");
    if (novo && txt) novo.blur();
  };
  campo.addEventListener("change", aplicar);
  campo.addEventListener("input", () => { if (!campo.value) aplicar(); else if (opcoes.some(([, t]) => t.toLowerCase() === campo.value.trim().toLowerCase())) aplicar(); });
  campo.addEventListener("keydown", (e) => { if (e.key === "Enter") aplicar(); });
  return el("span", { class: "pp-vend-wrap" }, [campo, lista]);
}

// redesenhar o quadro (comentar, mover, atualização ao vivo) não pode jogar a tela para o topo:
// guarda a rolagem da página, do quadro (lado) e de cada coluna, e devolve depois de redesenhar
function ppGuardarRolagem(raiz) {
  const q = raiz.querySelector(".pp-quadro");
  return {
    pagina: raiz.scrollTop,
    quadro: q ? q.scrollLeft : 0,
    colunas: new Map([...raiz.querySelectorAll(".pp-col")].map((c) => [c.className, (c.querySelector(".pp-col-corpo") || {}).scrollTop || 0])),
    lista: (raiz.querySelector(".pp-rec-lista") || {}).scrollTop || 0,
  };
}
function ppVoltarRolagem(raiz, r) {
  if (!r) return;
  raiz.scrollTop = r.pagina;
  const q = raiz.querySelector(".pp-quadro");
  if (q) q.scrollLeft = r.quadro;
  raiz.querySelectorAll(".pp-col").forEach((c) => { const y = r.colunas.get(c.className.replace(" alvo", "")); const corpo = c.querySelector(".pp-col-corpo"); if (corpo && y) corpo.scrollTop = y; });
  const l = raiz.querySelector(".pp-rec-lista");
  if (l && r.lista) l.scrollTop = r.lista;
}
function desenharPipeline(raiz) {
  const rolagem = raiz.childElementCount ? ppGuardarRolagem(raiz) : null;
  ppDesenharPipeline(raiz);
  ppVoltarRolagem(raiz, rolagem);
}
function ppDesenharPipeline(raiz) {
  raiz.innerHTML = "";
  raiz.appendChild(el("div", { class: "px-topo pp-topo" }, [
    el("div", {}, [
      el("h1", {}, "Pipeline"),
      el("p", { class: "px-sub" }, ppDono() ? "Arraste o card para mudar de etapa." : "Seus clientes, etapa por etapa. Arraste o card para mudar de etapa."),
    ]),
    el("div", { class: "pp-topo-acoes" }, [
      ppDono() ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: ppModalDistribuicao }, "🔀 Distribuição") : null,
      ppDono() ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: ppModalEtiquetas }, "🏷 Etiquetas") : null,
      el("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => ppModalCard(null) }, "＋ Novo lead"),
    ]),
  ]));

  const nFiltros = ppQtdFiltros();
  raiz.appendChild(el("div", { class: "pp-barra" }, [
    el("div", { class: "dd-periodo pp-vistas", role: "tablist", "aria-label": "Visão" }, [
      ["quadro", `Quadro (${pp.cards.filter((x) => x.etapa !== "perdido").length})`],
      ppDono() ? ["reciclagem", "↪ Distribuir leads"] : null,
    ].filter(Boolean).map(([k, t]) => el("button", { type: "button", role: "tab", "aria-selected": String(ppVista === k), class: "dd-periodo-bt" + (ppVista === k ? " sel" : ""),
      onclick: () => { ppVista = k; ppRecSel.clear(); desenharPipeline(raiz); } }, t)).concat(ppDono() ? [ppSelVendedor(raiz)] : [])),
    el("div", { class: "pp-barra-dir" }, [
    ppCampoBusca(raiz),
    el("button", { type: "button", class: "btn btn-secondary btn-sm pp-bt-filtros" + (nFiltros ? " ativo" : ""), "aria-expanded": String(ppFiltrosAberto),
      onclick: () => { ppFiltrosAberto = !ppFiltrosAberto; desenharPipeline(raiz); } }, `⚙ Filtros${nFiltros ? ` (${nFiltros})` : ""}`)]),
  ]));
  if (ppFiltrosAberto) raiz.appendChild(ppPainelFiltros(raiz));

  if (ppVista === "reciclagem") { raiz.appendChild(ppReciclagem(raiz)); return; }

  if (ppFiltro.busca.trim()) {
    const perdidos = ppVisiveis(pp.cards.filter((x) => x.etapa === "perdido")).slice(0, 12);
    if (perdidos.length) raiz.appendChild(el("div", { class: "pp-achados-perd" }, [
      el("small", { class: "pv-muted" }, "Nos perdidos:"),
      ...perdidos.map((x) => el("button", { type: "button", class: "pp-motivo", title: x.perdido_motivo || "", onclick: () => ppModalCard(x) },
        `✕ ${x.nome}${ppDono() && x.vendedor ? " · " + x.vendedor.split(" ")[0] : ""}`)),
    ]));
  }
  const quadro = el("div", { class: "pp-quadro" });
  PIPE_ETAPAS.forEach((etapa) => {
    const lista = ppVisiveis(pp.cards.filter((x) => x.etapa === etapa.id)).sort((a, b) => ppOrdem(b) - ppOrdem(a)); // topo = atualizado por último ou arrastado para cima
    const soma = lista.reduce((a, x) => a + (Number(x.valor_credito) || 0), 0);
    const corpo = el("div", { class: "pp-col-corpo" }, lista.length ? lista.map((x) => ppCartao(x)) : [el("p", { class: "pp-col-vazia" }, "Solte um card aqui")]);
    const col = el("section", { class: `pp-col pp-col-${etapa.id}`, "aria-label": etapa.nome }, [
      el("header", { class: "pp-col-cab", title: etapa.dica }, [
        el("div", {}, [el("strong", {}, etapa.nome), el("span", { class: "pp-col-n" }, String(lista.length))]),
        el("small", {}, soma ? ppMoeda.format(soma) : etapa.dica),
      ]),
      corpo,
    ]);
    const marca = el("div", { class: "pp-solta-aqui", "aria-hidden": "true" });
    // card da coluna logo abaixo do ponteiro (null = fim da coluna)
    const abaixoDe = (y) => [...corpo.querySelectorAll(".pp-card:not(.arrastando)")].find((n) => { const r = n.getBoundingClientRect(); return y < r.top + r.height / 2; }) || null;
    col.addEventListener("dragover", (e) => {
      e.preventDefault(); col.classList.add("alvo");
      if (ppArrastando && ppArrastando.etapa === etapa.id && lista.length > 1) { const ab = abaixoDe(e.clientY); ab ? corpo.insertBefore(marca, ab) : corpo.appendChild(marca); }
    });
    col.addEventListener("dragleave", (e) => { if (!col.contains(e.relatedTarget)) { col.classList.remove("alvo"); marca.remove(); } });
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.classList.remove("alvo");
      marca.remove();
      const id = Number(e.dataTransfer.getData("text/plain"));
      const card = pp.cards.find((x) => x.id === id);
      if (!card) return;
      if (card.etapa === etapa.id) { ppReordenar(card, lista, abaixoDe(e.clientY)); return; }
      if (etapa.id === "reciclagem" && !ppDono()) showToast(PP_SO_GESTAO_REC);
      else if (etapa.id === "agendamento") ppModalAgendar(card); // pede data, hora e tipo da reunião
      else ppMover(card, etapa.id);
    });
    quadro.appendChild(col);
  });
  raiz.appendChild(quadro);
}

// arrastou dentro da mesma coluna: posicao entre o card de cima e o de baixo de onde soltou
let ppArrastando = null;
async function ppReordenar(card, lista, noAbaixo) {
  const outros = lista.filter((x) => x.id !== card.id);
  const idAbaixo = noAbaixo ? Number(noAbaixo.dataset.id) : null;
  const iAbaixo = idAbaixo == null ? outros.length : outros.findIndex((x) => x.id === idAbaixo);
  const acima = outros[iAbaixo - 1], abaixo = outros[iAbaixo];
  if (lista[lista.indexOf(card) - 1] === acima && lista[lista.indexOf(card) + 1] === abaixo) return; // não saiu do lugar
  const nova = !acima ? ppOrdem(abaixo) + 1 : !abaixo ? ppOrdem(acima) - 1 : (ppOrdem(acima) + ppOrdem(abaixo)) / 2;
  const antes = card.posicao;
  card.posicao = nova;
  desenharPipeline(document.getElementById("sx-pipeline"));
  const { error } = await sb.from("pipe_cards").update({ posicao: nova }).eq("id", card.id);
  if (error) { card.posicao = antes; desenharPipeline(document.getElementById("sx-pipeline")); showToast("Não foi possível mudar a ordem: " + error.message); }
}

function ppEtiquetasDoCard(x) {
  const ids = pp.cardEtiq.get(x.id);
  if (!ids || !ids.size) return null;
  return el("div", { class: "pp-etqs" }, pp.etiquetas.filter((t) => ids.has(t.id)).map((t) => el("span", { class: "pp-etq", style: `--etq:${t.cor}` }, t.nome)));
}

function ppSeloParado(x) {
  if (x.etapa === "fechado") return el("span", { class: "pp-selo ok" }, x.fechado_em ? `✓ ${ddDataCurta(x.fechado_em)}` : "✓ Fechado");
  const d = ppParado(x);
  const cls = d >= 7 ? " parado" : d >= 3 ? " morno" : " novo";
  return el("span", { class: "pp-selo" + cls, title: "Dias sem atividade (mudar de etapa ou comentar zera)" }, d === 0 ? "Hoje" : d === 1 ? "Ontem" : `${d} dias`);
}

// "✅ Aprovado" (sql/071): liberado quando o card já entrou em Documentação (tem doc_id) e ainda não fechou
const PP_ETAPAS_APROVAR = ["documentacao", "negociacao"];
const ppAprovadoEm = (x) => (x.doc_id && pp.aprovados && pp.aprovados.get(x.doc_id)) || null;
async function ppAprovar(c, ligar, botao) {
  if (!ligar && !confirm(`Desfazer a aprovação de ${c.nome}?`)) return false;
  if (botao) botao.disabled = true;
  const { data, error } = await sb.rpc("pipe_aprovar", { p_card: c.id, p_ligado: ligar });
  if (botao) botao.disabled = false;
  if (error) { showToast("Não foi possível salvar: " + error.message); return false; }
  if (data) pp.aprovados.set(c.doc_id, data); else pp.aprovados.delete(c.doc_id);
  showToast(ligar ? `✅ ${c.nome} aprovado — já aparece em Documentações.` : `Aprovação de ${c.nome} desfeita.`);
  return true;
}

function ppCartao(x) {
  const nCom = pp.comentarios.get(x.id) || 0;
  const zap = ppWhats(x.telefone);
  const parar = (e) => e.stopPropagation();
  const card = el("article", { class: "pp-card", draggable: "true", tabindex: "0", role: "button", "aria-label": `Abrir ${x.nome}` }, [
    el("div", { class: "pp-card-cab" }, [
      el("span", { class: "pp-card-bem", title: x.tipo_bem || "Tipo do bem não informado", "aria-label": x.tipo_bem || "Tipo do bem não informado" }, ppEmojiBem(x.tipo_bem)),
      ppSeloParado(x),
      x.telefone ? el("a", { class: "pp-card-tel", href: `tel:${ppTelDigitos(x.telefone)}`, onclick: parar }, `📞 ${ddTel(x.telefone)}`) : null,
    ]),
    el("strong", { class: "pp-card-nome" }, [x.nome,
      ppAprovadoEm(x) ? el("span", { class: "pp-aprovado-bola", tabindex: "0", role: "img", "aria-label": "Aprovado em " + dcDataHora(ppAprovadoEm(x)),
        "data-dica": "✅ Aprovado · " + dcDataHora(ppAprovadoEm(x)) }) : null]),
    x.tipo_bem ? el("small", { class: "pp-card-info" }, x.tipo_bem) : null,
    x.reuniao_em && (x.etapa === "agendamento" || x.etapa === "reuniao") ? el("small", { class: "pp-card-reuniao" }, `📅 ${dcDataHora(x.reuniao_em)}`) : null,
    el("div", { class: "pp-card-meio" }, [
      ppEtiquetasDoCard(x) || el("span"),
      el("span", { class: "pp-card-valor" + (x.valor_credito ? "" : " zero") }, ppMoeda.format(Number(x.valor_credito) || 0)),
    ]),
    el("div", { class: "pp-card-rodape" }, [
      el("div", { class: "pp-card-acoes" }, [
        x.telefone ? el("a", { class: "pp-acao lig", href: `tel:${ppTelDigitos(x.telefone)}`, title: "Ligar", "aria-label": `Ligar para ${x.nome}`, onclick: parar }, "📞") : null,
        zap ? el("a", { class: "pp-acao zap", href: zap, target: "_blank", rel: "noopener", title: "WhatsApp", "aria-label": `WhatsApp de ${x.nome}`, onclick: parar }, el("img", { class: "pp-zap-ic", src: "img/whatsapp.png", alt: "", "aria-hidden": "true" })) : null,
        el("span", { class: "pp-acao com", title: `${nCom} comentário(s)` }, ["🗨", nCom ? el("b", {}, String(nCom)) : null]),
      ]),
      x.vendedor ? el("span", { class: "pp-card-vend" }, [avatarPerfil(x.vendedor, pp.fotos.get(x.vendedor), "pp-foto"), dcPrimeiro(x.vendedor)]) : el("span", { class: "pp-card-vend sem" }, "Sem vendedor"),
    ]),
  ]);
  card.dataset.id = String(x.id);
  card.addEventListener("dragstart", (e) => { ppArrastando = x; e.dataTransfer.setData("text/plain", String(x.id)); e.dataTransfer.effectAllowed = "move"; card.classList.add("arrastando"); });
  card.addEventListener("dragend", () => { ppArrastando = null; card.classList.remove("arrastando"); document.querySelectorAll(".pp-solta-aqui").forEach((m) => m.remove()); });
  card.addEventListener("click", () => ppModalCard(x));
  card.addEventListener("keydown", (e) => { if (e.target === card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); ppModalCard(x); } });
  return card;
}

async function ppMover(card, etapa, extra = {}) {
  const antes = { etapa: card.etapa, etapa_desde: card.etapa_desde, atividade_em: card.atividade_em };
  Object.assign(card, { etapa, etapa_desde: new Date().toISOString(), atividade_em: new Date().toISOString(), posicao: Date.now() / 1000 }, extra);
  desenharPipeline(document.getElementById("sx-pipeline"));
  const { error } = await sb.from("pipe_cards").update({ etapa, posicao: card.posicao, ...extra }).eq("id", card.id);
  if (error) { Object.assign(card, antes); desenharPipeline(document.getElementById("sx-pipeline")); showToast("Não foi possível mover: " + error.message); return false; }
  showToast(etapa === "documentacao" ? `📄 ${card.nome}: documentação lançada na Corrida` : `${card.nome} → ${PIPE_NOME_ETAPA[etapa]}`);
  return true;
}

// ---------- card (novo / abrir) ----------
// formulário do card (novo lead e "Editar" do card aberto). aoSalvar(dados) roda depois de gravar.
function ppFormCard(x, aoSalvar) {
  const novo = !x;
  const c = x || { nome: "", etapa: "oportunidade", vendedor: !ppDono() ? ppAcesso.vendedor : ppFiltro.vendedor && ppFiltro.vendedor !== "—" ? ppFiltro.vendedor : "" };
  const campo = (tipo, valor, attrs = {}) => el("input", { type: tipo, class: "ap-input", value: valor ?? "", autocomplete: "off", ...attrs });
  const nome = campo("text", c.nome, { maxlength: "120", placeholder: "Nome do cliente" });
  const tel = campo("tel", c.telefone, { maxlength: "20", placeholder: "(88) 99999-9999", inputmode: "tel" });
  const tipo = el("select", { class: "ap-input" }, [el("option", { value: "" }, "—"), ...PIPE_TIPOS.map((t) => el("option", { value: t }, t))]);
  tipo.value = c.tipo_bem || "";
  const valor = dcCampoValor(c.valor_credito ?? null);
  const vend = el("select", { class: "ap-input" }, [el("option", { value: "" }, "Sem vendedor"), ...pp.vendedores.map((n) => el("option", { value: n }, n))]);
  if (c.vendedor && !pp.vendedores.includes(c.vendedor)) vend.appendChild(el("option", { value: c.vendedor }, c.vendedor));
  vend.value = c.vendedor || "";
  const etapa = el("select", { class: "ap-input" }, ppOpcoesEtapa(c.etapa));
  etapa.value = c.etapa;
  const reuniao = campo("datetime-local", ppParaLocal(c.reuniao_em));
  const email = campo("email", c.email, { maxlength: "120", placeholder: "email@exemplo.com" });
  const cidade = campo("text", c.cidade, { maxlength: "80" });
  const estado = campo("text", c.estado, { maxlength: "2", placeholder: "CE", style: "text-transform:uppercase" });
  const genero = el("select", { class: "ap-input" }, ["", "Feminino", "Masculino", "Outro"].map((g) => el("option", { value: g }, g || "—")));
  genero.value = c.genero || "";
  const origem = campo("text", c.origem, { maxlength: "60", placeholder: "Tráfego, indicação…" });
  // "Origem" = de qual anúncio o lead veio (coluna anuncio, sql/082); a coluna origem antiga aparece como "Canal"
  const anuncio = campo("text", c.anuncio, { maxlength: "200", placeholder: "Nome do anúncio / campanha" });
  const erro = el("div", { class: "auth-error hidden" });

  const etqSel = new Set(novo ? [] : [...(pp.cardEtiq.get(c.id) || [])]);
  const etqBox = el("div", { class: "pp-etq-escolha" });
  const pintarEtq = () => {
    etqBox.innerHTML = "";
    if (!pp.etiquetas.length) etqBox.appendChild(el("small", { class: "pv-muted" }, "Nenhuma etiqueta criada ainda."));
    pp.etiquetas.forEach((t) => etqBox.appendChild(el("button", { type: "button", class: "pp-etq pp-etq-bt" + (etqSel.has(t.id) ? " sel" : ""), style: `--etq:${t.cor}`, "aria-pressed": String(etqSel.has(t.id)),
      onclick: () => { etqSel.has(t.id) ? etqSel.delete(t.id) : etqSel.add(t.id); pintarEtq(); } }, (etqSel.has(t.id) ? "✓ " : "") + t.nome)));
  };
  pintarEtq();
  const salvar = el("button", { type: "button", class: "btn btn-primary btn-block" }, novo ? "＋ Criar lead" : "Salvar alterações");

  const form = el("div", { class: "pp-form-card" }, [
    el("div", { class: "pp-form" }, [
      el("div", { class: "field pp-span2" }, [el("label", { class: "atd-rot" }, "Nome"), nome]),
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Telefone"), tel]),
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Tipo do bem"), tipo]),
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Valor do crédito"), valor]),
      ppDono() ? el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Vendedor"), vend]) : null,
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Etapa"), etapa]),
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Reunião"), reuniao]),
    ]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Origem"), anuncio]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Etiquetas"), etqBox]),
    el("details", { class: "pp-mais", open: c.email || c.cidade || c.genero ? "" : null }, [
      el("summary", {}, "Mais informações"),
      el("div", { class: "pp-form" }, [
        el("div", { class: "field pp-span2" }, [el("label", { class: "atd-rot" }, "E-mail"), email]),
        el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Cidade"), cidade]),
        el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Estado"), estado]),
        el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Gênero"), genero]),
        el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Canal"), origem]),
      ]),
    ]),
    erro, salvar,
  ]);

  salvar.addEventListener("click", async () => {
    erro.classList.add("hidden");
    if (!nome.value.trim()) { erro.textContent = "Coloque o nome do cliente."; erro.classList.remove("hidden"); nome.focus(); return; }
    const v = dcLerValor(valor.value);
    if (valor.value.trim() && v === null) { erro.textContent = "Valor do crédito inválido."; erro.classList.remove("hidden"); return; }
    if (etapa.value === "agendamento" && c.etapa !== "agendamento") { erro.textContent = "Para agendar, mude a etapa pelo seletor “Etapa” do card ou arraste para Agendamento (pede data e hora)."; erro.classList.remove("hidden"); return; }
    if (etapa.value === "reciclagem" && c.etapa !== "reciclagem" && !ppDono()) { erro.textContent = PP_SO_GESTAO_REC; erro.classList.remove("hidden"); return; }
    const dados = {
      nome: nome.value.trim(), telefone: ppTelDigitos(tel.value) || null, tipo_bem: tipo.value || null, valor_credito: v,
      vendedor: vend.value || null, etapa: etapa.value, reuniao_em: ppDeLocal(reuniao.value),
      email: email.value.trim() || null, cidade: cidade.value.trim() || null, estado: estado.value.trim().toUpperCase() || null,
      genero: genero.value || null, origem: origem.value.trim() || null, anuncio: anuncio.value.trim() || null,
    };
    if (novo || dados.etapa !== c.etapa) dados.posicao = Date.now() / 1000;
    salvar.disabled = true;
    const r = novo ? await sb.from("pipe_cards").insert(dados).select("id").single() : await sb.from("pipe_cards").update(dados).eq("id", c.id).select("id").single();
    if (r.error) { salvar.disabled = false; erro.textContent = "Não foi possível salvar: " + r.error.message; erro.classList.remove("hidden"); return; }
    const id = r.data.id;
    const antes = novo ? new Set() : (pp.cardEtiq.get(id) || new Set());
    const add = [...etqSel].filter((e) => !antes.has(e)), del = [...antes].filter((e) => !etqSel.has(e));
    if (add.length) await sb.from("pipe_card_etiquetas").insert(add.map((etiqueta_id) => ({ card_id: id, etiqueta_id })));
    if (del.length) await sb.from("pipe_card_etiquetas").delete().eq("card_id", id).in("etiqueta_id", del);
    showToast(novo ? `Lead ${dados.nome} criado.` : "Card salvo.");
    aoSalvar(dados);
  });
  form.focar = () => setTimeout(() => nome.focus(), 50);
  return form;
}

function ppModalCard(x) {
  if (x) { ppAbrirCard(x); return; }
  let fechar = null;
  const form = ppFormCard(null, () => { fechar(); carregarPipeline(); });
  fechar = dcModal("Novo lead", "Nome e telefone já bastam para começar", [form]);
  form.focar();
}

// card aberto (estilo CRM): faixa com os dados no topo, ações e etiquetas à esquerda, comentários no meio
function ppAbrirCard(c) {
  const fundo = el("div", { class: "modal-overlay" });
  const fechar = () => fundo.remove();
  fundo.addEventListener("click", (e) => { if (e.target === fundo) fechar(); });
  const ids = pp.cardEtiq.get(c.id) || new Set();
  const etqs = pp.etiquetas.filter((t) => ids.has(t.id));

  // centro: comentários (padrão), editar, histórico
  const coment = el("div", { class: "pp-coment pp-cm-coment" }, el("small", { class: "pv-muted" }, "Carregando comentários…"));
  const hist = el("details", { class: "pp-hist", open: "" }, [el("summary", {}, "Histórico"), el("small", { class: "pv-muted" }, "Carregando…")]);
  const centro = el("section", { class: "pp-cm-centro" });
  let vista = "coment";
  const botoesVista = {};
  const mostrar = (v) => {
    vista = v;
    centro.innerHTML = "";
    if (v === "coment") centro.appendChild(coment);
    if (v === "hist") centro.appendChild(hist);
    if (v === "editar") centro.appendChild(ppFormCard(c, () => { fechar(); carregarPipeline(); }));
    Object.entries(botoesVista).forEach(([k, b]) => b.classList.toggle("sel", k === v));
    // celular: a conversa fica embaixo das ações → leva a tela até ela
    if (centro.isConnected && window.matchMedia("(max-width: 720px)").matches) centro.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const acao = (k, ic, txt, onclick, cls) => {
    const b = el("button", { type: "button", class: "pp-cm-acao " + (cls || ""), onclick }, [el("span", { "aria-hidden": "true" }, ic), txt]);
    if (k) botoesVista[k] = b;
    return b;
  };
  const etapa = el("select", { class: "ap-input pp-cm-etapa", "aria-label": "Mudar etapa" }, ppOpcoesEtapa(c.etapa));
  etapa.value = c.etapa;
  etapa.addEventListener("change", async () => {
    if (etapa.value === "agendamento") { fechar(); ppModalAgendar(c); return; }
    if (await ppMover(c, etapa.value)) { fechar(); } else etapa.value = c.etapa;
  });

  const esquerda = el("aside", { class: "pp-cm-esq" }, [
    acao("coment", "💬", `Comentários${pp.comentarios.get(c.id) ? ` (${pp.comentarios.get(c.id)})` : ""}`, () => mostrar("coment")),
    acao("editar", "✏️", "Editar", () => mostrar("editar")),
    c.telefone ? el("a", { class: "pp-cm-acao lig", href: `tel:${ppTelDigitos(c.telefone)}` }, [el("span", { "aria-hidden": "true" }, "📞"), "Ligar"]) : null,
    c.telefone ? el("a", { class: "pp-cm-acao zap", href: ppWhats(c.telefone), target: "_blank", rel: "noopener" }, [el("img", { class: "pp-zap-ic", src: "img/whatsapp.png", alt: "", "aria-hidden": "true" }), "WhatsApp"]) : null,
    acao("hist", "🕘", "Histórico", () => mostrar("hist")),
    el("div", { class: "pp-cm-caixa" }, [el("label", { class: "atd-rot" }, "Etapa"), etapa]),
    el("div", { class: "pp-cm-caixa" }, [
      el("label", { class: "atd-rot" }, "Etiquetas"),
      etqs.length ? el("div", { class: "pp-etqs" }, etqs.map((t) => el("span", { class: "pp-etq", style: `--etq:${t.cor}` }, t.nome))) : el("small", { class: "pv-muted" }, "Nenhuma — use Editar"),
    ]),
    ppCaixaReuniao(c, () => fechar()),
    (() => { const cx = el("div", { class: "pp-cm-caixa" }, [el("label", { class: "atd-rot" }, "Propostas em PDF"), el("small", { class: "pv-muted" }, "Carregando…")]); pdfCaixaAnexos(cx, c.id); return cx; })(),
    c.doc_id ? el("div", { class: "pp-cm-caixa" }, [el("label", { class: "atd-rot" }, "Documentação"), el("span", { class: "dd-chip ok" }, "📄 Lançada na Corrida")]) : null,
    c.vendedor ? el("div", { class: "pp-cm-caixa pp-cm-vend" }, [avatarPerfil(c.vendedor, pp.fotos.get(c.vendedor), "pp-foto"), el("span", {}, c.vendedor)]) : null,
    (c.etapa === "perdido" || (c.etapa === "reciclagem" && c.perdido_motivo)) ? el("div", { class: "pp-cm-caixa" }, [
      el("div", { class: "pp-cm-caixa-cab" }, [el("label", { class: "atd-rot" }, "Motivo da perda"),
        el("button", { type: "button", class: "pp-coment-editar", title: "Editar motivo", "aria-label": "Editar motivo da perda", onclick: () => { fechar(); ppModalPerdeu(c, true); } }, "✏️")]),
      c.perdido_motivo ? el("span", { class: "dd-chip pp-rec-motivo" }, c.perdido_motivo) : el("small", { class: "pv-muted" }, "Sem motivo"),
      c.perdido_etapa ? el("small", {}, `Perdido na etapa: ${ppNomeEtapaRef(c.perdido_etapa)}`) : null,
      c.perdido_obs ? el("small", { class: "pv-muted" }, c.perdido_obs) : null]) : null,
  ]);

  const cab = el("header", { class: "pp-cm-cab" }, [
    el("div", { class: "pp-cm-bem", "aria-hidden": "true" }, ppEmojiBem(c.tipo_bem)),
    el("div", { class: "pp-cm-titulo" }, [
      el("div", { class: "pp-cm-nome" }, [el("strong", {}, c.nome), el("span", { class: "pp-cm-etapa-txt" }, "• " + PIPE_NOME_ETAPA[c.etapa].toUpperCase())]),
      el("div", { class: "pp-cm-sub" }, [
        c.tipo_bem ? el("span", {}, c.tipo_bem) : null,
        c.telefone ? el("a", { href: `tel:${ppTelDigitos(c.telefone)}` }, `📞 ${ddTel(c.telefone)}`) : null,
        c.cidade ? el("span", {}, `${c.cidade}${c.estado ? "/" + c.estado : ""}`) : null,
      ]),
    ]),
    el("div", { class: "pp-cm-datas" }, [
      el("span", { title: "Criado em" }, `🗓 ${dcDataHora(c.criado_em)}`),
      el("span", { title: "Na etapa desde" }, `⏱ ${dcDataHora(c.etapa_desde)}`),
      ppSeloParado(c),
    ]),
    el("div", { class: "pp-cm-valor" }, ppMoeda.format(Number(c.valor_credito) || 0)),
    el("button", { type: "button", class: "pp-cm-fechar", "aria-label": "Fechar", onclick: fechar }, "✕"),
  ]);

  const rodape = el("footer", { class: "pp-cm-rodape" }, [
    c.etapa !== "perdido" && c.etapa !== "fechado" ? el("button", { type: "button", class: "btn pp-perdeu", onclick: () => { fechar(); ppModalPerdeu(c); } }, "✕ Perdeu") : null,
    c.etapa === "perdido" && ppDono() ? el("button", { type: "button", class: "btn btn-secondary", title: "Volta para o mesmo vendedor, na etapa em que foi perdido", onclick: () => { fechar(); ppModalReativar([c.id]); } }, "♻ Reativar") : null,
    c.doc_id && PP_ETAPAS_APROVAR.includes(c.etapa)
      ? el("button", { type: "button", class: "btn pp-aprovar" + (ppAprovadoEm(c) ? " ligado" : ""), "aria-pressed": String(!!ppAprovadoEm(c)),
          title: ppAprovadoEm(c) ? "Aprovado em " + dcDataHora(ppAprovadoEm(c)) + " — clique para desfazer" : "Marcar o cliente como aprovado",
          onclick: async (e) => { if (await ppAprovar(c, !ppAprovadoEm(c), e.currentTarget)) { fechar(); desenharPipeline(document.getElementById("sx-pipeline")); } } },
          ppAprovadoEm(c) ? "✅ Aprovado" : "✅ Aprovar")
      : null,
    c.etapa !== "fechado" && (ppDono() || c.vendedor === ppAcesso.vendedor)
      ? el("button", { type: "button", class: "btn pp-enviar", title: "Passar este lead para outro vendedor", onclick: () => { fechar(); ppModalEnviar(c); } }, "🔁 Enviar para outro vendedor")
      : null,
    c.etapa !== "fechado" ? el("button", { type: "button", class: "btn pp-ganhou", onclick: async () => { fechar(); await ppMover(c, "fechado"); } }, "✓ Ganhou") : null,
    ppDono() ? el("button", { type: "button", class: "icon-btn", title: "Excluir card", "aria-label": `Excluir ${c.nome}`, onclick: async () => {
      if (!confirm(`Excluir o card de ${c.nome}? Os comentários e o histórico também somem.`)) return;
      const { error } = await sb.from("pipe_cards").delete().eq("id", c.id);
      if (error) { showToast("Não foi possível excluir: " + error.message); return; }
      fechar(); showToast("Card excluído."); carregarPipeline();
    } }, "🗑") : null,
  ]);

  fundo.appendChild(el("div", { class: "modal-box pp-cm", role: "dialog", "aria-label": c.nome }, [
    cab,
    el("div", { class: "pp-cm-corpo" }, [esquerda, centro]),
    rodape,
  ]));
  document.body.appendChild(fundo);
  mostrar("coment");
  ppCarregarConversa(c, coment, hist);
}

async function ppCarregarConversa(c, coment, hist) {
  const [cm, h] = await Promise.all([
    sb.from("pipe_comentarios").select("*").eq("card_id", c.id).order("em", { ascending: false }),
    sb.from("pipe_historico").select("*").eq("card_id", c.id).order("em", { ascending: false }),
  ]);
  const texto = el("textarea", { class: "ap-input pp-coment-txt", rows: "2", maxlength: "2000", placeholder: "Adicionar comentário…" });
  const enviar = el("button", { type: "button", class: "btn btn-primary btn-sm" }, "Enviar");
  const lista = el("ul", { class: "pp-coment-lista" });
  const pintar = (itens) => {
    lista.innerHTML = "";
    if (!itens.length) lista.appendChild(el("li", { class: "pv-muted" }, "Nenhum comentário ainda."));
    itens.forEach((m) => {
      const nome = m.autor_nome || String(m.autor || "").split("@")[0];
      const robo = !String(m.autor || "").includes("@");
      const meu = !robo && String(m.autor || "").toLowerCase() === String(perms.email || "").toLowerCase();
      const corpo = el("div", { class: "pp-coment-corpo" });
      // quem escreveu pode editar o texto (sql/052); robôs e comentários de outros, não
      const ler = () => {
        corpo.innerHTML = "";
        corpo.append(
          el("div", { class: "pp-coment-cab" }, [
            el("strong", {}, nome.replace(" 🤖", "")),
            el("small", {}, dcDataHora(m.em) + (m.editado_em ? " · editado" : "")),
            meu ? el("button", { type: "button", class: "pp-coment-editar", title: "Editar comentário", "aria-label": "Editar comentário", onclick: editar }, "✏️") : null,
          ]),
          el("p", {}, m.texto),
        );
      };
      const editar = () => {
        const campo = el("textarea", { class: "ap-input pp-coment-txt", rows: "3", maxlength: "2000" });
        campo.value = m.texto;
        const salvar = el("button", { type: "button", class: "btn btn-primary btn-sm" }, "Salvar");
        const cancelar = el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: ler }, "Cancelar");
        salvar.addEventListener("click", async () => {
          const t = campo.value.trim();
          if (!t) { showToast("O comentário não pode ficar vazio."); return; }
          if (t === m.texto) { ler(); return; }
          salvar.disabled = true;
          const { data, error } = await sb.from("pipe_comentarios").update({ texto: t }).eq("id", m.id).select().single();
          if (error) { salvar.disabled = false; showToast("Não foi possível editar: " + error.message); return; }
          Object.assign(m, data);
          ler();
        });
        corpo.innerHTML = "";
        corpo.append(el("div", { class: "pp-coment-cab" }, [el("strong", {}, nome)]), campo, el("div", { class: "pp-coment-acoes" }, [cancelar, salvar]));
        campo.focus();
      };
      ler();
      lista.appendChild(el("li", { class: "pp-coment-item" }, [
        robo ? el("div", { class: "pp-coment-foto pf-sem-foto pp-coment-robo", "aria-hidden": "true" }, "🤖") : avatarPerfil(nome, pp.fotos.get(nome), "pp-coment-foto"),
        corpo,
      ]));
    });
  };
  let itens = cm.data || [];
  pintar(itens);
  enviar.addEventListener("click", async () => {
    const t = texto.value.trim();
    if (!t) return;
    enviar.disabled = true;
    const { data, error } = await sb.from("pipe_comentarios").insert({ card_id: c.id, texto: t }).select().single();
    enviar.disabled = false;
    if (error) { showToast("Não foi possível comentar: " + error.message); return; }
    texto.value = "";
    c.atividade_em = data.em;
    pp.comentarios.set(c.id, (pp.comentarios.get(c.id) || 0) + 1);
    desenharPipeline(document.getElementById("sx-pipeline")); // atualiza contador e "parado" do card atrás do modal
    itens = [data, ...itens];
    pintar(itens);
  });
  coment.innerHTML = "";
  coment.append(el("label", { class: "atd-rot" }, `Comentários (${itens.length})`), el("div", { class: "pp-coment-novo" }, [texto, enviar]), lista);

  hist.innerHTML = "";
  hist.append(el("summary", {}, `Histórico (${(h.data || []).length})`), el("ul", { class: "pp-hist-lista" }, (h.data || []).map((x) => el("li", {}, [
    el("small", {}, dcDataHora(x.em)),
    el("span", {}, x.detalhe && !x.detalhe.startsWith("Perdido") && !x.detalhe.startsWith("Reativado") ? x.detalhe : `${x.de ? PIPE_NOME_ETAPA[x.de] + " → " : ""}${PIPE_NOME_ETAPA[x.para] || x.para}${x.detalhe ? " · " + x.detalhe : ""}`),
  ]))));
}

// ---------- perdeu → etapa oculta "perdido" (some do quadro; a gestão decide se volta para follow-up) ----------
function ppModalPerdeu(c, editar = false) {
  let motivo = editar ? c.perdido_motivo || null : null;
  const grade = el("div", { class: "pp-motivos" });
  const pintar = () => {
    grade.innerHTML = "";
    PIPE_MOTIVOS.forEach((m) => grade.appendChild(el("button", { type: "button", class: "pp-motivo" + (motivo === m ? " sel" : ""), "aria-pressed": String(motivo === m), onclick: () => { motivo = m; pintar(); } }, m)));
  };
  pintar();
  const obs = el("textarea", { class: "ap-input", rows: "2", maxlength: "500", placeholder: "Detalhe (opcional)" });
  if (editar) obs.value = c.perdido_obs || "";
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, editar ? "Salvar motivo" : "✕ Marcar como perdido");
  const fechar = dcModal(editar ? `Motivo da perda: ${c.nome}` : `Perdeu: ${c.nome}`, editar ? "Corrija o motivo e o detalhe." : "Por que o lead foi perdido? O card sai do quadro.", [el("div", { class: "field" }, [grade]), el("div", { class: "field" }, [obs]), erro, ok]);
  ok.addEventListener("click", async () => {
    if (!motivo) { erro.textContent = "Escolha o motivo."; erro.classList.remove("hidden"); return; }
    ok.disabled = true;
    if (editar) {
      const dados = { perdido_motivo: motivo, perdido_obs: obs.value.trim() || null };
      const { error } = await sb.from("pipe_cards").update(dados).eq("id", c.id);
      if (error) { ok.disabled = false; erro.textContent = "Não foi possível salvar: " + error.message; erro.classList.remove("hidden"); return; }
      Object.assign(c, dados);
      fechar(); showToast("Motivo atualizado."); desenharPipeline(document.getElementById("sx-pipeline"));
      return;
    }
    const feito = await ppMover(c, "perdido", { perdido_motivo: motivo, perdido_obs: obs.value.trim() || null, perdido_em: new Date().toISOString(), perdido_por: c.vendedor });
    if (feito) fechar(); else ok.disabled = false;
  });
}

// ---------- distribuir (dono): perdidos, reciclagem ou ativos → marcar vários e mandar para vendedores ----------
const ppComMotivo = (x) => x.etapa === "perdido" || x.etapa === "reciclagem";
const ppBemDe = (x) => x.tipo_bem || "Sem tipo";
// etapa usada no filtro: perdido → etapa em que foi perdido (sql/076); ativo → etapa atual
const ppEtapaRef = (x) => x.etapa === "perdido" ? x.perdido_etapa || "—" : x.etapa;
const ppNomeEtapaRef = (id) => id === "—" ? "Sem registro" : PIPE_NOME_ETAPA[id] || id;
const PP_ORDEM_ETAPA = [...PIPE_ETAPAS.map((e) => e.id), "—"];
function ppReciclagem(raiz) {
  const f = ppFiltro;
  const vivos = pp.cards.filter((x) => x.etapa !== "fechado");
  const daSituacao = (st) => vivos.filter((x) => st === "todos" ? true : st === "ativos" ? x.etapa !== "perdido" : x.etapa === "perdido");
  const base = daSituacao(f.status);
  // filtros comuns + bem + motivo (antes da etapa, para os números dos chips de etapa)
  const semEtapa = ppVisiveis(base)
    .filter((x) => !ppComMotivo(x) || !f.motivos.size || f.motivos.has(x.perdido_motivo || "Sem motivo"))
    .filter((x) => !f.bens.size || f.bens.has(ppBemDe(x)));
  const lista = semEtapa.filter((x) => !f.etapas.size || f.etapas.has(ppEtapaRef(x)))
    .sort((a, b) => ppParado(b) - ppParado(a));
  [...ppRecSel].forEach((id) => { if (!lista.some((x) => x.id === id)) ppRecSel.delete(id); });
  const wrap = el("section", { class: "dd-bloco pp-rec" });

  // situação: perdidos x ativos (ativos = tudo que não está perdido, inclusive Reciclagem)
  wrap.appendChild(el("div", { class: "dd-periodo pp-rec-sit", role: "tablist", "aria-label": "Situação dos leads" },
    [["perdidos", "✕ Perdidos"], ["ativos", "✓ Ativos"], ["todos", "Todos"]].map(([v, t]) => el("button", { type: "button", role: "tab", "aria-selected": String(f.status === v), class: "dd-periodo-bt" + (f.status === v ? " sel" : ""),
      onclick: () => { if (f.status === v) return; f.status = v; f.etapas.clear(); f.motivos.clear(); ppRecSel.clear(); desenharPipeline(raiz); } }, `${t} (${daSituacao(v).length})`))));
  // etapa: nos perdidos, em qual etapa o lead foi perdido; nos ativos, a etapa atual
  const contagem = new Map();
  semEtapa.forEach((x) => { const k = ppEtapaRef(x); contagem.set(k, (contagem.get(k) || 0) + 1); });
  const etapasChips = [...new Set([...contagem.keys(), ...f.etapas])].sort((a, b) => PP_ORDEM_ETAPA.indexOf(a) - PP_ORDEM_ETAPA.indexOf(b));
  if (etapasChips.length) wrap.appendChild(el("div", { class: "pp-rec-etapas" }, [
    el("small", { class: "atd-rot" }, f.status === "perdidos" ? "Perdido na etapa:" : f.status === "ativos" ? "Etapa atual:" : "Etapa (perdidos: onde foram perdidos):"),
    el("div", { class: "pp-motivos" }, etapasChips.map((k) => el("button", { type: "button", class: "pp-motivo" + (f.etapas.has(k) ? " sel" : ""), "aria-pressed": String(f.etapas.has(k)),
      onclick: () => { f.etapas.has(k) ? f.etapas.delete(k) : f.etapas.add(k); desenharPipeline(raiz); } }, `${ppNomeEtapaRef(k)} (${contagem.get(k) || 0})`))),
  ]));

  const rotulo = f.status === "ativos" ? "leads ativos" : f.status === "todos" ? "leads" : "leads perdidos";
  const todos = lista.length && lista.every((x) => ppRecSel.has(x.id));
  const nPerdSel = pp.cards.filter((x) => ppRecSel.has(x.id) && x.etapa === "perdido").length;
  wrap.appendChild(el("div", { class: "pp-rec-barra" }, [
    el("label", { class: "pp-check" }, [
      el("input", { type: "checkbox", checked: todos ? "" : null, disabled: lista.length ? null : "", onchange: (e) => { lista.forEach((x) => (e.target.checked ? ppRecSel.add(x.id) : ppRecSel.delete(x.id))); desenharPipeline(raiz); } }),
      `Selecionar todos · ${lista.length} ${rotulo}`,
    ]),
    el("div", { class: "pp-rec-acoes" }, [
      f.status !== "ativos" ? el("button", { type: "button", class: "btn btn-secondary btn-sm", disabled: nPerdSel ? null : "", title: "Volta para o mesmo vendedor, na etapa em que foi perdido",
        onclick: () => ppModalReativar([...ppRecSel].filter((id) => (pp.cards.find((x) => x.id === id) || {}).etapa === "perdido")) }, `♻ Reativar ${nPerdSel || ""}`.trim()) : null,
      el("button", { type: "button", class: "btn btn-primary btn-sm", disabled: ppRecSel.size ? null : "", onclick: () => ppModalRedistribuir(raiz) }, `↪ Redistribuir ${ppRecSel.size || ""}`.trim()),
    ]),
  ]));

  if (!lista.length) {
    wrap.appendChild(el("p", { class: "px-vazio" }, f.status === "perdidos" && !base.length
      ? "Nenhum lead perdido. Para ver os leads ativos, toque em “✓ Ativos”."
      : "Nenhum lead com esses filtros."));
    return wrap;
  }
  wrap.appendChild(el("ul", { class: "pp-rec-lista" }, lista.map((x) => {
    const perdido = x.etapa === "perdido";
    return el("li", { class: ppRecSel.has(x.id) ? "sel" : "" }, [
      el("input", { type: "checkbox", checked: ppRecSel.has(x.id) ? "" : null, "aria-label": `Selecionar ${x.nome}`, onchange: (e) => { e.target.checked ? ppRecSel.add(x.id) : ppRecSel.delete(x.id); desenharPipeline(raiz); } }),
      el("span", { class: "pp-rec-bem", "aria-hidden": "true" }, ppEmojiBem(x.tipo_bem)),
      el("button", { type: "button", class: "pp-rec-info", onclick: () => ppModalCard(x) }, [
        el("strong", {}, x.nome),
        el("small", {}, [x.tipo_bem, x.valor_credito ? ppMoeda.format(x.valor_credito) : null, x.telefone ? ddTel(x.telefone) : null, `criado ${ddDataCurta(x.criado_em)}`].filter(Boolean).join(" · ")),
        ppEtiquetasDoCard(x),
      ]),
      perdido
        ? el("span", { class: "pp-rec-perda" }, [
            el("span", { class: "dd-chip pp-rec-motivo", title: x.perdido_obs || "" }, x.perdido_motivo || "Sem motivo"),
            el("small", { class: "pv-muted", title: "Etapa em que o lead foi perdido" }, `perdido em ${ppNomeEtapaRef(ppEtapaRef(x))}`)])
        : el("span", { class: `dd-chip pp-rec-etapa pp-col-${x.etapa}` }, PIPE_NOME_ETAPA[x.etapa]),
      ppSeloParado(x),
      el("small", { class: "pp-rec-quem" }, x.vendedor ? dcPrimeiro(x.vendedor) : "Sem vendedor"),
    ]);
  })));
  return wrap;
}

// reativar perdidos (sql/076): cada lead volta para o MESMO vendedor, na etapa em que foi perdido
async function ppModalReativar(ids) {
  const sel = pp.cards.filter((x) => ids.includes(x.id) && x.etapa === "perdido");
  if (!sel.length) return;
  const { data: lib, error: eLib } = await sb.from("pipe_liberados").select("vendedor");
  if (eLib) { showToast("Não foi possível carregar os vendedores: " + eLib.message); return; }
  const ativosVend = new Set(lib.map((x) => x.vendedor));
  const semVend = sel.filter((x) => !ativosVend.has(x.vendedor || x.perdido_por));
  const porEtapa = new Map();
  sel.filter((x) => !semVend.includes(x)).forEach((x) => { const e = PIPE_NOME_ETAPA[x.perdido_etapa] && x.perdido_etapa !== "fechado" ? x.perdido_etapa : "oportunidade"; porEtapa.set(e, (porEtapa.get(e) || 0) + 1); });
  const resumo = el("ul", { class: "pp-reat-resumo" }, [...porEtapa].sort((a, b) => PP_ORDEM_ETAPA.indexOf(a[0]) - PP_ORDEM_ETAPA.indexOf(b[0]))
    .map(([e, n]) => el("li", {}, `${n} → ${PIPE_NOME_ETAPA[e]}`)));
  const aviso = semVend.length ? el("small", { class: "pv-muted" }, `${semVend.length} lead(s) são de vendedor que não está mais no Pipeline e vão continuar perdidos. Use “Redistribuir” para eles.`) : null;
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block", disabled: sel.length > semVend.length ? null : "" }, `♻ Reativar ${sel.length - semVend.length} lead(s)`);
  const titulo = sel.length === 1 ? `Reativar ${sel[0].nome}` : `Reativar ${sel.length} leads perdidos`;
  const sub = sel.length === 1 && !semVend.length
    ? `Volta para ${dcPrimeiro(sel[0].vendedor || sel[0].perdido_por)}, na etapa ${PIPE_NOME_ETAPA[[...porEtapa.keys()][0]]}. O motivo da perda é apagado (fica no histórico).`
    : "Cada lead volta para o mesmo vendedor, na etapa em que foi perdido. O motivo da perda é apagado (fica no histórico).";
  const fechar = dcModal(titulo, sub, [sel.length > 1 ? el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Para onde vão"), resumo]) : null, aviso, erro, ok]);
  ok.addEventListener("click", async () => {
    ok.disabled = true;
    const { data, error } = await sb.rpc("pipe_reativar", { p_cards: sel.map((x) => x.id) });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível reativar: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    sel.forEach((x) => ppRecSel.delete(x.id));
    showToast(`${data} lead(s) reativado(s) com o mesmo vendedor.` + (sel.length - data > 0 ? ` ${sel.length - data} continua(m) perdido(s).` : ""));
    carregarPipeline();
  });
}

function ppModalRedistribuir(raiz) {
  const sel = pp.cards.filter((x) => ppRecSel.has(x.id));
  const nPerd = sel.filter(ppComMotivo).length, nAtiv = sel.length - nPerd;
  let destino = "reciclagem";            // reciclagem | oportunidade | manter
  const destinos = el("div", { class: "pp-motivos" });
  const pintarDestino = () => {
    destinos.innerHTML = "";
    [["reciclagem", "♻ Reciclagem (follow-up)"], ["oportunidade", "Oportunidade"], ...(nAtiv ? [["manter", "Manter a etapa (só troca o vendedor)"]] : [])].forEach(([v, t]) =>
      destinos.appendChild(el("button", { type: "button", class: "pp-motivo" + (destino === v ? " sel" : ""), "aria-pressed": String(destino === v), onclick: () => { destino = v; pintarDestino(); } }, t)));
  };
  pintarDestino();
  const escolhidos = new Set();
  const grade = el("div", { class: "dc-escolha" });
  const pintar = () => {
    grade.innerHTML = "";
    pp.vendedores.forEach((n) => grade.appendChild(el("button", { type: "button", class: "dc-escolha-item" + (escolhidos.has(n) ? " sel" : ""), "aria-pressed": String(escolhidos.has(n)),
      onclick: () => { escolhidos.has(n) ? escolhidos.delete(n) : escolhidos.add(n); pintar(); } }, [avatarPerfil(n, pp.fotos.get(n), "dc-escolha-foto"), el("span", {}, dcPrimeiro(n))])));
  };
  pintar();
  const explica = nAtiv && nPerd ? ` Em “Manter a etapa”, os ${nPerd} perdidos/da reciclagem vão para Oportunidade.` : "";
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, "↪ Redistribuir");
  const fechar = dcModal(`Redistribuir ${sel.length} lead(s)`, `Escolha a etapa e um ou mais vendedores — os leads são divididos por igual e nunca voltam para quem já estava com eles.${explica}`, [el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Para qual etapa"), destinos]), el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Vendedores"), grade]), erro, ok]);
  ok.addEventListener("click", async () => {
    if (!escolhidos.size) { erro.textContent = "Escolha pelo menos um vendedor."; erro.classList.remove("hidden"); return; }
    ok.disabled = true;
    const cards = [...ppRecSel].sort(() => Math.random() - 0.5);
    const { data, error } = await sb.rpc("pipe_redistribuir", { p_cards: cards, p_vendedores: [...escolhidos], p_etapa: destino === "manter" ? null : destino });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível redistribuir: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    ppRecSel.clear();
    const fora = cards.length - data; // sql/056: nunca volta para quem já estava com o lead / perdeu
    showToast(`${data} lead(s) redistribuído(s) para ${[...escolhidos].map(dcPrimeiro).join(", ")}.` + (fora > 0 ? ` ${fora} ficou(aram) como estava(m): o único vendedor escolhido era o mesmo que já tinha o lead.` : ""));
    carregarPipeline();
  });
}

// ---------- enviar um lead para outro vendedor (sql/074) ----------
// o dono do card (ou a gestão) escolhe um colega com acesso ao Pipeline; a etapa fica a mesma e o recado vira comentário
async function ppModalEnviar(c) {
  const { data: lib, error: eLib } = await sb.from("pipe_liberados").select("vendedor").order("vendedor");
  if (eLib) { showToast("Não foi possível carregar os vendedores: " + eLib.message); return; }
  const colegas = lib.map((x) => x.vendedor).filter((n) => n !== c.vendedor);
  let escolhido = null;
  const grade = el("div", { class: "dc-escolha" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block", disabled: "" }, "🔁 Enviar lead");
  const pintar = () => {
    grade.innerHTML = "";
    colegas.forEach((n) => grade.appendChild(el("button", { type: "button", class: "dc-escolha-item" + (escolhido === n ? " sel" : ""), "aria-pressed": String(escolhido === n),
      onclick: () => { escolhido = n; ok.disabled = false; ok.textContent = `🔁 Enviar para ${dcPrimeiro(n)}`; pintar(); } },
      [avatarPerfil(n, pp.fotos.get(n), "dc-escolha-foto"), el("span", {}, dcPrimeiro(n))])));
  };
  pintar();
  const recado = el("textarea", { class: "ap-input", rows: "2", maxlength: "500", placeholder: "Ex.: cliente é de Fortaleza, prefere atendimento presencial…" });
  const erro = el("div", { class: "auth-error hidden" });
  const fechar = dcModal(`Enviar ${c.nome} para outro vendedor`, c.etapa === "perdido" ? "O lead sai do seu Pipeline e volta a ficar ativo (Oportunidade) com o colega, com os comentários e o histórico." : "O lead sai do seu Pipeline e vai para o colega na mesma etapa, com os comentários e o histórico.", [
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Para quem"), colegas.length ? grade : el("small", { class: "pv-muted" }, "Nenhum outro vendedor com acesso ao Pipeline.")]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Recado (opcional)"), recado]),
    erro, ok]);
  ok.addEventListener("click", async () => {
    if (!escolhido) return;
    ok.disabled = true;
    const { error } = await sb.rpc("pipe_transferir", { p_card: c.id, p_vendedor: escolhido, p_recado: recado.value.trim() || null });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível enviar: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    showToast(`Lead ${c.nome} enviado para ${dcPrimeiro(escolhido)}.`);
    carregarPipeline();
  });
}

// ---------- etiquetas ----------
function ppModalEtiquetas() {
  const lista = el("ul", { class: "pp-etq-lista" });
  const uso = (id) => [...pp.cardEtiq.values()].filter((s) => s.has(id)).length;
  const pintar = () => {
    lista.innerHTML = "";
    if (!pp.etiquetas.length) lista.appendChild(el("li", { class: "pv-muted" }, "Nenhuma etiqueta ainda."));
    pp.etiquetas.forEach((t) => lista.appendChild(el("li", {}, [
      el("span", { class: "pp-etq", style: `--etq:${t.cor}` }, t.nome),
      el("small", { class: "pv-muted" }, `${uso(t.id)} card(s)`),
      el("button", { type: "button", class: "icon-btn", "aria-label": `Excluir etiqueta ${t.nome}`, onclick: async () => {
        if (!confirm(`Excluir a etiqueta "${t.nome}"? Ela sai de todos os cards.`)) return;
        const { error } = await sb.from("pipe_etiquetas").delete().eq("id", t.id);
        if (error) { showToast("Não foi possível excluir: " + error.message); return; }
        pp.etiquetas = pp.etiquetas.filter((e) => e.id !== t.id);
        pp.cardEtiq.forEach((s) => s.delete(t.id));
        pintar();
      } }, "🗑"),
    ])));
  };
  pintar();
  let cor = PIPE_CORES[7];
  const cores = el("div", { class: "pp-cores" });
  const pintarCores = () => {
    cores.innerHTML = "";
    PIPE_CORES.forEach((c) => cores.appendChild(el("button", { type: "button", class: "pp-cor" + (c === cor ? " sel" : ""), style: `--etq:${c}`, "aria-label": `Cor ${c}`, "aria-pressed": String(c === cor), onclick: () => { cor = c; pintarCores(); } })));
  };
  pintarCores();
  const nome = el("input", { type: "text", class: "ap-input", maxlength: "30", placeholder: "Nome da etiqueta" });
  const erro = el("div", { class: "auth-error hidden" });
  const criar = el("button", { type: "button", class: "btn btn-primary btn-block" }, "＋ Criar etiqueta");
  dcModal("Etiquetas", "Crie etiquetas para marcar os cards (origem, temperatura, campanha…)", [
    lista,
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Nova etiqueta"), nome]),
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Cor"), cores]),
    erro, criar,
  ]);
  criar.addEventListener("click", async () => {
    erro.classList.add("hidden");
    if (!nome.value.trim()) { erro.textContent = "Dê um nome para a etiqueta."; erro.classList.remove("hidden"); return; }
    criar.disabled = true;
    const { data, error } = await sb.from("pipe_etiquetas").insert({ nome: nome.value.trim(), cor }).select().single();
    criar.disabled = false;
    if (error) { erro.textContent = /duplicate|unique/i.test(error.message) ? "Já existe uma etiqueta com esse nome." : "Não foi possível criar: " + error.message; erro.classList.remove("hidden"); return; }
    pp.etiquetas = [...pp.etiquetas, data].sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR"));
    nome.value = "";
    pintar();
    const raiz = document.getElementById("sx-pipeline");
    if (raiz && !raiz.classList.contains("hidden")) desenharPipeline(raiz);
  });
}

// ---------- ao vivo ----------
function ppAoVivo() {
  if (ppCanal) return;
  ppCanal = sb.channel("negocios-pipeline")
    .on("postgres_changes", { event: "*", schema: "public", table: "pipe_cards" }, () => {
      clearTimeout(ppRecarga);
      ppRecarga = setTimeout(() => {
        const raiz = document.getElementById("sx-pipeline");
        if (raiz && !raiz.classList.contains("hidden") && !document.querySelector(".modal-overlay")) carregarPipeline();
      }, 800);
    })
    .subscribe();
}

// ---------- distribuição dos leads novos (n8n → pipe_n8n_lead): quem entra no rodízio de cada tipo do bem ----------
const PIPE_TIPOS_DIST = ["Imóvel", "Automóvel", "Caminhão", "Máquina", "Outro"]; // Caminhão e Máquina viram "Pesados" no card; Moto entra no rodízio de Automóvel (sql/068)
const PIPE_EMOJI_DIST = { "Caminhão": "🚚", "Máquina": "🚜" };
async function ppModalDistribuicao() {
  const [d, l] = await Promise.all([
    sb.from("pipe_distribuicao").select("tipo, vendedor, peso"),
    sb.from("pipe_liberados").select("vendedor").order("vendedor"),
  ]);
  if (d.error || l.error) { showToast("Não foi possível abrir a distribuição: " + (d.error || l.error).message); return; }
  const marcado = new Set(d.data.map((x) => `${x.tipo}|${x.vendedor}`));
  const peso = new Map(d.data.map((x) => [`${x.tipo}|${x.vendedor}`, x.peso || 1])); // 2 = recebe o dobro (sql/067)
  const vendedores = l.data.map((x) => x.vendedor);
  const tabela = el("table", { class: "pp-dist" });
  const pintar = () => {
    tabela.innerHTML = "";
    tabela.appendChild(el("thead", {}, el("tr", {}, [el("th", {}, "Vendedor"), ...PIPE_TIPOS_DIST.map((t) => el("th", {}, [el("span", { "aria-hidden": "true" }, (PIPE_EMOJI_DIST[t] || ppEmojiBem(t)) + " "), t]))])));
    tabela.appendChild(el("tbody", {}, vendedores.map((v) => el("tr", {}, [
      el("td", {}, el("span", { class: "pp-card-vend" }, [avatarPerfil(v, pp.fotos.get(v), "pp-foto"), v])),
      ...PIPE_TIPOS_DIST.map((t) => {
        const k = `${t}|${v}`;
        const dobro = marcado.has(k) ? el("button", { type: "button", class: "pp-dist-peso" + (peso.get(k) === 2 ? " on" : ""),
          title: peso.get(k) === 2 ? "Recebe o dobro — clique para voltar ao normal" : "Clique para receber o dobro",
          "aria-pressed": peso.get(k) === 2 ? "true" : "false", "aria-label": `${v} recebe o dobro de ${t}`,
          onclick: async (e) => {
            const novo = peso.get(k) === 2 ? 1 : 2;
            e.currentTarget.disabled = true;
            const r = await sb.from("pipe_distribuicao").update({ peso: novo }).eq("tipo", t).eq("vendedor", v);
            if (r.error) { showToast("Não foi possível salvar: " + r.error.message); pintar(); return; }
            peso.set(k, novo);
            pintar();
          } }, peso.get(k) === 2 ? "2×" : "1×") : null;
        return el("td", {}, [el("input", { type: "checkbox", checked: marcado.has(k) ? "" : null, "aria-label": `${v} recebe ${t}`, onchange: async (e) => {
          const liga = e.target.checked;
          e.target.disabled = true;
          const r = liga ? await sb.from("pipe_distribuicao").insert({ tipo: t, vendedor: v }) : await sb.from("pipe_distribuicao").delete().eq("tipo", t).eq("vendedor", v);
          e.target.disabled = false;
          if (r.error) { e.target.checked = !liga; showToast("Não foi possível salvar: " + r.error.message); return; }
          liga ? marcado.add(k) : marcado.delete(k);
          peso.set(k, 1);
          pintar();
        } }), dobro]);
      }),
    ]))));
    tabela.appendChild(el("tfoot", {}, el("tr", {}, [el("td", {}, "Recebem"), ...PIPE_TIPOS_DIST.map((t) => {
      const n = vendedores.filter((v) => marcado.has(`${t}|${v}`)).length;
      return el("td", { class: n ? "" : "pp-dist-zero" }, n ? String(n) : "todos");
    })])));
  };
  pintar();
  dcModal("Distribuição de leads novos", "Leads que chegam do SDR, follow-up, Instagram e formulário caem em rodízio entre os marcados de cada tipo. Lead de moto entra no rodízio de Automóvel. Clique no 1× para virar 2× (recebe o dobro daquele tipo) e no 2× para voltar ao normal. Se ninguém estiver marcado, o rodízio é entre todos.", [
    el("div", { class: "pp-dist-wrap" }, tabela),
  ]);
}

// ---------- agenda de reuniões (sql/047) ----------
const PP_TIPO_REUNIAO = { presencial: "🤝 Presencial", online: "💻 Online" };
// card indo para Agendamento (ou "Remarcar"): data, hora e tipo da reunião → pipe_agendar
function ppModalAgendar(c, aoSalvar) {
  const amanha = new Date(Date.now() - DC_OFFSET + 86400000).toISOString().slice(0, 10);
  const atual = c.reuniao_em && c.etapa === "agendamento" ? ppParaLocal(c.reuniao_em) : "";
  const data = el("input", { type: "date", class: "ap-input", value: atual ? atual.slice(0, 10) : amanha, "aria-label": "Data da reunião" });
  const hora = el("input", { type: "time", class: "ap-input", value: atual ? atual.slice(11, 16) : "09:00", step: "300", "aria-label": "Hora da reunião" });
  let tipo = null;
  const tipos = el("div", { class: "pp-ag-tipos" });
  const pintar = () => {
    tipos.innerHTML = "";
    Object.entries(PP_TIPO_REUNIAO).forEach(([k, t]) => tipos.appendChild(el("button", { type: "button", class: "pp-ag-tipo" + (tipo === k ? " sel" : ""), "aria-pressed": String(tipo === k), onclick: () => { tipo = k; pintar(); } }, t)));
  };
  pintar();
  const obs = el("input", { type: "text", class: "ap-input", maxlength: "200", placeholder: "Local, link ou observação (opcional)" });
  const erro = el("div", { class: "auth-error hidden" });
  const ok = el("button", { type: "button", class: "btn btn-primary btn-block" }, "📅 Agendar reunião");
  const fechar = dcModal(`Agendar reunião · ${c.nome}`, c.etapa === "agendamento" ? "Remarcar: a reunião anterior fica registrada como remarcada" : "O card vai para Agendamento", [
    el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Tipo da reunião"), tipos]),
    el("div", { class: "pp-ag-quando" }, [
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Data"), data]),
      el("div", { class: "field" }, [el("label", { class: "atd-rot" }, "Hora"), hora]),
    ]),
    el("div", { class: "field" }, [obs]),
    erro, ok,
  ]);
  ok.addEventListener("click", async () => {
    erro.classList.add("hidden");
    if (!tipo) { erro.textContent = "Escolha Reunião Presencial ou Online."; erro.classList.remove("hidden"); return; }
    if (!data.value || !hora.value) { erro.textContent = "Escolha a data e a hora."; erro.classList.remove("hidden"); return; }
    const quando = ppDeLocal(`${data.value}T${hora.value}`);
    ok.disabled = true;
    const { error } = await sb.rpc("pipe_agendar", { p_card: c.id, p_quando: quando, p_tipo: tipo, p_obs: obs.value });
    if (error) { ok.disabled = false; erro.textContent = "Não foi possível agendar: " + error.message; erro.classList.remove("hidden"); return; }
    fechar();
    Object.assign(c, { etapa: "agendamento", reuniao_em: quando, etapa_desde: new Date().toISOString(), atividade_em: new Date().toISOString() });
    showToast(`📅 Reunião ${tipo} marcada: ${dcDataHora(quando)}`);
    ppPedirNotificacao();
    const raiz = document.getElementById("sx-pipeline");
    if (raiz && pp) desenharPipeline(raiz);
    if (aoSalvar) aoSalvar();
  });
}

// caixa "Reunião" no card aberto
function ppCaixaReuniao(c, fecharCard) {
  if (c.etapa !== "agendamento" && !c.reuniao_em) return null;
  const quando = c.reuniao_em ? dcDataHora(c.reuniao_em) : "sem data";
  const passou = c.reuniao_em && new Date(c.reuniao_em).getTime() < Date.now();
  return el("div", { class: "pp-cm-caixa" }, [
    el("label", { class: "atd-rot" }, "Reunião"),
    el("span", { class: "dd-chip " + (c.etapa === "agendamento" ? (passou ? "parada" : "prevista") : "ok") }, `📅 ${quando}`),
    c.etapa === "agendamento" ? el("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => { fecharCard(); ppModalAgendar(c); } }, "Remarcar") : null,
  ]);
}

// lembrete: avisa o vendedor 15 minutos antes da reunião (aba aberta em qualquer tela do sistema)
const ppAvisados = new Set();
function ppPedirNotificacao() {
  try { if ("Notification" in window && Notification.permission === "default") Notification.requestPermission(); } catch (e) { /* sem notificação */ }
}
async function ppChecarLembretes() {
  if (typeof logado === "undefined" || !logado || !perms) return;
  if (!ppAcesso || ppAcesso.email !== perms.email) {
    const { data, error } = await sb.rpc("pipe_meu_acesso");
    if (error) return;
    ppAcesso = { ...data, email: perms.email };
  }
  ppAvisoLeads();
  ppAvisoComentarios();
  if (!ppAcesso.vendedor) return; // o dono não recebe lembrete de todos
  const agora = Date.now();
  const { data, error } = await sb.from("pipe_reunioes").select("id, cliente, quando, tipo, obs")
    .eq("status", "agendada").eq("vendedor", ppAcesso.vendedor)
    .gte("quando", new Date(agora - 5 * 60000).toISOString()).lte("quando", new Date(agora + 15 * 60000).toISOString());
  if (error || !data) return;
  data.forEach((r) => {
    const chave = "pp-lembrete-" + r.id;
    if (ppAvisados.has(r.id)) return;
    try { if (localStorage.getItem(chave)) { ppAvisados.add(r.id); return; } localStorage.setItem(chave, "1"); } catch (e) { /* segue */ }
    ppAvisados.add(r.id);
    const min = Math.max(0, Math.round((new Date(r.quando).getTime() - agora) / 60000));
    const txt = `${r.tipo === "online" ? "💻" : "🤝"} Reunião ${r.tipo} com ${r.cliente || "cliente"} ${min ? `em ${min} min` : "agora"}${r.obs ? " · " + r.obs : ""}`;
    showToast(txt);
    try { if ("Notification" in window && Notification.permission === "granted") new Notification("Infinity · Reunião", { body: txt }); } catch (e) { /* sem notificação */ }
  });
}
setInterval(ppChecarLembretes, 60000);
setTimeout(ppChecarLembretes, 8000);

// ---------- aviso de comentário da gestão (sql/064): grande, no meio da tela, só some em "Ler comentário" ----------
// Vale em qualquer tela do sistema. Pendentes de quando o vendedor estava fora aparecem ao entrar (checagem a cada minuto
// + aviso ao vivo). Um por vez; o próximo aparece depois que ele fecha o card.
let ppCanalAvisos = null, ppCanalAvisosEmail = null, ppAvisoNaTela = false;
function ppAvisoComentarios() {
  if (!ppAcesso || !ppAcesso.vendedor || ppAcesso.dono) return;
  if (!ppCanalAvisos || ppCanalAvisosEmail !== perms.email) {
    if (ppCanalAvisos) sb.removeChannel(ppCanalAvisos);
    ppCanalAvisosEmail = perms.email;
    ppCanalAvisos = sb.channel("pipe-avisos-comentario")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "pipe_avisos_comentario" }, () => setTimeout(ppBuscarAvisos, 600))
      .subscribe();
  }
  ppBuscarAvisos();
}
async function ppBuscarAvisos() {
  if (ppAvisoNaTela || !ppAcesso || !ppAcesso.vendedor) return;
  if (document.querySelector(".pp-cm")) { setTimeout(ppBuscarAvisos, 3000); return; } // card aberto: espera fechar
  const { data, error } = await sb.rpc("pipe_avisos_pendentes");
  if (error || !data || !data.length || ppAvisoNaTela) return;
  ppMostrarAvisoComentario(data[0], data.length);
}
function ppMostrarAvisoComentario(a, total) {
  ppAvisoNaTela = true;
  const ler = el("button", { type: "button", class: "btn btn-primary pp-avc-ler" }, "📖 Ler comentário");
  const fundo = el("div", { class: "pp-avc-fundo", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "pp-avc-tit" }, [
    el("div", { class: "pp-avc" }, [
      el("div", { class: "pp-avc-icone", "aria-hidden": "true" }, "💬"),
      el("h2", { id: "pp-avc-tit" }, "Novo comentário da gestão"),
      el("p", { class: "pp-avc-cliente" }, [el("span", {}, "Cliente "), el("strong", {}, a.cliente || "—")]),
      el("blockquote", { class: "pp-avc-texto" }, a.texto),
      el("p", { class: "pp-avc-autor" }, `${a.autor_nome || "Gestão"} · ${dcDataHora(a.em)}${total > 1 ? ` · mais ${total - 1} ${total - 1 === 1 ? "comentário" : "comentários"} esperando` : ""}`),
      ler,
    ]),
  ]);
  ler.addEventListener("click", async () => {
    ler.disabled = true;
    const { error } = await sb.rpc("pipe_aviso_lido", { p_id: a.id });
    if (error) { ler.disabled = false; showToast("Não foi possível marcar como lido: " + error.message); return; }
    fundo.remove();
    ppAvisoNaTela = false;
    // abre o card do cliente no Pipeline
    try {
      if (typeof abrir === "function") abrir("negocios", "pipeline");
      if (!pp || !pp.cards.some((x) => x.id === a.card_id)) await carregarPipeline();
      const card = pp && pp.cards.find((x) => x.id === a.card_id);
      if (card) ppModalCard(card);
    } catch (e) { /* abrir o card é conveniência */ }
    setTimeout(ppBuscarAvisos, 1500); // próximo (espera o card fechar)
  });
  document.body.appendChild(fundo);
  ler.focus();
  try { ppTocarSom(); } catch (e) { /* sem som */ }
  try { if ("Notification" in window && Notification.permission === "granted" && document.hidden) new Notification("Infinity · Comentário da gestão", { body: `${a.cliente || ""}: ${a.texto}` }); } catch (e) { /* sem notificação */ }
}

// ---------- aviso de lead novo (canto de cima, some em 5 s, com som) ----------
// vendedor: só os leads que caíram pra ele; dono: todos. Card criado à mão no Sistema (criado_por = e-mail) não avisa,
// nem importação em massa. O RLS do Realtime já limita o vendedor aos próprios cards.
const ppRecebidos = new Set();
let ppCanalLeads = null, ppCanalLeadsEmail = null, ppAudio = null, ppSomEm = 0;
const ppLeadAutomatico = (c) => { const p = String(c.criado_por || ""); return !p.includes("@") && !/importa/i.test(p); };
function ppAvisoLeads() {
  if (!ppAcesso || (!ppAcesso.dono && !ppAcesso.vendedor)) return;
  if (ppCanalLeads && ppCanalLeadsEmail === perms.email) return;
  if (ppCanalLeads) { sb.removeChannel(ppCanalLeads); ppCanalLeads = null; }
  ppCanalLeadsEmail = perms.email;
  ppCanalLeads = sb.channel("pipe-leads-novos")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "pipe_cards" }, ({ new: c }) => {
      if (!c || !ppLeadAutomatico(c) || !ppAcesso || ppAcesso.email !== perms.email) return;
      if (!ppAcesso.dono && c.vendedor !== ppAcesso.vendedor) return;
      ppMostrarLeadNovo(c);
    })
    .on("postgres_changes", { event: "UPDATE", schema: "public", table: "pipe_cards" }, ({ new: c }) => {
      // lead enviado por um colega ou redistribuído (sql/074, sql/056): avisa só o vendedor que recebeu, uma vez
      if (!c || !ppAcesso || ppAcesso.dono || ppAcesso.email !== perms.email || c.vendedor !== ppAcesso.vendedor || !c.distribuido_em) return;
      const chave = c.id + "|" + c.distribuido_em;
      if (ppRecebidos.has(chave) || Date.now() - Date.parse(c.distribuido_em) > 60000) return;
      ppRecebidos.add(chave);
      ppMostrarLeadNovo(c, "Lead recebido");
    })
    .subscribe();
}
function ppPilhaAvisos() {
  let p = document.getElementById("pp-avisos");
  if (!p) { p = el("div", { id: "pp-avisos", class: "pp-avisos", role: "status", "aria-live": "polite" }); document.body.appendChild(p); }
  return p;
}
function ppMostrarLeadNovo(c, titulo) {
  const pilha = ppPilhaAvisos();
  while (pilha.childElementCount >= 4) pilha.firstElementChild.remove(); // lote grande: mostra os 4 mais recentes
  const linha2 = [c.tipo_bem ? `${ppEmojiBem(c.tipo_bem)} ${c.tipo_bem}` : null, c.origem, ppAcesso.dono && c.vendedor ? "→ " + dcPrimeiro(c.vendedor) : null].filter(Boolean).join(" · ");
  const aviso = el("button", { type: "button", class: "pp-aviso", onclick: () => { aviso.remove(); abrir("negocios", "pipeline"); } }, [
    el("span", { class: "pp-aviso-ico", "aria-hidden": "true" }, "🔔"),
    el("span", { class: "pp-aviso-txt" }, [el("strong", {}, `${titulo || "Lead novo"}: ${c.nome || "sem nome"}`), linha2 ? el("small", {}, linha2) : null]),
  ]);
  pilha.appendChild(aviso);
  setTimeout(() => { aviso.classList.add("saindo"); setTimeout(() => aviso.remove(), 300); }, 5000);
  ppTocarSom();
}
// "plim" curto gerado na hora (sem arquivo); toca no máximo 1x a cada 1,5 s quando chega um lote
function ppTocarSom() {
  if (Date.now() - ppSomEm < 1500) return;
  ppSomEm = Date.now();
  try {
    ppAudio = ppAudio || new (window.AudioContext || window.webkitAudioContext)();
    if (ppAudio.state === "suspended") ppAudio.resume();
    const t0 = ppAudio.currentTime;
    [[880, 0], [1320, 0.14]].forEach(([f, d]) => {
      const o = ppAudio.createOscillator(), g = ppAudio.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t0 + d);
      g.gain.exponentialRampToValueAtTime(0.25, t0 + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + d + 0.35);
      o.connect(g).connect(ppAudio.destination);
      o.start(t0 + d); o.stop(t0 + d + 0.4);
    });
  } catch (e) { /* sem áudio */ }
}
// o navegador só libera som depois de um clique/tecla na página: destrava o áudio no primeiro gesto
["pointerdown", "keydown"].forEach((ev) => document.addEventListener(ev, function destravar() {
  try { ppAudio = ppAudio || new (window.AudioContext || window.webkitAudioContext)(); if (ppAudio.state === "suspended") ppAudio.resume(); } catch (e) { /* sem áudio */ }
  document.removeEventListener(ev, destravar);
}, { once: true }));
