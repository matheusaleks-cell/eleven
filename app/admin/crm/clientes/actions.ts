"use server";

import { prisma } from "@/lib/prisma";
import { DOC_META } from "@/lib/document-transfer-shared";
import { revalidatePath } from "next/cache";
import { Prisma } from "@prisma/client";
import { requireSession } from "@/lib/auth-guard";

export async function getCustomers(page = 1, limit = 20, search = "", searchField = "ALL", filterType = "ALL", filterState = "ALL") {
  const session = await requireSession("ADMIN");
  if (!session) return { customers: [], total: 0 };

  try {
    const skip = (page - 1) * limit;

    const where: any = {};
    if (search) {
      if (searchField === "NAME") {
        where.name = { contains: search };
      } else if (searchField === "DOCUMENT") {
        where.cpfCnpj = { contains: search };
      } else if (searchField === "EMAIL") {
        where.email = { contains: search };
      } else {
        where.OR = [
          { name: { contains: search } },
          { cpfCnpj: { contains: search } },
          { email: { contains: search } },
        ];
      }
    }
    if (filterType !== "ALL") where.type = filterType;
    if (filterState !== "ALL") where.state = filterState;

    const [customers, total] = await Promise.all([
      prisma.customer.findMany({
        where,
        include: {
          salesOrders: true,
          documents: { select: DOC_META },
        },
        orderBy: { createdAt: "desc" },
        skip,
        take: limit,
      }),
      prisma.customer.count({ where })
    ]);

    console.log(`[getCustomers] Encontrados ${customers.length} de ${total} clientes.`);

    const formatted = customers.map(c => ({

      id: c.id,
      name: c.name || "Sem Nome",
      type: c.type || "B2C",
      document: c.cpfCnpj || "S/D",
      email: c.email || "",
      phone: c.phone || "",
      state: c.state || "",
      city: c.city || "",
      address: c.address || "",
      cep: c.cep || "",
      addressNumber: c.addressNumber || "",
      addressComplement: c.addressComplement || "",
      neighborhood: c.neighborhood || "",
      crNumber: c.crNumber || "",
      category: c.category || "",
      rg: c.rg || "",
      birthDate: c.birthDate ? c.birthDate.toISOString() : "",
      crValidityDate: c.crValidityDate ? c.crValidityDate.toISOString() : "",
      source: c.source || "",
      notes: c.notes || "",
      fantasyName: c.fantasyName || "",
      stateRegistration: c.stateRegistration || "",
      responsibleName: c.responsibleName || "",
      storeEmail: c.storeEmail || "",
      totalSpent: (c.salesOrders || []).reduce((acc, o) => acc + (Number(o.totalValue) || 0), 0),
      ordersCount: (c.salesOrders || []).length,
      lastOrder: c.salesOrders && c.salesOrders.length > 0
        ? new Date(Math.max(...c.salesOrders.map(o => new Date(o.createdAt).getTime()))).toLocaleDateString('pt-BR')
        : "Nenhum pedido",
      badge: "STANDARD",
      salesOrders: (c.salesOrders || []).map(o => ({
        id: o.id,
        orderNumber: o.orderNumber,
        totalValue: Number(o.totalValue) || 0,
        status: o.status || "PAGO",
        createdAt: o.createdAt.toISOString()
      })),
      documents: (c.documents || []).map(d => ({
        id: d.id,
        name: d.name,
        category: d.category,
        type: d.type,
        size: d.size || 0,
      }))
    }));

    return { customers: formatted, total };
  } catch (error) {
    console.error("Erro crítico ao buscar clientes:", error);
    
    // Fallback: tentar buscar o básico para não travar a UI
    try {
      const [basicCustomers, total] = await Promise.all([
        prisma.customer.findMany({
          orderBy: { createdAt: "desc" },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.customer.count()
      ]);

      const formatted = basicCustomers.map(c => ({
        id: c.id,
        name: c.name || "Sem Nome",
        type: c.type || "B2C",
        document: c.cpfCnpj || "S/D",
        email: c.email || "",
        phone: c.phone || "",
        state: c.state || "",
        city: c.city || "",
        address: c.address || "",
        cep: c.cep || "",
        addressNumber: c.addressNumber || "",
        addressComplement: c.addressComplement || "",
        neighborhood: c.neighborhood || "",
        crNumber: c.crNumber || "",
        category: c.category || "",
        rg: c.rg || "",
        birthDate: c.birthDate ? c.birthDate.toISOString() : "",
        crValidityDate: c.crValidityDate ? c.crValidityDate.toISOString() : "",
        source: c.source || "",
        notes: c.notes || "",
        fantasyName: c.fantasyName || "",
        stateRegistration: c.stateRegistration || "",
        responsibleName: c.responsibleName || "",
        storeEmail: c.storeEmail || "",
        totalSpent: 0,
        ordersCount: 0,
        lastOrder: "Sem pedidos",
        badge: "STANDARD",
        salesOrders: [],
        documents: []
      }));
      return { customers: formatted, total };
    } catch (fallbackError) {
      console.error("Erro no fallback de clientes:", fallbackError);
      return { customers: [], total: 0 };
    }
  }
}


export async function getCustomerStats() {
  const session = await requireSession("ADMIN");
  if (!session) return { totalCustomers: 0, totalSales: 0, retentionRate: 0 };

  try {
    const customers = await prisma.customer.count();
    const orders = await prisma.salesOrder.findMany();
    
    const totalSales = orders.reduce((acc, o) => acc + (o.totalValue || 0), 0);
    
    // Simulação simples de retenção baseada em clientes com mais de 1 pedido
    const repeatCustomers = await prisma.customer.count({
      where: {
        salesOrders: {
          some: {}
        }
      }
    });
    const retentionRate = customers > 0 ? (repeatCustomers / customers) * 100 : 0;

    return {
      totalCustomers: customers,
      totalSales,
      retentionRate,
    };
  } catch (error) {
    console.error("Erro ao buscar estatísticas de clientes:", error);
    return { totalCustomers: 0, totalSales: 0, retentionRate: 0 };
  }
}

export async function createCustomer(data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    console.log("[createCustomer] Iniciando criação com dados:", JSON.stringify(data, null, 2));

    const parseDate = (dateStr: string) => {
      if (!dateStr) return null;
      try {
        const date = new Date(dateStr);
        return isNaN(date.getTime()) ? null : date;
      } catch (e) {
        return null;
      }
    };

    // Validação básica de campos obrigatórios antes de tentar o Prisma
    if (!data.name || !data.document || !data.phone || !data.state) {
      return { success: false, error: "Campos obrigatórios ausentes (Nome, Documento, Telefone ou UF)." };
    }

    const customer = await prisma.customer.create({
      data: {
        name: data.name,
        type: data.type || "B2C",
        cpfCnpj: data.document,
        email: data.email || null,
        phone: data.phone,
        state: data.state,
        city: data.city || null,
        address: data.address || null,
        crNumber: data.crNumber || null,
        category: data.category || "GERAL",
        rg: data.rg || null,
        birthDate: parseDate(data.birthDate),
        source: data.source || "DASHBOARD",
        notes: data.notes || null,
        fantasyName: data.fantasyName || null,
        stateRegistration: data.stateRegistration || null,
        responsibleName: data.responsibleName || null,
        storeEmail: data.storeEmail || null,
        cep: data.cep || null,
        addressNumber: data.addressNumber || null,
        addressComplement: data.addressComplement || null,
        neighborhood: data.neighborhood || null,
        crValidityDate: parseDate(data.crValidityDate),
      }
    });

    console.log("[createCustomer] Cliente criado com sucesso:", customer.id);
    revalidatePath("/admin/crm/clientes");
    return { success: true, customer };
  } catch (error: any) {
    console.error("[createCustomer] ERRO FATAL:", error);
    
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return { success: false, error: "Este CPF/CNPJ já está cadastrado no sistema." };
      }
      return { success: false, error: `Erro de Banco de Dados: ${error.message}` };
    }
    
    return { success: false, error: error.message || "Erro desconhecido ao salvar o cliente." };
  }
}

