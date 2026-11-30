// Clima de Natal no sistema inteiro (html.natal, ligado pela data no <head> do index.html; cores em natal.css).
//  • pisca-pisca piscando no topo da área de conteúdo, com uma árvore de Natal em cada ponta
//  • neve caindo devagar pela tela toda
//  • de tempos em tempos passa o trenó do Papai Noel com as renas e a faixa da meta, presente pulando, estrela cadente
//  • Administrativo e Pós-vendas abertos dentro do sistema (mesmo endereço) também recebem as cores de Natal
// Nada disso pega clique (pointer-events: none). Quem pediu menos movimento no sistema operacional vê só as
// cores, o pisca-pisca parado e as árvores.
(function () {
  const raiz = document.documentElement;
  if (!raiz.classList.contains("natal")) return;
  const menosMovimento = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const aleatorio = (a, b) => a + Math.random() * (b - a);

  const camada = document.createElement("div");
  camada.className = "nt-enfeites";
  camada.setAttribute("aria-hidden", "true");
  document.body.appendChild(camada);

  // ---------- pisca-pisca: fio pendurado em curvas no topo do conteúdo ----------
  const fio = document.createElement("div");
  fio.className = "nt-fio";
  camada.appendChild(fio);
  function montarFio() {
    const area = document.getElementById("sx-conteudo");
    let r = area ? area.getBoundingClientRect() : null;
    if (!r || !r.width) r = { left: 0, width: window.innerWidth, top: 0 }; // tela de login: fio na largura toda
    fio.style.left = `${r.left}px`;
    fio.style.top = `${r.top}px`;
    fio.style.width = `${r.width}px`;
    fio.innerHTML = "";
    const L = r.width, margem = 46, util = Math.max(0, L - margem * 2);
    const gomos = Math.max(2, Math.round(util / 130));
    const passo = util / gomos;
    // curva do fio (cada gomo desce e sobe)
    let d = `M ${margem} 6`;
    for (let i = 0; i < gomos; i++) d += ` Q ${margem + passo * i + passo / 2} 30 ${margem + passo * (i + 1)} 6`;
    fio.innerHTML = `<svg viewBox="0 0 ${L} 40" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="#14532d" stroke-width="2.2"/></svg>`;
    // lâmpadas ao longo da curva
    const porGomo = 5;
    let c = 0;
    for (let i = 0; i < gomos; i++) {
      for (let k = 1; k <= porGomo; k++) {
        const t = k / (porGomo + 1);
        const x0 = margem + passo * i, x1 = x0 + passo, cx = x0 + passo / 2;
        const x = (1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1;
        const y = (1 - t) * (1 - t) * 6 + 2 * (1 - t) * t * 30 + t * t * 6;
        const b = document.createElement("span");
        b.className = `nt-lampada c${c++ % 4}`;
        b.style.left = `${x - 5}px`;
        b.style.top = `${y + 2}px`;
        b.style.animationDuration = `${aleatorio(1.2, 2.2).toFixed(2)}s`;
        fio.appendChild(b);
      }
    }
    // árvores nas pontas
    [["left", "4px"], ["right", "4px"]].forEach(([lado, v]) => {
      const a = document.createElement("span");
      a.className = "nt-arvore";
      a.style[lado] = v;
      a.textContent = "🎄";
      fio.appendChild(a);
    });
  }
  montarFio();
  let tFio = null;
  window.addEventListener("resize", () => { clearTimeout(tFio); tFio = setTimeout(montarFio, 150); });
  // o menu abre/fecha e o conteúdo muda de lugar: refaz o fio quando a área de conteúdo mexe
  const area = document.getElementById("sx-conteudo");
  if (area && window.ResizeObserver) new ResizeObserver(() => { clearTimeout(tFio); tFio = setTimeout(montarFio, 120); }).observe(area);
  const menu = document.querySelector(".sx-sidebar");
  if (menu) menu.addEventListener("transitionend", montarFio);

  // ---------- cores de Natal dentro do Administrativo / Pós-vendas (iframes do mesmo endereço) ----------
  function enfeitarFrame(f) {
    // Administrativo, Pós-vendas e Financeiro (o Ranking tem outro visual)
    if (!/\/(administrativo|posvendas|financeiro)\//.test(f.getAttribute("src") || "")) return;
    const aplicar = () => {
      try {
        const doc = f.contentDocument;
        if (!doc || !doc.documentElement || doc.getElementById("nt-css")) return;
        doc.documentElement.classList.add("natal");
        doc.documentElement.removeAttribute("data-theme"); // Natal usa o fundo escuro
        const link = doc.createElement("link");
        link.id = "nt-css";
        link.rel = "stylesheet";
        link.href = new URL("natal.css?v=4", location.href).href;
        doc.head.appendChild(link);
      } catch (e) { /* outro endereço (Radar): fica como está */ }
    };
    f.addEventListener("load", aplicar);
    aplicar();
  }
  if (area) {
    area.querySelectorAll("iframe").forEach(enfeitarFrame);
    new MutationObserver((ms) => ms.forEach((m) => m.addedNodes.forEach((n) => { if (n.tagName === "IFRAME") enfeitarFrame(n); }))).observe(area, { childList: true });
  }

  if (menosMovimento) return;

  // ---------- neve caindo ----------
  const FLOCOS = window.innerWidth < 700 ? 16 : 30;
  for (let i = 0; i < FLOCOS; i++) {
    const f = document.createElement("span");
    f.className = "nt-floco";
    f.textContent = Math.random() < 0.5 ? "❄" : "•";
    f.style.left = `${aleatorio(0, 100)}vw`;
    f.style.fontSize = `${aleatorio(10, 20)}px`;
    f.style.opacity = aleatorio(0.55, 0.95).toFixed(2);
    f.style.setProperty("--vai", `${aleatorio(-40, 40)}px`);
    f.style.animationDuration = `${aleatorio(9, 18).toFixed(1)}s`;
    f.style.animationDelay = `${-aleatorio(0, 18).toFixed(1)}s`;
    camada.appendChild(f);
  }

  // ---------- desfile ----------
  const FRASES = ["Feliz Natal, Infinity! 🎄", "Bora bater os 2 milhões! 🎁", "Meta de Natal: R$ 2 milhões em Adesão! 🎅", "200 mil cada: esse é o presente! ⭐", "Ho ho ho! Fecha mais uma! 🔔"];
  const espelho = (txt, tam) => `<span style="font-size:${tam}px;display:inline-block;transform:scaleX(-1)">${txt}</span>`;
  const normal = (txt, tam) => `<span style="font-size:${tam}px">${txt}</span>`;
  function criar(html, classe) {
    const n = document.createElement("div");
    n.className = "nt-desfile " + (classe || "");
    n.innerHTML = html;
    camada.appendChild(n);
    return n;
  }
  const W = () => window.innerWidth, H = () => window.innerHeight;

  // trenó com as renas na frente puxando a faixa
  function treno() {
    const daEsquerda = Math.random() < 0.5;
    const frase = FRASES[Math.floor(Math.random() * FRASES.length)];
    // 🦌 e 🛷 olham para a esquerda: indo para a direita, espelha os dois
    const a = criar(daEsquerda
      ? `<span class="nt-faixa">${frase}</span>${espelho("🛷", 32)}${normal("🎅", 30)}${espelho("🦌", 30)}${espelho("🦌", 30)}${espelho("🦌", 30)}`
      : `${normal("🦌", 30)}${normal("🦌", 30)}${normal("🦌", 30)}${normal("🎅", 30)}${normal("🛷", 32)}<span class="nt-faixa">${frase}</span>`,
    "nt-treno");
    const largura = 460;
    const x0 = daEsquerda ? -largura - 20 : W() + 20, x1 = daEsquerda ? W() + 40 : -largura - 40;
    const y = aleatorio(60, Math.max(80, H() * 0.3));
    const quadros = [];
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      quadros.push({ transform: `translate(${x0 + (x1 - x0) * t}px, ${y + Math.sin(t * Math.PI * 2) * 18}px)` });
    }
    a.animate(quadros, { duration: aleatorio(11000, 13000), easing: "linear", fill: "both" }).onfinish = () => a.remove();
  }
  // renas correndo pelo rodapé
  function renas() {
    const daEsquerda = Math.random() < 0.5;
    const r = criar((daEsquerda ? espelho("🦌", 34) + espelho("🦌", 30) : normal("🦌", 30) + normal("🦌", 34)), "nt-treno");
    const x0 = daEsquerda ? -120 : W() + 20, x1 = daEsquerda ? W() + 40 : -140;
    const chao = H() - 64;
    const quadros = [];
    for (let k = 0; k <= 32; k++) {
      const t = k / 32;
      quadros.push({ transform: `translate(${x0 + (x1 - x0) * t}px, ${chao - Math.abs(Math.sin(t * Math.PI * 8)) * 26}px)` });
    }
    r.animate(quadros, { duration: aleatorio(7000, 9000), easing: "linear", fill: "both" }).onfinish = () => r.remove();
  }
  // presente pulando pelo rodapé
  function presente() {
    const p = criar(normal("🎁", 34));
    const daEsquerda = Math.random() < 0.5;
    const x0 = daEsquerda ? -60 : W() + 20, x1 = daEsquerda ? W() + 60 : -80;
    const chao = H() - 56;
    const quadros = [];
    for (let k = 0; k <= 24; k++) {
      const t = k / 24;
      quadros.push({ transform: `translate(${x0 + (x1 - x0) * t}px, ${chao - Math.abs(Math.sin(t * Math.PI * 4)) * 30}px) rotate(${Math.sin(t * Math.PI * 8) * 10}deg)` });
    }
    p.animate(quadros, { duration: aleatorio(7000, 9000), easing: "linear", fill: "both" }).onfinish = () => p.remove();
  }
  // estrela cadente cruzando o alto
  function estrela() {
    const s = criar(normal("🌟", 28));
    const y0 = aleatorio(50, H() * 0.15), y1 = y0 + aleatorio(80, 160);
    s.animate([
      { transform: `translate(${W() + 20}px, ${y0}px) scale(0.6)`, opacity: 0 },
      { opacity: 1, offset: 0.2 },
      { transform: `translate(${W() * 0.4}px, ${(y0 + y1) / 2}px) scale(1)`, opacity: 1, offset: 0.6 },
      { transform: `translate(-60px, ${y1}px) scale(0.6)`, opacity: 0 },
    ], { duration: 3500, easing: "ease-in", fill: "both" }).onfinish = () => s.remove();
  }

  const DESFILE = [treno, renas, presente, estrela];
  let ultimo = -1;
  const emDesfile = () => camada.querySelector(".nt-desfile");
  function proximo() {
    setTimeout(() => {
      if (!document.hidden && !emDesfile()) {
        let i;
        do { i = Math.floor(Math.random() * DESFILE.length); } while (i === ultimo);
        ultimo = i;
        try { DESFILE[i](); } catch (e) { /* enfeite: nunca pode quebrar o sistema */ }
      }
      proximo();
    }, aleatorio(15000, 30000));
  }
  // o trenó aparece logo depois de abrir, para mostrar que existe
  setTimeout(() => { ultimo = 0; try { treno(); } catch (e) { /* ignora */ } proximo(); }, 4000);
})();
