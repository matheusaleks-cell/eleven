"use client";

import { useState } from "react";
import { toast } from "sonner";
import { CheckCircle2, Circle, Eye, Download, Upload, Trash2, History, X, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { groupSaleDocuments } from "@/lib/sale-documents";
import { resolveDocumentDataUrl, downloadDocument, uploadSaleDocumentInChunks } from "@/lib/document-transfer-client";

type Doc = {
  id: string;
  name: string;
  type?: string | null;
  category: string;
  size?: string | null;
  createdAt: Date | string;
  realizedDate?: Date | string | null;
};

const fmtDate = (v?: Date | string | null) => {
  if (!v) return "—";
  const d = new Date(v);
  return isNaN(d.getTime()) ? "—" : d.toLocaleDateString("pt-BR");
};
const today = () => new Date().toISOString().slice(0, 10);

// Dossiê documental da venda: linha do tempo com os 4 documentos (Anexo P assinado → NF →
// comprovante de pagamento → guia de tráfego). Admin anexa/substitui/corrige data; investidor só vê.
export function SaleDossier({
  documents,
  mode,
  salesOrderId,
  onChanged,
  onDelete,
  onChangeDate,
}: {
  documents: Doc[];
  mode: "admin" | "investor";
  salesOrderId?: string;
  onChanged?: () => void;
  onDelete?: (docId: string) => Promise<void> | void;
  onChangeDate?: (docId: string, date: string) => Promise<void> | void;
}) {
  const isAdmin = mode === "admin";
  const groups = groupSaleDocuments(documents);
  const attached = groups.filter((g) => g.current).length;

  const [dates, setDates] = useState<Record<string, string>>({});
  const [uploading, setUploading] = useState<{ key: string; pct: number } | null>(null);
  const [showHistory, setShowHistory] = useState<string | null>(null);
  const [editingDate, setEditingDate] = useState<{ id: string; value: string } | null>(null);
  const [viewer, setViewer] = useState<{ doc: Doc; url: string | null } | null>(null);

  const openViewer = async (doc: Doc) => {
    setViewer({ doc, url: null });
    try {
      const url = await resolveDocumentDataUrl(doc);
      setViewer({ doc, url });
    } catch (e) {
      setViewer(null);
      toast.error(`Não foi possível abrir: ${(e as Error)?.message || "erro"}`);
    }
  };

  const handleUpload = async (key: string, file: File) => {
    if (!salesOrderId) return;
    setUploading({ key, pct: 0 });
    try {
      await uploadSaleDocumentInChunks(file, {
        salesOrderId,
        category: key,
        docDate: dates[key] || today(),
        onProgress: (pct) => setUploading({ key, pct }),
      });
      toast.success("Documento anexado ao dossiê da venda.");
      onChanged?.();
    } catch (e) {
      toast.error(`Não foi possível enviar: ${(e as Error)?.message || "erro"}`);
    } finally {
      setUploading(null);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-black uppercase tracking-widest text-brand-text-muted">
          Dossiê da venda · {attached}/4 documentos
        </span>
        <div className="flex gap-1">
          {groups.map((g) => (
            <span key={g.slot.key} className={cn("h-1.5 w-6 rounded-full", g.current ? "bg-brand-success" : "bg-brand-border")} />
          ))}
        </div>
      </div>

      <ol className="relative border-l border-brand-border ml-2 space-y-3">
        {groups.map(({ slot, current, previous }, i) => (
          <li key={slot.key} className="ml-4">
            <span className="absolute -left-[9px] mt-2.5 bg-brand-surface">
              {current ? <CheckCircle2 size={17} className="text-brand-success" /> : <Circle size={17} className="text-brand-text-muted" />}
            </span>
            <div className={cn("rounded border p-3", current ? "border-brand-success/30 bg-brand-success/[0.03]" : "border-dashed border-brand-border")}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-widest text-brand-text-muted">
                    {i + 1}. {slot.stage}
                  </p>
                  <p className="text-sm font-bold text-white">{slot.label}</p>
                  {current ? (
                    <p className="text-[11px] text-brand-text-secondary mt-0.5">
                      Data do documento: <span className="font-bold text-white">{fmtDate(current.realizedDate || current.createdAt)}</span>
                      <span className="text-brand-text-muted"> · {current.name}</span>
                    </p>
                  ) : (
                    <p className="text-[11px] font-bold uppercase text-brand-warning mt-0.5">Pendente</p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {current && (
                    <button onClick={() => openViewer(current)} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-brand-border text-[10px] font-bold uppercase text-brand-text-secondary hover:text-brand-accent hover:border-brand-accent">
                      <Eye size={12} /> Visualizar
                    </button>
                  )}
                  {current && isAdmin && (
                    <button
                      onClick={() => downloadDocument(current).catch((e) => toast.error(`Não foi possível baixar: ${(e as Error)?.message || "erro"}`))}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-brand-border text-[10px] font-bold uppercase text-brand-text-secondary hover:text-brand-accent hover:border-brand-accent"
                    >
                      <Download size={12} /> Baixar
                    </button>
                  )}
                  {previous.length > 0 && (
                    <button
                      onClick={() => setShowHistory(showHistory === slot.key ? null : slot.key)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-brand-border text-[10px] font-bold uppercase text-brand-text-muted hover:text-white"
                      title="Versões anteriores deste documento"
                    >
                      <History size={12} /> {previous.length}
                    </button>
                  )}
                </div>
              </div>

              {/* Admin: corrigir data / remover a versão atual */}
              {isAdmin && current && (
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  {editingDate?.id === current.id ? (
                    <>
                      <input
                        type="date"
                        value={editingDate.value}
                        onChange={(e) => setEditingDate({ id: current.id, value: e.target.value })}
                        className="bg-brand-input border border-brand-border rounded px-2 py-1 text-[11px] text-white"
                      />
                      <button
                        onClick={async () => {
                          if (editingDate.value) await onChangeDate?.(current.id, editingDate.value);
                          setEditingDate(null);
                        }}
                        className="px-2 py-1 rounded bg-brand-accent text-brand-bg text-[10px] font-black uppercase"
                      >
                        Salvar data
                      </button>
                      <button onClick={() => setEditingDate(null)} className="text-[10px] uppercase text-brand-text-muted">Cancelar</button>
                    </>
                  ) : (
                    <button
                      onClick={() => setEditingDate({ id: current.id, value: new Date(current.realizedDate || current.createdAt).toISOString().slice(0, 10) })}
                      className="text-[10px] font-bold uppercase text-brand-text-muted hover:text-brand-accent"
                    >
                      Corrigir data
                    </button>
                  )}
                  {onDelete && (
                    <button
                      onClick={() => onDelete(current.id)}
                      className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-brand-text-muted hover:text-brand-danger"
                      title="Remove esta versão (as anteriores continuam no histórico)"
                    >
                      <Trash2 size={11} /> Remover
                    </button>
                  )}
                </div>
              )}

              {/* Admin: anexar / substituir */}
              {isAdmin && (
                <div className="flex flex-wrap items-center gap-2 mt-2 pt-2 border-t border-brand-border/40">
                  <label className="flex items-center gap-1.5 text-[10px] font-bold uppercase text-brand-text-muted">
                    Data do doc.
                    <input
                      type="date"
                      value={dates[slot.key] || today()}
                      onChange={(e) => setDates((d) => ({ ...d, [slot.key]: e.target.value }))}
                      className="bg-brand-input border border-brand-border rounded px-2 py-1 text-[11px] text-white"
                    />
                  </label>
                  <label
                    className={cn(
                      "inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-[10px] font-black uppercase cursor-pointer transition-colors",
                      current
                        ? "border-brand-border text-brand-text-secondary hover:text-brand-accent hover:border-brand-accent"
                        : "border-brand-accent/40 bg-brand-accent/10 text-brand-accent hover:bg-brand-accent/20"
                    )}
                  >
                    <Upload size={12} />
                    {uploading?.key === slot.key ? `Enviando ${uploading.pct}%` : current ? "Substituir" : "Anexar"}
                    <input
                      type="file"
                      accept=".pdf,image/*"
                      className="hidden"
                      disabled={!!uploading}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleUpload(slot.key, file);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              )}

              {/* Histórico de versões */}
              {showHistory === slot.key && previous.length > 0 && (
                <ul className="mt-2 pt-2 border-t border-brand-border/40 space-y-1">
                  {previous.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="text-brand-text-muted truncate">
                        <FileText size={11} className="inline mr-1" />
                        {p.name} · {fmtDate(p.realizedDate || p.createdAt)} (enviado em {fmtDate(p.createdAt)})
                      </span>
                      <button onClick={() => openViewer(p)} className="text-[10px] font-bold uppercase text-brand-text-secondary hover:text-brand-accent shrink-0">
                        Visualizar
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>

      {/* Visualizador */}
      {viewer && (
        <div className="fixed inset-0 z-[200] flex items-center justify-center p-4 bg-black/80" onClick={() => setViewer(null)}>
          <div className="w-full max-w-4xl max-h-[92vh] flex flex-col bg-brand-surface border border-brand-border rounded-lg overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between px-4 py-3 border-b border-brand-border">
              <span className="text-sm font-bold text-white truncate">{viewer.doc.name}</span>
              <button onClick={() => setViewer(null)} className="text-brand-text-muted hover:text-white" aria-label="Fechar">
                <X size={18} />
              </button>
            </div>
            <div className="flex-1 bg-brand-bg overflow-auto">
              {!viewer.url ? (
                <p className="p-10 text-center text-sm text-brand-text-muted">Carregando documento...</p>
              ) : viewer.url.startsWith("data:application/pdf") ? (
                <iframe src={viewer.url} title={viewer.doc.name} className="w-full h-[78vh]" />
              ) : (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={viewer.url} alt={viewer.doc.name} className="max-w-full max-h-[78vh] object-contain mx-auto p-4" />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
