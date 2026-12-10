import dotenv from 'dotenv';
// Carregado antes de cada arquivo de teste (--import): troca o banco pelo banco exclusivo de testes.
// Os testes importam 'dotenv/config' depois, que não sobrescreve variáveis já definidas.
dotenv.config({ quiet: true });
const test = process.env.TEST_DATABASE_URL;
if (!test || !/_test$/.test(new URL(test).pathname))
  throw new Error('Defina TEST_DATABASE_URL (banco terminado em _test) para rodar os testes.');
process.env.DATABASE_URL = test;
// Os testes existentes usam o motor local; o teste do Desk Core liga AI_ENGINE=desk-core por conta própria.
process.env.AI_ENGINE = 'local';