export async function updateCustomer(id: string, data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    await prisma.customer.update({
      where: { id },
      data: {
        name: data.name,
        type: data.type,
        cpfCnpj: data.document,
        email: data.email,
        phone: data.phone,
        state: data.state,
        city: data.city,
        address: data.address,
        crNumber: data.crNumber,
        category: data.category,
        rg: data.rg,
        birthDate: data.birthDate ? new Date(data.birthDate) : null,
        source: data.source,
        notes: data.notes,
        fantasyName: data.fantasyName,
        stateRegistration: data.stateRegistration,
        responsibleName: data.responsibleName,
        storeEmail: data.storeEmail,
        cep: data.cep,
        addressNumber: data.addressNumber,
        addressComplement: data.addressComplement,
        neighborhood: data.neighborhood,
        crValidityDate: data.crValidityDate ? new Date(data.crValidityDate) : null,
      }
    });
    revalidatePath("/admin/crm/clientes");
    return { success: true };
  } catch (error) {
    console.error("Erro ao atualizar cliente:", error);
    
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') {
        return { success: false, error: "O CPF/CNPJ informado já pertence a outro cliente." };
      }
      if (error.code === 'P2011') {
        return { success: false, error: "Existem campos obrigatórios em branco." };
      }
    }
    
    return { success: false, error: "Erro ao atualizar os dados do cliente no banco de dados." };
  }
}

