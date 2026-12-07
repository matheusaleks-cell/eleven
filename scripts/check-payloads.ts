/**
 * Checagem de tamanho das respostas das telas (SOMENTE LEITURA).
 *
 * A hospedagem (Netlify) corta respostas acima de ~6 MB: a tela simplesmente fica sem os dados
 * (foi o que aconteceu com os documentos da AP Trade e com Importação > Lotes, que chegou a 59 MB
 * porque cada arma trazia as fotos do produto). Este script chama as mesmas funções que as telas
 * usam, para TODOS os projetos e investidores, e falha se alguma resposta passar do limite ou se
 * algum documento não puder ser baixado de volta inteiro.
 *
 * Uso (usa o banco do .env — não grava nada):
 *   npm run check:payloads
 */
import Module from "node:module";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";

const LIMIT_MB = 4; // folga sobre o limite de ~6 MB da hospedagem

const root = path.resolve(__dirname, "..");
const stub = path.join(os.tmpdir(), `eleven-check-stub-${process.pid}.js`);
fs.writeFileSync(stub, "module.exports={revalidatePath(){},revalidateTag(){}};");
const origResolve = (Module as any)._resolveFilename;
(Module as any)._resolveFilename = function (req: string, ...rest: any[]) {
  if (req === "server-only" || req === "next/cache") return stub;
  return origResolve.call(this, req, ...rest);
};

// Sessão simulada (admin ou o investidor da vez) no lugar do login real.
let who: any = { user: { email: "check@local", role: "ADMIN", id: "check" } };
const guard = require.resolve(path.join(root, "lib", "auth-guard.ts"));
require.cache[guard] = {
  id: guard, filename: guard, loaded: true,
  exports: { requireSession: async (role?: string) => (role && who.user.role !== role ? null : who) },
} as any;

const results: { tela: string; mb: number; seconds: number }[] = [];
const failures: string[] = [];

// Mantém o processo vivo até o fim (sem isso o Node pode encerrar no meio, sem aviso, quando a
// única coisa pendente é um timer "unref" — ex.: timeouts de fetch).
const keepAlive = setInterval(() => {}, 1000);
process.on("exit", (code) => { if (code !== 0 && !failures.length) console.error(`Checagem interrompida (código ${code}).`); });
process.on("unhandledRejection", (e: any) => console.error("Erro não tratado:", e?.message || e));

// Tempo: a hospedagem encerra a requisição em ~10 s. Medido daqui (conexão do Brasil com o banco
// nos EUA), então serve como alerta com folga, não como número exato da produção.
// Ajustável: CHECK_LIMIT_SECONDS=8 npm run check:payloads (daqui do Brasil tudo fica mais lento).
const LIMIT_SECONDS = Number(process.env.CHECK_LIMIT_SECONDS) || 5;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`sem resposta em ${ms / 1000} s`)), ms)),
  ]);
}

async function measure(tela: string, fn: () => Promise<any>) {
  process.stdout.write(`· ${tela}\n`);
  const t0 = Date.now();
  try {
    // Tempo máximo por tela: queda de conexão com o banco vira falha, nunca uma checagem travada.
    const data = await withTimeout(fn(), 60_000);
    const seconds = (Date.now() - t0) / 1000;
    const mb = JSON.stringify(data).length / 1024 / 1024;
    results.push({ tela, mb, seconds });
    if (mb > LIMIT_MB) failures.push(`${tela}: ${mb.toFixed(2)} MB (limite ${LIMIT_MB} MB)`);
    if (seconds > LIMIT_SECONDS) failures.push(`${tela}: ${seconds.toFixed(1)} s (limite ${LIMIT_SECONDS} s)`);
  } catch (e: any) {
    failures.push(`${tela}: ERRO ${e?.message || e}`);
  }
}

