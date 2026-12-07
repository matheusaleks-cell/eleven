"use server";

import { prisma } from "@/lib/prisma";
import { PRODUCT_LIGHT } from "@/lib/product-select";
import { stripLargeDocuments, DOC_META } from "@/lib/document-transfer-shared";
import { syncLotLiquidation, countUnsoldWeapons } from "@/lib/lot-liquidation";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth-guard";
import { CATEGORY_TO_STAGE } from "@/lib/import-stages";
import { logWeaponMovements } from "@/lib/weapon-movement";

export async function getImportLots() {
  const session = await requireSession("ADMIN");
  if (!session) return [];

  try {
    const lots = await prisma.importLot.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        supplier: true,
        products: { select: PRODUCT_LIGHT },
        documents: { select: DOC_META },
        weapons: {
          orderBy: { serialNumber: "asc" },
          include: {
            product: { select: PRODUCT_LIGHT },
            customer: true
          }
        },
        investmentProject: {
          include: {
            investor: true
          }
        },
        _count: {
          select: { products: true }
        }
      } as any
    }) as any[];
    
    const STATUS_PROGRESS: Record<string, number> = {
      PEDIDO_FEITO: 15,
      TRANSITO: 40,
      NACIONALIZANDO: 70,
      DISPONIVEL: 90,
      LIQUIDADO: 100,
    };

    // Mapear campos do banco para o que a UI espera
    return lots.map(lot => ({
      ...lot,
      // Sem o conteúdo dos arquivos na lista (baixado em partes ao abrir/baixar).
      documents: stripLargeDocuments(lot.documents || []),
      lotId: lot.batchCode,
      supplier: lot.supplier?.name || "Fornecedor",
      origin: lot.countryOrigin,
      originCountry: lot.countryOrigin,
      value: lot.fobValue,
      fobTotal: lot.fobValue,
      freightTotal: lot.freight,
      insuranceTotal: lot.insurance,
      items_count: lot.quantityItems,
      progress: STATUS_PROGRESS[lot.status] ?? 0,
      eta: lot.expectedNationalityDate?.toLocaleDateString('pt-BR') || "A definir"
    }));
  } catch (error) {
    console.error("Erro ao buscar lotes:", error);
    return [];
  }
}

// ... (createImportLot, updateLotStatus, deleteImportLot mantidos)

export async function addLotDocument(
  lotId: string, 
  name: string, 
  category: string, 
  base64: string,
  realizedValue?: number | null,
  realizedDate?: string | null
) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false };

  try {
    const lot = (await prisma.importLot.findUnique({
      where: { id: lotId },
      include: {
        investmentProject: true
      }
    })) as any;

    const projectId = lot?.investmentProjectId || null;
    const userId = lot?.investmentProject?.investorId || null;

    const doc = await prisma.document.create({
      data: {
        name,
        type: name.toUpperCase().endsWith(".PDF") ? "PDF" : "IMAGE",
        category,
        stage: CATEGORY_TO_STAGE[category] || null,
        size: `${(base64.length / 1024 / 1.33).toFixed(1)} KB`,
        base64Data: base64,
        lotId,
        projectId,
        userId,
        realizedValue: realizedValue ?? null,
        realizedDate: realizedDate ? new Date(realizedDate) : null
      } as any
    });
    revalidatePath("/admin/importacao/lotes");
    if (userId) {
      revalidatePath(`/admin/investidores/${userId}`);
      revalidatePath(`/investidor/documentos`);
    }
    return { success: true, doc };
  } catch (error) {
    console.error("Erro ao adicionar documento:", error);
    return { success: false };
  }
}

export async function updateDocumentRealizedFields(
  docId: string,
  realizedValue: number | null,
  realizedDate: string | null
) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    const doc = await prisma.document.update({
      where: { id: docId },
      data: {
        realizedValue: realizedValue !== null ? Number(realizedValue) : null,
        realizedDate: realizedDate ? new Date(realizedDate) : null
      } as any,
      include: {
        importLot: true
      } as any
    }) as any;

    revalidatePath("/admin/importacao/lotes");
    if (doc?.userId) {
      revalidatePath(`/admin/investidores/${doc.userId}`);
      revalidatePath(`/investidor/documentos`);
    }

    return { success: true, doc };
  } catch (error) {
    console.error("Erro ao atualizar campos realizados do documento:", error);
    return { success: false, error: "Falha ao atualizar dados de pagamento." };
  }
}

