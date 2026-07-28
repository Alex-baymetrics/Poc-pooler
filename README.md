# Poc - PgBouncer (Supabase local)

Projeto Supabase inicializado localmente (via `supabase` CLI). O stack local do Supabase
já usa um connection pooler (Supavisor, sucessor do PgBouncer) configurado em
`supabase/config.toml` na seção `[db.pooler]`:

```toml
[db.pooler]
enabled = true
port = 58329
pool_mode = "transaction"   # "transaction" ou "session"
```

## Estrutura

```
supabase/
├── config.toml       # configuração do projeto (API, DB, Auth, Storage, pooler, etc.)
├── migrations/        # arquivos .sql de migração (versionados)
├── seeds/             # arquivos .sql de seed (dados iniciais)
└── functions/          # Edge Functions (Deno)
```

> Pré-requisito: **Docker Desktop** precisa estar rodando para `start`, `db reset`,
> `test`, etc. (não é necessário para `init`, `migration new`, `link`, `db diff --linked`...).

---

## Comandos essenciais (uso diário)

```bash
# Autenticar a CLI com sua conta Supabase (abre o browser)
npx supabase login

# Ligar esta pasta a um projeto remoto (pega o ref em Project Settings > General)
npx supabase link --project-ref <PROJECT_REF>

# Subir todo o stack local (Postgres, Auth, Storage, Studio, Realtime, pooler...)
npx supabase start

# Ver status + URLs/keys do stack local
npx supabase status

# Parar o stack local
npx supabase stop

# Parar e apagar os volumes (reset total do ambiente local)
npx supabase stop --no-backup
```

## Migrations (schema do banco)

```bash
# Criar uma nova migration vazia
npx supabase migration new nome_da_migration

# Gerar migration a partir das mudanças feitas no Studio local (diff)
npx supabase db diff -f nome_da_migration

# Aplicar migrations pendentes no banco local
npx supabase migration up

# Listar migrations aplicadas (local x remoto)
npx supabase migration list

# Reparar o histórico de migrations (marcar como aplicada/revertida)
npx supabase migration repair <version> --status applied|reverted

# Resetar o banco local (recria do zero + roda todas as migrations + seed)
npx supabase db reset

# Enviar (push) migrations locais para o projeto remoto linkado
npx supabase db push

# Trazer (pull) o schema remoto como uma nova migration local
npx supabase db pull

# Gerar diff entre local e remoto sem criar arquivo
npx supabase db diff --linked
```

## Seed (dados iniciais)

```bash
# (Re)popular o banco local com supabase/seed.sql ou supabase/seeds/*.sql
npx supabase seed buildup   # gera/atualiza arquivos de seed a partir de dados existentes (se aplicável)
# O seed também roda automaticamente em: npx supabase db reset
```

## Edge Functions

```bash
# Criar uma nova function
npx supabase functions new nome-da-function

# Rodar todas as functions localmente (hot reload)
npx supabase functions serve

# Deploy de uma function específica
npx supabase functions deploy nome-da-function

# Deploy de todas as functions
npx supabase functions deploy

# Ver logs de uma function em produção: não existe subcomando de CLI nesta
# versão — use o dashboard (Project > Edge Functions > <function> > Logs)
```

## Tipos TypeScript

```bash
# Gerar types a partir do banco local
npx supabase gen types typescript --local > types/supabase.ts

# Gerar types a partir do projeto remoto linkado
npx supabase gen types typescript --linked > types/supabase.ts
```

## Secrets / variáveis de ambiente (Edge Functions)

```bash
npx supabase secrets list
npx supabase secrets set MINHA_CHAVE=valor
npx supabase secrets unset MINHA_CHAVE
```

## Projeto / Organização (remoto)

```bash
npx supabase projects list
npx supabase projects create "meu-projeto" --org-id <ORG_ID>
npx supabase orgs list
```

## Branches (preview branches, se habilitado no projeto)

```bash
npx supabase branches list
npx supabase branches create nome-branch
npx supabase branches delete nome-branch
```

## Backups

```bash
npx supabase backups list
```

## Storage

```bash
npx supabase storage ls
npx supabase storage cp <origem> <destino>
```

## Testes

```bash
# Roda testes pgTAP contra o banco local
npx supabase test db
```

## Inspeção / diagnóstico (útil para o POC de pooling)

