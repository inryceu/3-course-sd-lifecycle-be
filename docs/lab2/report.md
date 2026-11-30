# Лабораторна робота №2. Архітектура програмного забезпечення — BoardSync

> **Версія 2, 30.11.2026: оновлено за зауваженнями викладача.**
> Діаграму компонентів (розділ 3) перемальовано за нормами UML для діаграм компонентів, без акторів. Діаграму класів (розділ 4) перемальовано так, щоб вона точно відповідала сигнатурам коду. Розділ 2 описує взаємодію модулів такою, як її реалізовано. Діаграми поведінки 03–06 (розділ 5) також перемальовано за поточним кодом і перевірено скриптом.

**Проєкт:** BoardSync — kanban-дошка з двосторонньою синхронізацією з Jira.
**Команда:** Павло (PM, модуль дошок і карток), Едвард (модуль Jira-синхронізації), Денис (модуль автентифікації), Кирило (real-time модуль і DevOps).
**Вихідні дані:** специфікація вимог (лаб. №1, FR-01…FR-13 і нефункціональні вимоги), backend-репозиторій `3-course-sd-lifecycle-be`, frontend-репозиторій `3-course-sd-lifecycle-fe`.
**Шляхи до файлів** у звіті подано відносно кореня backend-репозиторію, якщо не зазначено інше.

---

## 1. Архітектурний підхід та його обґрунтування

### 1.1. Розглянуті варіанти

| Критерій | Моноліт без внутрішніх меж | **Модульний моноліт** | Мікросервіси | SOA |
| --- | --- | --- | --- | --- |
| Команда з 4 fullstack-розробників, кожен відповідає за свій модуль | Межі відповідальності розмиваються, модулі заважають один одному | Один деплой, межі модулів перевіряє лінтер | Окремий пайплайн, деплой і моніторинг для кожного сервісу | Потрібні сервісні контракти та шина (ESB) |
| Тісно пов'язані дані (картка ↔ Jira-issue ↔ коментар) | Одна транзакція, але з будь-якого місця | Одна БД і одна транзакція, кожен модуль працює лише зі своїми таблицями | Розподілені дані, eventual consistency, складна обробка конфліктів FR-13 | Ті самі проблеми, що й у мікросервісів |
| НФВ: API ≤ 300 мс (p95) | Виклики в пам'яті | Виклики в пам'яті | Мережевий виклик між сервісами на кожен міжмодульний запит | Те саме, плюс шина |
| НФВ: доступність 99.5 % | Мало рухомих частин | Мало рухомих частин | Більше точок відмови | Більше точок відмови |
| НФВ: до 500 одночасних користувачів | Достатньо одного процесу | Достатньо одного процесу (див. 1.4) | Надлишково для такого навантаження | Надлишково |
| Інфраструктура з лаб. №1 (2 репозиторії, 2 CI/CD-пайплайни) | Відповідає | Відповідає: один backend-контейнер | Потрібні N пайплайнів, service discovery, API gateway | Потрібен інтеграційний шар |
| Подальше виділення сервісу | Дороге: залежності переплетені | Можливе по межі модуля (найімовірніше `jira-sync`) | — | — |

**Обрано модульний моноліт.** Це монолітна архітектура (один процес і один деплой), у якій модулі відокремлено правилами, що перевіряються автоматично. Мікросервіси та SOA відкинуто: вони додають мережеві виклики, розподілені дані й операційні витрати, яких не вимагає жодна з НФВ проєкту. Моноліт без меж відкинуто, бо четверо розробників паралельно працюють у різних модулях, і без меж модулі почали б заважати один одному.

### 1.2. Що означає «модульний моноліт» у коді проєкту

- **Один процес.** Застосунок створюється один раз у `src/main.ts`, і всі модулі підключено в одному кореневому модулі `src/app.module.ts`: `EventBusModule`, `OutboxModule`, `AuthModule`, `BoardsModule`, `JiraSyncModule`, `RealtimeModule`, `HealthModule`. Backend збирається в один Docker-образ, а стек описано в `docker-compose.yml`, `docker-compose.prod.yml` та `docker-compose.full.yml`.
- **Одна база даних PostgreSQL.** Для застосунку й TypeORM CLI є одне визначення `DataSource` (`src/config/database-config.ts`). Сутності реєструє модуль-власник через `TypeOrmModule.forFeature`, а `synchronize` вимкнено. Схема змінюється лише міграціями (`src/database/migrations`).
- **Структура модуля:** `domain` / `application` / `infrastructure` / `presentation`. Публічний API модуля — лише файл `index.ts` (наприклад, `src/modules/auth/index.ts`, `src/modules/boards/index.ts`). Правила описано в `docs/architecture/module-structure.md`.
- **Напрям залежностей без циклів:** `auth` не залежить від жодного модуля; `boards` → `auth`; `jira-sync` → `auth`, `boards`; `realtime` → `auth`, `common/events`, `common/ports`.
- **Спільне ядро** `src/common` не залежить від жодного модуля. До нього входять `BaseEntity`, шина подій `common/events`, порт `BOARD_ACCESS` у `common/ports` і транзакційна черга `common/outbox`.
- **Заборони:** глибокий імпорт в інший модуль (зокрема його сутностей і репозиторіїв), імпорт у неправильному напрямку та `forwardRef()`. Між модулями немає зовнішніх ключів: посилання між ними — це звичайні uuid-колонки. Відповідні FK видалено міграцією `src/database/migrations/1791053289431-ModularRestructure.ts`.
- **Автоматична перевірка меж.** Правила задано у `eslint-boundaries.js`, тому `pnpm lint` (і CI) падає на будь-якому порушенні. Тест `src/architecture/module-boundaries.spec.ts` перевіряє самі правила на прикладах файлів. Він проганяє й реальне дерево `src` і падає, якщо з правил прибрати шаблон, тобто перевірка не порожня.

### 1.3. Зв'язок підходу з нефункціональними вимогами

