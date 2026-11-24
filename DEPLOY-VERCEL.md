# Subir a Integrar na Vercel (container)

A Vercel constrói o `Dockerfile` da raiz (preset **Container**, em beta). O container roda o site e o
worker juntos: as migrações são aplicadas na subida, o site atende as telas e o worker cuida do
WhatsApp, dos e-mails e das automações.

Dois pontos mudam em relação à sua máquina:

- **A Vercel desliga o container depois de 5 minutos sem requisição.** O `vercel.json` agenda uma
  chamada a `/api/health` a cada minuto para manter um no ar, porque o worker precisa dele vivo.
- **A Vercel pode subir várias cópias.** Cada cópia tem um worker, mas só uma trabalha por vez: a
  vez é disputada por uma trava no Postgres, então nenhuma mensagem é respondida duas vezes.

## 1. Banco de dados

No projeto da Vercel: **Storage → Create Database → Neon**. Use a `DATABASE_URL` que a integração
cria. O banco nasce vazio; as tabelas são criadas na primeira subida.

## 2. Projeto

1. **Add New → Project →** repositório da Integrar, branch `main`.
2. **Application Preset: Container** (a Vercel seleciona ao ver o `Dockerfile`).
3. Preencha as variáveis abaixo antes do primeiro deploy.

## 3. Variáveis de ambiente

Troque `SEU-DOMINIO` pelo domínio de produção do projeto na Vercel.

| Variável | Valor |
| --- | --- |
| `PORT` | `3005` (obrigatório: o padrão da Vercel é 80 e a imagem não roda como administrador) |
| `DATABASE_URL` | a URL do Neon |
| `DATABASE_SSL` | `true` |
| `APP_ORIGIN` | `https://SEU-DOMINIO` |
| `ACCESS_TOKEN_SECRET` | segredo gerado com o comando abaixo |
| `REFRESH_TOKEN_SECRET` | outro segredo, gerado do mesmo jeito |
| `SETUP_TOKEN` | código que a tela de cadastro inicial vai pedir |
| `AI_ENGINE` | `desk-core` |
| `DESK_CORE_URL` | endereço MCP do G4 Desk Core, terminando em `/mcp` |
| `DESK_CORE_API_KEY` | chave da empresa no Desk Core (`dc_...`), criada no painel dele |
| `DESK_CORE_TOOLS_SECRET` | segredo gerado com o comando abaixo |
| `DESK_CORE_WEBHOOK_SECRET` | outro segredo, gerado do mesmo jeito |
| `EVOLUTION_URL` | endereço do servidor de WhatsApp no Railway |
| `EVOLUTION_INSTANCE` | nome da instância criada para a clínica |
| `EVOLUTION_API_KEY` | chave da instância (não a chave global do servidor) |
| `WHATSAPP_WEBHOOK_BASE` | `https://SEU-DOMINIO` |

Opcionais: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS` e `MAIL_FROM` para os
e-mails; `OPENAI_API_KEY` ou `GEMINI_API_KEY` só se for usar o motor local (`AI_ENGINE=local`).

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

## 4. Conferir

```bash
curl https://SEU-DOMINIO/api/health
```

Resposta esperada: `{"status":"ok","database":"postgresql","application":"integrar"}`. Em
**Settings → Cron Jobs** deve constar `/api/health` a cada minuto. Nos logs devem aparecer as
migrações aplicadas e `Worker de IA iniciado`.

## 5. Primeiro acesso e ligações

1. Abra `https://SEU-DOMINIO/configuracao-inicial`, informe o `SETUP_TOKEN` e crie a clínica e o
   administrador. O banco online não traz nada da sua máquina.
2. No painel do Desk Core, crie a empresa e a chave de API; coloque a chave em `DESK_CORE_API_KEY`
   e faça um novo deploy.
3. Na Integrar, em **Integrações**, clique em **Sincronizar com o Desk Core**. Isso envia persona,
   filas, agentes, cenários e os endereços das ferramentas e do webhook.
4. No servidor de WhatsApp, crie a instância da clínica (`npm run empresa -- criar ...` no
   repositório dele), preencha as três variáveis `EVOLUTION_*` e faça um novo deploy.
5. Na Integrar, em **Integrações → WhatsApp**, conecte o número pelo QR code.

## 6. Limites para conhecer

- **Corpo da requisição até 4,5 MB.** É o limite da Vercel. O WhatsApp entrega anexos em base64 (um
  terço maior que o arquivo): um laudo em PDF de até cerca de 3 MB passa; acima disso o anexo não
  chega.
- **Só produção fica acordada.** Deploys de preview desligam depois de 30 s sem tráfego e não servem
  para testar o WhatsApp.
- **Custo:** a cobrança é por CPU ativa, e o worker consulta o banco o tempo todo; há consumo mesmo
  sem conversas.
- **Recurso em beta.** O preset Container ainda pode mudar. A mesma imagem roda em qualquer
  hospedagem de container (Railway, Fly, VPS), com as mesmas variáveis.
- **Site e worker separados:** em uma hospedagem com dois serviços, suba o site com
  `INLINE_WORKER=false` e o worker com `npm run worker`.