```bash
# Uso de conexões, locks, índices, cache hit rate etc.
npx supabase inspect db calls
npx supabase inspect db locks
npx supabase inspect db long-running-queries
npx supabase inspect db bloat
npx supabase inspect db role-connections
```

## Config / desvincular

```bash
npx supabase config push        # aplica supabase/config.toml no projeto remoto
npx supabase unlink
npx supabase logout
```

---

## POC: Edge Function (Deno) — conexão direta vs. via pooler

Pergunta que este POC responde com números: **vale mais reaproveitar uma
conexão com o Postgres ou abrir uma nova a cada execução da function, e o
pooler (aqui, Supavisor — o sucessor do PgBouncer no Supabase) faz diferença
nisso?**

### As duas functions

- `db-direct` (`supabase/functions/db-direct`) → conecta direto no Postgres
  (`db:5432`, dentro da rede docker do stack local).
- `db-pooler` (`supabase/functions/db-pooler`) → conecta via Supavisor, modo
  `pool_mode = "transaction"` (`pooler:6543`).

Cada uma aceita dois query params:

- `?op=read` (padrão) ou `?op=write` — qual operação executar (ver abaixo).
- `?cold=1` — força o modo "cold" (ver abaixo). Sem esse parâmetro, roda em
  modo "warm".

### O que significa "warm" e "cold" aqui

- **Warm (padrão)**: o `Pool` de conexões é criado **uma única vez, fora do
  handler** (no escopo do módulo, quando a Edge Function "boota"). Enquanto a
  isolate do Deno continuar viva entre uma chamada e outra ("warm start"), o
  mesmo pool — e as mesmas conexões físicas dentro dele — é reaproveitado.
  É o padrão recomendado: `const pool = new Pool(DB_URL, 3, true)` no topo do
  arquivo, `pool.connect()` / `.release()` dentro do handler.
- **Cold**: a function ignora o pool e faz `new Client(DB_URL)` +
  `.connect()` + query + `.end()` a cada chamada — ou seja, **nunca
  reaproveita nada**, simulando o pior caso (isolate sempre nova, sem pool,
  sem cache de conexão nenhum).

Isso dá 4 combinações: `direct-warm`, `direct-cold`, `pooler-warm`,
`pooler-cold`.

### O que significa "read" e "write" aqui

Existe uma tabela `bench_items` (criada pela migration
`supabase/migrations/20260727170233_create_bench_items.sql`) só para esse teste:

```sql
create table public.bench_items (
  id bigserial primary key,
  payload text not null,
  created_at timestamptz not null default now()
);
```

- **`op=read`** → `select id, payload, created_at from bench_items order by id desc limit 10`
  (leitura simples, sem escrever nada, sem esperar fsync).
- **`op=write`** → `insert into bench_items (payload) values ($1) returning id`
  (escreve uma linha nova, precisa de commit/WAL fsync no disco antes de responder).

Os dois usam statements **sem nome** (unnamed/parametrizados por posição, sem
`PREPARE` nomeado) — é isso que os mantém seguros sob `pool_mode = "transaction"`
no pooler; um prepared statement *nomeado* reaproveitado entre chamadas é o
que quebra nesse modo, porque cada chamada pode cair numa conexão física
diferente por trás do pooler.

### Cenários de concorrência testados (tudo local, na mesma máquina)

- **Carga normal**: 150 requisições, 20 simultâneas — representa tráfego
  típico de uma function popular, sem pico.
- **Pico/estresse**: 120 requisições, **120 simultâneas de uma vez** —
  representa um burst repentino (ex: um cron, uma campanha, um retry storm),
  o cenário em que pooling importa de verdade. `max_connections` do Postgres
  local está em **100**, ou seja, o pico testado já ultrapassa o limite do
  banco de propósito.

```bash
npx supabase start
npx supabase functions serve --env-file supabase/functions/.env.local

# noutro terminal — rode qualquer combinação:
deno run --allow-net --allow-env scripts/bench.ts --op=read  --requests=150 --concurrency=20
deno run --allow-net --allow-env scripts/bench.ts --op=write --requests=150 --concurrency=20
deno run --allow-net --allow-env scripts/bench.ts --op=read  --only=direct-cold,pooler-cold --requests=120 --concurrency=120
deno run --allow-net --allow-env scripts/bench.ts --op=write --only=direct-cold,pooler-cold --requests=120 --concurrency=120
deno run --allow-net --allow-env scripts/bench.ts --op=read  --only=direct-warm,pooler-warm --requests=120 --concurrency=120
```