export async function deleteLotDocument(id: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false };

  try {
    await prisma.document.delete({
      where: { id }
    });
    revalidatePath("/admin/importacao/lotes");
    return { success: true };
  } catch (error) {
    console.error("Erro ao excluir documento:", error);
    return { success: false };
  }
}

export async function getSuppliers() {
  const session = await requireSession("ADMIN");
  if (!session) return [];

  try {
    return await prisma.supplier.findMany({
      where: { status: "ACTIVE" },
      orderBy: { name: 'asc' }
    });
  } catch (error) {
    console.error("Erro ao buscar fornecedores:", error);
    return [];
  }
}

export async function createImportLot(data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    // Buscar um fornecedor padrão se não houver ID
    let supplierId = data.supplierId;
    if (!supplierId) {
      const firstSupplier = await prisma.supplier.findFirst();
      supplierId = firstSupplier?.id;
    }

    if (!supplierId) {
      return { success: false, error: "Nenhum fornecedor cadastrado no sistema." };
    }

    const fob = Number(data.fobTotal) || 0;
    const freightTotal = Number(data.freightTotal) || 0;
    const insuranceTotal = Number(data.insuranceTotal) || 0;
    const exchangeRate = Number(data.exchangeRate) || 5.25;

    // Fórmulas exatas do preset VR12_PUMP_PRESET (Turquia)
    const iiRate = 0.18;
    const ipiRate = 0.55;
    const pisRate = 0.021;
    const cofinsRate = 0.0965;
    const icmsFactor = 0.75;
    const icmsRate = 0.25;
    const siscomexFixed = 154.23;
    const custoOpFixed = 7884;

    const va = (fob + freightTotal + insuranceTotal) * exchangeRate;
    const ii = va * iiRate;
    const ipi = (va + ii) * ipiRate;
    const pis = va * pisRate;
    const cofins = va * cofinsRate;
    const siscomex = siscomexFixed;
    const baseNormal = va + ii + ipi + pis + cofins + siscomex;
    const baseAlterada = baseNormal / icmsFactor;
    const icms = baseAlterada * icmsRate;
    const custoOp = custoOpFixed;

    const customsTaxes = ii + ipi + pis + cofins + icms;
    const customsFees = siscomex + custoOp;
    const totalCostNationalized = baseAlterada + custoOp;

    const lot = await prisma.importLot.create({
      data: {
        batchCode: `LOT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`,
        supplierId: supplierId,
        countryOrigin: data.originCountry || "Turquia",
        purchaseDate: new Date(),
        currency: data.currency || "USD",
        exchangeRate,
        fobValue: fob,
        freight: freightTotal,
        insurance: insuranceTotal,
        customsTaxes,
        customsFees,
        totalCostNationalized,
        quantityItems: data.items?.reduce((acc: number, i: any) => acc + i.quantity, 0) || 0,
        status: "PEDIDO_FEITO",
        expectedMarginPct: 0.35,
        investmentProjectId: data.projectId || null,
        products: {
          connect: data.items
            ?.filter((i: any) => i.productId && i.productId !== "generic-id")
            .map((i: any) => ({ id: i.productId })) || []
        }
      }
    });

    revalidatePath("/admin/importacao/lotes");
    return { success: true, lot };
  } catch (error) {
    console.error("Erro ao criar lote:", error);
    return { success: false, error: "Falha ao criar lote de importação." };
  }
}

export async function updateLotStatus(id: string, newStatus: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false };

  try {
    // Lote só fica LIQUIDADO quando todas as armas foram vendidas (ver lib/lot-liquidation.ts).
    if (newStatus === "LIQUIDADO") {
      const unsold = await countUnsoldWeapons(id);
      if (unsold > 0) {
        return {
          success: false,
          error: `Este lote ainda tem ${unsold} arma(s) não vendida(s). Ele fica liquidado automaticamente quando a última for vendida.`,
        };
      }
    }
    const lot = await prisma.importLot.update({
      where: { id },
      data: { status: newStatus }
    });
    revalidatePath("/admin/importacao/lotes");
    return { success: true, lot };
  } catch (error) {
    console.error("Erro ao atualizar status:", error);
    return { success: false };
  }
}

