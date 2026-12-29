"use server";

import { prisma } from "@/lib/prisma";
import { PRODUCT_LIGHT } from "@/lib/product-select";
import bcrypt from "bcryptjs";
import { requireSession } from "@/lib/auth-guard";
import { stripLargeDocuments, DOC_META } from "@/lib/document-transfer-shared";
import { getCycleName } from "@/lib/calculations";
import { SALE_DOC_KEYS } from "@/lib/sale-documents";
import { FinancialRates, getActiveFinancialRates, ratesFromCycleOrDefault, computeUnitFinancials } from "@/lib/financial-calc";

// Lote já apurado financeiramente = tem ciclo COMPLETED registrado para ele. O lucro dele
// vem do Cycle.investorShare oficial; os demais são calculados ao vivo, venda a venda.
// (Antes isso usava status LIQUIDADO, mas agora o lote só liquida quando a última arma é
// vendida, que pode ser depois ou antes do registro do ciclo.)
function isLotSettled(lot: any, cycles: any[]): boolean {
  return (cycles || []).some((c: any) => c.importLotId === lot.id && c.status === "COMPLETED");
}

// Fonte única de verdade para "quanto o investidor já recebeu" de um projeto: ciclos COMPLETED
// usam o valor oficial já gravado (Cycle.investorShare, fechado pelo admin), o lote ainda não
// liquidado é recalculado ao vivo a partir das armas vendidas. Mesma regra usada em
// getInvestorDashboardData — mantém Dashboard, Extrato, Projetos e detalhe do Projeto consistentes
// entre si (antes cada função recalculava do zero, inclusive lotes já liquidados, e podia divergir
// do valor oficial do ciclo fechado).
function computeProjectYield(project: any, financialDefaults: FinancialRates) {
  const completedCyclesYield = (project.cycles || [])
    .filter((c: any) => c.status === "COMPLETED")
    .reduce((acc: number, c: any) => acc + (c.investorShare || 0), 0);

  const splitPct = project.profitSplitPct || 0.50;
  let activeRealizedProfit = 0;

  (project.importLots || []).forEach((lot: any) => {
    if (isLotSettled(lot, project.cycles)) return; // já contabilizado acima via Cycle.investorShare

    const lotCycle = (project.cycles || []).find((c: any) => c.importLotId === lot.id);
    const rates = ratesFromCycleOrDefault(lotCycle, financialDefaults);
    const uCostAvg = lot.quantityItems > 0 ? (lot.totalCostNationalized / lot.quantityItems) : 0;

    (lot.weapons || []).forEach((w: any) => {
      if (w.currentStatus !== "VENDIDA") return;
      const uCost = w.unitCost || uCostAvg;
      const sValue = w.saleValue || 0;
      const fin = computeUnitFinancials(sValue, uCost, splitPct, rates);
      activeRealizedProfit += fin.investorShare;
    });
  });

  return {
    completedCyclesYield,
    activeRealizedProfit,
    totalReceived: completedCyclesYield + activeRealizedProfit,
  };
}