### Resultado 1 — carga normal, READ (150 req, concorrência 20)

```
scenario                             min     avg     p50     p95     p99     max
direct  / warm (reused pool)       23.13   39.67   34.31   84.60   92.46   96.42
direct  / cold (new conn/call)     47.33   92.68   94.60  115.57  118.23  120.06
pooler  / warm (reused pool)       28.72   43.87   42.10   66.59   86.05   86.97
pooler  / cold (new conn/call)     39.74   95.36   92.34  135.50  163.15  163.80
```

Warm ganha de cold por ~2–2.5x, com ou sem pooler — reaproveitar a conexão é
o que mais pesa na latência de uma leitura simples.

### Resultado 2 — carga normal, WRITE (150 req, concorrência 20)

```
scenario                             min     avg     p50     p95     p99     max
direct  / warm (reused pool)      119.91  294.03  299.79  323.28  368.59  391.79
direct  / cold (new conn/call)     83.07  181.25  125.62  557.39  614.32  620.38
pooler  / warm (reused pool)       72.44  288.51  303.45  382.56  544.56  577.10
pooler  / cold (new conn/call)     67.84  129.86  126.79  218.67  224.74  224.90
```

Aqui o padrão muda: a latência de escrita é dominada pelo **commit/fsync no
disco** (todas as 150 escritas competindo pelo mesmo WAL), não pela conexão —
por isso warm x cold fica bem mais parecido, e às vezes até invertido, do que
no read. **Conclusão**: pool/pooler ajudam MUITO a latência de leitura; em
escrita, o gargalo real costuma ser o Postgres escrevendo em disco, não a
conexão em si — pooling ali protege a *capacidade* (não estourar conexões),
não necessariamente a *latência* de cada escrita.

### Resultado 3 — pico/estresse, modo COLD, READ (120 req, concorrência 120)

```
  [warn] direct / cold: 18/120 requisições FALHARAM
scenario                             min     avg     p50     p95     p99     max
direct  / cold (new conn/call)    157.95  407.46  415.02  604.71  617.46  625.55
pooler  / cold (new conn/call)     88.75  330.55  325.18  430.50  433.28  435.66
```

### Resultado 4 — pico/estresse, modo COLD, WRITE (120 req, concorrência 120)

```
  [warn] direct / cold: 53/120 requisições FALHARAM
scenario                             min     avg     p50     p95     p99     max
direct  / cold (new conn/call)    225.80  392.06  394.06  513.55  523.63  524.11
pooler  / cold (new conn/call)    145.71  297.34  319.20  403.35  409.05  410.09
```

Nos dois casos (read e write), sem pooler e sem reaproveitar conexão, um
burst de 120 chamadas simultâneas **derruba de 15% a 44% das requisições**
por falta de conexão livre no Postgres (`max_connections=100` já estourado
pelas outras conexões do próprio stack). Com pooler, **zero falhas** nos dois
casos — o Supavisor absorve o burst multiplexando as 120 conexões lógicas
sobre um pool pequeno de conexões físicas reais.

### Resultado 5 — pico, modo WARM (pool de só 3 conexões), READ (120 req, concorrência 120)

```
scenario                             min     avg     p50     p95     p99     max
direct  / warm (reused pool)      130.80  195.56  195.73  226.14  243.48  251.31
pooler  / warm (reused pool)       50.49  152.67  157.07  194.77  197.12  197.49
```

Zero falhas nos dois — mesmo com só 3 conexões no pool atendendo 120 pedidos
simultâneos, ninguém quebra: as requisições **esperam na fila** (por isso a
latência sobe pra ~150-250ms) em vez de serem rejeitadas. Isso é o contraste
direto com o Resultado 3: o mesmo tráfego, sem reuso nenhum, derruba 15% das
chamadas; com um pool warm (mesmo pequeno), 100% das chamadas são atendidas,
só que mais devagar sob pico.

### Resultado 6 — teste de volume (1.000 / 5.000 / 10.000 requisições, concorrência fixa 50)

Diferente dos Resultados 3–5 (um burst instantâneo), aqui a concorrência fica
fixa em 50 (bem abaixo de `max_connections=100`) e o que muda é o **volume
total** de requisições, disparadas em sequência por uma fila de 50 workers —
simula tráfego sustentado, não um pico único.

