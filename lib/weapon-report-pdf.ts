// Relatório formal do Mapa de Armas em PDF (A4 paisagem).
// Recebe exatamente as armas já filtradas na tela e a descrição dos filtros aplicados, e lista
// cada unidade pelo número de série — documento de controle para consulta e arquivo.
import { jsPDF } from "jspdf";
import { loadImageAsDataURL, addContainedImage } from "@/lib/pdf-helpers";

export interface WeaponReportRow {
  serial: string;
  product: string;
  caliber?: string | null;
  status: string;
  lot: string;
  projectName?: string | null;
  cycleLabel?: string | null;
  entryDate?: string | null;
  saleDate?: string | null;
  saleValue?: number | null;
  orderNumber?: string | null;
  customerName?: string | null;
  owner?: string | null;
  hasDivergence?: boolean;
}

export interface WeaponReportOptions {
  title?: string;
  filters: { label: string; value: string }[];
  generatedBy?: string;
  showValues?: boolean;
}

const STATUS_LABEL: Record<string, string> = {
  ESTOQUE: "Em estoque",
  RESERVADA: "Reservada",
  VENDIDA: "Vendida",
  IMPORTADA: "Importada",
};

const GOLD: [number, number, number] = [235, 184, 0];
const DARK: [number, number, number] = [26, 26, 26];
const GRAY: [number, number, number] = [110, 110, 110];
const LINE: [number, number, number] = [215, 215, 215];
const ZEBRA: [number, number, number] = [247, 247, 247];

const money = (v: number) => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(v);
// Ordem natural das séries: 599-H26PD-2 antes de 599-H26PD-10.
const naturalCompare = (a: string, b: string) => a.localeCompare(b, "pt-BR", { numeric: true, sensitivity: "base" });

