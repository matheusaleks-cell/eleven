"use server";

import { prisma } from "@/lib/prisma";
import { revalidatePath } from "next/cache";
import { requireSession } from "@/lib/auth-guard";

// "5+1" / "18 tiros" -> 5 / 18 (capacidade do carregador). Antes Number("5+1") virava 0 sem aviso.
function parseCapacity(v: unknown): number {
  const m = String(v ?? "").match(/[0-9]+/);
  return m ? parseInt(m[0], 10) : 0;
}

// "12,6" / "12.6 pol" / '4.5"' -> 12.6 / 12.6 / 4.5. Antes vírgula virava 0.
function parseDecimalBR(v: unknown): number {
  const m = String(v ?? "").match(/[0-9]+(?:[.,][0-9]+)?/);
  return m ? parseFloat(m[0].replace(",", ".")) : 0;
}

export async function getProducts() {
  const session = await requireSession("ADMIN");
  if (!session) return [];

  try {
    const products = await prisma.product.findMany({
      orderBy: { commercialName: "asc" }
    });

    const inStockCounts = await prisma.weaponMap.groupBy({
      by: ["productId"],
      where: { currentStatus: "ESTOQUE" },
      _count: { _all: true },
    });
    const inStockByProduct = new Map(inStockCounts.map(r => [r.productId, r._count._all]));

    const reservedCounts = await prisma.weaponMap.groupBy({
      by: ["productId"],
      where: { currentStatus: "RESERVADA" },
      _count: { _all: true },
    });
    const reservedByProduct = new Map(reservedCounts.map(r => [r.productId, r._count._all]));

    const serialCounts = await prisma.weaponMap.groupBy({ by: ["productId"], _count: { _all: true } });
    const serialsByProduct = new Map(serialCounts.map(r => [r.productId, r._count._all]));

    return products.map(p => {
      const isWeapon = p.species !== "Acessório" && p.species !== "Carregador";
      const physicalStock = inStockByProduct.get(p.id) || 0;
      // Com séries cadastradas, o estoque é a contagem física (rastreio por série). Sem nenhuma
      // série ainda (ex.: produto novo, comprado fora dos lotes), vale o número digitado no cadastro.
      const hasSerials = serialsByProduct.has(p.id);
      const realStock = hasSerials ? physicalStock : p.stockAvailable;

      return {
        ...p,
        stockAvailable: realStock,
        stockReserved: reservedByProduct.get(p.id) || 0,
        hasSerials,
        serialCount: serialsByProduct.get(p.id) || 0,
      };
    });
  } catch (error) {
    console.error("Erro ao buscar produtos:", error);
    return [];
  }
}

export async function createProduct(data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    // Validação de SKU único
    const existing = await prisma.product.findUnique({
      where: { sku: data.sku }
    });

    if (existing) {
      return { success: false, error: "Este SKU já está cadastrado no sistema." };
    }

    const product = await prisma.product.create({
      data: {
        sku: data.sku,
        commercialName: data.name,
        brand: data.brand || "N/A",
        model: data.model || "N/A",
        caliber: data.caliber || "N/A",
        species: data.species || "Espingarda",
        actionType: data.actionType || "Semiautomática",
        capacity: parseCapacity(data.capacity),
        barrelLength: parseDecimalBR(data.barrelLength),
        finish: data.finish || "Oxidado",
        originCountry: data.originCountry || "Turquia",
        ncm: data.ncm || "9303.20.00",
        priceB2C: Number(data.priceB2C) || 0,
        priceB2B: Number(data.priceB2B) || 0,
        stockAvailable: Math.max(0, parseCapacity(data.stockInitial ?? data.stockAvailable)),
        technicalDescription: data.technicalDescription || "",
        photos: data.photos || "",
        status: "ACTIVE"
      }
    });

    revalidatePath("/admin/erp/produtos");
    return { success: true, product };
  } catch (error) {
    console.error("Erro ao criar produto:", error);
    return { success: false, error: "Falha interna ao salvar produto." };
  }
}

export async function updateProduct(id: string, data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    const activeWeapons = await prisma.weaponMap.count({
      where: { productId: id, currentStatus: "ESTOQUE" }
    });
    const anySerial = await prisma.weaponMap.count({ where: { productId: id } });
    // Produto com séries: estoque = séries em estoque. Sem séries: o número digitado.
    const finalStock = anySerial > 0 ? activeWeapons : Math.max(0, parseCapacity(data.stockAvailable ?? data.stockInitial));

    const product = await prisma.product.update({
      where: { id },
      data: {
        commercialName: data.name,
        brand: data.brand,
        model: data.model,
        caliber: data.caliber,
        species: data.species,
        actionType: data.actionType,
        capacity: parseCapacity(data.capacity),
        barrelLength: parseDecimalBR(data.barrelLength),
        finish: data.finish,
        originCountry: data.originCountry,
        ncm: data.ncm,
        priceB2C: Number(data.priceB2C) || 0,
        priceB2B: Number(data.priceB2B) || 0,
        stockAvailable: finalStock,
        technicalDescription: data.technicalDescription || "",
        photos: data.photos || "",
        status: data.status || "ACTIVE"
      }
    });

    revalidatePath("/admin/erp/produtos");
    return { success: true, product };
  } catch (error) {
    console.error("Erro ao atualizar produto:", error);
    return { success: false, error: "Falha ao atualizar dados do produto." };
  }
}

export async function deleteProduct(id: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    await prisma.product.delete({
      where: { id }
    });
    revalidatePath("/admin/erp/produtos");
    return { success: true };
  } catch (error) {
    return { success: false, error: "Não é possível excluir produtos com histórico de estoque." };
  }
}