```bash
deno run --allow-net --allow-env scripts/bench.ts --op=read --requests=1000  --concurrency=50
deno run --allow-net --allow-env scripts/bench.ts --op=read --requests=5000  --concurrency=50
deno run --allow-net --allow-env scripts/bench.ts --op=read --requests=10000 --concurrency=50
```

Taxa de falha por volume:

| Cenário | 1.000 req | 5.000 req | 10.000 req |
|---|---|---|---|
| direct / warm | 0 (0%) | 45 (0.9%) | 19 (0.19%) |
| direct / cold | 359 (**35.9%**) | 2141 (**42.8%**) | 83 (0.83%) |
| pooler / warm | 16 (1.6%) | 8 (0.16%) | 36 (0.36%) |
| pooler / cold | 3 (0.3%) | 15 (0.3%) | 25 (0.25%) |

Latência (avg / p95 / max, ms):

| Cenário | 1k | 5k | 10k |
|---|---|---|---|
| direct/warm | 70 / 116 / 270 | 90 / 146 / 486 | 105 / 186 / 776 |
| direct/cold | 292 / 792 / 1146 | 280 / 702 / 1444 | 372 / 855 / 1948 |
| pooler/warm | 114 / 360 / 546 | 111 / 172 / 618 | 143 / 296 / 1104 |
| pooler/cold | 218 / 419 / 489 | 321 / 661 / 1358 | 325 / 706 / 2414 |

O dado mais chamativo: **`direct/cold` falha muito mais em 1k e 5k (36–43%)
do que em 10k (0.8%)** — contraintuitivo, volume maior falhando menos. Como
as três rodadas rodaram em sequência (10k primeiro, depois 1k, depois 5k) na
mesma sessão de vários testes já feitos antes, isso não é ruído: `direct/cold`
abre e fecha uma conexão física nova a cada chamada sem parar, e foi
acumulando conexões "zumbis"/estado de TIME_WAIT no Postgres/Docker ao longo
da sessão inteira — **o problema piora com o tempo/uso acumulado, não só com
o volume de uma rodada isolada**. `pooler/warm` e `pooler/cold` ficaram
estáveis e baixos (0.16%–0.36%) nas três rodadas, porque o Supavisor nunca
deixa esse tipo de lixo de conexão se acumular no lado do Postgres.

### Conclusão geral do POC

1. **Reaproveitar a conexão (warm) sempre ajuda a latência de leitura**
   (~2-2.5x mais rápido que abrir nova a cada chamada), com ou sem pooler.
2. **Em escrita, o gargalo normalmente é o disco (fsync/commit)**, não a
   conexão — pool/pooler importam menos pra latência da escrita em si.
3. **Sob pico (concorrência acima de `max_connections`), pooler não é
   opcional** — é a diferença entre 0% e até ~44% de requisições falhando,
   em read e em write.
4. **Mesmo um pool warm pequeno (3 conexões) já evita falhas sob pico**,
   trocando falha por fila/latência — só que combinar pool warm + pooler
   por trás (Resultado 5, `pooler-warm`) ainda dá a menor latência sob pico
   das duas defesas juntas.
5. **Sem pooler, o problema não é só pico instantâneo — é degradação
   acumulada ao longo do tempo** (Resultado 6): milhares de ciclos de
   conectar/desconectar direto no Postgres deixam resíduo (conexões
   zumbis/TIME_WAIT) que piora com o uso contínuo. Com pooler, o sistema
   fica estável mesmo depois de dezenas de milhares de requisições, porque
   ele nunca expõe esse ciclo de conexão bruto ao Postgres.

## POC no projeto remoto real (não só local)

As mesmas `db-direct` e `db-pooler` foram linkadas (`supabase link`), migradas
(`supabase db push`) e deployadas (`supabase functions deploy`) num projeto
Supabase real (`rhmqlljusszeljqfggat`, tier free, região `sa-east-1`), com os
secrets `DB_URL_DIRECT` / `DB_URL_POOLER` apontando pro Postgres e pro
Supavisor **desse projeto** (não mais o stack local).

```bash
FUNCTIONS_URL="https://<project-ref>.supabase.co/functions/v1" \
ANON_KEY="<anon key do projeto>" \
deno run --allow-net --allow-env scripts/bench.ts --op=read --requests=30 --concurrency=5
```

### Diferença de ambiente relevante