| НФВ зі специфікації | Як її забезпечує архітектура | Де в коді / доказ |
| --- | --- | --- |
| API ≤ 300 мс (p95) | Модулі викликають один одного в пам'яті, без мережі. Усі дані лежать в одній БД | `src/app.module.ts`; навантажувальні тести — `docs/testing/load-test.md` (див. 1.4) |
| Синхронізація з Jira ≤ 5 с (FR-06, FR-07) | Намір зберігається в черзі outbox у тій самій транзакції, що й переміщення. Після commit воркер прокидається одразу (`kick`), не чекаючи опитування | `src/modules/boards/application/cards.service.ts`, `src/modules/jira-sync/application/jira-status-sync.listener.ts`; `docs/testing/jira-sync-latency-report.md`: move→stub — медіана 186 мс, максимум 218 мс; webhook→БД — максимум 103 мс (заглушка Jira, без реальної мережі) |
| Якщо зв'язок із Jira API втрачено, зміни мають ставати в чергу й синхронізуватися протягом 1 хв після відновлення | Таблиця `sync_outbox`, повтори з backoff і jitter. Типові значення: затримка 1 с…45 с (`OUTBOX_BASE_DELAY_MS`, `OUTBOX_MAX_DELAY_MS`), опитування кожні 5 с. Рядок, що не пройшов за 24 год, стає dead letter, і адміністратори отримують сповіщення `jira.sync.failed` | `src/common/outbox/outbox-backoff.ts`, `src/config/validation.schema.ts`, `src/modules/jira-sync/application/jira-outbox-dead-letter.listener.ts` |
| Доступність 99.5 % | Мало рухомих частин: один процес, одна БД, nginx. Є перевірки стану `/api/v1/health/ready` і `/health/alive` для healthcheck у compose | `src/modules/health`, `docker-compose.prod.yml` |
| Безпека: JWT ≤ 1 год | `JwtAuthGuard` зареєстровано як глобальний `APP_GUARD`. `JWT_EXPIRES_IN` ≤ 1h перевіряється під час старту | `src/modules/auth/auth.module.ts`, `src/config/validation.schema.ts` |
| Безпека: OAuth 2.0 (3LO), токени в зашифрованому вигляді | OAuth реалізує лише модуль `jira-sync`. Токени шифруються AES-256-GCM | `src/modules/jira-sync/application/jira-oauth.service.ts`, `src/modules/jira-sync/infrastructure/aes-gcm-token-cipher.ts` |
| Безпека: HTTPS/TLS 1.2+ | TLS завершується на nginx (`ssl_protocols TLSv1.2 TLSv1.3`) | `nginx/conf.d/boardsync.conf` |
| Безпека: bcrypt, cost ≥ 10 | `BCRYPT_ROUNDS` від 10 до 15 | `src/modules/auth/application/password-hasher.ts`, `src/config/validation.schema.ts` |
| Масштабованість: 500 одночасних користувачів | Достатньо одного процесу та вертикального масштабування (див. 1.4) | `docs/testing/load-test.md` |
| Щоденне резервне копіювання БД | Сервіс `backup` (pg_dump щодоби) поза backend-процесом | `docker-compose.prod.yml`, `docs/runbooks/db-restore.md` |

### 1.4. Обмеження обраного підходу

- **Одна точка відмови.** Якщо процес backend падає, недоступні всі модулі. Це прийнятно для НФВ 99.5 %, але не дає змоги перезапускати модулі окремо.
- **Шина подій працює в пам'яті і не гарантує доставку.** Тому подію не використано для запису в Jira: зовнішній запис іде через outbox у БД (розділ 2.3).
- **Горизонтальне масштабування на кілька реплік ще не підготовлено повністю.** Кімнати Socket.IO живуть у пам'яті процесу, а адаптера для спільних кімнат немає: `src/modules/realtime/presentation/realtime-io.adapter.ts` налаштовує лише CORS. Outbox уже розрахований на кілька воркерів: рядки захоплюються з `locked_by` / `locked_at` (`src/common/outbox/infrastructure/persistence/sync-outbox.entity.ts`).
- **Результат навантажувального тесту** (`docs/testing/load-test.md`, 29.11, один ноутбук, генератор навантаження на тому самому хості). При 250 VU p95 типових запитів склав 50 мс (поріг пройдено). При 500 VU p95 склав 465 мс (поріг 300 мс **не** пройдено). Тест 500 WebSocket-з'єднань із утриманням 5 хв пройдено. Цифри є нижньою межею для окремого сервера, тому НФВ «500 користувачів без деградації» для REST поки не підтверджено.

---

## 2. Взаємодія між модулями (як реалізовано)

Модулі взаємодіють двома способами: прямим викликом через експортований порт і подією для розсилки (fan-out). Зовнішній запис у Jira виконується через транзакційну чергу outbox.

### 2.1. Порти (фасади) через DI-токени NestJS

Модуль-споживач не імпортує класи іншого модуля. Він інжектить символьний токен, а модуль-постачальник реєструє реалізацію через `{ provide: TOKEN, useExisting: … }` (для `EVENT_PUBLISHER` — `useClass`).

| Токен (інтерфейс) | Оголошено | Реалізує | Споживачі | Методи |
| --- | --- | --- | --- | --- |
| `AUTH_FACADE` (`AuthFacade`) | `src/modules/auth/application/auth-facade.port.ts` | `AuthFacadeService` (`src/modules/auth/auth.module.ts`) | `boards` (`members.service.ts`), `jira-sync` (`jira-comment-sync.service.ts`), `realtime` (`realtime.gateway.ts`) | `getUserById`, `getUserByEmail`, `verifyToken` |
| `BOARDS_FACADE` (`BoardsFacade`) | `src/modules/boards/application/boards-facade.port.ts` | `BoardsFacadeService` (`src/modules/boards/boards.module.ts`) | Лише `jira-sync` (OAuth, імпорт, вебхук, конфлікти, outbox-обробники) | `getMemberRole`, `getBoardSummary`, `setJiraProjectKey`, `upsertCardFromExternal`, `moveCardFromExternal`, `notifyBoardAdmins`, `notifyUser`, `markCommentSynced` |
| `BOARD_ACCESS` (`BoardAccess`) | `src/common/ports/board-access.port.ts` | `BoardAccessService`, глобальний `BoardAccessModule` (`src/modules/boards/board-access.module.ts`) | `realtime` (перевірка `board:join`) | `canView` |
| `EVENT_PUBLISHER` (`EventPublisher`) | `src/common/events/event-publisher.port.ts` | `EventEmitterPublisher` (`src/common/events/event-bus.module.ts`, глобальний) | Лише сервіси модуля `boards` | `publish` |
| `OutboxService`, `OutboxWorker`, `OutboxHandlerRegistry` | `src/common/outbox` (глобальний `OutboxModule`) | Спільне ядро | `boards` (`enqueue` у транзакції), `jira-sync` (реєстрація обробників, `kick`, `onDeadLettered`) | — |

