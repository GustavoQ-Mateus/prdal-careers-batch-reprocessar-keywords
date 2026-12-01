import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { LotesHttp } from './lotes';
import { PreparadorHttp, reprocessar, repositorioPrisma } from './reprocessar';
import { criarEmissor, instrumentar } from './sinais';

const NO_BATCH = 'batch:reprocessar-keywords';

async function executar() {
  const indice = process.argv.indexOf('--usuario-id');
  const usuarioId = indice >= 0 ? process.argv[indice + 1] : undefined;
  if (indice >= 0 && !usuarioId) throw new Error('--usuario-id exige um valor');
  const prisma = new PrismaClient();
  const emissor = criarEmissor();
  const correlacao = process.env.CORRELACAO_ID?.trim() || randomUUID();
  emissor.emitir({ origem: 'batch', destino: NO_BATCH, tipo: 'interno', status: 'ok' }, correlacao);
  let status: 'ok' | 'erro' = 'erro';
  try {
    const relatorio = await reprocessar(
      instrumentar(repositorioPrisma(prisma), emissor, correlacao, { origem: NO_BATCH, destino: 'postgres', tipo: 'interno' }),
      instrumentar(new PreparadorHttp(), emissor, correlacao, { origem: NO_BATCH, destino: 'ai-service:keywords', tipo: 'http' }),
      instrumentar(new LotesHttp(), emissor, correlacao, { origem: NO_BATCH, destino: 'llm', tipo: 'llm' }),
      usuarioId,
    );
    status = relatorio.erros ? 'erro' : 'ok';
    const texto = JSON.stringify(relatorio, null, 2);
    process.stdout.write(`${texto}\n`);
    if (process.env.RELATORIO_ARQUIVO) await writeFile(process.env.RELATORIO_ARQUIVO, texto);
    process.exitCode = relatorio.erros ? 2 : 0;
  } finally {
    emissor.emitir({ origem: NO_BATCH, destino: 'batch', tipo: 'interno', status }, correlacao);
    await emissor.encerrar();
    await prisma.$disconnect();
  }
}

if (require.main === module) executar().catch((erro) => {
  process.stderr.write(`${JSON.stringify({ nivel: 'error', servico: 'reprocessar-keywords', mensagem: (erro as Error).message })}\n`);
  process.exitCode = 1;
});