(async () => {
  const { prisma } = require(path.join(root, "lib/prisma.ts"));
  const A = require(path.join(root, "app/admin/actions.ts"));
  const P = require(path.join(root, "app/admin/projetos/actions.ts"));
  const D = require(path.join(root, "app/admin/projetos/document-actions.ts"));
  const L = require(path.join(root, "app/admin/importacao/lotes/actions.ts"));
  const M = require(path.join(root, "app/admin/mapa-de-armas/actions.ts"));
  const V = require(path.join(root, "app/admin/crm/vendas/actions.ts"));
  const E = require(path.join(root, "app/admin/erp/produtos/actions.ts"));
  const INV = require(path.join(root, "app/admin/investidores/actions.ts"));
  const I = require(path.join(root, "app/investidor/actions.ts"));
  const T = require(path.join(root, "app/actions/document-transfer.ts"));

  // ── Admin ──
  await measure("Admin · Dashboard", () => A.getDashboardStats());
  await measure("Admin · Projetos (lista)", () => P.getProjects());
  await measure("Admin · Importação > Lotes", () => L.getImportLots());
  await measure("Admin · Mapa de Armas", () => M.getWeapons());
  await measure("Admin · Vendas (pedidos)", () => V.getSalesOrders());
  await measure("Admin · Investidores (lista)", () => INV.getInvestors());
  // O catálogo (ERP) traz as fotos de propósito: é a tela que mais cresce com novos produtos.
  await measure("Admin · ERP > Produtos (catálogo com fotos)", () => E.getProducts());

  const projects = await prisma.investmentProject.findMany({ select: { id: true, name: true } });
  for (const p of projects) {
    await measure(`Admin · Projeto ${p.name}`, () => P.getProjectById(p.id));
    await measure(`Admin · Projeto ${p.name} · Contratos & Anexos`, () => D.getProjectDocuments(p.id));
  }
  const investors = await prisma.user.findMany({ where: { role: "INVESTOR" }, select: { id: true, email: true, name: true } });
  for (const u of investors) await measure(`Admin · Investidor ${u.name}`, () => INV.getInvestorDetails(u.id));

  // ── Investidor (cada um, com a própria sessão) ──
  for (const u of investors) {
    who = { user: { email: u.email, role: "INVESTOR", id: u.id } };
    await measure(`Investidor ${u.name} · Painel`, () => I.getInvestorDashboardData());
    await measure(`Investidor ${u.name} · Documentos`, () => I.getMyDocuments());
    const own = await prisma.investmentProject.findMany({ where: { investorId: u.id }, select: { id: true, name: true } });
    for (const p of own) await measure(`Investidor ${u.name} · Projeto ${p.name}`, () => I.getInvestorProjectDetails(p.id));
  }

  // ── Download: a 1ª parte de cada documento precisa vir rápido e válida ──
  // (baixar todos inteiros levaria muitos minutos com a lentidão do banco para campos grandes)
  who = { user: { email: "check@local", role: "ADMIN", id: "check" } };
  const docs = await prisma.$queryRaw<{ id: string; name: string; len: number | bigint }[]>`
    SELECT id, name, LENGTH("base64Data") AS len FROM documents`;
  let docsOk = 0;
  let slowestPart = 0;
  for (const d of docs) {
    const t0 = Date.now();
    try {
      const r = await withTimeout(T.getDocumentChunk(d.id, 0), 30_000) as any;
      const s = (Date.now() - t0) / 1000;
      slowestPart = Math.max(slowestPart, s);
      if (!r.success) failures.push(`Documento ${d.name}: ${r.error}`);
      else if (r.total !== Number(d.len) || !String(r.part).length) failures.push(`Documento ${d.name}: parte inválida`);
      else if (s > LIMIT_SECONDS * 2) failures.push(`Documento ${d.name}: parte do download levou ${s.toFixed(1)} s (limite ${LIMIT_SECONDS * 2} s)`);
      else docsOk++;
    } catch (e: any) {
      failures.push(`Documento ${d.name}: ERRO ${e?.message || e}`);
    }
  }

  results.sort((a, b) => b.seconds - a.seconds);
  console.log("\nTelas mais lentas / maiores:");
  for (const r of results.slice(0, 12)) console.log(`  ${r.seconds.toFixed(1).padStart(5)} s  ${r.mb.toFixed(2).padStart(6)} MB  ${r.tela}`);
  console.log(`Documentos: ${docsOk}/${docs.length} com download OK (parte mais lenta: ${slowestPart.toFixed(1)} s).`);

  clearInterval(keepAlive);
  fs.rmSync(stub, { force: true });
  if (failures.length) {
    console.error(`\nFALHOU (${failures.length}):\n  - ` + failures.join("\n  - "));
    process.exit(1);
  }
  console.log(`\nOK: todas as ${results.length} telas abaixo de ${LIMIT_MB} MB e ${LIMIT_SECONDS} s.`);
  process.exit(0);
})().catch((e) => {
  console.error("Erro na checagem:", e);
  process.exit(1);
});