Порт `BOARD_ACCESS` винесено в `common/ports`, бо модуль `realtime` має перевіряти членство на дошці, але не може залежати від `boards`. Залежність спрямовано на порт, а не на модуль.

Окрім міжмодульних, є внутрішні порти модулів, які відокремлюють зовнішні адаптери: `TOKEN_CIPHER`, `ATLASSIAN_OAUTH`, `JIRA_GATEWAY` (`src/modules/jira-sync/jira-sync.module.ts`) і `DATABASE_PROBE` (`src/modules/health/health.module.ts`).

### 2.2. Внутрішня шина подій

Реалізація — `@nestjs/event-emitter`, обгорнутий у `EventEmitterPublisher` (`src/common/events/event-emitter.publisher.ts`). Правила, закріплені в коді та в `docs/architecture/module-structure.md`:

- подія потрібна лише для розсилки («щось змінилось»); якщо потрібен результат, модуль викликає порт;
- подія публікується **після** commit, а не всередині транзакції;
- `publish` ніколи не відхиляється: кожен слухач виконується окремо (`Promise.allSettled`), помилку слухача записує лог;
- конверт події (`src/common/events/domain-events.ts`) містить `type`, `boardId`, необов'язковий `actorId`, `origin: 'user' | 'jira'`, `occurredAt` і `payload`.

**Типи подій:** 7 публічних (`DOMAIN_EVENT_TYPES`, передаються клієнтам через WebSocket, контракт — `docs/api/ws-events.md`) і 2 внутрішні (`INTERNAL_EVENT_TYPES`, клієнтам не надсилаються).

| Подія | Вид | Публікує (модуль `boards`) | Підписники |
| --- | --- | --- | --- |
| `card.created` | публічна | `cards.service.ts` (зокрема з `origin: 'jira'` в `upsertFromExternal`) | `realtime`: `board-events.listener.ts` |
| `card.updated` | публічна | `cards.service.ts`, `labels.service.ts` | `realtime` |
| `card.moved` | публічна | `cards.service.ts` (`move` з `origin: 'user'`; `upsertFromExternal`, `moveFromExternal` з `origin: 'jira'`) | `realtime`; `jira-sync`: `jira-status-sync.listener.ts` (лише `origin: 'user'`) |
| `card.commented` | публічна | `comments.service.ts` | `realtime`; `jira-sync`: `jira-comment-sync.listener.ts` (лише `origin: 'user'`) |
| `board.updated` | публічна | `boards.service.ts`, `columns.service.ts`, `cards.service.ts`, `labels.service.ts`, `comments.service.ts`, `members.service.ts` | `realtime` |
| `notification.created` | публічна | `notifications.service.ts`, `deadline-reminders.service.ts` | `realtime` (персональна кімната `user:{userId}`) |
| `member.removed` | публічна | `members.service.ts` | `realtime` (виводить сокети користувача з кімнати дошки) |
| `board.deleted` | внутрішня | `boards.service.ts` | `jira-sync`: `jira-data-cleanup.service.ts` |
| `card.deleted` | внутрішня | `cards.service.ts` | `jira-sync`: `jira-data-cleanup.service.ts` |

Отже, **публікує лише модуль `boards`**. Модуль `jira-sync` подій не публікує. Зміни, що надходять із Jira, він передає через `BOARDS_FACADE` (`upsertCardFromExternal`, `moveCardFromExternal`), і вже `boards` публікує подію з `origin: 'jira'`. Через шину слухають два модулі: `realtime` (7 публічних подій) і `jira-sync` (`card.moved`, `card.commented`, `board.deleted`, `card.deleted`). Ознака `origin` запобігає петлі синхронізації: слухачі `jira-sync` ігнорують `origin: 'jira'`.

### 2.3. Outbox для запису в Jira

Шина в пам'яті не гарантує доставку, тому запис у Jira не виконується в обробнику події:

1. `CardsService.move` (`src/modules/boards/application/cards.service.ts`) записує рядок `TRANSITION_ISSUE` через `OutboxService.enqueue(manager, …)` **у тій самій транзакції**, що й переміщення. Так відбувається, коли картку пов'язано з issue і змінилась колонка. `CommentsService.create` (`src/modules/boards/application/comments.service.ts`) так само записує рядок `ADD_COMMENT`.
2. Після commit `boards` публікує `card.moved` або `card.commented`. Слухачі `JiraStatusSyncListener` і `JiraCommentSyncListener` не містять логіки Jira, вони лише викликають `OutboxWorker.kick()`.
3. `OutboxWorker` (`src/common/outbox/outbox.worker.ts`) захоплює рядок і викликає обробник, зареєстрований у `OutboxHandlerRegistry`: `JiraStatusSyncOutboxHandler` (`src/modules/jira-sync/application/jira-status-sync-outbox.handler.ts`) або обробник `ADD_COMMENT` у `JiraCommentSyncService` (`src/modules/jira-sync/application/jira-comment-sync.service.ts`). На кожну спробу відведено 5 с (`OUTBOX_TIME_BUDGET_MS`, `src/common/outbox/outbox.constants.ts`).
4. Помилка, яку можна повторити, веде до повтору з backoff (`src/common/outbox/outbox-backoff.ts`). Постійна помилка або вичерпаний ліміт веде до dead letter і сповіщення `jira.sync.failed` (`jira-outbox-dead-letter.listener.ts`). Адміністратор може повернути рядки в чергу через `POST /api/v1/jira/sync/outbox/{outboxId}/requeue` або `POST /api/v1/jira/sync/outbox/requeue-dead` (`src/modules/jira-sync/presentation/jira-outbox.controller.ts`).

