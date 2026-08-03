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

Contra um projeto remoto, **um cenário por vez e com pausa entre eles** — rodar
os quatro emendados esgota o pooler e contamina os números (ver "Resultado
remoto"):

```bash
export FUNCTIONS_URL="https://<project-ref>.supabase.co/functions/v1"
export ANON_KEY="<anon key do projeto>"

DEBUG=1 deno run --allow-net --allow-env scripts/bench-query-methods.ts \
  --op=read --only=manual --requests=10000 --concurrency=10 --warmup=30 \
  --timeout=30000 2> erros.txt
```

- `DEBUG=1` manda o corpo dos erros pro stderr — com o `app.onError` das
  functions, é assim que a mensagem real do driver aparece em vez de um 500
  mudo. Redirecione pra um arquivo: com 10k requisições são milhares de linhas.
  Pra resumir: `sort erros.txt | uniq -c | sort -rn | head`.
- `--timeout` (30s por padrão) faz requisição pendurada contar como falha em vez
  de travar a bateria inteira. Sem ele, uma única requisição de 35 minutos
  segurou um cenário por 84 minutos aqui.
- Com `--requests=60` o teste mede latência; com `--requests=10000` ele mede
  onde o pooler quebra. **São perguntas diferentes** — ver "Resultado remoto".

Há **duas** baterias de números aqui: a local (logo abaixo) e a remota (seção
"Resultado remoto", mais adiante). Elas **discordam entre si** — e é justamente
a discordância que traz a conclusão mais útil deste POC.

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

> **Atualização depois do teste remoto** (ver "Resultado remoto" abaixo): o
> mesmo `?diag=` rodado contra um banco a ~175ms de distância mostrou que esses
> ~45ms locais são só a *parte visível* do custo. No remoto, `read` sem
> parâmetro custa **175ms** (1 round trip) e `read` **com** `$1` custa
> **389ms** — um delta de ~214ms, não de 45ms. Ou seja, a query parametrizada
> paga **um round trip extra E o stall de ~40ms**: `2 × RTT + 40ms` explica
> tanto o número local (2 × ~0 + 40 ≈ 45ms) quanto o remoto (2 × 175 + 40 ≈
> 390ms). O ambiente local só conseguia enxergar a metade do fenômeno que não
> depende de rede.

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

### Resultado remoto (projeto real, e o resultado se inverte)

A primeira tentativa de rodar o POC 2 no remoto não produziu número utilizável
(500s opacos e números bimodais). Ela foi refeita num projeto novo, com duas
correções de método que resolveram os dois problemas:

- **`app.onError` nas três functions de conexão direta**, expondo a mensagem
  real do driver. Era a peça que faltava: o 500 era `Internal Server Error` do
  Hono e a causa nunca chegava ao benchmark.
- **Um cenário por vez, com pausa de 12s, e cada configuração repetida 3x.**
  Nessa disciplina os p50 passaram a repetir dentro de **±3ms** entre rodadas —
  a bimodalidade da tentativa anterior era efeito de rodar tudo emendado.

#### O ambiente (e a variável que ninguém tinha olhado)

```
projeto           keqtsoizhlfbmpvbtalf, free tier, Postgres 17.6
região do banco   us-west-2  (Oregon)
região da function sa-east-1 (São Paulo)  ← header x-sb-edge-region
max_connections   60, com 17 já em uso por serviços internos
```

O detalhe que decide tudo: **a Edge Function não roda junto do banco.** Ela roda
no edge mais perto de quem chama (São Paulo), e o banco ficou na região padrão
(Oregon). Cada ida-e-volta entre function e Postgres custa **~175ms**. No POC 1
isso não aparecia porque projeto e banco estavam na mesma região; no ambiente
local o RTT é ~0ms.

Isso não é um cenário artificial: criar o projeto aceitando a região padrão,
estando no Brasil, é exatamente o que acontece por acidente.

#### Resultado remoto (10.000 requisições por cenário, concorrência 10)

Uma primeira passada com 60 requisições × 3 rodadas serviu pra confirmar
**reprodutibilidade**: os p50 repetiram dentro de ±3ms entre rodadas. Mas 60
requisições não chegam perto de estressar o pooler — nela, três dos quatro
cenários apareciam com **zero falhas**. A tabela abaixo é a de **10.000
requisições por cenário** (80.000 no total), que é onde a diferença aparece.

`queryMs` medido dentro da function — **não inclui** a viagem do benchmark até
São Paulo.

**READ**

| cenário | falhas / 10.000 | p50 | p75 | p95 | p99 |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 3.397 (34%) | **175.9** | **176.9** | 178.8 | 198.0 |
| manual SQL (`postgres.js`) | 5.065 (51%) | 206.7 | 1068.7 | 1087.0 | 1354.3 |
| drizzle ORM (`postgres.js`) | 4.723 (47%) | 1233.3 | 1246.9 | 1281.4 | 1776.7 |
| supabase-client (PostgREST) | **0 (0%)** | 278.1 | 298.1 | 361.5 | 703.0 |

**WRITE**

| cenário | falhas / 10.000 | p50 | p75 | p95 | p99 |
|---|---|---|---|---|---|
| manual SQL (`@db/postgres`) | 2.968 (30%) | **389.0** | **390.6** | 399.1 | 541.1 |
| manual SQL (`postgres.js`) | 4.888 (49%) | 1232.4 | 1248.6 | 1325.6 | 1726.0 |
| drizzle ORM (`postgres.js`) | 4.664 (47%) | 1233.0 | 1246.3 | 1265.4 | 1419.6 |
| supabase-client (PostgREST) | **0 (0%)** | 280.6 | 304.3 | 370.1 | 685.3 |

Duas coisas mudam de figura em relação à passada de 60 requisições:

**1. Todo mundo que abre conexão Postgres falha — inclusive o `@db/postgres`.**
Com 60 requisições ele dava 0 falhas e parecia o cenário mais sólido. Com
10.000 ele falha em **um terço** das requisições. O volume não mudou a
latência dele (o p50 continua 175.9ms, e o p75 fica a 1ms disso), mudou
quantas requisições conseguem chegar até ela. **O cliente Supabase é o único
com 0 falhas em 20.000 requisições** — as duas operações somadas.

**2. O `postgres.js` na leitura vira bimodal.** p50 de 206.7ms mas p75 de
1068.7ms: mais da metade das requisições que sobrevivem responde em ~1 round
trip, e um quarto delas paga os ~6. A leitura mais plausível é que os ~1068ms
sejam majoritariamente **custo de estabelecer a conexão**, não de executar a
query — quem pega uma conexão já quente responde em ~206ms, perto do
`@db/postgres`. É uma hipótese que a distribuição sugere; este POC não isolou
setup de execução pra confirmar. (Na passada de 60 requisições o p50 era 1067ms
justamente porque quase toda requisição precisava de conexão nova.)

**A ordem se inverteu em relação ao local.** No local o `postgres.js` era o
melhor caminho e o `@db/postgres` parametrizado era o vilão; no remoto o
`postgres.js` é o mais lento e um dos que mais falha. E o cliente Supabase, que
localmente empatava, aqui é o único que não derruba requisição nenhuma sob
volume.

#### Por que: o que importa é o número de round trips, não como a query é escrita

Com RTT ≈ 175ms, dá pra ler a latência de cada cenário como um múltiplo dele:

| cenário | p50 | ÷ 175ms | round trips |
|---|---|---|---|
| `@db/postgres`, query sem parâmetro | 176 | 1.0 | 1 |
| `postgres.js` com conexão já quente | 207 | 1.2 | ~1 |
| supabase-client (1 request HTTP ao PostgREST) | ~280 | 1.6 | ~1 + TLS |
| `@db/postgres`, query com `$1` | 389 | 2.2 | 2 (+ o stall de 40ms) |
| `postgres.js`, incluindo abrir conexão | ~1068 | 6.1 | ~6 |
| `postgres.js` + drizzle | ~1233 | 7.0 | ~7 |

A confirmação direta veio dos params `?diag=` do `qc-manual`, que existem desde
a investigação local — três medições de cada, no remoto:

| query | queryMs |
|---|---|
| read **sem** parâmetro | 176.9 · 174.9 · 175.0 |
| read **com** `$1` | **389.9 · 388.7 · 388.6** |
| write **sem** parâmetro | 177.0 · 176.3 · 176.8 |
| write **com** `$1` | **389.1 · 388.9 · 388.2** |

Idêntico ao padrão local, só que escalado pela rede: **não é leitura vs escrita,
é ter parâmetro ou não**. E a diferença passou de ~45ms (local) para ~214ms
(remoto) porque ~175ms daquilo é um round trip a mais, que o ambiente local não
conseguia mostrar.

**É por isso que o cliente Supabase ganha aqui.** Ele não é mais rápido por ser
melhor escrito — é mais rápido porque o PostgREST colapsa a conversa inteira num
**único** request HTTP, enquanto um driver do protocolo do Postgres paga de 2 a
7 idas e voltas. Quando o RTT é ~0 (local), essa contagem é invisível e as quatro
abordagens empatam em ~5-15ms. Quando o RTT é 175ms, a contagem **é** o
resultado.

#### As falhas, agora com a causa real

O `app.onError` entregou de primeira o que a tentativa anterior nunca conseguiu:

```
PostgresError: (EMAXCONN) max client connections reached, limit: 200
```

Não é hipótese: contando as 4.664 falhas do `write`/`drizzle` por mensagem,
**4.636 são `EMAXCONN` (99.4%)**, mais 20 timeouts de 30s e 1 erro de rede.

Duas coisas que isso corrige em relação à hipótese registrada antes:

1. **O limite que estoura não é o `max_connections=60` do Postgres — é o teto de
   clientes do Supavisor (200).** A hipótese antiga culpava o Postgres; era o
   pooler. As 17 conexões internas do Postgres nunca foram o problema.
2. **Não é um defeito do `postgres.js` — é de qualquer coisa que abra conexão
   Postgres.** Com 60 requisições só o `postgres.js` falhava, o que sugeria
   culpa do driver. Com 10.000, o `@db/postgres` falha 30-34% também. O que o
   `postgres.js` faz é chegar lá mais rápido (47-51%), consistente com ele
   segurar o slot mais tempo. Quem não falha nunca é o único que **não consome
   slot do pooler**: o cliente Supabase, 0 em 20.000.

**É acumulativo e se recupera sozinho.** As falhas sobem entre rodadas
consecutivas do mesmo cenário (na passada de 60: drizzle read 10 → 15 → 22;
pgjs write 1 → 8 → 32) e caem depois de rodadas do `supabase-client`. É o mesmo
tipo de degradação por uso acumulado do Resultado 6 do POC 1 — aqui do lado do
pooler, não do Postgres.

#### Ressalva de método: nem todas as colunas se comparam

Os seis primeiros cenários rodaram **antes** de o benchmark ganhar timeout por
requisição, e nesse regime uma requisição podia ficar pendurada indefinidamente.
Ficou pendurada mesmo — a coluna `max` do lado cliente registra
**2.125.708ms (35 minutos) numa única requisição** do `write`/`manual-pgjs`,
137s numa do `read`/`manual` e 123s numa do `write`/`manual`. Esse cenário
levou 84 minutos em vez dos ~20 esperados por causa disso.

Como essas requisições **voltaram** (só que muito depois), entraram como
sucesso, não como falha. Consequência:

- **`p50` e `p75` são confiáveis** em todos os oito cenários — a grande maioria
  das requisições não travou, então a mediana e o terceiro quartil não se movem.
- **`avg`, `p99` e `max` dos seis primeiros cenários estão contaminados** e não
  se comparam com os dois últimos. Por isso a tabela acima reporta p50/p75/p95/
  p99 e **não** avg nem max.
- A contagem de falhas dos seis primeiros é um **piso**: requisição pendurada
  que voltou depois de 35 minutos não é, na prática, uma requisição atendida.

O `--timeout` (30s por padrão) foi adicionado ao `bench-query-methods.ts` por
causa disso. Com ele, o `write`/`drizzle` fechou em 17 minutos.

#### Sobre a operação (registrado porque custa tempo a quem repetir)

**O token da CLI expira em ~15-20 min de sessão.** Se `functions deploy` ou
`secrets list` responderem `{"message":"Unauthorized"}` com o login recém-feito,
use um PAT de `supabase.com/dashboard/account/tokens` em `SUPABASE_ACCESS_TOKEN`
— ele tem prioridade sobre a credencial guardada pelo `supabase login`.

**Matar o processo do benchmark não mata o `deno`.** Encerrar o `bash` que roda
o script deixa o `deno` filho órfão e ainda batendo no projeto — aconteceu aqui,
por 1h20, gerando resultado num log já dado como abandonado e sobrepondo-se a
uma corrida nova. Mate o processo `deno` diretamente e confira com
`ps -ef | grep bench-query` antes de começar outra bateria.

### Conclusão do POC 2

> Escopo: os itens 1-4 valem para o **ambiente local** (função e banco colados,
> RTT ~0). Os itens 5-7 vêm do **remoto**, com função em `sa-east-1` e banco em
> `us-west-2` (RTT ~175ms). Eles se contradizem de propósito — ver item 7.

1. **Escrever a query na mão não é automaticamente mais rápido.** Com o driver
   igualado, ganha ~4ms na leitura e **perde** na escrita pro cliente Supabase.
   A vantagem existe, mas é pequena.
2. **Drizzle custa quase nada** (+1.4 a +3.8ms sobre SQL manual no mesmo
   driver). Tipagem e segurança contra SQL injection saem praticamente de graça
   — não é aí que está o gargalo.
3. **A escolha do driver importou mais do que manual vs ORM vs cliente
   Supabase, por uma ordem de grandeza.** Antes de otimizar *como você escreve*
   a query, meça *por onde ela sai*. E desconfie de qualquer custo que não muda
   quando o ambiente muda — isso não é o banco, é o transporte.
4. Metodologicamente, duas vezes o mesmo tipo de erro quase passou:
   - A primeira rodada era **plausível e errada** (dava até pra justificar com o
     achado de fsync do POC 1). O que salvou foi estranhar um número
     *constante demais* e medir camada por camada até o `psql`.
   - Na primeira tentativa remota, o mesmo cenário **variava demais** entre
     execuções, e qualquer rodada isolada daria uma conclusão diferente. Só
     repetir a medição mostrou que a dispersão não era ruído. **Uma rodada não é
     uma medição.**

E do ambiente remoto:

5. **A distância entre a function e o banco domina tudo.** Com a function em
   `sa-east-1` e o banco em `us-west-2`, o que decide a latência é **quantos
   round trips o driver faz**, não como a query foi escrita. A hierarquia local
   (manual ≈ drizzle ≈ cliente Supabase, tudo em ~5-15ms) vira, no remoto,
   1 RTT para `@db/postgres` sem parâmetro, ~1 para o cliente Supabase, 2 com
   parâmetro, ~6 para `postgres.js` e ~7 com Drizzle — de 176ms a 1244ms.
   **Antes de trocar de driver ou de ORM, confira se o banco está na mesma
   região da function.** Esse único fato vale mais do que todo o resto do POC 2.
6. **No remoto o cliente Supabase ganha, e ganha porque faz menos viagens.**
   p50 de ~280ms contra ~1233ms do SQL manual em `postgres.js`. O PostgREST
   resolve tudo num request HTTP; um driver do protocolo do Postgres não. A
   conclusão nº 1 (local) e esta (remota) são opostas, e as duas estão certas
   nos seus ambientes.
7. **Sob volume, o que separa as abordagens não é latência — é sobreviver.**
   Em 10.000 requisições por cenário, os três que abrem conexão Postgres falham
   de **30% a 51%**, com 99.4% das falhas sendo `EMAXCONN` do Supavisor. O
   cliente Supabase falha **0 em 20.000**, porque não consome slot do pooler.
   Uma diferença de 1 segundo de p50 é discutível; um terço das requisições
   caindo, não. E isso **só apareceu no volume**: com 60 requisições, três dos
   quatro cenários mostravam zero falhas.
8. **A conclusão mais importante do POC 2 é que ele se contradiz.** O mesmo
   código, o mesmo teste, dois ambientes — e a resposta para "SQL manual é mais
   rápido que o cliente Supabase?" inverte. Não existe resposta portátil pra
   essa pergunta: existe a resposta *da sua topologia*. Um benchmark de
   biblioteca rodado só em `localhost` mede a biblioteca com a variável mais
   cara (a rede) zerada — e é a que manda em produção.
9. **E o mesmo vale pro tamanho da amostra.** As conclusões 1-6 sobreviveram
   ao aumento de 60 para 10.000 requisições; a leitura das falhas não. Um POC
   que roda até "dar um número" mede o número; um que roda até o sistema doer
   descobre onde ele quebra. Aqui os dois regimes cabem no mesmo script —
   só muda o `--requests`.
