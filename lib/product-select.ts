import type { Prisma } from "@prisma/client";

// Produto SEM fotos/vídeos (base64, centenas de KB cada). Usado quando o produto vem junto de
// armas ou lotes: antes cada arma trazia as fotos inteiras do produto, e telas como Importação >
// Lotes e o projeto do investidor passavam de 40-60 MB (a hospedagem corta respostas acima de
// ~6 MB, e a tela simplesmente não carregava os dados).
export const PRODUCT_LIGHT = {
  id: true,
  sku: true,
  commercialName: true,
  brand: true,
  model: true,
  caliber: true,
  species: true,
  actionType: true,
  capacity: true,
  barrelLength: true,
  finish: true,
  originCountry: true,
  ncm: true,
  technicalDescription: true,
  priceB2C: true,
  priceB2B: true,
  stockAvailable: true,
  stockReserved: true,
  status: true,
  importLotId: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ProductSelect;