Модуль `common/outbox` нічого не знає про Jira і не імпортує жодного модуля. Від нього залежать і `boards`, і `jira-sync`, але не один від одного.

### 2.4. Зовнішні інтерфейси

| Інтерфейс | Протокол / шлях | Опис |
| --- | --- | --- |
| REST API | HTTPS, префікс `/api/v1` (`src/app.setup.ts`) | `docs/api/openapi.yaml` |
| Real-time | Socket.IO v4, namespace `/realtime`, шлях `/socket.io/` | `docs/api/ws-events.md` |
| Reverse proxy | nginx: `location /api/v1/`, `/socket.io/`, `/` | `nginx/conf.d/boardsync.conf` |
| Jira REST API v3 | `https://api.atlassian.com/ex/jira/{cloudId}/rest/api/3/…` | `src/modules/jira-sync/infrastructure/jira-gateway.http-client.ts` |
| Atlassian OAuth 2.0 (3LO) | `https://auth.atlassian.com/authorize`, `/oauth/token`, `api.atlassian.com/oauth/token/accessible-resources` | `src/modules/jira-sync/infrastructure/atlassian-oauth.http-client.ts` |
| Jira webhook (вхідний) | `POST /api/v1/jira/webhook`, `@Public()`, підпис HMAC `X-Hub-Signature: sha256=…` або JWT в `Authorization` | `src/modules/jira-sync/presentation/jira-webhook.controller.ts`, `jira-webhook-authenticity.service.ts` |

---

## 3. Високорівнева архітектура: діаграма компонентів

![Діаграма компонентів BoardSync](../image/01-component.png)

*Рисунок 1. Діаграма компонентів. Джерело: `docs/declarative/01-component.puml`.*

### 3.1. Що показано

- **Компоненти поза backend:** `BoardSync Frontend (React SPA)`, `nginx (reverse proxy)`, `Jira Cloud` «external», `Atlassian OAuth 2.0` «external», `PostgreSQL` «database».
- **Backend як композитний компонент «subsystem»** з чотирма портами:
  - `http` — надає `REST API /api/v1` і `WS /realtime`, які потребує nginx;
  - `jira` — потребує `Jira REST API v3`;
  - `oauth` — потребує `OAuth /oauth/token`;
  - `db` — потребує `SQL`.
- **Внутрішні компоненти:** Auth, Boards, Jira-Sync, Realtime (модулі команди), Health, Event Bus, Outbox, TypeORM DataSource.
- **Інтерфейси між внутрішніми компонентами** мають назви токенів і класів з коду:
  - Auth надає `AuthFacade [AUTH_FACADE]`, його потребують Boards, Jira-Sync і Realtime;
  - Boards надає `BoardsFacade [BOARDS_FACADE]` (потребує Jira-Sync) і `BoardAccess [BOARD_ACCESS]` (потребує Realtime);
  - Event Bus надає `EventPublisher [EVENT_PUBLISHER]`, його потребує лише Boards;
  - Realtime і Jira-Sync надають «event»-інтерфейси, які потребує Event Bus;
  - Outbox надає `OutboxService` (потребують Boards і Jira-Sync) та `OutboxWorker, HandlerRegistry` (потребує Jira-Sync), а потребує `OutboxHandler`, який надає Jira-Sync;
  - TypeORM DataSource надає `Repository<T>, DataSource`.
- **Зовнішні зв'язки:**
  - SPA потребує `HTTPS /api/v1/*` і `WSS /socket.io/` від nginx, а також `OAuth /authorize` від Atlassian (перенаправлення браузера);
  - Jira Cloud потребує `HTTPS /api/v1/*`, бо саме Jira викликає вебхук `POST /api/v1/jira/webhook`.
- **Колір компонента** вказує, хто з команди за нього відповідає (див. легенду).

Розгортання (контейнери, вузли) на цій діаграмі свідомо не показано, бо це предмет діаграми розгортання.

### 3.2. Використана нотація (UML 2.5)

| Елемент | Позначення | Значення в діаграмі |
| --- | --- | --- |
| Компонент | Прямокутник із піктограмою компонента | Модуль NestJS або зовнішня система |
| Наданий інтерфейс (provided) | «Куля» (lollipop) | Компонент реалізує інтерфейс (наприклад, `BoardsFacadeService` реалізує `BOARDS_FACADE`) |
| Потрібний інтерфейс (required) | «Гніздо» (socket) | Компонент інжектить токен або викликає протокол |
| З'єднувач збирання (assembly) | Гніздо, що охоплює кулю того самого інтерфейсу | Споживач і постачальник з'єднані через інтерфейс |
| Порт | Квадрат на межі «subsystem» | Точка взаємодії підсистеми із зовнішнім світом |
| З'єднувач делегування (delegation) | Стрілка між портом і внутрішнім компонентом | Порт `http` делегує REST/WS контролерам модулів; Jira-Sync виходить назовні через порти `jira`/`oauth`; TypeORM DataSource — через порт `db` |
| Стереотипи | «subsystem», «component», «external», «database», «event» | Вид компонента або інтерфейсу |
| `[TOKEN]` у назві інтерфейсу | — | DI-токен NestJS, за яким інжектиться інтерфейс |

### 3.3. Що змінено після зауважень

Зміни в нотації (норми UML для діаграм компонентів):

