// Entrada do container: aplica as migrações, sobe o site e mantém o worker rodando ao lado.
// O site e o worker ficam no mesmo container porque a hospedagem (Vercel, preset Container) roda
// um processo por imagem. Se o site sair, o container sai; se o worker sair, ele sobe de novo.
import { spawn, spawnSync } from 'node:child_process';

const port = process.env.PORT || '3005';
const bin = (name) => `node_modules/.bin/${name}`;

const migrate = spawnSync(bin('tsx'), ['scripts/migrate.ts'], { stdio: 'inherit' });
if (migrate.status !== 0) {
  console.error('Migrações falharam; o container não sobe.');
  process.exit(1);
}

// Usuário base de um ambiente novo (só age com banco vazio e BOOTSTRAP_ADMIN_* definidos).
// Se falhar, o site sobe mesmo assim: dá para entrar pelo cadastro inicial.
spawnSync(bin('tsx'), ['scripts/bootstrap-admin.ts'], { stdio: 'inherit' });

let stopping = false;
const site = spawn(bin('next'), ['start', '-H', '0.0.0.0', '-p', port], { stdio: 'inherit' });
site.on('exit', (code) => {
  stopping = true;
  worker?.kill('SIGTERM');
  process.exit(code ?? 1);
});

let worker;
function startWorker() {
  if (stopping) return;
  worker = spawn(bin('tsx'), ['scripts/ai-worker.ts'], { stdio: 'inherit' });
  worker.on('exit', () => {
    if (!stopping) setTimeout(startWorker, 2000);
  });
}
if (process.env.INLINE_WORKER !== 'false') startWorker();

for (const signal of ['SIGTERM', 'SIGINT'])
  process.on(signal, () => {
    stopping = true;
    worker?.kill(signal);
    site.kill(signal);
  });