export async function getInvestorDashboardData() {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, error: "Não autorizado." };
    const email = session.user.email;

    const investor = await prisma.user.findUnique({
      where: { email },
      include: {
        investedProjects: {
          include: {
            cycles: {
              orderBy: { cycleNumber: 'asc' }
            },
            importLots: {
              include: {
                weapons: {
                  include: {
                    product: { select: PRODUCT_LIGHT }
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!investor) throw new Error("Investidor não encontrado");

    const financialDefaults = await getActiveFinancialRates();
    let totalPatrimony = 0;
    let totalYield = 0;
    const activeProjectsCount = investor.investedProjects.filter(p => p.status === "ACTIVE").length;
    
    // Gráfico e vendas
    let chartData: any[] = [];
    const projectSeries: { name: string; capital: number; growth: number; date: Date }[][] = [];
    const chartNow = new Date();
    const allSoldWeapons: any[] = [];

    const formattedProjects = investor.investedProjects.map(project => {
      let projectInvested = project.initialCapital || 0;
      
      // Nova contabilidade baseada estritamente em armas vendidas
      let activeCycleSoldWeapons = 0;
      let activeCycleReservedWeapons = 0;
      let activeCycleTotalWeapons = 0;
      let activeCycleInventoryValue = 0;
      let activeCycleRealizedProfit = 0;
      let completedCyclesYield = 0;

      // Obter o ciclo ativo (IN_PROGRESS) e os concluídos
      const activeCycle = project.cycles.find(c => c.status === "IN_PROGRESS");
      const completedCycles = project.cycles.filter(c => c.status === "COMPLETED");

      // Somar o lucro dos ciclos concluídos
      completedCycles.forEach(c => {
        completedCyclesYield += c.investorShare || 0;
      });

      // Contagem física das unidades do investidor, em TODOS os lotes do projeto (inclusive os
      // marcados como LIQUIDADO, que ainda podem ter arma em estoque/reservada). Só contagem:
      // não entra em nenhum cálculo financeiro. "A chegar" = previsto no lote e ainda sem série.
      let unitsSold = 0;
      let unitsReserved = 0;
      let unitsInStock = 0;
      let unitsIncoming = 0;
      project.importLots.forEach(lot => {
        lot.weapons.forEach(w => {
          if (w.currentStatus === "VENDIDA") unitsSold++;
          else if (w.currentStatus === "RESERVADA") unitsReserved++;
          else unitsInStock++;
        });
        unitsIncoming += Math.max(0, (lot.quantityItems || 0) - lot.weapons.length);
      });

      // Iterar em todos os lotes do projeto para calcular vendas em tempo real
      project.importLots.forEach(lot => {
        const lotCycle = project.cycles.find(c => c.importLotId === lot.id);
        const rates = ratesFromCycleOrDefault(lotCycle, financialDefaults);
        const splitPct = project.profitSplitPct || 0.50;
        const uCostAvg = lot.quantityItems > 0 ? (lot.totalCostNationalized / lot.quantityItems) : 0;
        const settled = isLotSettled(lot, project.cycles);

        if (!settled) {
          activeCycleTotalWeapons += lot.quantityItems || lot.weapons.length || 0;
        }

        lot.weapons.forEach(w => {
          const uCost = w.unitCost || uCostAvg;
          if (w.currentStatus === "VENDIDA") {
            if (!settled) {
              activeCycleSoldWeapons++;
            }
            const sValue = w.saleValue || 0;
            const fin = computeUnitFinancials(sValue, uCost, splitPct, rates);
            const investorProfit = fin.investorShare;

            if (!settled) {
              activeCycleRealizedProfit += investorProfit;
            }

            allSoldWeapons.push({
              id: w.id,
              productName: w.product?.commercialName || 'Produto Desconhecido',
              serialNumber: w.serialNumber,
              saleDate: w.saleDate,
              saleValue: sValue,
              investorProfit: investorProfit,
              projectName: project.name
            });
          } else if (w.currentStatus === "ESTOQUE" || w.currentStatus === "RESERVADA" || w.currentStatus === "IMPORTADA") {
            if (!settled) {
              activeCycleInventoryValue += uCost;
              if (w.currentStatus === "RESERVADA") activeCycleReservedWeapons++;
            }
          }
        });
      });

      // Capital em risco no ciclo atual:
      // - Se há ciclo IN_PROGRESS, usa o totalInvestment desse ciclo
      // - Se todos concluídos, usa o reinvestmentShare do último ciclo (capital acumulado reinvestido)
      // - Se não há ciclos, usa o initialCapital original
      const lastCompletedCycle = completedCycles.length > 0 ? completedCycles[completedCycles.length - 1] : null;
      const currentAporte = activeCycle
        ? activeCycle.totalInvestment
        : (lastCompletedCycle?.reinvestmentShare ?? projectInvested);
      
      // Patrimônio do investidor = Aporte do Ciclo Atual + Rendimentos em andamento do ciclo ativo
      let projectCurrent = currentAporte + activeCycleRealizedProfit;
      
      // O rendimento acumulado total = Lucros dos ciclos concluídos + Lucros do ciclo ativo
      const projectYield = completedCyclesYield + activeCycleRealizedProfit;

      totalYield += projectYield;
      totalPatrimony += projectCurrent;

      // 1. Gerar a projeção dinâmica do projeto com base nos ciclos reais do banco de dados (que mapeiam as abas da planilha)
      const projection = project.cycles.map((c, idx) => {
        const totalInv = c.totalInvestment || 0;
        const invShare = c.investorShare || 0;
        const investorROI = totalInv > 0 ? (invShare / totalInv) * 100 : 0;

        let cumulativeInvestorEarnings = 0;
        for (let i = 0; i <= idx; i++) {
          cumulativeInvestorEarnings += project.cycles[i].investorShare || 0;
        }

        return {
          batchNumber: c.cycleNumber,
          quantity: c.quantity || 0,
          grossRevenue: c.grossRevenue || 0,
          investorShare: invShare,
          cumulativeInvestorEarnings: parseFloat(cumulativeInvestorEarnings.toFixed(2)),
          investorROI: parseFloat(investorROI.toFixed(1)),
          totalImportCostBRL: totalInv
        };
      });

      // 2. Montar o chartData (evolução REAL do capital): só ciclos concluídos. Ciclo em
      // andamento/pendente tem apenas números projetados e não pode aparecer como ganho.
      const closedCycles = project.cycles.filter(c => c.status === "COMPLETED");
      const projectChartPoints = closedCycles.map((c) => {
        const nextCycle = closedCycles.find(nc => nc.cycleNumber === c.cycleNumber + 1);
        const totalInv = c.totalInvestment || 0;
        const invShare = c.investorShare || 0;
        const capital = nextCycle ? (nextCycle.totalInvestment || 0) : (totalInv + invShare);
        return {
          name: c.cycleName.split(" ")[0] || `Lote ${c.cycleNumber}`,
          capital: parseFloat(capital.toFixed(2)),
          growth: parseFloat(invShare.toFixed(2)),
          date: c.createdAt
        };
      });

      projectChartPoints.unshift({
        name: "Aporte",
        capital: project.initialCapital,
        growth: 0,
        date: project.startDate || project.createdAt
      });

      // Ponto final "Hoje" = patrimônio atual do projeto (inclui o lucro das vendas em andamento).
      projectSeries.push([...projectChartPoints, { name: "Hoje", capital: parseFloat(projectCurrent.toFixed(2)), growth: 0, date: chartNow }]);

      const yieldPercentage = projectInvested > 0 ? (projectYield / projectInvested) * 100 : 0;

      return {
        id: project.id,
        name: project.name,
        product_name: project.productName,
        invested: projectInvested,
        current: projectCurrent,
        yield: yieldPercentage.toFixed(1),
        cycle: Math.max(project.importLots.length, project.cycles.length), // cada lote é um ciclo
        activeCycleSoldWeapons,
        activeCycleReservedWeapons,
        activeCycleTotalWeapons,
        activeCycleInventoryValue,
        activeCycleRealizedProfit,
        unitsSold,
        unitsReserved,
        unitsInStock,
        unitsIncoming,
        projection
      };
    });

    // Evolução do capital SOMANDO todos os projetos. Antes cada projeto sobrescrevia o anterior e
    // o gráfico mostrava só o último (AP Trade via só o aporte do Projeto 2). Em cada data, soma o
    // último valor conhecido de cada projeto.
    const dates = [...new Set(projectSeries.flat().map((p) => new Date(p.date).getTime()))].sort((a, b) => a - b);
    const multi = projectSeries.length > 1;
    chartData = dates.map((t) => {
      let capital = 0;
      let growth = 0;
      const names: string[] = [];
      for (const series of projectSeries) {
        const upTo = series.filter((p) => new Date(p.date).getTime() <= t);
        if (upTo.length) capital += upTo[upTo.length - 1].capital;
        for (const p of series) if (new Date(p.date).getTime() === t) { names.push(p.name); growth += p.growth || 0; }
      }
      const isNow = t === chartNow.getTime();
      const label = isNow
        ? "Hoje"
        : multi
          ? new Date(t).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" })
          : names[0];
      return { name: label, capital: parseFloat(capital.toFixed(2)), growth: parseFloat(growth.toFixed(2)), date: new Date(t) };
    });
    const uniqueChartData = chartData;

    // Ordenar vendas recentes de armas
    allSoldWeapons.sort((a, b) => {
      const dateA = a.saleDate ? new Date(a.saleDate).getTime() : 0;
      const dateB = b.saleDate ? new Date(b.saleDate).getTime() : 0;
      return dateB - dateA;
    });

    const recentSales = allSoldWeapons.slice(0, 5).map(s => ({
      ...s,
      saleDate: s.saleDate ? s.saleDate.toLocaleDateString("pt-BR") : "—"
    }));

    return {
      success: true,
      data: {
        totalPatrimony,
        totalYield,
        activeProjectsCount,
        chartData: uniqueChartData.length > 0 ? uniqueChartData : [{ name: "Aporte Inicial", capital: totalPatrimony, growth: 0 }],
        projects: formattedProjects,
        recentSales
      }
    };
  } catch (error) {
    console.error("Erro ao buscar dados do investidor:", error);
    return { success: false, error: "Falha ao buscar dados" };
  }
}

export async function getInvestorStatement() {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, statement: [] };
    const email = session.user.email;

    const investor = await prisma.user.findUnique({
      where: { email },
      include: {
        investedProjects: {
          include: {
            cycles: true,
            importLots: {
              include: {
                weapons: {
                  include: {
                    product: { select: PRODUCT_LIGHT }
                  }
                }
              }
            }
          }
        }
      }
    });

    if (!investor) throw new Error("Investidor não encontrado");

    const financialDefaults = await getActiveFinancialRates();
    const statement: any[] = [];

    // Aportes Iniciais
    investor.investedProjects.forEach(project => {
      statement.push({
        id: `AP-${project.id.substring(0,6)}`,
        dataStr: project.startDate ? project.startDate.toLocaleDateString("pt-BR") : project.createdAt.toLocaleDateString("pt-BR"),
        dateObj: project.startDate || project.createdAt,
        descricao: `Aporte de Capital - ${project.name}`,
        tipo: "APORTE",
        valor: -(project.initialCapital || 0) // Aporte é débito/investimento
      });
    });



    // Rendimentos: ciclos já fechados usam o valor oficial gravado (mesma fonte da Dashboard),
    // um lançamento por ciclo. O lote ainda ativo (não liquidado) é lançado venda a venda, em
    // tempo real — evita recalcular (e possivelmente divergir de) ciclos já encerrados.
    investor.investedProjects.forEach(project => {
      project.cycles
        .filter(c => c.status === "COMPLETED")
        .forEach(c => {
          if ((c.investorShare || 0) > 0) {
            statement.push({
              id: `CI-${c.id.substring(0,6)}`,
              dataStr: c.createdAt.toLocaleDateString("pt-BR"),
              dateObj: c.createdAt,
              descricao: `Distribuição de Lucro - ${c.cycleName} - ${project.name}`,
              tipo: "RENDIMENTO",
              valor: c.investorShare || 0
            });
          }
        });

      project.importLots.forEach(lot => {
        if (isLotSettled(lot, project.cycles)) return; // já contabilizado acima via ciclo fechado
        if (lot.weapons && lot.weapons.length > 0) {
          const lotCycle = project.cycles.find(c => c.importLotId === lot.id);
          const rates = ratesFromCycleOrDefault(lotCycle, financialDefaults);
          const uCostAvg = lot.quantityItems > 0 ? (lot.totalCostNationalized / lot.quantityItems) : 0;
          const splitPct = project.profitSplitPct || 0.50;

          lot.weapons.forEach(w => {
            if (w.currentStatus === "VENDIDA") {
              const uCost = w.unitCost || uCostAvg;
              const sValue = w.saleValue || 0;
              const fin = computeUnitFinancials(sValue, uCost, splitPct, rates);
              const investorProfit = fin.investorShare;

              if (investorProfit > 0) {
                const stmtDate = w.saleDate || w.updatedAt;
                if (!stmtDate) return;
                statement.push({
                  id: `VP-${w.id.substring(0,6)}`,
                  dataStr: w.saleDate ? w.saleDate.toLocaleDateString("pt-BR") : w.updatedAt!.toLocaleDateString("pt-BR"),
                  dateObj: stmtDate,
                  descricao: `Venda Proporcional - ${w.product?.commercialName || 'Produto'} (${w.serialNumber}) - ${project.name}`,
                  tipo: "RENDIMENTO",
                  valor: investorProfit
                });
              }
            }
          });
        }
      });
    });

    // Ordenar cronologicamente para calcular o saldo evolutivo
    statement.sort((a, b) => a.dateObj.getTime() - b.dateObj.getTime());

    let balance = 0;
    const finalStatement = statement.map(item => {
       // O saldo evolutivo reflete o patrimônio ativo (soma o valor absoluto, pois aportes já foram inseridos como negativos)
       balance += Math.abs(item.valor); 
       return {
         ...item,
         saldo: balance,
         valor: Math.abs(item.valor) // exibe valor absoluto no extrato
       };
     });

    return {
      success: true,
      statement: finalStatement.reverse()
    };
  } catch (error) {
    console.error("Erro ao buscar extrato do investidor:", error);
    return { success: false, statement: [] };
  }
}

export async function getInvestorProjects() {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, projects: [] };
    const email = session.user.email;

    const investor = await prisma.user.findUnique({
      where: { email },
      include: {
        investedProjects: {
          include: {
            cycles: true,
            importLots: {
              include: {
                weapons: true
              }
            }
          }
        }
      }
    });

    if (!investor) return { success: false, projects: [] };

    const financialDefaults = await getActiveFinancialRates();
    const mapped = investor.investedProjects.map(p => {
      const { totalReceived } = computeProjectYield(p, financialDefaults);

      return {
        id: p.id,
        name: p.name,
        product_name: p.productName,
        status: p.status,
        initial_capital: p.initialCapital,
        currentCapital: p.initialCapital + totalReceived,
        totalInvestorShare: totalReceived,
        currentCycle: Math.max(p.importLots.length, p.cycles.length), // cada lote é um ciclo
        max_cycles: p.maxCycles
      };
    });

    return { success: true, projects: mapped };
  } catch (error) {
    console.error(error);
    return { success: false, projects: [] };
  }
}

export async function getInvestorProjectDetails(id: string) {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, project: null };
    const email = session.user.email;

    const project = await prisma.investmentProject.findFirst({
      where: { id, investor: { email } },
      include: {
        cycles: {
          orderBy: { cycleNumber: "desc" }
        },
        importLots: {
          include: {
            documents: { select: DOC_META },
            products: { select: PRODUCT_LIGHT },
            weapons: {
              include: {
                product: { select: PRODUCT_LIGHT }
              }
            }
          }
        },
        documents: { select: DOC_META }
      }
    });

    if (!project) return { success: false, project: null };

    const financialDefaults = await getActiveFinancialRates();
    const { totalReceived } = computeProjectYield(project, financialDefaults);

    // Cada lote do projeto é um ciclo (ordem de abertura), igual à timeline do admin. Antes só
    // apareciam ciclos com registro na tabela de ciclos — lote vendendo sem fechamento registrado
    // (o caso normal) não aparecia para o investidor.
    const LOT_STATUS_LABEL: Record<string, string> = {
      PEDIDO_FEITO: "Pedido feito", TRANSITO: "Em trânsito", NACIONALIZANDO: "Nacionalizando",
      DISPONIVEL: "À venda", LIQUIDADO: "Vendido",
    };
    const lotsAsc = [...project.importLots].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    const lotCycles = lotsAsc.map((lot, idx) => {
      const record = project.cycles.find(c => c.importLotId === lot.id && c.status === "COMPLETED")
        || project.cycles.find(c => c.importLotId === lot.id);
      const closed = record?.status === "COMPLETED";
      const rates = ratesFromCycleOrDefault(record, financialDefaults);
      const uCostAvg = lot.quantityItems > 0 ? (lot.totalCostNationalized / lot.quantityItems) : 0;

      let sold = 0, reserved = 0, inStock = 0, soldValue = 0, liveProfit = 0;
      for (const w of lot.weapons) {
        if (w.currentStatus === "VENDIDA") {
          sold++;
          soldValue += w.saleValue || 0;
          liveProfit += computeUnitFinancials(w.saleValue || 0, w.unitCost || uCostAvg, project.profitSplitPct, rates).investorShare;
        } else if (w.currentStatus === "RESERVADA") reserved++;
        else inStock++;
      }
      const incoming = Math.max(0, (lot.quantityItems || 0) - lot.weapons.length);

      return {
        id: lot.id,
        cycleNumber: idx + 1,
        cycleName: getCycleName(idx),
        lotCode: lot.batchCode,
        lotStatus: LOT_STATUS_LABEL[lot.status] || lot.status,
        quantity: lot.quantityItems || lot.weapons.length,
        startDate: lot.createdAt.toLocaleDateString("pt-BR"),
        units: { sold, reserved, inStock, incoming },
        sold_value: soldValue,
        expected_revenue: record?.grossRevenue || 0,
        investor_profit_share: closed ? (record!.investorShare || 0) : liveProfit,
        total_investment: closed ? record!.totalInvestment : (lot.totalCostNationalized || 0),
        gross_revenue: closed ? (record!.grossRevenue || 0) : soldValue,
        next_cycle_capital: closed ? (record!.reinvestmentShare || 0) : 0,
        status: closed ? "COMPLETED" : "IN_PROGRESS",
      };
    });

    // Registros de ciclo antigos sem lote vinculado continuam aparecendo como antes.
    const legacyCycles = project.cycles.filter(c => !c.importLotId || !project.importLots.some(l => l.id === c.importLotId)).map(c => {
      // Ciclo fechado: usa o valor oficial gravado pelo admin (mesma fonte da Dashboard).
      if (c.status === "COMPLETED") {
        return {
          id: c.id,
          cycleName: c.cycleName,
          quantity: c.quantity,
          startDate: c.createdAt.toLocaleDateString("pt-BR"),
          investor_profit_share: c.investorShare || 0,
          total_investment: c.totalInvestment,
          gross_revenue: c.grossRevenue || 0,
          next_cycle_capital: c.reinvestmentShare,
          status: c.status
        };
      }

      // Ciclo ainda ativo: recalcula ao vivo a partir das armas do lote vinculado.
      let investorProfitShare = 0;
      let grossRevenue = 0;

      const lot = project.importLots.find(l => l.id === c.importLotId);
      if (lot && lot.weapons && lot.weapons.length > 0) {
        const uCostAvg = lot.quantityItems > 0 ? (lot.totalCostNationalized / lot.quantityItems) : 0;
        const rates = ratesFromCycleOrDefault(c, financialDefaults);

        lot.weapons.forEach(w => {
          if (w.currentStatus === "VENDIDA") {
            const uCost = w.unitCost || uCostAvg;
            const sValue = w.saleValue || 0;
            const fin = computeUnitFinancials(sValue, uCost, project.profitSplitPct, rates);
            investorProfitShare += fin.investorShare;
            grossRevenue += sValue;
          }
        });
      }

      return {
        id: c.id,
        cycleName: c.cycleName,
        quantity: c.quantity,
        startDate: c.createdAt.toLocaleDateString("pt-BR"),
        investor_profit_share: investorProfitShare,
        total_investment: c.totalInvestment,
        gross_revenue: grossRevenue,
        next_cycle_capital: 0,
        status: c.status
      };
    });

    return {
      success: true,
      project: {
        id: project.id,
        name: project.name,
        product_name: project.productName,
        status: project.status,
        initial_capital: project.initialCapital,
        currentCapital: project.initialCapital + totalReceived,
        totalInvestorShare: totalReceived,
        currentCycle: lotCycles.length + legacyCycles.length,
        max_cycles: project.maxCycles,
        // Mais recente primeiro (a tela abre o primeiro da lista).
        cycles: [...lotCycles.reverse(), ...legacyCycles],
        importLots: project.importLots.map((l) => ({ ...l, documents: stripLargeDocuments(l.documents) })),
        documents: stripLargeDocuments(project.documents)
      }
    };
  } catch (error) {
    console.error(error);
    return { success: false, project: null };
  }
}

