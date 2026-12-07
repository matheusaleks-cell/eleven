// Constantes compartilhadas (cliente e servidor) do envio/download de documentos em partes.

// Tamanho de cada parte (caracteres da data URL base64). Bem abaixo do limite de ~6 MB por
// requisição da hospedagem.
export const DOC_CHUNK_CHARS = 2_000_000;

// Tamanho de cada parte no DOWNLOAD. Bem menor que no envio: o banco (Turso) entrega campos
// grandes devagar a partir do Brasil (~100 KB/s medidos; a produção fica nos EUA, perto do banco),
// e cada chamada precisa terminar dentro do tempo da hospedagem. O navegador junta as partes; o total vem em cada resposta.
export const DOC_DOWNLOAD_CHUNK_CHARS = 500_000;

// Documentos acima disso não vão inteiros nas listas (o conteúdo é baixado em partes ao abrir).
// 0 = nenhum conteúdo nas listas: com vários PDFs de ~1 MB, somados, as respostas passavam do
// limite de ~6 MB da hospedagem e as telas ficavam sem os documentos.
export const DOC_INLINE_MAX_CHARS = 0;

// Tamanho máximo do arquivo aceito no envio em partes.
export const DOC_MAX_FILE_BYTES = 25 * 1024 * 1024;

// Campos do documento SEM o conteúdo (base64Data). Use em toda consulta de LISTA: ler o conteúdo
// no banco para depois descartá-lo era lento (o Turso leva dezenas de segundos para entregar
// alguns MB) e estourava o tempo de ~10 s por requisição da hospedagem — os documentos da AP Trade
// "sumiam" conforme a quantidade crescia. O conteúdo só é lido no download (getDocumentChunk).
export const DOC_META = {
  id: true,
  name: true,
  type: true,
  category: true,
  size: true,
  stage: true,
  realizedValue: true,
  realizedDate: true,
  projectId: true,
  customerId: true,
  lotId: true,
  userId: true,
  salesOrderId: true,
  createdAt: true,
  updatedAt: true,
} as const;

// Tira o conteúdo dos documentos grandes antes de mandar uma lista ao navegador.
// (Com DOC_META a lista já vem sem conteúdo; isto é só uma segunda proteção.)
export function stripLargeDocuments<T extends object>(docs: T[]): (T & { largeFile?: boolean })[] {
  return docs.map((d) => {
    const content = (d as { base64Data?: string | null }).base64Data;
    return content && content.length > DOC_INLINE_MAX_CHARS ? { ...d, base64Data: "", largeFile: true } : d;
  });
}
