import 'dotenv/config';
import { deskCoreTenantId } from '../src/server/desk-core/tenant';
import { pool, query } from '../src/lib/db';
import { deskCoreConfig } from '../src/server/desk-core/client';
import { syncTenantToDeskCore } from '../src/server/desk-core/sync';

// Sincroniza a clínica com o Desk Core (filas, agentes, cenários, ferramentas e webhook).
//   npm run desk-core:sync
// Antes: AI_ENGINE=desk-core e DESK_CORE_* no .env; desk-core e esta aplicação no ar (para o teste das ferramentas).

async function main() {
  const cfg = deskCoreConfig();
  if (!cfg.configured)
    throw new Error(
      'Defina AI_ENGINE=desk-core, DESK_CORE_API_KEY, DESK_CORE_TOOLS_SECRET e DESK_CORE_WEBHOOK_SECRET no .env.',
    );
  const tenants = await query('SELECT id,name FROM tenants WHERE id=$1', [
    await deskCoreTenantId(),
  ]);
  if (tenants.length !== 1)
    throw new Error(
      `Esperava 1 clínica real no banco, encontrei ${tenants.length}. A chave do Desk Core identifica uma clínica.`,
    );
  const r = await syncTenantToDeskCore(tenants[0].id);
  console.log(
    `${tenants[0].name}: ${r.filas} filas · ${r.agentes} agentes · ${r.cenarios} cenários enviados ao Desk Core.`,
  );
  console.log(
    r.ferramentas.ok
      ? `Ferramentas da clínica vistas pelo Desk Core: ${r.ferramentas.ferramentas.map((f: any) => f.nome).join(', ')}`
      : `O Desk Core não conseguiu listar as ferramentas (${r.ferramentas.erro}). Suba a aplicação (npm run dev) e rode de novo.`,
  );
}

main()
  .catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