export async function getCycleSales(cycleId: string) {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, sales: [] };
    const email = session.user.email;

    // Agora o "ciclo" da tela é o lote do projeto: aceita o id do lote (com o ciclo registrado,
    // se houver, para as taxas). Mantém o caminho antigo por id de ciclo.
    const lotAsCycle = await prisma.importLot.findFirst({
      where: { id: cycleId, investmentProject: { investor: { email } } },
      include: {
        investmentProject: { select: { profitSplitPct: true, cycles: true } },
        weapons: { where: { currentStatus: "VENDIDA" }, include: { product: { select: PRODUCT_LIGHT }, customer: true } },
      },
    });
    if (lotAsCycle) {
      const financialDefaults = await getActiveFinancialRates();
      const record = lotAsCycle.investmentProject?.cycles.find(c => c.importLotId === lotAsCycle.id && c.status === "COMPLETED")
        || lotAsCycle.investmentProject?.cycles.find(c => c.importLotId === lotAsCycle.id);
      const rates = ratesFromCycleOrDefault(record, financialDefaults);
      const splitPct = lotAsCycle.investmentProject?.profitSplitPct || 0.5;
      const uCostAvg = lotAsCycle.quantityItems > 0 ? lotAsCycle.totalCostNationalized / lotAsCycle.quantityItems : 0;
      const sales = lotAsCycle.weapons
        .sort((a, b) => (b.saleDate?.getTime() || 0) - (a.saleDate?.getTime() || 0))
        .map(w => {
          const uCost = w.unitCost || uCostAvg;
          const sValue = w.saleValue || 0;
          const fin = computeUnitFinancials(sValue, uCost, splitPct, rates);
          return {
            id: w.id,
            productName: w.product?.commercialName || "Produto",
            serialNumber: w.serialNumber,
            saleDate: w.saleDate?.toLocaleDateString("pt-BR"),
            saleValue: sValue,
            customerName: w.customer?.name || "Cliente Final",
            unitCost: uCost,
            investorReturn: uCost + fin.investorShare,
            orderId: w.salesOrderId,
          };
        });
      return { success: true, sales, totalSoldValue: sales.reduce((acc, s) => acc + s.saleValue, 0) };
    }

    const cycle = await prisma.cycle.findFirst({
      where: { id: cycleId, project: { investor: { email } } },
      include: {
        project: {
          include: {
            importLots: {
              orderBy: { createdAt: "asc" }
            }
          }
        },
        importLot: {
          include: {
            weapons: {
              where: { currentStatus: "VENDIDA" },
              include: {
                product: { select: PRODUCT_LIGHT },
                customer: true,
                salesOrder: true
              }
            }
          }
        }
      } as any
    }) as any;

    let importLot = cycle?.importLot;
    if (cycle && !importLot && cycle.project?.importLots) {
      const sortedLots = cycle.project.importLots;
      const lotIndex = cycle.cycleNumber - 1;
      if (lotIndex >= 0 && lotIndex < sortedLots.length) {
        const fallbackLot = sortedLots[lotIndex];
        importLot = await prisma.importLot.findUnique({
          where: { id: fallbackLot.id },
          include: {
            weapons: {
              where: { currentStatus: "VENDIDA" },
              include: {
                product: { select: PRODUCT_LIGHT },
                customer: true,
                salesOrder: true
              }
            }
          }
        });
      }
    }

    if (!cycle || !importLot) return { success: false, sales: [] };

    const financialDefaults = await getActiveFinancialRates();
    const splitPct = cycle.project?.profitSplitPct || 0.50;
    const rates = ratesFromCycleOrDefault(cycle, financialDefaults);

    const sales = importLot.weapons.map((w: any) => {
      const uCost = w.unitCost || (cycle.totalInvestment / (cycle.quantity || 1));
      const sValue = w.saleValue || 0;

      // Retorno do investidor = custo unitário amortizado + fatia do lucro
      const fin = computeUnitFinancials(sValue, uCost, splitPct, rates);
      const investorProfitShare = fin.investorShare;
      const investorReturn = uCost + investorProfitShare;

      return {
        id: w.id,
        productName: w.product?.commercialName || 'Produto Desconhecido',
        serialNumber: w.serialNumber,
        saleDate: w.saleDate?.toLocaleDateString("pt-BR"),
        saleValue: sValue,
        customerName: w.customer?.name || "Cliente Final",
        unitCost: uCost,
        investorReturn: investorReturn,
        orderId: w.salesOrderId
      };
    });

    const totalSoldValue = sales.reduce((acc: number, s: any) => acc + s.saleValue, 0);

    return { success: true, sales, totalSoldValue };
  } catch (error) {
    console.error(error);
    return { success: false, sales: [] };
  }
}