export async function deleteImportLot(id: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    const weaponCount = await prisma.weaponMap.count({ where: { importLotId: id } });
    if (weaponCount > 0) {
      return {
        success: false,
        error: `Este lote possui ${weaponCount} arma(s) vinculada(s) e não pode ser excluído.`,
      };
    }
    // Null out Cycle.importLotId and Product.importLotId references before delete (fields are nullable, no cascade)
    await prisma.cycle.updateMany({ where: { importLotId: id }, data: { importLotId: null } });
    await prisma.product.updateMany({ where: { importLotId: id }, data: { importLotId: null } });
    // Documents auto-cascade via schema onDelete: Cascade
    await prisma.importLot.delete({ where: { id } });

    revalidatePath("/admin/importacao/lotes");
    return { success: true };
  } catch (error) {
    console.error("Erro ao excluir lote:", error);
    return { success: false, error: "Falha ao excluir lote de importação." };
  }
}

export async function registerLotSerials(lotId: string, productId: string, serials: string[]) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    const lot = await prisma.importLot.findUnique({
      where: { id: lotId }
    });

    if (!lot) {
      return { success: false, error: "Lote de importação não encontrado." };
    }

    const cleanSerials = serials
      .map(s => s.trim())
      .filter(s => s.length > 0);

    if (cleanSerials.length === 0) {
      return { success: false, error: "Nenhum número de série válido fornecido." };
    }

    const repeated = cleanSerials.filter((s, i) => cleanSerials.indexOf(s) !== i);
    if (repeated.length > 0) {
      return { success: false, error: `Série repetida na lista: ${[...new Set(repeated)].join(", ")}` };
    }

    // Não deixa o lote passar da quantidade prevista (ajuste a quantidade do lote se vier mais).
    const alreadyInLot = await prisma.weaponMap.count({ where: { importLotId: lot.id } });
    if (lot.quantityItems > 0 && alreadyInLot + cleanSerials.length > lot.quantityItems) {
      return {
        success: false,
        error: `O lote prevê ${lot.quantityItems} unidade(s) e já tem ${alreadyInLot} série(s). Dá para cadastrar no máximo ${Math.max(0, lot.quantityItems - alreadyInLot)} agora.`,
      };
    }

    const existing = await prisma.weaponMap.findMany({
      where: {
        serialNumber: { in: cleanSerials }
      },
      select: { serialNumber: true }
    });

    if (existing.length > 0) {
      const dups = existing.map(e => e.serialNumber).join(", ");
      return {
        success: false,
        error: `Os seguintes números de série já estão cadastrados no sistema: ${dups}`
      };
    }

    const creations = cleanSerials.map(serial => {
      return prisma.weaponMap.create({
        data: {
          serialNumber: serial,
          productId: productId,
          supplierId: lot.supplierId,
          importLotId: lot.id,
          currentStatus: "ESTOQUE",
          unitCost: (lot.totalCostNationalized / (lot.quantityItems || 1)),
          entryDate: new Date(),
        }
      });
    });

    const created = await prisma.$transaction(creations);
    await logWeaponMovements(created.map(w => w.id), "ENTRADA", `Entrada em estoque via lote ${lot.batchCode}`);

    // As séries recém-cadastradas entram como estoque disponível de verdade —
    // sem isso o ERP ficava defasado (mostrava o estoque cadastrado manualmente,
    // sem refletir as armas que de fato entraram via lote de importação).
    await prisma.product.update({
      where: { id: productId },
      data: { stockAvailable: { increment: cleanSerials.length } },
    });

    revalidatePath("/admin/importacao/lotes");
    await syncLotLiquidation();
    revalidatePath("/admin/mapa-de-armas");
    revalidatePath("/admin/erp/produtos");

    return { success: true, count: cleanSerials.length };
  } catch (error) {
    console.error("Erro ao registrar números de série:", error);
    return { success: false, error: "Falha interna ao registrar números de série." };
  }
}