export async function generateWeaponReportPdf(rows: WeaponReportRow[], opts: WeaponReportOptions) {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth(); // 297
  const pageH = doc.internal.pageSize.getHeight(); // 210
  const M = 10;
  const contentW = pageW - M * 2;
  const now = new Date();
  const generatedAt = `${now.toLocaleDateString("pt-BR")} às ${now.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`;
  const title = opts.title || "Relatório de Armas — Mapa de Armas";

  const data = [...rows].sort((a, b) => naturalCompare(a.lot || "", b.lot || "") || naturalCompare(a.serial, b.serial));

  let logo: string | null = null;
  try {
    logo = await loadImageAsDataURL("/logos/logo-alta-preto.png");
  } catch {
    logo = null;
  }

  // ── Cabeçalho (só na 1ª página, completo) ──
  let y = M;
  if (logo) addContainedImage(doc, logo, M, y, 42, 14);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.setTextColor(...DARK);
  doc.text("ELEVEN FIREARMS REPRESENTAÇÃO LTDA", M + 48, y + 5);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(...GRAY);
  doc.text("CNPJ 36.312.424/0001-39 • CR 550771", M + 48, y + 10);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(...DARK);
  doc.text(`Emitido em ${generatedAt}`, pageW - M, y + 5, { align: "right" });
  if (opts.generatedBy) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(...GRAY);
    doc.text(`Por: ${opts.generatedBy}`, pageW - M, y + 10, { align: "right" });
  }
  y += 17;

  // Faixa do título
  doc.setFillColor(...GOLD);
  doc.rect(M, y, contentW, 8, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(0, 0, 0);
  doc.text(title.toUpperCase(), M + 3, y + 5.5);
  y += 11;

  // Filtros aplicados
  doc.setFontSize(8);
  doc.setFont("helvetica", "bold");
  doc.setTextColor(...DARK);
  doc.text("FILTROS APLICADOS:", M, y + 3);
  doc.setFont("helvetica", "normal");
  const filtersText = opts.filters.length
    ? opts.filters.map((f) => `${f.label}: ${f.value}`).join("   •   ")
    : "Nenhum — todas as armas cadastradas";
  const filterLines = doc.splitTextToSize(filtersText, contentW - 32);
  doc.text(filterLines, M + 32, y + 3);
  y += Math.max(5, filterLines.length * 3.6) + 2;

  // Resumo
  const counts: Record<string, number> = {};
  let soldValue = 0;
  for (const r of data) {
    counts[r.status] = (counts[r.status] || 0) + 1;
    if (r.status === "VENDIDA") soldValue += r.saleValue || 0;
  }
  const summary = [
    `Total de armas: ${data.length}`,
    ...["ESTOQUE", "RESERVADA", "VENDIDA", "IMPORTADA"].filter((s) => counts[s]).map((s) => `${STATUS_LABEL[s]}: ${counts[s]}`),
    ...(opts.showValues && soldValue > 0 ? [`Valor vendido: ${money(soldValue)}`] : []),
  ];
  doc.setDrawColor(...LINE);
  doc.setFillColor(250, 250, 250);
  doc.rect(M, y, contentW, 7, "FD");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...DARK);
  doc.text(summary.join("     |     "), M + 3, y + 4.6);
  y += 10;

  // ── Tabela ──
  const cols: { key: string; label: string; w: number; align?: "left" | "right" | "center" }[] = [
    { key: "n", label: "#", w: 8, align: "center" },
    { key: "serial", label: "Nº de série", w: 30 },
    { key: "product", label: "Modelo · Calibre", w: 32 },
    { key: "lot", label: "Lote · Ciclo / Projeto", w: 50 },
    { key: "status", label: "Status", w: 19 },
    { key: "entry", label: "Entrada", w: 18, align: "center" },
    { key: "party", label: "Cliente / Custódia", w: 58 },
    { key: "order", label: "Pedido", w: 33 },
    { key: "sale", label: "Venda", w: 29 },
  ];
  const totalW = cols.reduce((a, c) => a + c.w, 0);
  const scale = contentW / totalW;
  cols.forEach((c) => (c.w *= scale));

  const headerH = 7;
  const bottomLimit = pageH - 14; // espaço do rodapé

  const drawHeaderRow = () => {
    doc.setFillColor(...DARK);
    doc.rect(M, y, contentW, headerH, "F");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.5);
    doc.setTextColor(255, 255, 255);
    let x = M;
    for (const c of cols) {
      const tx = c.align === "center" ? x + c.w / 2 : c.align === "right" ? x + c.w - 2 : x + 2;
      doc.text(c.label.toUpperCase(), tx, y + 4.7, { align: c.align || "left" });
      x += c.w;
    }
    y += headerH;
  };

  drawHeaderRow();

  doc.setFontSize(7.5);
  data.forEach((r, i) => {
    // 2 linhas: "LOT-2026-8196 · Ciclo 1" / "AP TRADE - PROJETO 1"
    const cycleShort = r.cycleLabel ? r.cycleLabel.split(" · ")[0] : "";
    const lotText = `${[r.lot, cycleShort].filter(Boolean).join(" · ")}\n${r.projectName || "Estoque Eleven (sem projeto)"}`;
    const party = r.customerName || (r.owner && r.owner !== "Eleven" ? `Custódia: ${r.owner}` : "Custódia: Eleven");
    const saleText = r.saleDate
      ? opts.showValues && r.saleValue
        ? `${r.saleDate}\n${money(r.saleValue)}`
        : r.saleDate
      : "—";
    const cells: Record<string, string> = {
      n: String(i + 1),
      serial: r.serial + (r.hasDivergence ? "\n(divergência)" : ""),
      product: [r.product, r.caliber || ""].filter(Boolean).join(" · "),
      lot: lotText,
      status: STATUS_LABEL[r.status] || r.status,
      entry: r.entryDate || "—",
      party,
      order: r.orderNumber || "—",
      sale: saleText,
    };

    doc.setFont("helvetica", "normal");
    const wrapped = cols.map((c) => doc.splitTextToSize(cells[c.key] || "", c.w - 4) as string[]);
    const rowH = Math.max(6, Math.max(...wrapped.map((l) => l.length)) * 3.2 + 2.6);

    if (y + rowH > bottomLimit) {
      doc.addPage();
      y = M;
      drawHeaderRow();
      doc.setFontSize(7.5);
    }

    if (i % 2 === 1) {
      doc.setFillColor(...ZEBRA);
      doc.rect(M, y, contentW, rowH, "F");
    }
    doc.setDrawColor(...LINE);
    doc.line(M, y + rowH, M + contentW, y + rowH);

    let x = M;
    cols.forEach((c, ci) => {
      const lines = wrapped[ci];
      const bold = c.key === "serial";
      doc.setFont("helvetica", bold ? "bold" : "normal");
      doc.setTextColor(...(c.key === "status" ? statusColor(r.status) : DARK));
      const tx = c.align === "center" ? x + c.w / 2 : c.align === "right" ? x + c.w - 2 : x + 2;
      doc.text(lines, tx, y + 4, { align: c.align || "left" });
      x += c.w;
    });
    y += rowH;
  });

  if (data.length === 0) {
    doc.setFont("helvetica", "italic");
    doc.setFontSize(9);
    doc.setTextColor(...GRAY);
    doc.text("Nenhuma arma encontrada com os filtros aplicados.", M + 2, y + 6);
    y += 10;
  }

  // Fechamento: total e área de conferência
  if (y + 22 > bottomLimit) {
    doc.addPage();
    y = M;
  }
  y += 6;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(...DARK);
  doc.text(`Total de unidades listadas: ${data.length}`, M, y);
  doc.setDrawColor(...GRAY);
  doc.line(pageW - M - 80, y + 10, pageW - M, y + 10);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(...GRAY);
  doc.text("Conferido por (nome e assinatura)", pageW - M - 40, y + 14, { align: "center" });

  // ── Rodapé em todas as páginas: identificação + paginação ──
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setDrawColor(...LINE);
    doc.line(M, pageH - 10, pageW - M, pageH - 10);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7);
    doc.setTextColor(...GRAY);
    doc.text(`Eleven Firearms • ${title} • emitido em ${generatedAt}`, M, pageH - 6);
    doc.text(`Página ${p} de ${pages}`, pageW - M, pageH - 6, { align: "right" });
  }

  const stamp = now.toISOString().slice(0, 10);
  doc.save(`Relatorio_Mapa_de_Armas_${stamp}.pdf`);
}

function statusColor(status: string): [number, number, number] {
  if (status === "VENDIDA") return [90, 90, 90];
  if (status === "RESERVADA") return [200, 110, 0];
  if (status === "ESTOQUE") return [30, 130, 60];
  return [26, 26, 26];
}
