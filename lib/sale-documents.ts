// Dossiê documental de cada venda: os 4 documentos que contam a vida da operação, em ordem.
// `key` é a categoria gravada em Document.category — as 3 primeiras já existiam com esses nomes,
// então os documentos antigos dos pedidos entram no dossiê sem migração.
// A data de cada documento fica em Document.realizedDate (ex.: data de emissão da NF).

export interface SaleDocSlot {
  key: string;
  label: string;
  stage: string; // o que esse documento comprova na linha do tempo
}

export const SALE_DOC_SLOTS: SaleDocSlot[] = [
  { key: "Anexo P Assinado", label: "Anexo P assinado", stage: "Venda formalizada" },
  { key: "Nota Fiscal", label: "Nota fiscal", stage: "Venda faturada" },
  { key: "Comprovante de Pagamento", label: "Comprovante de pagamento", stage: "Pagamento recebido" },
  { key: "Guia de Tráfego", label: "Guia de tráfego", stage: "Produto entregue" },
];

export const SALE_DOC_KEYS = SALE_DOC_SLOTS.map((s) => s.key);

type DocLike = { id: string; category: string; createdAt: Date | string; realizedDate?: Date | string | null };

// Por etapa: o documento atual (o mais recente) e as versões anteriores (substituídas, mantidas
// como histórico — substituir um arquivo nunca apaga o anterior).
export function groupSaleDocuments<T extends DocLike>(docs: T[]) {
  return SALE_DOC_SLOTS.map((slot) => {
    const versions = docs
      .filter((d) => d.category === slot.key)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
    return { slot, current: versions[0] || null, previous: versions.slice(1) };
  });
}

export function countAttachedSlots(categories: string[]) {
  const set = new Set(categories);
  return SALE_DOC_KEYS.filter((k) => set.has(k)).length;
}