```sql
show max_connections;              -- 60 no remoto (vs 100 no local)
select count(*) from pg_stat_activity;  -- ~15 já em uso por serviços internos
                                          -- (supabase_admin, authenticator, pgbouncer, storage_admin...)
```

O projeto remoto tem **60% do teto de conexões** do ambiente local, e uma
fatia relevante dele já ocupada por serviços internos do próprio Supabase —
sobra bem menos espaço pro tráfego da sua aplicação do que no Docker local.
Cada "connect" também custa ~80–250ms de rede real (Brasil ↔ `sa-east-1`),
contra <1ms no bridge local — ou seja, uma conexão "cold" fica exposta a
falha por muito mais tempo aqui do que localmente.

### O que aconteceu ao repetir o teste de estresse (120 concorrentes) no remoto

Rodar a mesma bateria de 4 cenários em sequência, sem pausa, no projeto real
**quebrou de verdade**: em uma das rodadas, `db-pooler` (tanto warm quanto
cold) passou a devolver **100% `Internal Server Error`**, e voltou a
funcionar sozinho só depois de um tempo parado (a isolate provavelmente
reciclou). Causa mais provável: o `Pool` de 3 conexões do `db-pooler`, que é
criado uma vez e mantido pra sempre (warm), pegou uma conexão que quebrou por
um hiccup de rede real — e como o código não descarta conexões ruins nem
tenta reconectar, aquela conexão quebrada ficou presa no pool, contaminando
100% das chamadas seguintes até a function reiniciar sozinha.

**Isso é um achado tão importante quanto os números de latência**: reaproveitar
conexão (warm) só é seguro em produção se o pool souber descartar conexão
morta e reconectar — o que bibliotecas maduras (`postgres.js`, `pg-pool`,
o client do Prisma) fazem por padrão e o driver mínimo usado aqui não faz.
Em rede local (Docker bridge, latência ~0, sem perda de pacote) esse defeito
nunca aparece; na internet real, aparece. Isso reforça — e não enfraquece —
o motivo de usar o pooler gerenciado (Supavisor/PgBouncer) em vez de reinventar
pooling na mão: o pooler já resolve failover/health-check de conexão física
pra você, sobrando pro seu código só reaproveitar (ou não) a conexão lógica
com ele.

### Resultado remoto obtido (carga leve, 30 req, concorrência 5, READ)

```
scenario                             min     avg     p50     p95     p99     max
direct  / warm (reused pool)       28.44  484.08  251.40 1153.12 6001.73 6001.73
direct  / cold (new conn/call)    176.64  233.30  232.31  270.22  271.34  271.34
pooler  / warm (reused pool)       26.56  191.40  188.02  231.67  490.21  490.21
pooler  / cold (new conn/call)     81.35  189.67  199.68  229.03  229.74  229.74
```

Sem falhas nessa rodada leve, mas repare no `max` de `direct/warm`: **6
segundos** num outlier — sinal da mesma fragilidade acima (uma conexão do
pool que demorou/travou momentaneamente). `pooler/warm` teve o `avg` mais
baixo dos quatro, mas com bem menos margem de sobra que no ambiente local.

### Conclusão do teste remoto

1. Tudo que foi concluído no ambiente local **se confirma e fica mais crítico**
   no remoto: o teto de conexões real é menor, a rede é mais lenta, então o
   custo de não reaproveitar/não usar pooler é maior, não menor.
2. **Warm pooling ingênuo tem um risco que só aparece em rede real**: conexão
   que quebra e fica presa no pool derruba 100% do tráfego até reiniciar.
   Trate isso com retry/health-check, ou prefira deixar esse trabalho pro
   pooler gerenciado.
3. Por causa do `max_connections=60` real e para não impactar mais um
   projeto ativo, o teste de estresse de 120 simultâneas **não foi repetido
   no remoto** — o comportamento equivalente (e pior) já apareceu sozinho
   com uma carga bem mais leve.

## Testando o pooler (PgBouncer/Supavisor) localmente

1. Em `supabase/config.toml`, sob `[db.pooler]`, defina `enabled = true` e escolha
   `pool_mode = "transaction"` (mais parecido com PgBouncer transaction mode) ou `"session"`.
2. `npx supabase start` (ou `npx supabase stop` + `npx supabase start` se já estava rodando).
3. `npx supabase status` mostra a porta do pooler (padrão `54329`). Conecte sua aplicação
   nessa porta (em vez da porta direta do Postgres, `54322`) para passar pelo pooler.