export async function getInvestorProfile() {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, error: "Não autorizado." };
    const email = session.user.email;

    const investor = await prisma.user.findUnique({
      where: { email },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        cpfCnpj: true,
        rg: true,
        profession: true,
        address: true,
        bankDetails: true,
        bankReferences: true,
        commercialRefs: true,
        createdAt: true,
      }
    });

    if (!investor) throw new Error("Investidor não encontrado");

    return { success: true, data: investor };
  } catch (error) {
    console.error("Erro ao buscar perfil do investidor:", error);
    return { success: false, error: "Falha ao buscar dados" };
  }
}

export async function updateMyPassword(currentPassword: string, newPassword: string) {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false, error: "Não autorizado." };
    const email = session.user.email;

    if (!newPassword || newPassword.length < 6) {
      return { success: false, error: "A senha deve ter pelo menos 6 caracteres." };
    }

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return { success: false, error: "Usuário não encontrado." };

    const validCurrent = await bcrypt.compare(currentPassword || "", user.password);
    if (!validCurrent) return { success: false, error: "Senha atual incorreta." };

    const hashed = await bcrypt.hash(newPassword, 12);
    await prisma.user.update({
      where: { email },
      data: { password: hashed },
    });

    return { success: true };
  } catch (error) {
    console.error("Erro ao atualizar própria senha:", error);
    return { success: false, error: "Falha ao atualizar senha." };
  }
}