export async function deleteCustomer(id: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    await prisma.customer.delete({
      where: { id }
    });
    revalidatePath("/admin/crm/clientes");
    return { success: true };
  } catch (error) {
    console.error("Erro ao deletar cliente:", error);
    return { success: false, error: "Este cliente possui pedidos vinculados e não pode ser excluído." };
  }
}

export async function uploadCustomerDocument(customerId: string, data: any) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    const document = await prisma.document.create({
      data: {
        name: data.name,
        type: data.type,
        category: data.category,
        size: data.size,
        base64Data: data.base64Data,
        customerId: customerId,
      }
    });

    revalidatePath("/admin/crm/clientes");
    return { success: true, document };
  } catch (error) {
    console.error("Erro ao fazer upload de documento:", error);
    return { success: false, error: "Falha ao salvar documento." };
  }
}

export async function getDocumentContent(documentId: string) {
  const session = await requireSession("ADMIN");
  if (!session) return null;

  try {
    const document = await prisma.document.findUnique({
      where: { id: documentId },
      select: { base64Data: true, name: true }
    });
    return document;
  } catch (error) {
    console.error("Erro ao buscar conteúdo do documento:", error);
    return null;
  }
}

export async function deleteCustomerDocument(documentId: string) {
  const session = await requireSession("ADMIN");
  if (!session) return { success: false, error: "Não autorizado." };

  try {
    await prisma.document.delete({ where: { id: documentId } });
    revalidatePath("/admin/crm/clientes");
    return { success: true };
  } catch (error) {
    console.error("Erro ao deletar documento:", error);
    return { success: false, error: "Falha ao excluir documento." };
  }
}

export async function getCustomerById(id: string) {
  const session = await requireSession("ADMIN");
  if (!session) return null;

  try {
    const c = await prisma.customer.findUnique({
      where: { id },
      include: {
        salesOrders: true,
        documents: { select: DOC_META },
      },
    });

    if (!c) return null;

    return {
      id: c.id,
      name: c.name || "Sem Nome",
      type: c.type || "B2C",
      document: c.cpfCnpj || "S/D",
      email: c.email || "",
      phone: c.phone || "",
      state: c.state || "",
      city: c.city || "",
      address: c.address || "",
      cep: c.cep || "",
      addressNumber: c.addressNumber || "",
      addressComplement: c.addressComplement || "",
      neighborhood: c.neighborhood || "",
      crNumber: c.crNumber || "",
      category: c.category || "",
      rg: c.rg || "",
      birthDate: c.birthDate ? c.birthDate.toISOString() : "",
      crValidityDate: c.crValidityDate ? c.crValidityDate.toISOString() : "",
      source: c.source || "",
      notes: c.notes || "",
      fantasyName: c.fantasyName || "",
      stateRegistration: c.stateRegistration || "",
      responsibleName: c.responsibleName || "",
      storeEmail: c.storeEmail || "",
      totalSpent: (c.salesOrders || []).reduce((acc, o) => acc + (Number(o.totalValue) || 0), 0),
      ordersCount: (c.salesOrders || []).length,
      lastOrder: c.salesOrders && c.salesOrders.length > 0
        ? new Date(Math.max(...c.salesOrders.map(o => new Date(o.createdAt).getTime()))).toLocaleDateString('pt-BR')
        : "Nenhum pedido",
      badge: "STANDARD",
      salesOrders: (c.salesOrders || []).map(o => ({
        id: o.id,
        orderNumber: o.orderNumber,
        totalValue: Number(o.totalValue) || 0,
        status: o.status || "PAGO",
        createdAt: o.createdAt.toISOString()
      })),
      documents: (c.documents || []).map(d => ({
        id: d.id,
        name: d.name,
        category: d.category,
        type: d.type,
        size: d.size || 0,
      }))
    };
  } catch (error) {
    console.error("Erro ao buscar cliente por id:", error);
    return null;
  }
}
