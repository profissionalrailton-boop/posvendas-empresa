// Foto de perfil do vendedor (tabela vendedor_fotos + bucket "perfis" — sql/022).
// O próprio vendedor troca a dele (Minha área ou Rouba prêmio); o Railton pode trocar a de qualquer um.
// Usada na Minha área (topo) e no Rouba prêmio (cards dos participantes).
const PERFIL_LADO = 480; // a foto é recortada em quadrado (centro) e reduzida para 480×480

const iniciaisPerfil = (nome) => (nome || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]).join("").toUpperCase();

function avatarPerfil(nome, url, classe) {
  return url
    ? el("img", { class: classe, src: url, alt: `Foto de ${nome}`, loading: "lazy" })
    : el("div", { class: classe + " pf-sem-foto", "aria-hidden": "true" }, iniciaisPerfil(nome));
}

async function buscarFotoPerfil(nome) {
  const { data } = await sb.from("vendedor_fotos").select("foto_url").eq("vendedor", nome).limit(1);
  return data && data[0] ? data[0].foto_url : null;
}

// janela de ajuste: a pessoa arrasta a foto e dá zoom dentro do círculo; devolve o recorte 480×480 (ou null se cancelar)
function recortarFotoPerfil(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onerror = () => reject(new Error("Não foi possível abrir a imagem."));
    img.onload = () => {
      const V = 300;                                   // tamanho da prévia na tela
      const base = V / Math.min(img.width, img.height); // escala que cobre o quadrado
      let zoom = 1, cx = img.width / 2, cy = img.height / 2.6; // começa um pouco acima do centro (costuma pegar o rosto)
      const prev = el("canvas", { class: "pf-ajuste-cv", width: V * 2, height: V * 2, "aria-label": "Prévia da foto. Arraste para posicionar." });
      const ctx = prev.getContext("2d");
      const prender = () => {
        const meia = V / (base * zoom) / 2;
        cx = Math.min(img.width - meia, Math.max(meia, cx));
        cy = Math.min(img.height - meia, Math.max(meia, cy));
      };
      const desenhar = (c, lado) => {
        const s = (lado / V) * base * zoom;
        c.drawImage(img, lado / 2 - cx * s, lado / 2 - cy * s, img.width * s, img.height * s);
      };
      const pintar = () => {
        prender();
        const L = V * 2;
        ctx.clearRect(0, 0, L, L);
        desenhar(ctx, L);
        ctx.save();                                    // escurece fora do círculo (a foto aparece redonda no sistema)
        ctx.fillStyle = "rgba(0,0,0,0.55)";
        ctx.beginPath(); ctx.rect(0, 0, L, L); ctx.arc(L / 2, L / 2, L / 2 - 4, 0, Math.PI * 2, true); ctx.fill();
        ctx.strokeStyle = "rgba(255,255,255,0.85)"; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.arc(L / 2, L / 2, L / 2 - 4, 0, Math.PI * 2); ctx.stroke();
        ctx.restore();
      };
      const faixa = el("input", { type: "range", min: "1", max: "4", step: "0.01", value: "1", class: "pf-ajuste-zoom", "aria-label": "Zoom" });
      faixa.addEventListener("input", () => { zoom = Number(faixa.value); pintar(); });
      let arraste = null;
      prev.addEventListener("pointerdown", (e) => { arraste = { x: e.clientX, y: e.clientY, cx, cy }; prev.setPointerCapture(e.pointerId); });
      prev.addEventListener("pointermove", (e) => {
        if (!arraste) return;
        const s = base * zoom;
        cx = arraste.cx - (e.clientX - arraste.x) / s; cy = arraste.cy - (e.clientY - arraste.y) / s; pintar();
      });
      const soltar = () => { arraste = null; };
      prev.addEventListener("pointerup", soltar); prev.addEventListener("pointercancel", soltar);
      prev.addEventListener("wheel", (e) => {
        e.preventDefault();
        zoom = Math.min(4, Math.max(1, zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08))); faixa.value = String(zoom); pintar();
      }, { passive: false });
      const fundo = el("div", { class: "modal-overlay pf-ajuste-fundo" });
      const fim = (valor) => { fundo.remove(); document.removeEventListener("keydown", tecla); URL.revokeObjectURL(img.src); resolve(valor); };
      const tecla = (e) => { if (e.key === "Escape") fim(null); };
      document.addEventListener("keydown", tecla);
      const salvar = el("button", { type: "button", class: "btn btn-primary", onclick: () => {
        const cv = document.createElement("canvas"); cv.width = PERFIL_LADO; cv.height = PERFIL_LADO;
        desenhar(cv.getContext("2d"), PERFIL_LADO);
        cv.toBlob((b) => (b ? fim(b) : (fundo.remove(), reject(new Error("Falha ao preparar a imagem.")))), "image/jpeg", 0.88);
      } }, "Salvar foto");
      fundo.appendChild(el("div", { class: "modal-box pf-ajuste", role: "dialog", "aria-label": "Ajustar foto" }, [
        el("h3", {}, "Ajustar foto"),
        el("p", { class: "pf-ajuste-dica" }, "Arraste a foto para posicionar e use o zoom para aproximar."),
        prev,
        el("label", { class: "pf-ajuste-linha" }, [el("span", { "aria-hidden": "true" }, "➖"), faixa, el("span", { "aria-hidden": "true" }, "➕")]),
        el("div", { class: "pf-ajuste-acoes" }, [el("button", { type: "button", class: "btn btn-secondary", onclick: () => fim(null) }, "Cancelar"), salvar]),
      ]));
      document.body.appendChild(fundo);
      pintar();
      salvar.focus();
    };
    img.src = URL.createObjectURL(file);
  });
}

// abre o seletor de arquivo e salva como foto de perfil de "nome"; chama aoSalvar(url) no fim
function trocarFotoPerfil(nome, aoSalvar) {
  const input = el("input", { type: "file", accept: "image/*" });
  input.addEventListener("change", async () => {
    const arquivo = input.files && input.files[0];
    if (!arquivo) return;
    try {
      const blob = await recortarFotoPerfil(arquivo);
      if (!blob) return;                       // cancelou o ajuste
      showToast("Enviando foto…");
      const { data: u } = await sb.auth.getUser();
      const caminho = `${u.user.id}/${Date.now()}.jpg`;
      const { error: eUp } = await sb.storage.from("perfis").upload(caminho, blob, { contentType: "image/jpeg", upsert: true });
      if (eUp) throw eUp;
      const url = sb.storage.from("perfis").getPublicUrl(caminho).data.publicUrl;
      const { error: eS } = await sb.from("vendedor_fotos").upsert({ vendedor: nome, foto_url: url, atualizado_em: new Date().toISOString() }, { onConflict: "vendedor" });
      if (eS) throw eS;
      showToast("Foto atualizada! 📸");
      if (aoSalvar) aoSalvar(url);
    } catch (err) {
      showToast("Não foi possível salvar a foto: " + (err.message || err));
    }
  });
  input.click();
}