export async function getMyDocuments() {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.id) return { success: false, documents: [] };

    const documents = await prisma.document.findMany({
      where: { userId: session.user.id },
      select: DOC_META,
      orderBy: { createdAt: "desc" },
    });
    // Arquivos grandes não vão inteiros na lista; são baixados em partes ao abrir.
    return { success: true, documents: stripLargeDocuments(documents) };
  } catch (error) {
    console.error("Erro ao buscar documentos:", error);
    return { success: false, documents: [] };
  }
}



// Dossiê de uma venda para o investidor (somente leitura). Só abre se a venda tem armas do lote
// dele; mostra apenas o nome completo do comprador (sem CPF, endereço ou telefone) e só as
// unidades dele, com os 4 documentos da venda (Anexo P assinado, NF, comprovante, guia).
export async function getInvestorSaleDossier(orderId: string) {
  try {
    const session = await requireSession("INVESTOR");
    if (!session?.user?.email) return { success: false as const, error: "Não autorizado." };
    const email = session.user.email;

    const order = await prisma.salesOrder.findUnique({
      where: { id: orderId },
      select: {
        id: true,
        orderNumber: true,
        status: true,
        createdAt: true,
        customer: { select: { name: true } },
        weapons: {
          where: { importLot: { investmentProject: { investor: { email } } } },
          orderBy: { serialNumber: "asc" },
          select: {
            serialNumber: true,
            currentStatus: true,
            saleValue: true,
            saleDate: true,
            product: { select: { commercialName: true, caliber: true } },
            importLot: { select: { batchCode: true, investmentProject: { select: { name: true } } } },
          },
        },
        documents: {
          where: { category: { in: SALE_DOC_KEYS } },
          orderBy: { createdAt: "desc" },
          select: DOC_META,
        },
      },
    });
    if (!order || order.weapons.length === 0) return { success: false as const, error: "Venda não encontrada." };

    return {
      success: true as const,
      sale: {
        id: order.id,
        orderNumber: order.orderNumber,
        status: order.status,
        createdAt: order.createdAt.toISOString(),
        customerName: order.customer?.name || "—",
        units: order.weapons.map((w) => ({
          serial: w.serialNumber,
          product: w.product?.commercialName || "Produto",
          caliber: w.product?.caliber || "",
          status: w.currentStatus,
          saleValue: w.saleValue || 0,
          saleDate: w.saleDate ? w.saleDate.toISOString() : null,
          lot: w.importLot?.batchCode || "",
          projectName: w.importLot?.investmentProject?.name || "",
        })),
        unitsTotal: order.weapons.reduce((a, w) => a + (w.saleValue || 0), 0),
        documents: order.documents,
      },
    };
  } catch (error) {
    console.error("Erro ao buscar dossiê da venda:", error);
    return { success: false as const, error: "Falha ao carregar a venda." };
  }
}