1. Прибрано актори та `cloud` (були в першій редакції, коміт `3c69058`) і фігури `package`, `database` (редакція в `main`, `cdf7ec4`), які не є компонентами. Усі елементи тепер компоненти зі стереотипами.
2. Backend замість `package` став композитним компонентом «subsystem» з портами `http`, `jira`, `oauth`, `db` і з'єднувачами делегування.
3. Довільні пунктирні стрілки залежностей замінено наданими й потрібними інтерфейсами (куля/гніздо) та з'єднувачами збирання.
4. Інтерфейси названо за токенами й класами з коду: `AUTH_FACADE`, `BOARDS_FACADE`, `BOARD_ACCESS`, `EVENT_PUBLISHER`, `OutboxService`, `OutboxWorker`/`OutboxHandlerRegistry`, `OutboxHandler`, `Repository<T>`/`DataSource`.
5. Події змодельовано за реальною схемою:
   - Event Bus надає `EventPublisher`, і його потребує лише Boards — єдиний видавець;
   - підписники (Realtime, Jira-Sync) надають «event»-інтерфейси, які потребує шина, бо шина сама викликає обробники `@OnEvent`.
6. Виправлено напрям вебхука: Backend надає `POST /api/v1/jira/webhook` (через nginx), а Jira Cloud його потребує.
7. Додано компоненти, яких бракувало: nginx, Atlassian OAuth, Health, Outbox, TypeORM DataSource.

Попередня діаграма також неправильно описувала архітектуру. Виправлено такі змістові помилки:

- **Було:** Jira-Sync публікує події. **У коді:** він подій не публікує (розділ 2.2).
- **Було:** шина потрібна лише для Realtime. **У коді:** Jira-Sync теж слухає `card.moved`, `card.commented`, `board.deleted`, `card.deleted`.
- **Було:** шина передає лише `card.moved`. **У коді:** 7 публічних і 2 внутрішні типи подій (`src/common/events/domain-events.ts`).
- **Було:** модулі з'єднано прямою ін'єкцією сервісів. **У коді:** зв'язки йдуть через експортовані токени (розділ 2.1).

### 3.4. Обґрунтування вибору діаграми

Діаграма компонентів відповідає пункту 2 порядку виконання: на ній показано клієнтський інтерфейс, API, базу даних, сторонні сервіси й інтерфейси між модулями з протоколами. Вона пов'язана з НФВ так:

- **безпека** — TLS завершується на nginx, JWT перевіряється глобальним guard у модулі Auth, OAuth-токени є лише в Jira-Sync;
- **надійність** — запис у Jira проходить через Outbox;
- **продуктивність** — міжмодульні інтерфейси викликаються в межах одного процесу;
- **супроводжуваність** — модулі з'єднуються лише через вузькі інтерфейси, що відповідає зонам відповідальності команди.

---

## 4. Деталізоване проєктування: діаграма класів (модуль Boards & Cards)

![Діаграма класів доменної моделі Boards & Cards](../image/02-class.png)

*Рисунок 2. Діаграма класів. Джерело: `docs/declarative/02-class.puml`.*

### 4.1. Що показано

На діаграмі показано TypeORM-сутності, на яких тримається основна бізнес-логіка дошок і карток, разом із доменними типами. Діаграму побудовано з 10 файлів:

- `src/common/entities/base.entity.ts` — абстрактний `BaseEntity` (`id`, `createdAt`, `updatedAt`);
- `src/modules/auth/infrastructure/persistence/user.entity.ts` — `UserEntity`;
- `src/modules/boards/domain/board-role.ts`:
  - enum `BoardRole` і `ColumnType`;
  - функції `roleCanEdit`, `roleCanManage`;
  - константи `MIN_COLUMNS`, `DEFAULT_COLUMNS` (показано як «utility» `board-role`);
- `src/modules/boards/infrastructure/persistence/*.entity.ts` — `BoardEntity`, `BoardColumnEntity`, `CardEntity`, `LabelEntity`, `CommentEntity`, `BoardMembershipEntity`, `NotificationEntity` і union-тип `NotificationType`.

Поведінку сутностей показано такою, якою вона є в коді:

- `CardEntity.moveTo(target: { id: string; boardId: string }, position: number): void` — переміщення лише в межах тієї самої дошки, з перевіркою позиції;
- `CommentEntity.markSynced(): void`;
- `BoardMembershipEntity.canEdit(): boolean` і `canManage(): boolean`, які викликають функції `board-role`.

Сутності модуля `jira-sync` (`src/modules/jira-sync/infrastructure/persistence`) на цю діаграму не входять.

### 4.2. Відповідність TypeScript → UML

| У коді TypeScript / TypeORM | На діаграмі |
| --- | --- |
| `@Entity('cards') class CardEntity` | `class CardEntity <<Entity("cards")>>` |
| `abstract class BaseEntity`, `extends BaseEntity` | Абстрактний клас, узагальнення (`<|--`) |
| Властивість без модифікатора / `private` / `protected` | `+` / `-` / `#` |
| `readonly`, `const`, `get` без `set` | `{readOnly}`; аксесор позначено `<<get>>` (`BoardMembershipEntity.invitedAt`) |
| `name?: T` | `name? : T` |
| `string \| null` | Записано як у коді: `string \| null` |
| `enum BoardRole { ADMIN = 'ADMIN', … }` | «enumeration» з літералами та значеннями `ADMIN = "ADMIN"` |
| `type NotificationType = 'deadline.reminder' \| …` | «enumeration» з приміткою «TS union type» |
| Функції й константи рівня модуля (`board-role.ts`) | «utility» `board-role` зі `{static}` членами |
| `@ManyToOne(..., { onDelete: 'CASCADE' })` + NOT NULL FK | Композиція (◆) з ролями й кратностями: Board–Column, Board–Membership, Board–Label, Column–Card, Card–Comment |
| `@ManyToMany` + `@JoinTable({ name: 'card_labels' })` | Асоціація `0..*`–`0..*` зі стереотипом `<<@JoinTable>>` card_labels |
| uuid-колонка без TypeORM-зв'язку і без FK (`userId`, `assigneeId`, `authorId`, `recipientId`, `CardEntity.boardId`, `NotificationEntity.boardId`) | Залежність `..>` зі стереотипом «id-ref» і кратністю на боці посилання |
| Тип поля — enum або union; виклик функції модуля | Залежність «use» / «call» |