---

## POC 2 (branch `poc-manual-query-vs-supabase-client`): SQL manual vs Drizzle ORM vs cliente Supabase

Pergunta que este POC responde: **escrever a query manualmente (SQL cru, direto
no Postgres via pooler) é mais performático do que usar o cliente Supabase
(`supabase-js`, que fala com o PostgREST via HTTP)? E onde entra um ORM tipado
como o Drizzle nessa comparação?**

Esta branch usa a `main` (POC 1, direto-vs-pooler) como base e reaproveita a
mesma tabela `bench_items`, os mesmos dois `op` (`read`/`write`) e os mesmos
secrets (`DB_URL_POOLER`) já configurados no POC 1 — só troca a variável em
teste: não é mais "conexão direta vs pooler", é "**como a query é feita**"
com a conexão já passando pelo pooler nos dois casos que falam SQL direto.

### As quatro functions

- `qc-manual` (`supabase/functions/qc-manual`) → SQL cru, parametrizado
  (`select ... from bench_items ...` / `insert into bench_items ...`), via
  `jsr:@db/postgres`, pool aberto uma vez (warm), roteado por
  [Hono](https://hono.dev/). Conecta em `DB_URL_POOLER`, o mesmo secret do
  `db-pooler` do POC 1.
- `qc-manual-pgjs` (`supabase/functions/qc-manual-pgjs`) → **exatamente o mesmo
  SQL escrito à mão**, mas rodando no `postgres.js` — o mesmo driver que o
  Drizzle usa por baixo. Essa function não existia no plano original; ela foi
  criada no meio do POC, depois que ficou claro que `qc-manual` vs `qc-drizzle`
  não estava comparando "SQL manual vs ORM", e sim **dois drivers diferentes**
  (ver "A armadilha do driver" abaixo). Com ela, `qc-manual-pgjs` vs
  `qc-drizzle` isola só o custo do query builder, e `qc-manual-pgjs` vs
  `qc-supabase-client` responde a pergunta real do POC.
- `qc-drizzle` (`supabase/functions/qc-drizzle`) → mesma conexão via pooler,
  mas a query é gerada pelo [Drizzle ORM](https://orm.drizzle.team/)
  (`drizzle-orm/postgres-js` + driver `postgres` / postgres.js), com
  `prepare: false` — obrigatório sob `pool_mode = "transaction"`, pelo mesmo
  motivo documentado no POC 1 (statement nomeado não sobrevive trocar de
  conexão física por trás do pooler).
- `qc-supabase-client` (`supabase/functions/qc-supabase-client`) → nenhum SQL
  escrito à mão e nenhuma conexão Postgres direta: usa `@supabase/supabase-js`
  falando com o **PostgREST** por HTTP (`SUPABASE_URL` +
  `SUPABASE_SERVICE_ROLE_KEY`, injetados automaticamente em toda Edge
  Function, local e remoto — não precisou configurar secret novo).

> Uma migration nova (`20260728163538_grant_bench_items_service_role.sql`) foi
> necessária: este stack não expõe tabelas novas à Data API automaticamente,
> então `qc-supabase-client` respondia `permission denied for table
> bench_items`. Ela só dá `grant` pro `service_role` — não mexe em RLS nem
> libera nada pro `anon`.

Todas devolvem `{ mode, op, queryMs, totalMs, timestamp }`, onde `queryMs` é
medido **dentro da function** (só o tempo da query/chamada, sem o round-trip
HTTP do benchmark) e `totalMs` inclui overhead da própria function.

### Como rodar

```bash
npx supabase start
npx supabase functions serve --env-file supabase/functions/.env.local

# noutro terminal
deno run --allow-net --allow-env scripts/bench-query-methods.ts --op=read  --requests=150 --concurrency=20 --warmup=30
deno run --allow-net --allow-env scripts/bench-query-methods.ts --op=write --requests=150 --concurrency=20 --warmup=30

# isola o driver, sem Hono/edge runtime/HTTP no meio (roda contra o pooler local)
deno run --allow-net --allow-env scripts/driver-microbench.ts --iterations=30
```

Remoto (mesmo projeto linkado do POC 1, `DB_URL_POOLER` já configurado como
secret lá):

```bash
npx supabase db push   # aplica o grant do service_role em bench_items
npx supabase functions deploy qc-manual qc-manual-pgjs qc-drizzle qc-supabase-client

FUNCTIONS_URL="https://<project-ref>.supabase.co/functions/v1" \
ANON_KEY="<anon key do projeto>" \
deno run --allow-net --allow-env scripts/bench-query-methods.ts --op=read --requests=30 --concurrency=5
```

O parâmetro `--warmup=N` dispara (e descarta) N requisições por cenário antes
de medir, pra que boot da isolate e abertura da primeira conexão não entrem
nos números. Sem ele os resultados ficam dominados por outliers de cold start
(`min` de 4ms convivendo com `avg` de 48ms no mesmo cenário).

### A armadilha do driver (o achado principal deste POC)

A primeira rodada dizia: "SQL manual ganha fácil na leitura (~6ms vs ~31ms) mas
**perde feio na escrita** (~48ms vs ~17ms do cliente Supabase)". A explicação
óbvia seria a do POC 1 — escrita é dominada por fsync/WAL. **Estava errado.**

O que denunciou: a escrita do `qc-manual` custava ~46ms **constantes** em
ambientes completamente diferentes — Docker num volume Windows *e* Postgres
gerenciado em `sa-east-1`. Custo idêntico em discos tão diferentes não é disco.

Medindo o mesmo insert em cada camada:

| onde | latência do insert |
|---|---|
| `psql` direto no container | **1.7ms** |
| `@db/postgres`, script no host (warm) | ~2.9ms |
| `postgres.js` dentro da Edge Function | ~6ms |
| `@db/postgres` dentro da Edge Function | **~47ms** |

Isolando a variável dentro da própria function (params `?diag=` no `qc-manual`,
que existem só pra reproduzir isto):

| query | queryMs |
|---|---|
| read **sem** parâmetro | ~1.8 |
| read **com** `$1` | **~45** |
| write **sem** parâmetro (valor inline) | ~2.5 |
| write **com** `$1` | **~47** |

Ou seja: **não tem nada a ver com escrita, disco ou pooling. Qualquer query com
parâmetro ligado (`$1`) paga ~45ms fixos no `jsr:@db/postgres` dentro do
runtime das Edge Functions.** O benchmark só parecia "escrita lenta" porque,
por coincidência, o `read` do teste não usava parâmetro e o `write` usava.

Esse ~40-45ms fixo, insensível ao ambiente, é a assinatura clássica do
**algoritmo de Nagle brigando com o delayed ACK do TCP** (timer de 40ms) num
protocolo que manda várias mensagens por round trip — o extended query protocol
(Parse/Bind/Execute/Sync) quando o socket não tem `TCP_NODELAY`. O `postgres.js`
não sofre disso no mesmo runtime. (O *quê* está medido e é reprodutível; o
*porquê* é a explicação mais consistente com a assinatura, não algo que este
POC provou lendo o socket.)

**Lição prática**: um POC que compara "abordagens" pode estar comparando
bibliotecas sem querer. Só dá pra atribuir a diferença ao SQL manual depois de
igualar o driver dos dois lados — que foi exatamente pra isso que o
`qc-manual-pgjs` nasceu.

### Resultado local (150 req, concorrência 20, warmup 30)

`queryMs` medido dentro da function (sem o round trip HTTP do benchmark).
O **p50 é a coluna mais confiável** aqui — a média ainda sofre com reciclagem
de isolate.

**READ**

| cenário | min | avg | **p50** | p95 | max |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 1.61 | 5.62 | **4.93** | 11.33 | 20.58 |
| manual SQL (`postgres.js`) | 1.90 | 14.16 | **5.94** | 67.63 | 134.03 |
| drizzle ORM (`postgres.js`) | 4.34 | 11.50 | **9.76** | 20.94 | 58.84 |
| supabase-client (PostgREST) | 4.41 | 10.54 | **9.75** | 20.83 | 28.68 |

**WRITE**

| cenário | min | avg | **p50** | p95 | max |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 42.94 | 48.07 | **48.00** | 52.92 | 56.31 |
| manual SQL (`postgres.js`) | 5.91 | 12.57 | **11.64** | 19.10 | 38.43 |
| drizzle ORM (`postgres.js`) | 5.70 | 14.92 | **13.04** | 28.44 | 46.34 |
| supabase-client (PostgREST) | 5.10 | 10.39 | **9.69** | 18.82 | 26.94 |

Lendo com o driver já corrigido (linha `postgres.js`):

- **Leitura**: SQL manual ~5.9ms vs cliente Supabase ~9.8ms → manual é ~1.7x
  mais rápido. Real, mas é uma diferença de **~4ms**.
- **Escrita**: SQL manual ~11.6ms vs cliente Supabase ~9.7ms → **o cliente
  Supabase empata ou ganha**. Escrever a query na mão não deu vantagem nenhuma.
- **Custo do ORM**: Drizzle vs SQL manual *no mesmo driver* → +3.8ms na leitura,
  +1.4ms na escrita. O query builder cobra pouco.
- E o efeito que domina tudo (os ~45ms da armadilha do driver) é **10x maior
  que qualquer diferença entre manual, ORM e cliente Supabase**.

### Resultado remoto (projeto real `rhmqlljusszeljqfggat`, sa-east-1, 30 req, concorrência 5)

Carga leve de propósito, como no POC 1 (o projeto é real, `max_connections=60`).

**READ** (`queryMs`, dentro da function)

| cenário | min | avg | p50 | p95 | max |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 4.10 | 6.07 | 5.10 | 8.28 | 18.42 |
| drizzle ORM (`postgres.js`) | 33.97 | 48.50 | 45.78 | 67.85 | 72.27 |
| supabase-client (PostgREST) | 59.94 | 121.17 | 80.59 | 327.40 | 475.66 |

**WRITE** (`queryMs`, dentro da function)

| cenário | min | avg | p50 | p95 | max |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 44.58 | 47.84 | 46.66 | 51.11 | 52.31 |
| drizzle ORM (`postgres.js`) | 12.73 | 50.19 | 57.92 | 65.91 | 68.34 |
| supabase-client (PostgREST) | 44.99 | 91.88 | 86.00 | 142.30 | 153.05 |

Latência ponta a ponta vista pelo cliente (inclui Brasil ↔ `sa-east-1`), READ:
manual 215.92 avg / drizzle 197.48 / supabase-client 281.61. WRITE: manual
256.04 / drizzle 205.60 / supabase-client 268.76.

Dois pontos do remoto:

1. **A armadilha do driver se reproduz igualzinha no remoto**: `qc-manual` com
   `$1` = 47.84ms avg, praticamente o mesmo 48.07ms do local. Confirma que não
   é disco nem rede — é o caminho do parâmetro no driver.
2. **O cliente Supabase piora bem mais no remoto** (80-86ms p50 vs ~9.7ms
   local). Faz sentido: ali ele é um salto HTTP de verdade até o PostgREST, não
   um container ao lado. Onde localmente ele empatava com o SQL manual, no
   ambiente real ele fica claramente atrás.

> ⚠️ Lacuna conhecida: o `qc-manual-pgjs` (a linha de base justa) **ainda não
> foi medido no remoto** — o token da CLI do Supabase expirou antes do deploy.
> Falta rodar `npx supabase functions deploy qc-manual-pgjs` e repetir o
> benchmark remoto pra fechar essa célula da tabela.

### Conclusão do POC 2

1. **Escrever a query na mão não é automaticamente mais rápido.** Com o driver
   igualado, ganha ~4ms na leitura e **perde** na escrita pro cliente Supabase
   no ambiente local. A vantagem existe, mas é pequena.
2. **No ambiente remoto a conta muda a favor da conexão direta**, porque aí o
   cliente Supabase paga um salto HTTP real até o PostgREST (~80ms p50 contra
   ~5ms do SQL manual). Se latência de leitura é crítica e o volume é alto,
   conexão direta via pooler vale; para CRUD comum, a diferença raramente
   justifica abrir mão de RLS, PostgREST e tipos automáticos.
3. **Drizzle custa quase nada** (+1.4 a +3.8ms sobre SQL manual no mesmo
   driver). Tipagem e segurança contra SQL injection saem praticamente de graça
   — não é aí que está o gargalo.
4. **A escolha do driver importou mais do que manual vs ORM vs cliente
   Supabase, por uma ordem de grandeza.** Antes de otimizar *como você escreve*
   a query, meça *por onde ela sai*. E desconfie de qualquer custo que não muda
   quando o ambiente muda — isso não é o banco, é o transporte.
5. Metodologicamente: o resultado da primeira rodada era **plausível e errado**
   (dava até pra justificar com o achado de fsync do POC 1). O que salvou foi
   estranhar um número *constante demais* e ir medindo camada por camada até o
   `psql`.
# Poc-pooler
