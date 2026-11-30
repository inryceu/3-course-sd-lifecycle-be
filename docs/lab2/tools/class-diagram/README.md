# Перевірка діаграми класів (Лаб. 2)

Скрипти доводять, що `docs/declarative/02-class.puml` точно відповідає коду.

| Файл | Що робить |
| --- | --- |
| `extract.js` | Читає сутності й доменні типи через TypeScript compiler API і записує модель коду в JSON |
| `gen.js` | Будує `02-class.puml` з цього JSON |
| `verify.js` | Повторно витягує модель коду, незалежно розбирає `.puml` і порівнює їх елемент за елементом; код виходу 0 лише за нуля розбіжностей |
| `out/verify-output.txt` | Протокол перевірки поточної діаграми (`TOTAL DIFFERENCES: 0`) |
| `out/old-diagram-diff.txt` | Протокол перевірки попередньої діаграми (134 розбіжності) |

Запуск з кореня репозиторію (після `pnpm install`):

```bash
node docs/lab2/tools/class-diagram/verify.js
# повторна генерація діаграми:
node docs/lab2/tools/class-diagram/extract.js . /tmp/code.json
node docs/lab2/tools/class-diagram/gen.js /tmp/code.json docs/declarative/02-class.puml
```