Кратність `0..*` для `BoardEntity.columns` відповідає зв'язку `@OneToMany`. Мінімум у 3 колонки — це бізнес-правило: константа `MIN_COLUMNS = 3` у `board-role.ts`, яку перевіряє `columns.service.ts`. Тому на діаграмі воно не виражене кратністю.

### 4.3. Як забезпечено точну відповідність коду

Діаграму не малювали вручну, її **згенеровано з коду й перевірено автоматично**. Для цього використано три скрипти з каталогу [`docs/lab2/tools/class-diagram/`](tools/class-diagram/) разом із протоколами запуску (`out/verify-output.txt`, `out/old-diagram-diff.txt`). Перевірку запускає команда `node docs/lab2/tools/class-diagram/verify.js` з кореня репозиторію.

1. **`extract.js`** читає 10 вихідних файлів через TypeScript compiler API (program + type checker, TypeScript 5.9.3). Він витягує:
   - класи, абстрактність, наслідування;
   - декоратори `@Entity`, `@ManyToOne`, `@OneToMany`, `@ManyToMany`, `@JoinTable` та параметри `onDelete`, `nullable`;
   - властивості, методи й аксесори з модифікаторами та оголошеними типами;
   - enum зі значеннями, union-типи, функції й константи модуля;
   - uuid-посилання без зв'язку.
2. **`gen.js`** будує `02-class.puml` лише з отриманого JSON. Від себе він додає тільки розмітку: пакети, розташування, легенду.
3. **`verify.js`** незалежно розбирає `.puml`, будує канонічні твердження для коду й для діаграми й порівнює їх по одному. Код завершення 0 буває лише при нульовій кількості розбіжностей.

Результат перевірки поточної діаграми:

```
compiler diagnostics in sources: 0
compared statements (code side): 119 = classifier:13, package:13, attr:52, inherit:8, op:6, literal:11, link:16
parsed statements (diagram side): 119
TOTAL DIFFERENCES: 0
RESULT: PASS — diagram matches the code exactly (zero differences).
```

Діаграма першої версії, перевірена тим самим скриптом (зі зіставленням старих назв класів новим), дала **134 розбіжності**.

### 4.4. Що змінено після зауважень

Нижче 134 розбіжності попередньої діаграми згруповано за видом.

- **Назви, стереотипи й пакети (26).**
  - `User`, `Board`, `Column`, `Card`, `Label`, `Comment`, `BoardMembership` перейменовано на `UserEntity`, `BoardEntity`, `BoardColumnEntity`, `CardEntity`, `LabelEntity`, `CommentEntity`, `BoardMembershipEntity`.
  - Стереотип `<<entity>>` замінено на `<<Entity("таблиця")>>`.
  - Один пакет `boards-cards` замінено на `common`, `auth`, `boards::domain` і `boards::infrastructure/persistence`, як у дереві `src`.
  - Додано класифікатори, яких бракувало: `BaseEntity`, `NotificationEntity`, `NotificationType`, «utility» `board-role`.
- **Атрибути (52).**
  - `id` і `createdAt` перенесено з кожного класу в успадкований `BaseEntity` (`id`, `createdAt`, `updatedAt`).
  - Додано FK-поля й навігаційні властивості, яких бракувало: `boardId`, `columnId`, `cardId`, `userId`, `authorId`, `assigneeId`, `columns`, `cards`, `labels`, `comments`, `memberships`, `board`, `column`, `card`.
  - Додано атрибути `CardEntity.position`, `CardEntity.reminderSentAt`, `BoardEntity.description` та всі атрибути `NotificationEntity`.
  - Типи `UUID`, `int`, `string?` замінено на `string`, `number`, `string | null`.
  - `passwordHash` у коді публічний (`+`), а не `-`.
  - `invitedAt` — це get-аксесор `{readOnly}`.
- **Операції (11).**
  - Вилучено 7 методів, яких у коді немає: `comparePassword`, `addColumn`, `inviteMember`, `addCard`, `reorder`, `assign`, `addLabel`. Відповідну логіку виконують сервіси модуля, а не сутності.
  - Виправлено сигнатуру `moveTo`: було `moveTo(column: Column)`, у коді `moveTo(target: { id: string; boardId: string }, position: number): void`.
  - Додано `canManage()`, `roleCanEdit(role)`, `roleCanManage(role)`.
- **Літерали (11).** Enum-и в коді рядкові, тому показано значення (`ADMIN = "ADMIN"` тощо). Додано 4 літерали union-типу `NotificationType`: `deadline.reminder`, `jira.conflict`, `board.invited`, `jira.sync.failed`.
- **Зв'язки (34).**
  - Додано 8 узагальнень від `BaseEntity`.
  - Асоціації до `User` (членство, виконавець, автор) замінено залежностями «id-ref». У коді це uuid-властивості без TypeORM-зв'язку, а FK видалено міграцією `1791053289431-ModularRestructure.ts`.
  - Композиції тепер мають імена ролей і кратності з коду. Board–Column — `0..*` замість `1..*`; додано Board–Membership і Board–Label.
  - Зв'язок Card–Label позначено `@JoinTable card_labels`.
  - Додано залежності «use» і «call» до enum-ів і функцій `board-role`.

### 4.5. Обґрунтування вибору діаграми

Модуль Boards & Cards містить основну бізнес-логіку: FR-03, FR-04, FR-08, FR-09, FR-10, FR-12. Його дані є точкою, де дошка зустрічається з Jira: `BoardEntity.jiraProjectKey`, `CardEntity.jiraIssueKey`, `CommentEntity.syncedToJira`, тип сповіщення `jira.conflict` (FR-13). Діаграма класів найкраще показує таку структуру: класи, атрибути, композицію (що видаляється разом із дошкою), спадкування й межі модулів (посилання «id-ref» замість FK між модулями).

Зв'язок із НФВ:

- **надійність і цілісність даних** — `onDelete: 'CASCADE'` для частин дошки, NOT NULL FK;
- **безпека** — у сутності зберігається лише `passwordHash`;
- **модульність** — між модулями немає FK.

