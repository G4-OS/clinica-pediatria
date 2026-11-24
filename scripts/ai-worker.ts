import 'dotenv/config';
import { config } from 'dotenv';
import { randomUUID } from 'node:crypto';
import { prepareDueContacts } from '../src/server/automations';
import { deliverPending } from '../src/server/mail';
import { claimRun, processRun } from '../src/server/ai/runner';
import { whatsappTick } from '../src/server/whatsapp/whatsapp';
import { query, pool } from '../src/lib/db';
const workerId = randomUUID();
let stopping = false,
  lastAutomation = 0;
process.on('SIGINT', () => {
  stopping = true;
});
process.on('SIGTERM', () => {
  stopping = true;
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Uma volta do worker só roda em uma cópia por vez. Em hospedagem que sobe várias cópias do
 * container (Vercel), todas têm um worker; a trava no Postgres escolhe quem trabalha nesta volta e
 * as outras esperam. A trava vale pela transação, então funciona também atrás de um pooler e é
 * solta sozinha se o processo cair. Devolve false quando outra cópia está com a vez.
 */
async function withTurn(work: () => Promise<void>) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const { rows } = await c.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('integrar-worker')) AS ok",
    );
    if (!rows[0].ok) return false;
    await work();
    return true;
  } finally {
    await c.query('ROLLBACK').catch(() => {});
    c.release();
  }
}

/** Uma volta: automações e e-mails (a cada minuto), WhatsApp e uma execução da IA. Diz se houve execução. */
async function turn() {
  let ran = false;
  if (Date.now() - lastAutomation > 60000) {
    await prepareDueContacts();
    // E-mails pendentes ou com falha temporária (SMTP fora do ar etc.).
    await deliverPending();
    lastAutomation = Date.now();
  }
  await query(
    'INSERT INTO worker_heartbeats(id,last_seen) VALUES($1,now()) ON CONFLICT(id) DO UPDATE SET last_seen=now()',
    [workerId],
  );
  // WhatsApp real: enfileira a IA para quem parou de escrever e envia as respostas.
  await whatsappTick().catch((e) =>
    console.error('WhatsApp:', e instanceof Error ? e.message : 'erro'),
  );
  const job = await claimRun();
  if (!job) return ran;
  ran = true;
  const heartbeat = setInterval(() => {
    void query('UPDATE worker_heartbeats SET last_seen=now() WHERE id=$1', [workerId]).catch(
      () => {},
    );
  }, 10000);
  try {
    // Limite rígido por execução: se ela pendurar (rede ou banco sem resposta), marca como falha
    // para ser tentada de novo e encerra o processo; o laço que sobe o worker inicia outro limpo.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hung = await Promise.race([
      processRun(job).then(() => false),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(true), 150000))),
    ]);
    clearTimeout(timer);
    if (hung) {
      console.error('Execução ' + job.id + ' passou de 150 s. Reiniciando o worker.');
      await query(
        "UPDATE agent_runs SET status='FAILED',finished_at=now(),error_code='WORKER_TIMEOUT',error_message='Execução passou do limite de tempo. Tentando de novo.' WHERE id=$1 AND status='RUNNING'",
        [job.id],
      ).catch(() => {});
      process.exit(1);
    }
  } finally {
    clearInterval(heartbeat);
  }
  return ran;
}

async function main() {
  console.log('Worker de IA iniciado. Aguardando execuções do Sandbox.');
  while (!stopping) {
    try {
      config({ override: true, quiet: true });
      let ran = false;
      const mine = await withTurn(async () => {
        ran = await turn();
      });
      // Outra cópia está com a vez: espera mais antes de tentar de novo.
      if (!mine) await sleep(2000);
      else if (!ran) await sleep(400);
    } catch (e) {
      console.error(
        'Worker temporariamente indisponível:',
        e instanceof Error ? e.message : 'erro',
      );
      await sleep(3000);
    }
  }
  await query('DELETE FROM worker_heartbeats WHERE id=$1', [workerId]);
  await pool.end();
}
main().catch(() => {
  console.error('Não foi possível iniciar o worker.');
  process.exitCode = 1;
});