---

## 5. Деталізоване проєктування: діаграми поведінки

### 5.1. Обґрунтування вибору типів діаграм

- **Діаграми послідовностей (03, 05, 06)** — для сценаріїв, де кілька учасників (браузер, модулі backend, БД, Jira, Atlassian) обмінюються повідомленнями в певному порядку і важливі часові обмеження: FR-06/FR-07 (≤ 5 с), OAuth-потік FR-02 (`state`, PKCE), розсилка FR-11. Саме порядок повідомлень визначає безпеку і відсутність петель синхронізації (`origin`).
- **Діаграма станів (04)** — для картки щодо зв'язку з Jira та вихідної синхронізації: які стани можливі, які події з коду їх змінюють, як працюють повтори, dead letter і розв'язання конфлікту (FR-13).

За зауваженням викладача діаграми 03–06 перемальовано за поточним кодом. Виклики слухачів `@OnEvent` показано синхронними, бо `EventEmitterPublisher.publish` чекає всіх слухачів (`Promise.allSettled`); асинхронні повідомлення — лише `OutboxWorker.kick()` і Socket.IO emit. Відповідність перевірено скриптом [`tools/behaviour-diagrams/check_identifiers.py`](tools/behaviour-diagrams/check_identifiers.py): усі 535 ідентифікаторів з діаграм (маршрути, класи й методи, події, таблиці, поля, заголовки) знайдено в коді, не знайдено — 0.

### 5.2. Двостороння синхронізація з Jira (діаграма послідовностей)

![Діаграма послідовностей: синхронізація з Jira](../image/03-sequence-jira-sync.png)

*Рисунок 3. Джерело: `docs/declarative/03-sequence-jira-sync.puml`.*

- **A. Переміщення картки:** `PATCH /api/v1/cards/:cardId/move` → `CardsService.move` в одній транзакції переміщує картку і пише рядок `TRANSITION_ISSUE` у `sync_outbox`. Після commit публікується `card.moved`: `BoardEventsListener` розсилає її через `RealtimeGateway.emitToRoom`, а `JiraStatusSyncListener` лише викликає `OutboxWorker.kick()`.
- **B. Відправлення в Jira:** `OutboxWorker` захоплює рядок і передає `JiraStatusSyncOutboxHandler`. Той перевіряє конфлікт (`noteBoardMove` / `overtakenBy`, вікно 5 с; при конфлікті «Jira перемагає»), інакше через `JIRA_GATEWAY` виконує GET статусу, GET transitions і POST transitions. Рядок стає SENT, повторюється з backoff або переходить у DEAD зі сповіщенням `jira.sync.failed`.
- **C. Вебхук Jira:** `POST /api/v1/jira/webhook` → перевірка автентичності (HMAC або JWT) → дедуплікація в `jira_webhook_deliveries` → `moveCardFromExternal` з `precondition` (відсікання застарілих подій, `noteJiraChange`). Картку переміщено, модуль boards публікує `card.moved` з `origin: 'jira'`; при конфлікті — рядок у `sync_conflict_log` і `notifyBoardAdmins('jira.conflict')`.

**Що змінено:** правильний маршрут переміщення; outbox замість прямого виклику Jira; GET/GET/POST замість `PUT → 204`; перевірка конфлікту і у вихідному напрямку; повтори й dead letter; дедуплікація вебхуків; конфлікт без винятку; реальні класи замість умовних `BoardsCardsService` / `JiraSyncService`; jira-sync подій не публікує.

**НФВ:** синхронізація ≤ 5 с, черга при збої Jira, автентичність вебхука.

### 5.3. Картка щодо зв'язку з Jira і синхронізації (діаграма станів)

![Діаграма станів картки](../image/04-state.png)

*Рисунок 4. Джерело: `docs/declarative/04-state.puml`.*

Колонка — атрибут картки, а не її стан: колонок щонайменше 3, `CardEntity.moveTo` дозволяє будь-яку колонку тієї самої дошки. Тому стани описують зв'язок картки з Jira і її вихідну синхронізацію. Початковий вибір веде в `Unlinked` (створена через `CardsService.create`) або `Linked` (імпорт через `upsertFromExternal`). Усередині `Linked` — `InSync`, складений стан `SyncPending` (`Queued` = PENDING, `Sending` = IN_PROGRESS) і `DeadLetter`. Переходи названо подіями з коду (move, comment, claim, handled, failed, requeue, `resolve(boardsync)`); вебхук, `resolve(jira)` та імпорт — внутрішні переходи `Linked`. Обидва гілки завершуються через `DELETE` → `card.deleted`. Легенда зіставляє кожну подію з маршрутом і методом.

**Що змінено:** прибрано фіксовані стани To Do / In Progress / Review / Done, поле `completedAt` і архівацію, яких у коді немає; конфлікт — запис у журналі, а не стан; прибрано псевдостан історії поза складеним станом; додано стани outbox і повернення з dead letter.

### 5.4. Підключення Jira через OAuth 2.0 (3LO) (діаграма послідовностей)

![Діаграма послідовностей: OAuth 2.0](../image/05-sequence-oauth.png)

*Рисунок 5. Джерело: `docs/declarative/05-sequence-oauth.puml`.*

`JwtAuthGuard` автентифікує `GET /api/v1/jira/oauth/start?boardId=`; `JiraOAuthService.start` перевіряє роль Admin дошки через `BOARDS_FACADE.getMemberRole`, генерує `state` і PKCE verifier (зашифрований `codeVerifierEnc`, `jira_oauth_states`, TTL 10 хв) і повертає `200 {authorizeUrl}`. SPA перенаправляє на `https://auth.atlassian.com/authorize` (audience, prompt=consent, S256). Callback `GET /api/v1/jira/oauth/callback` використовує одноразовий `state`, обмінює код (`POST /oauth/token`), читає `accessible-resources`, шифрує токени AES-256-GCM, оновлює `jira_connections`, реєструє вебхук (`registerForBoard`) і повертає `{connected: true, cloudId, siteUrl}`. Показано гілки 400 і 502.

**Що змінено:** прибрано неіснуючий `/auth/session`; 200 з URL замість 302; правильні адреса й параметри авторизації; додано `accessible-resources`, реєстрацію вебхука і помилкові гілки.

**НФВ:** OAuth 2.0 (3LO), шифрування токенів, TLS.

### 5.5. Real-time розсилка коментаря (діаграма послідовностей)

![Діаграма послідовностей: real-time](../image/06-sequence-realtime.png)

*Рисунок 6. Джерело: `docs/declarative/06-sequence-realtime.puml`.*

Клієнт підключається до namespace `/realtime` з JWT; middleware перевіряє його через `AUTH_FACADE.verifyToken` і додає сокет у кімнату `user:{userId}`. `board:join {boardId}` перевіряється через `BOARD_ACCESS.canView`. Коментар: `CardComments.tsx` (оптимістичне оновлення) → `POST /api/v1/cards/:cardId/comments` із заголовком `X-Socket-Id` → `CommentsService.create` (для картки з Jira — коментар і рядок `ADD_COMMENT` в одній транзакції) → `card.commented`: `BoardEventsListener` розсилає подію в кімнату, пропускаючи лише сокет автора, а `JiraCommentSyncListener` будить outbox. WS-подія з конвертом `{type, boardId, actorId, origin, occurredAt, payload}` надходить до відповіді 201.

**Що змінено:** handshake з JWT і явний `board:join`; `BoardEventsListener` між шиною і gateway; порядок «WS до 201»; правило пропуску за `X-Socket-Id`; рядок outbox `ADD_COMMENT`; прибрано хибну примітку, що jira-sync публікує події.

## 6. Зв'язок діаграм із модулями та вимогами

| Діаграма | Тип UML | Модулі | Функціональні вимоги | Нефункціональні вимоги |
| --- | --- | --- | --- | --- |
| 01 — компоненти | Діаграма компонентів | Усі: auth, boards, jira-sync, realtime, health, event-bus, outbox, TypeORM; nginx, SPA, Jira Cloud, Atlassian OAuth, PostgreSQL | FR-01…FR-13 (розподіл за компонентами) | Безпека (TLS на nginx, глобальний JWT guard, OAuth лише в Jira-Sync); надійність (Outbox); продуктивність (виклики в межах процесу); супроводжуваність (межі модулів) |
| 02 — класи | Діаграма класів | boards, auth (`UserEntity`), common (`BaseEntity`) | FR-03, FR-04, FR-08, FR-09, FR-10, FR-12; поля для FR-05…FR-07; `jira.conflict` для FR-13 | Цілісність даних (CASCADE, NOT NULL FK); безпека (`passwordHash`); модульність (без FK між модулями) |
| 03 — синхронізація з Jira | Діаграма послідовностей | boards, event-bus, outbox, jira-sync, realtime | FR-06, FR-07, FR-13 | Синхронізація ≤ 5 с; черга й повтор при втраті зв'язку з Jira; автентичність вебхука |
| 04 — стани картки | Діаграма станів | boards (колонки, картки), jira-sync (зіставлення статусів, конфлікти) | FR-03, FR-06, FR-07, FR-13 | Узгодженість стану між BoardSync і Jira |
| 05 — OAuth 2.0 | Діаграма послідовностей | jira-sync, boards (роль через `BOARDS_FACADE`), auth (JWT) | FR-02 | OAuth 2.0 (3LO), шифрування токенів, TLS 1.2+ |
| 06 — real-time | Діаграма послідовностей | boards, event-bus, realtime, auth (`AUTH_FACADE`), `BOARD_ACCESS` | FR-11, FR-10 | Оновлення без перезавантаження; JWT ≤ 1 год на WS-з'єднанні; 500 одночасних з'єднань (тест 500 сокетів пройдено, `docs/testing/load-test.md`) |

---

## 7. Висновки

1. Для BoardSync обрано **модульний моноліт**: один процес NestJS, одна БД PostgreSQL, модулі auth, boards, jira-sync, realtime, health і спільне ядро `src/common`. Вибір обґрунтовано складом команди, тісною зв'язаністю даних і НФВ, які не вимагають незалежного масштабування частин системи. Межі модулів не лише описано, а й перевіряє лінтер (`eslint-boundaries.js`) і тест (`src/architecture/module-boundaries.spec.ts`).
2. Модулі взаємодіють через **порти з DI-токенами** (`AUTH_FACADE`, `BOARDS_FACADE`, `BOARD_ACCESS`) і через **шину подій** для розсилки. Публікує лише модуль `boards`: 7 публічних і 2 внутрішні типи подій. Слухають `realtime` і `jira-sync`. Запис у Jira проходить через **транзакційну чергу outbox**, яка закриває вимогу надійності щодо втрати з'єднання з Jira.
3. За зауваженнями викладача **діаграму компонентів** перемальовано за нормами UML: без акторів, з композитною підсистемою, портами, делегуванням, наданими й потрібними інтерфейсами з назвами з коду. Виправлено змістові помилки попередньої версії (видавці подій, склад подій, напрям вебхука).
4. **Діаграму класів** згенеровано з TypeScript-коду і перевірено скриптом звірки: 119 тверджень, **0 розбіжностей**. Попередня версія мала 134 розбіжності, зокрема вигадані методи, відсутній `BaseEntity`, неправильні типи та зв'язки до модуля auth, яких у коді немає.
5. Діаграми поведінки 03–06 перемальовано за поточним кодом: синхронізація в Jira через outbox з повторами й dead letter, конфлікт за принципом «Jira перемагає», OAuth з PKCE і одноразовим `state`, WS-підписка з JWT і перевіркою доступу. Скрипт звірки знайшов у коді всі 535 ідентифікаторів з діаграм.
6. Відкриті питання за НФВ:
   - вимогу p95 ≤ 300 мс при 500 одночасних користувачах на REST на тестовому стенді не підтверджено (465 мс при 500 VU; 50 мс при 250 VU);
   - горизонтальне масштабування на кілька реплік потребуватиме спільного адаптера Socket.IO.
